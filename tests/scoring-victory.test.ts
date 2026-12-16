import { describe, expect, it } from 'vitest';
import { bothBreakdowns, projectedScoreIfEndedNow, scoreBreakdown, scoreWinner } from '../src/simulation/scoring';
import type { ScoreState } from '../src/shared/types';
import { idle, makeBattle, place, scripted, steps, unit } from './helpers';

const S = (cumB: number, cumR: number, ownB: number, ownR: number, N = 100, T = 1800): ScoreState => ({
  ownedCells: [ownB, ownR],
  cumulativeCellTicks: [cumB, cumR],
  elapsedTicks: T,
  totalCells: N,
});

describe('得点計算', () => {
  it('平均40%・最終50% で 4200pt', () => {
    const b = scoreBreakdown(S(40 * 1800, 0, 50, 0), 0, 80, 1800);
    expect(b.total).toBeCloseTo(4200, 6);
    expect(b.cumulativePoints).toBeCloseTo(3200, 6);
    expect(b.finalPoints).toBeCloseTo(1000, 6);
  });
  it('平均30%・最終60% で 3600pt', () => {
    expect(scoreBreakdown(S(30 * 1800, 0, 60, 0), 0, 80, 1800).total).toBeCloseTo(3600, 6);
  });
  it('最大は10000pt、中立は得点しない', () => {
    expect(scoreBreakdown(S(100 * 1800, 0, 100, 0), 0, 80, 1800).total).toBeCloseTo(10000, 6);
    expect(scoreBreakdown(S(100 * 1800, 0, 100, 0), 1, 80, 1800).total).toBe(0);
  });
  it('重み 0% / 100% を扱える', () => {
    const s = S(40 * 1800, 0, 50, 0);
    expect(scoreBreakdown(s, 0, 100, 1800).total).toBeCloseTo(4000, 6);
    expect(scoreBreakdown(s, 0, 0, 1800).total).toBeCloseTo(5000, 6);
  });
  it('判定は整数の厳密値で行い、丸めで誤判定しない', () => {
    // 浮動小数では同値に丸まり得る微差: 1セルtick差
    const s = S(1_000_001, 1_000_000, 700, 700, 2347, 1800);
    const b = bothBreakdowns(s, 80, 1800);
    expect(scoreWinner(b)).toBe('BLUE');
    const tie = bothBreakdowns(S(500, 500, 3, 3), 80, 1800);
    expect(scoreWinner(tie)).toBe(null);
  });
  it('分母は清掃可能セル数(壁を除外)', () => {
    const b = makeBattle([unit('a')], [unit('z')]);
    expect(b.score.totalCells).toBeLessThan(b.map.cols * b.map.rows);
    expect(b.score.totalCells).toBe(b.map.cleanableCount);
  });
  it('暫定スコア(今の占有率で終了した場合の参考値)', () => {
    const s = S(0, 0, 50, 0);
    s.elapsedTicks = 0;
    expect(projectedScoreIfEndedNow(s, 0, 80, 1800)).toBeCloseTo(5000, 6);
  });
});

const killer = (target: string) => scripted(() => ({ R0: { targetId: target } }));

describe('勝敗判定', () => {
  it('全滅ON: 敵主力の全滅で即時勝利(早期終了)', () => {
    const b = makeBattle([unit('a', 'blade')], [unit('z')]);
    place(b, 'B0', 400, 300);
    place(b, 'R0', 425, 300);
    b.unitById.get('R0')!.hpMilli = 1;
    b.step({ BLUE: scripted(() => ({ B0: { targetId: 'R0' } })), RED: idle });
    expect(b.result?.winner).toBe('BLUE');
    expect(b.result?.reason).toBe('annihilation');
    expect(b.result?.early).toBe(true);
  });

  it('全滅OFF: 全滅しても占有床は保持され、残存側は清掃を続ける', () => {
    const b = makeBattle([unit('a', 'blade')], [unit('z')], { annihilationWin: false, battleTimeSec: 4 });
    place(b, 'B0', 400, 300);
    place(b, 'R0', 425, 300);
    steps(b, 40);
    const redOwned = b.territory.owned[1];
    expect(redOwned).toBeGreaterThan(0);
    b.unitById.get('R0')!.hpMilli = 1;
    b.step({ BLUE: scripted(() => ({ B0: { targetId: 'R0' } })), RED: idle });
    expect(b.unitById.get('R0')!.alive).toBe(false);
    expect(b.result).toBeNull();
    const blueBefore = b.territory.owned[0];
    steps(b, 2000, { BLUE: scripted(() => ({ B0: { moveX: -1 } })), RED: idle });
    expect(b.result?.reason).toBe('score');
    expect(b.territory.owned[0]).toBeGreaterThan(blueBefore);
    expect(b.result?.endTick).toBe(b.totalTicks);
  });

  it('双方同時全滅(全滅ON): その時点の清掃スコア(経過時間分母)で判定', () => {
    const b = makeBattle([unit('a', 'blade')], [unit('z', 'blade')]);
    place(b, 'B0', 400, 300);
    place(b, 'R0', 425, 300);
    steps(b, 45);
    b.territory.setOwner(b.map.cellIndexAt(100, 100), 1); // BLUEを僅かに優位に
    b.unitById.get('B0')!.hpMilli = 1;
    b.unitById.get('R0')!.hpMilli = 1;
    b.step({ BLUE: scripted(() => ({ B0: { targetId: 'R0' } })), RED: killer('B0') });
    expect(b.result?.reason).toBe('mutual_annihilation');
    expect(b.result?.winner).toBe('BLUE');
    expect(b.result?.early).toBe(true);
    // 経過時間を分母にした平均占有率
    const sc = b.result!.scores.BLUE;
    expect(sc.averageShare).toBeCloseTo(b.score.cumulativeCellTicks[0] / (b.score.totalCells * b.tick), 9);
  });

  it('双方同時全滅で同点なら引き分け', () => {
    const b = makeBattle([unit('a', 'blade')], [unit('z', 'blade')]);
    place(b, 'B0', 400, 300);
    place(b, 'R0', 432, 300);
    b.unitById.get('B0')!.hpMilli = 1;
    b.unitById.get('R0')!.hpMilli = 1;
    b.step({ BLUE: scripted(() => ({ B0: { targetId: 'R0' } })), RED: killer('B0') });
    expect(b.result?.winner).toBeNull();
    expect(b.result?.reason).toBe('draw');
  });

  it('最終tickでも全滅判定を時間切れ判定より優先する', () => {
    const b = makeBattle([unit('a', 'blade')], [unit('z')], { battleTimeSec: 1 });
    place(b, 'B0', 400, 300);
    place(b, 'R0', 425, 300);
    // RED が清掃で優位でも、最終tickの全滅が優先
    for (let i = 0; i < 400; i++) b.territory.setOwner(i, 2);
    b.unitById.get('R0')!.hpMilli = 1;
    steps(b, 29);
    expect(b.result).toBeNull();
    b.step({ BLUE: scripted(() => ({ B0: { targetId: 'R0' } })), RED: idle });
    expect(b.tick).toBe(b.totalTicks);
    expect(b.result?.reason).toBe('annihilation');
    expect(b.result?.winner).toBe('BLUE');
  });

  it('時間切れ: 清掃スコアが大きい側の勝利', () => {
    const b = makeBattle([unit('a', 'none', { cleanRange: 3 })], [unit('z')], { battleTimeSec: 3 });
    steps(b, 200);
    expect(b.result?.reason).toBe('score');
    expect(b.result?.winner).toBe('BLUE');
  });

  it('双方全滅(全滅OFF): 占有状態を固定して時間終了まで加算', () => {
    const b = makeBattle([unit('a', 'blade')], [unit('z', 'blade')], { annihilationWin: false, battleTimeSec: 10 });
    place(b, 'B0', 400, 300);
    place(b, 'R0', 425, 300);
    steps(b, 45);
    const owned = [...b.territory.owned];
    const cum = [...b.score.cumulativeCellTicks];
    b.unitById.get('B0')!.hpMilli = 1;
    b.unitById.get('R0')!.hpMilli = 1;
    const t = b.tick;
    b.step({ BLUE: scripted(() => ({ B0: { targetId: 'R0' } })), RED: killer('B0') });
    expect(b.result).not.toBeNull();
    expect(b.result!.early).toBe(false);
    expect(b.score.cumulativeCellTicks[0]).toBe(cum[0] + owned[0] * (b.totalTicks - t));
  });
});

describe('決定論・順序非依存', () => {
  it('同一seed・入力で結果とイベントログが一致する', async () => {
    const { runHeadless } = await import('../src/simulation/headless');
    const { clonePresetUnits } = await import('../src/data/presets');
    const run = () =>
      runHeadless({ mapId: 'warehouse', blue: clonePresetUnits('balanced'), red: clonePresetUnits('sustain'), seed: 42, rules: { verboseEvents: true } });
    const a = run();
    const b = run();
    expect(a.battle.events).toEqual(b.battle.events);
    expect(a.battle.result).toEqual(b.battle.result);
    expect(Array.from(a.battle.territory.owner)).toEqual(Array.from(b.battle.territory.owner));
  });

  it('陣営の処理順を変えても競合結果が変わらない', async () => {
    const { Battle } = await import('../src/simulation/battle');
    const { createControllers } = await import('../src/ai');
    const { getMap } = await import('../src/data/maps');
    const { clonePresetUnits } = await import('../src/data/presets');
    const run = (order: ['BLUE', 'RED'] | ['RED', 'BLUE']) => {
      const b = new Battle({
        map: getMap('corridor'),
        teams: { BLUE: { team: 'BLUE', units: clonePresetUnits('fortress') }, RED: { team: 'RED', units: clonePresetUnits('drone_laser') } },
        seed: 7,
        battleTimeSec: 60,
        openingTimeSec: 3,
        annihilationWin: false,
        cumulativeWeightPct: 80,
        teamOrder: order,
      });
      b.runToEnd(createControllers('tactical', 'tactical', { debug: false }));
      return b;
    };
    const x = run(['BLUE', 'RED']);
    const y = run(['RED', 'BLUE']);
    const key = (e: { tick: number; type: string; actor: string | null; target: string | null; value: number }) => `${e.tick}|${e.type}|${e.actor}|${e.target}|${e.value}`;
    expect(x.events.map(key).sort()).toEqual(y.events.map(key).sort());
    expect(x.result).toEqual(y.result);
    expect(x.units.map((u) => [u.x, u.y, u.hpMilli])).toEqual(y.units.map((u) => [u.x, u.y, u.hpMilli]));
  });
});
