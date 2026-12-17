import { describe, expect, it } from 'vitest';
import { createControllers, TacticalAI } from '../src/ai';
import { TeamPerception } from '../src/ai/perception';
import { PERCEPTION, SUPPORT_ITEMS } from '../src/data/equipment';
import { getMap } from '../src/data/maps';
import { clonePresetUnits } from '../src/data/presets';
import { Battle } from '../src/simulation/battle';
import type { AreaEffectState, TeamId, UnitCommand } from '../src/shared/types';
import { unitCost, validateTeam } from '../src/shared/validation';
import { DEFAULT_MATCH_CONFIG } from '../src/data/rules';
import { TEST_ARENA, idle, makeBattle, place, scripted, steps, unit } from './helpers';

// Phase 6: 支援装備(スモーク・フラッシュ・モロトフ)と、AIの知覚・連携

const throwCmd = (item: 'smoke' | 'flash' | 'molotov' | 'decoy' | 'emp', x: number, y: number): Partial<UnitCommand> => ({ ability: { type: 'throw', item, x, y } });

function addSmoke(b: Battle, x: number, y: number, team: TeamId = 'BLUE'): AreaEffectState {
  const e: AreaEffectState = { id: `test~e${b.effects.length}`, kind: 'smoke', team, ownerId: team === 'BLUE' ? 'B0' : 'R0', x, y, radius: SUPPORT_ITEMS.smoke.radius, age: 1000, ttl: 100000, logIndex: 0 };
  b.supportLog.push({ tick: 0, item: 'smoke', team, ownerId: e.ownerId, tag: 'test', x, y, detonateTick: 0, blinded: 0, followupDamage: 0, fireDamage: 0, enemiesInside: 0, displaced: 0, screenLineSec: 0, decoyTargetSec: 0, decoyDamage: 0, empUnits: 0, empDeployables: 0, absorbed: 0 });
  b.effects.push(e);
  return e;
}

describe('スモーク', () => {
  it('煙を通る視線・射線を遮り、射撃できない(至近距離は見える)', () => {
    const b = makeBattle([unit('g', 'ar', { hp: 5 })], [unit('t', 'none', { hp: 5 })], { annihilationWin: false });
    place(b, 'B0', 150, 420);
    place(b, 'R0', 350, 420);
    expect(b.unitCanSee(b.unitById.get('B0')!, 350, 420)).toBe(true);
    addSmoke(b, 250, 420);
    expect(b.canSee(150, 420, 350, 420)).toBe(false);
    expect(b.unitCanSee(b.unitById.get('B0')!, 350, 420)).toBe(false);
    // 至近距離(smokeCloseRange 以内)は煙の中でも見える
    expect(b.canSee(240, 420, 260, 420)).toBe(true);
    const ctrl = { BLUE: scripted(() => ({ B0: { targetId: 'R0' } })), RED: idle };
    steps(b, 60, ctrl);
    expect(b.unitById.get('R0')!.hpMilli).toBe(b.unitById.get('R0')!.maxHpMilli);
  });

  it('投擲は使用回数・クールダウン・投擲距離を守る(設定ファイルの値)', () => {
    const b = makeBattle([unit('s', 'none', {}, { support: 'smoke' })], [unit('z')]);
    place(b, 'B0', 100, 420);
    const def = SUPPORT_ITEMS.smoke;
    const u = b.unitById.get('B0')!;
    expect(u.supportState.uses).toBe(def.uses);
    let n = 0;
    const ctrl = { BLUE: scripted((): Record<string, Partial<UnitCommand>> => (n++ < 400 ? { B0: throwCmd('smoke', 900, 420) } : {})), RED: idle };
    steps(b, 1, ctrl);
    expect(b.supportLog.length).toBe(1);
    // 投擲距離は throwRange で打ち切り
    expect(Math.hypot(b.grenades[0].tx - 100, b.grenades[0].ty - 420)).toBeCloseTo(def.throwRange, 3);
    // クールダウン中は投げられない
    steps(b, Math.floor(def.cooldown * 30) - 2, ctrl);
    expect(b.supportLog.length).toBe(1);
    steps(b, 400, ctrl);
    // 使用回数を超えない
    expect(b.supportLog.length).toBe(def.uses);
    expect(u.supportState.uses).toBe(0);
  });

  it('装備していない投擲物・妨害中の投擲は無効', () => {
    const b = makeBattle([unit('s', 'none', {}, { support: 'smoke' }), unit('n', 'none')], [unit('z')]);
    place(b, 'B0', 100, 420);
    place(b, 'B1', 100, 470);
    b.unitById.get('B0')!.blindTicks = 30;
    steps(b, 5, { BLUE: scripted(() => ({ B0: throwCmd('smoke', 200, 420), B1: throwCmd('flash', 200, 470) })), RED: idle });
    expect(b.supportLog.length).toBe(0);
  });

  it('投擲物は壁に当たると手前で炸裂する', () => {
    const b = makeBattle([unit('s', 'none', {}, { support: 'smoke' })], [unit('z')]);
    place(b, 'B0', 250, 320); // open_arena の壁 x336..368, y272..368
    steps(b, 60, { BLUE: scripted((bb): Record<string, Partial<UnitCommand>> => (bb.tick === 0 ? { B0: throwCmd('smoke', 420, 320) } : {})), RED: idle });
    expect(b.effects.length).toBe(1);
    expect(b.effects[0].x).toBeLessThan(336);
  });

  it('煙は時間で消える', () => {
    const b = makeBattle([unit('s', 'none', {}, { support: 'smoke' })], [unit('z')]);
    place(b, 'B0', 100, 420);
    steps(b, 2, { BLUE: scripted((bb): Record<string, Partial<UnitCommand>> => (bb.tick === 0 ? { B0: throwCmd('smoke', 200, 420) } : {})), RED: idle });
    steps(b, Math.round((SUPPORT_ITEMS.smoke.duration + 1.5) * 30));
    expect(b.effects.length).toBe(0);
  });
});

describe('フラッシュ', () => {
  it('炸裂点が見える範囲内の敵だけを妨害し、妨害中は射撃できない', () => {
    const b = makeBattle([unit('f', 'none', {}, { support: 'flash' })], [unit('a', 'ar', { hp: 5 }), unit('b', 'ar', { hp: 5 }), unit('c', 'ar', { hp: 5 })], { annihilationWin: false });
    place(b, 'B0', 150, 420);
    place(b, 'R0', 300, 420); // 炸裂点の近く
    place(b, 'R1', 300, 300); // 壁の陰(炸裂点 300,450 から見えない)
    place(b, 'R2', 700, 420); // 範囲外
    // R1: 壁(336..368, 272..368)を挟む位置に移す
    place(b, 'R1', 400, 320);
    const ctrl = { BLUE: scripted((bb): Record<string, Partial<UnitCommand>> => (bb.tick === 0 ? { B0: throwCmd('flash', 300, 330) } : {})), RED: scripted(() => ({ R0: { targetId: 'B0' } })) };
    for (let i = 0; i < 40 && b.supportLog[0]?.detonateTick == null; i++) b.step(ctrl);
    const rec = b.supportLog[0];
    expect(rec.detonateTick).not.toBeNull();
    expect(b.unitById.get('R0')!.blindTicks).toBeGreaterThan(0);
    expect(b.unitById.get('R1')!.blindTicks).toBe(0);
    expect(b.unitById.get('R2')!.blindTicks).toBe(0);
    expect(b.unitById.get('B0')!.blindTicks).toBe(0); // 味方は妨害しない
    expect(rec.blinded).toBe(1);
    // 妨害中は B0 を撃てない(炸裂前に撃った弾が届き終わるのを待ってから計測)
    steps(b, 10, ctrl);
    const hp = b.unitById.get('B0')!.hpMilli;
    const blind = b.unitById.get('R0')!.blindTicks;
    expect(blind).toBeGreaterThan(10);
    steps(b, blind - 2, ctrl);
    expect(b.unitById.get('B0')!.hpMilli).toBe(hp);
  });

  it('妨害時間は距離で短くなり、最大値は設定ファイルの効果時間', () => {
    const near = makeBattle([unit('f', 'none', {}, { support: 'flash' })], [unit('a', 'ar')]);
    const far = makeBattle([unit('f', 'none', {}, { support: 'flash' })], [unit('a', 'ar')]);
    for (const [b, d] of [
      [near, 5],
      [far, 90],
    ] as const) {
      place(b, 'B0', 150, 420);
      place(b, 'R0', 250 + d, 420);
      b.unitById.get('R0')!.facing = Math.PI; // 炸裂点の方を向く
      steps(b, 30, { BLUE: scripted((bb): Record<string, Partial<UnitCommand>> => (bb.tick === 0 ? { B0: throwCmd('flash', 250, 420) } : {})), RED: idle });
    }
    const max = SUPPORT_ITEMS.flash.duration * 30;
    const tn = near.supportLog[0].detonateTick!;
    const tf = far.supportLog[0].detonateTick!;
    const bn = near.unitById.get('R0')!.blindTicks + (near.tick - tn);
    const bf = far.unitById.get('R0')!.blindTicks + (far.tick - tf);
    expect(bn).toBeLessThanOrEqual(max + 1);
    expect(bn).toBeGreaterThan(bf);
  });
});

describe('モロトフ', () => {
  it('範囲内の敵にだけ継続ダメージを与え、効果時間で消える', () => {
    const b = makeBattle([unit('m', 'none', {}, { support: 'molotov' }), unit('ally', 'none', { hp: 5 })], [unit('e', 'none', { hp: 5 }), unit('o', 'none', { hp: 5 })], { annihilationWin: false });
    place(b, 'B0', 150, 420);
    place(b, 'B1', 300, 425); // 味方は燃えない
    place(b, 'R0', 300, 420);
    place(b, 'R1', 600, 420);
    steps(b, 2, { BLUE: scripted((bb): Record<string, Partial<UnitCommand>> => (bb.tick === 0 ? { B0: throwCmd('molotov', 300, 420) } : {})), RED: idle });
    steps(b, Math.round((SUPPORT_ITEMS.molotov.duration + 1) * 30));
    const r0 = b.unitById.get('R0')!;
    const dmg = (r0.maxHpMilli - r0.hpMilli) / 1000;
    expect(dmg).toBeGreaterThan(SUPPORT_ITEMS.molotov.dps! * (SUPPORT_ITEMS.molotov.duration - 0.6));
    expect(dmg).toBeLessThanOrEqual(SUPPORT_ITEMS.molotov.dps! * SUPPORT_ITEMS.molotov.duration + 0.1);
    expect(b.unitById.get('B1')!.hpMilli).toBe(b.unitById.get('B1')!.maxHpMilli);
    expect(b.unitById.get('R1')!.hpMilli).toBe(b.unitById.get('R1')!.maxHpMilli);
    expect(b.effects.length).toBe(0);
    expect(b.supportLog[0].fireDamage).toBeCloseTo(dmg, 0);
    expect(b.supportLog[0].enemiesInside).toBe(1);
  });
});

describe('編成・費用', () => {
  it('機体費に支援装備の費用が加算され、不正な装備は拒否される', () => {
    const base = unitCost(unit('a', 'ar'));
    expect(unitCost(unit('a', 'ar', {}, { support: 'smoke' }))).toBe(base + SUPPORT_ITEMS.smoke.cost);
    expect(unitCost(unit('a', 'none', {}, { support: 'molotov' }))).toBe(35 + SUPPORT_ITEMS.molotov.cost);
    const bad = validateTeam([unit('a', 'ar', {}, { support: 'nuke' as never })], DEFAULT_MATCH_CONFIG, null, 'BLUE');
    expect(bad.ok).toBe(false);
    const ok = validateTeam([unit('a', 'none', {}, { support: 'flash', module: 'none' })], DEFAULT_MATCH_CONFIG, null, 'BLUE');
    expect(ok.ok).toBe(true);
  });
});

describe('AIの知覚(真の状態と認識の分離)', () => {
  it('壁の向こうの敵は見えず、見失った敵は最終確認位置を一定時間保持して忘れる', () => {
    const b = makeBattle([unit('a', 'ar')], [unit('e', 'none')]);
    const p = new TeamPerception('BLUE');
    place(b, 'B0', 250, 320);
    place(b, 'R0', 420, 320); // 壁 x336..368 の向こう
    p.update(b);
    expect(p.contact('R0')).toBeUndefined();
    place(b, 'R0', 420, 450); // 見える位置
    b.tick++;
    p.update(b);
    expect(p.contact('R0')?.visible).toBe(true);
    // 壁の陰へ移動 → 最終確認位置を保持(真の位置ではない)
    place(b, 'R0', 420, 300);
    b.tick++;
    p.update(b);
    const c = p.contact('R0')!;
    expect(c.visible).toBe(false);
    expect(c.ghost.y).toBe(450);
    // forgetSec を過ぎると忘れる
    b.tick += Math.round(PERCEPTION.forgetSec * 30) + 2;
    place(b, 'B0', 40, 600); // R0 も最終確認位置も見通せない場所へ(空振り判定を避ける)
    p.update(b);
    expect(p.contact('R0')).toBeUndefined();
  });

  it('味方が見た敵は共有され、共有なしでは自分で見た敵だけを知る', () => {
    const b = makeBattle([unit('a', 'ar'), unit('b', 'ar')], [unit('e', 'none')]);
    place(b, 'B0', 250, 320); // 壁の陰で R0 が見えない
    place(b, 'B1', 450, 500); // R0 が見える
    place(b, 'R0', 420, 320);
    const shared = new TeamPerception('BLUE', true);
    const solo = new TeamPerception('BLUE', false);
    shared.update(b);
    solo.update(b);
    expect(shared.enemies('B0').map((e) => e.id)).toEqual(['R0']);
    expect(solo.enemies('B0').map((e) => e.id)).toEqual([]);
    expect(solo.enemies('B1').map((e) => e.id)).toEqual(['R0']);
    // 射撃できるのは自分に見えている敵だけ
    expect(shared.sees('B0', 'R0')).toBe(false);
    expect(shared.sees('B1', 'R0')).toBe(true);
  });

  it('煙幕の向こうの敵は見えない', () => {
    const b = makeBattle([unit('a', 'ar')], [unit('e', 'none')]);
    place(b, 'B0', 150, 420);
    place(b, 'R0', 450, 420);
    addSmoke(b, 300, 420, 'RED');
    const p = new TeamPerception('BLUE');
    p.update(b);
    expect(p.contact('R0')).toBeUndefined();
  });

  it('AIは見えていない敵を射撃目標にしない', () => {
    const b = makeBattle([unit('a', 'ar', { hp: 5 })], [unit('e', 'none', { hp: 5 })], { annihilationWin: false });
    place(b, 'B0', 250, 320);
    place(b, 'R0', 420, 320); // 壁の向こう、射程内
    const ai = new TacticalAI({ debug: false });
    const cmds = ai.decide(b, 'BLUE');
    expect(cmds.get('B0')!.targetId).toBeNull();
  });
});

describe('支援装備のチーム連携', () => {
  it('閃光突入: 2機以上が交戦距離に入ってから投擲し、着弾後に突入する', () => {
    const b = makeBattle(
      [unit('f', 'smg', { hp: 3 }, { support: 'flash' }), unit('g', 'smg', { hp: 3 }), unit('h', 'ar', { hp: 3 })],
      [unit('e', 'ar', { hp: 3 }), unit('e2', 'ar', { hp: 3 })],
      { annihilationWin: false, openingTimeSec: 0 },
    );
    place(b, 'B0', 520, 520);
    place(b, 'B1', 520, 560);
    place(b, 'B2', 500, 480);
    place(b, 'R0', 720, 520);
    place(b, 'R1', 740, 560);
    const ai = new TacticalAI({ debug: true });
    const ctrl = { BLUE: ai, RED: idle };
    let thrownAt = -1;
    for (let i = 0; i < 150 && thrownAt < 0; i++) {
      b.step(ctrl);
      if (b.supportLog.length) thrownAt = b.tick;
    }
    expect(thrownAt).toBeGreaterThan(0);
    expect(b.supportLog[0].tag).toBe('flash-breach');
    const op = ai.support.history.find((o) => o.kind === 'flash-breach')!;
    expect(op.members.length).toBeGreaterThanOrEqual(2);
    // 投擲時点で、作戦の参加機のうち2機以上が目標を射程に収めている
    const tgt = b.unitById.get(op.targetId!)!;
    const inRange = op.members.filter((id) => {
      const m = b.unitById.get(id)!;
      return Math.hypot(m.x - tgt.x, m.y - tgt.y) <= b.weaponOf(m).range * 1.1 + 25;
    });
    expect(inRange.length).toBeGreaterThanOrEqual(2);
    steps(b, 40, ctrl);
    expect(b.supportLog[0].blinded).toBeGreaterThan(0);
    expect(b.supportLog[0].followupDamage).toBeGreaterThan(0);
  });

  it('煙幕前進: 長射程の敵に対して煙を張り、展開後に味方が前進する', () => {
    const b = makeBattle(
      [unit('s', 'ar', { hp: 3 }, { support: 'smoke' }), unit('g', 'smg', { hp: 3 }), unit('c', 'none', { hp: 1 })],
      [unit('sn', 'sr', { hp: 3 })],
      { map: TEST_ARENA, annihilationWin: false, openingTimeSec: 0 },
    );
    place(b, 'B0', 300, 400);
    place(b, 'B1', 300, 440);
    place(b, 'B2', 280, 470);
    place(b, 'R0', 780, 420);
    const ai = new TacticalAI({ debug: true });
    const ctrl = { BLUE: ai, RED: idle };
    for (let i = 0; i < 240 && !ai.support.history.some((o) => o.kind === 'smoke-push' && o.distAfter !== null); i++) b.step(ctrl);
    const op = ai.support.history.find((o) => o.kind === 'smoke-push');
    expect(op).toBeTruthy();
    expect(b.supportLog.some((r) => r.tag === 'smoke-push')).toBe(true);
    expect(op!.distAtExec).not.toBeNull();
    expect(op!.distAfter).not.toBeNull();
    expect(op!.distAfter!).toBeLessThan(op!.distAtExec!);
  });

  it('単独使用AIは作戦を立てない', () => {
    const b = makeBattle(clonePresetUnits('flash_breach'), clonePresetUnits('balanced'), { map: getMap('warehouse'), seed: 3 });
    const c = createControllers('tacticalSolo', 'tactical', { debug: false });
    steps(b, 600, c);
    expect(c.BLUE.support.history.length).toBe(0);
    expect(b.supportLog.filter((r) => r.team === 'BLUE').every((r) => r.tag === 'solo')).toBe(true);
  });
});

describe('決定論', () => {
  it('支援装備を使う試合でも、同じseedなら同じ結果・陣営の処理順に依存しない', () => {
    const run = (order: ['BLUE', 'RED'] | ['RED', 'BLUE']) => {
      const b = new Battle({
        map: getMap('warehouse'),
        teams: { BLUE: { team: 'BLUE', units: clonePresetUnits('gear_spam') }, RED: { team: 'RED', units: clonePresetUnits('smoke_push') } },
        seed: 11,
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
    expect(x.supportLog.length).toBeGreaterThan(0);
    const key = (e: { tick: number; type: string; actor: string | null; target: string | null; value: number }) => `${e.tick}|${e.type}|${e.actor}|${e.target}|${e.value}`;
    expect(x.events.map(key).sort()).toEqual(y.events.map(key).sort());
    expect(x.result).toEqual(y.result);
    const recKey = (r: { tick: number; ownerId: string; item: string; x: number; y: number; blinded: number }) => `${r.tick}|${r.ownerId}|${r.item}|${r.x}|${r.y}|${r.blinded}`;
    expect(x.supportLog.map(recKey).sort()).toEqual(y.supportLog.map(recKey).sort());
  });
});
