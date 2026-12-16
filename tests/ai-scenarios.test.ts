import { describe, expect, it } from 'vitest';
import { createController } from '../src/ai';
import { clonePresetUnits } from '../src/data/presets';
import { runHeadless } from '../src/simulation/headless';
import type { TeamController } from '../src/simulation/battle';
import { idle, makeBattle, place, unit } from './helpers';

const tactical = () => createController('tactical');
const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

describe('AIシナリオ', () => {
  it('敵が自陣で待機する場合、安全に清掃を拡大し、待機AIに安定して負けない', () => {
    let wins = 0;
    let shareDiff = 0;
    for (const map of ['open_arena', 'corridor']) {
      for (const [swap, seed] of [[false, 1], [true, 1], [false, 2], [true, 2]] as const) {
        const A = clonePresetUnits('balanced');
        const B = clonePresetUnits('balanced');
        const { metrics } = runHeadless({
          mapId: map,
          blue: swap ? B : A,
          red: swap ? A : B,
          blueAi: swap ? 'turtle' : 'tactical',
          redAi: swap ? 'tactical' : 'turtle',
          seed,
          annihilationWin: false,
        });
        const me = swap ? 'RED' : 'BLUE';
        const op = swap ? 'BLUE' : 'RED';
        if (metrics.result.winner === me) wins++;
        shareDiff += metrics.avgShare[me] - metrics.avgShare[op];
      }
    }
    // 自陣待機AIが安定して勝たないこと(8試合中4勝以上)。実測値は docs/BALANCE_LOG.md 参照
    expect(wins).toBeGreaterThanOrEqual(4);
    expect(shareDiff).toBeGreaterThan(-0.02);
  });

  it('清掃特化機は武装した敵から離れて別区域を清掃する', () => {
    const b = makeBattle([unit('c', 'none', { cleanRange: 3, cleanRate: 3 })], [unit('g', 'ar', { hp: 5 })]);
    // 互いに見える位置に置く(Phase 6 以降、AIは見えない敵を知らない)
    place(b, 'B0', 400, 420);
    place(b, 'R0', 540, 420);
    const ctrl = { BLUE: tactical(), RED: idle };
    for (let i = 0; i < 150; i++) b.step(ctrl);
    const c = b.unitById.get('B0')!;
    const g = b.unitById.get('R0')!;
    expect(dist(c, g)).toBeGreaterThan(220);
    expect(b.territory.owned[0]).toBeGreaterThan(5); // 退避後も清掃を継続
  });

  it('SRは近接機から距離を保って攻撃する', () => {
    const b = makeBattle([unit('s', 'sr', { speed: 3, hp: 3 })], [unit('k', 'blade', { speed: 1, hp: 5 })], { annihilationWin: false });
    place(b, 'B0', 360, 420);
    place(b, 'R0', 560, 420);
    const ctrl: Record<'BLUE' | 'RED', TeamController> = { BLUE: tactical(), RED: createController('fightOnly') };
    let close = 0;
    let sum = 0;
    for (let i = 0; i < 300; i++) {
      b.step(ctrl);
      const d = dist(b.unitById.get('B0')!, b.unitById.get('R0')!);
      sum += d;
      if (d < 40) close++;
    }
    expect(close / 300).toBeLessThan(0.1);
    expect(sum / 300).toBeGreaterThan(120);
    expect(b.unitById.get('B0')!.stats.damageDealt).toBeGreaterThan(40);
  });

  it('回復機は負傷した味方を優先して回復する', () => {
    const b = makeBattle([unit('m', 'heal'), unit('a', 'ar', { hp: 5 }), unit('b2', 'ar', { hp: 5 })], [unit('z')]);
    place(b, 'B0', 300, 200);
    place(b, 'B1', 380, 200);
    place(b, 'B2', 300, 120);
    place(b, 'R0', 880, 600);
    const hurt = b.unitById.get('B1')!;
    hurt.hpMilli = Math.round(hurt.maxHpMilli * 0.3);
    const before = hurt.hpMilli;
    const ctrl = { BLUE: tactical(), RED: idle };
    for (let i = 0; i < 60; i++) b.step(ctrl);
    expect(hurt.hpMilli).toBeGreaterThan(before + 10_000);
    expect(b.unitById.get('B0')!.stats.healingDone).toBeGreaterThan(10);
  });

  it('護衛機は清掃機の近くに位置取る', () => {
    const b = makeBattle(
      [unit('c', 'none', { cleanRange: 3, cleanRate: 3, speed: 2 }), unit('e', 'ar', { speed: 2, hp: 3 }, { tactic: 'escort' })],
      [unit('g', 'ar', { hp: 3 })],
    );
    place(b, 'R0', 880, 320);
    const ctrl = { BLUE: tactical(), RED: idle };
    let near = 0;
    for (let i = 0; i < 450; i++) {
      b.step(ctrl);
      if (i > 90 && dist(b.unitById.get('B0')!, b.unitById.get('B1')!) < 130) near++;
    }
    expect(near / 360).toBeGreaterThan(0.6);
  });

  it('劣勢時は敵床の奪取や攻勢で期待得点差を改善しようとする(待機・退避だけにならない)', () => {
    const b = makeBattle([unit('a', 'ar', { speed: 3 }), unit('c', 'none', { cleanRange: 3, cleanRate: 3, speed: 3 })], [unit('z'), unit('y')]);
    // RED がスポーン周辺以外のほぼ全域を所有
    for (let i = 0; i < b.territory.size; i++) if (b.map.cellCenter(i).x > 150) b.territory.setOwner(i, 2);
    place(b, 'R0', 900, 60);
    place(b, 'R1', 900, 600);
    const redBefore = b.territory.owned[1];
    const ctrl = { BLUE: tactical(), RED: idle };
    for (let i = 0; i < 600; i++) b.step(ctrl);
    expect(b.territory.owned[1]).toBeLessThan(redBefore - 40);
    const retreatTicks = [...(ctrl.BLUE as ReturnType<typeof tactical>).memory.values()].filter((m) => m.action?.type === 'retreat').length;
    expect(retreatTicks).toBe(0);
  });

  it('優勢な終盤は間に合わない追撃をせず占有を維持する', () => {
    const b = makeBattle([unit('a', 'ar', { speed: 2 })], [unit('z', 'none', { speed: 5 })], { annihilationWin: false });
    for (let i = 0; i < b.territory.size; i++) if (b.map.cellCenter(i).x < 560) b.territory.setOwner(i, 1);
    place(b, 'B0', 300, 320);
    place(b, 'R0', 930, 40);
    b.tick = b.totalTicks - 150; // 残り5秒
    const ctrl = { BLUE: tactical(), RED: idle };
    let maxX = 0;
    while (!b.result) {
      b.step(ctrl);
      maxX = Math.max(maxX, b.unitById.get('B0')!.x);
    }
    expect(maxX).toBeLessThan(720);
    expect(b.result!.winner).toBe('BLUE');
  });
});

describe('初期移動', () => {
  it('指定先へ3秒以内に到達し、その後は通常AIへ移行する', () => {
    const target = { x: 260, y: 200 };
    const b = makeBattle([unit('a', 'ar', { speed: 3 }, { initialTarget: target })], [unit('z')]);
    const ctrl = { BLUE: tactical(), RED: idle };
    let reached = -1;
    for (let i = 0; i < 90; i++) {
      b.step(ctrl);
      if (reached < 0 && dist(b.unitById.get('B0')!, target) < 16) reached = b.tick;
    }
    expect(reached).toBeGreaterThan(0);
    expect(reached).toBeLessThanOrEqual(90);
    for (let i = 0; i < 5; i++) b.step(ctrl);
    const mem = (ctrl.BLUE as ReturnType<typeof tactical>).memory.get('B0')!;
    expect(mem.initialDone).toBe(true);
    expect(mem.action?.type).not.toBe('initial');
  });

  it('未到着でも3秒で通常AIへ完全移行する(テレポートしない)', () => {
    const target = { x: 760, y: 320 };
    const b = makeBattle([unit('a', 'none', {}, { initialTarget: target })], [unit('z')]);
    const ctrl = { BLUE: tactical(), RED: idle };
    const start = { ...b.unitById.get('B0')! };
    for (let i = 0; i < 90; i++) b.step(ctrl);
    const u = b.unitById.get('B0')!;
    expect(dist(u, start)).toBeLessThanOrEqual(55 * 3 + 1);
    expect(dist(u, target)).toBeGreaterThan(16);
    b.step(ctrl);
    const mem = (ctrl.BLUE as ReturnType<typeof tactical>).memory.get('B0')!;
    expect(mem.action?.type).not.toBe('initial');
  });

  it('被弾しても初期移動指示は解除されない', () => {
    const target = { x: 300, y: 200 };
    const b = makeBattle([unit('a', 'none', { speed: 3, hp: 5 }, { initialTarget: target })], [unit('g', 'ar', { attack: 1 })]);
    place(b, 'R0', 200, 120);
    const ctrl = { BLUE: tactical(), RED: createController('fightOnly') };
    let damagedBeforeArrival = false;
    let minD = Infinity;
    for (let i = 0; i < 90; i++) {
      b.step(ctrl);
      const u = b.unitById.get('B0')!;
      const d = dist(u, target);
      if (minD > 16 && u.stats.damageTaken > 0) {
        damagedBeforeArrival = true;
        // 被弾中も初期移動を継続している
        expect((ctrl.BLUE as ReturnType<typeof tactical>).memory.get('B0')!.action?.type).toBe('initial');
      }
      minD = Math.min(minD, d);
    }
    expect(damagedBeforeArrival).toBe(true);
    expect(minD).toBeLessThan(16);
  });

  it('壁で経路が迂回する場合も経路探索で移動する', () => {
    const b = makeBattle([unit('a', 'none', { speed: 5 }, { initialTarget: { x: 380, y: 320 } })], [unit('z')]);
    place(b, 'B0', 310, 320); // open_arena の壁 x336..368 の手前
    const ctrl = { BLUE: tactical(), RED: idle };
    for (let i = 0; i < 90; i++) b.step(ctrl);
    expect(dist(b.unitById.get('B0')!, { x: 380, y: 320 })).toBeLessThan(20);
  });
});

describe('陣営入替による公平性', () => {
  it('同一編成・同一AIのミラー戦で陣営による大きな偏りがない', () => {
    let blueWins = 0;
    let n = 0;
    let shareDiff = 0;
    for (const map of ['open_arena', 'corridor', 'warehouse', 'split_route'])
      for (let seed = 1; seed <= 6; seed++) {
        const { metrics } = runHeadless({ mapId: map, blue: clonePresetUnits('phase1'), red: clonePresetUnits('phase1'), seed });
        n++;
        if (metrics.result.winner === 'BLUE') blueWins++;
        else if (metrics.result.winner === null) blueWins += 0.5;
        shareDiff += metrics.avgShare.BLUE - metrics.avgShare.RED;
      }
    expect(blueWins / n).toBeGreaterThanOrEqual(0.25);
    expect(blueWins / n).toBeLessThanOrEqual(0.75);
    expect(Math.abs(shareDiff / n)).toBeLessThan(0.03);
  });
});
