import { describe, expect, it } from 'vitest';
import { createControllers } from '../src/ai';
import { TeamPerception } from '../src/ai/perception';
import { MODULES, SUPPORT_ITEMS } from '../src/data/equipment';
import { DEFAULT_MATCH_CONFIG } from '../src/data/rules';
import type { Battle } from '../src/simulation/battle';
import type { UnitCommand } from '../src/shared/types';
import { unitCost, validateTeam } from '../src/shared/validation';
import { idle, makeBattle, place, scripted, steps, unit } from './helpers';

// Phase 6 第2段: デコイ・EMP・シールドジェネレーター

type Cmds = Record<string, Partial<UnitCommand>>;
const once = (f: () => Cmds) => scripted((bb: Battle): Cmds => (bb.tick === 0 ? f() : {}));
function untilDetonated(b: Battle, ctrl: Parameters<Battle['step']>[0], i = 0): void {
  for (let k = 0; k < 60 && b.supportLog[i]?.detonateTick == null; k++) b.step(ctrl);
  expect(b.supportLog[i].detonateTick).not.toBeNull();
}

describe('デコイ', () => {
  it('敵の知覚には投擲者と同じ外見の機体として映り、全知の比較AIは騙されない', () => {
    const b = makeBattle([unit('d', 'sr', {}, { support: 'decoy' })], [unit('a', 'ar')], { annihilationWin: false });
    place(b, 'B0', 60, 420);
    place(b, 'R0', 700, 420);
    const ctrl = { BLUE: once(() => ({ B0: { ability: { type: 'throw', item: 'decoy', x: 300, y: 420 } } })), RED: idle };
    untilDetonated(b, ctrl);
    steps(b, 2, ctrl);
    expect(b.decoys.length).toBe(1);
    const p = new TeamPerception('RED');
    p.update(b);
    const seen = p.enemies();
    const fake = seen.find((e) => e.id === b.decoys[0].id);
    expect(fake).toBeDefined();
    expect(fake!.weapon).toBe('sr');
    expect(fake!.team).toBe('BLUE');
    const omni = new TeamPerception('RED', true, true);
    omni.update(b);
    expect(omni.enemies().some((e) => e.id === b.decoys[0].id)).toBe(false);
  });

  it('近距離で確認されると正体が分かり、知覚から消える', () => {
    const b = makeBattle([unit('d', 'none', {}, { support: 'decoy' })], [unit('a', 'ar')], { annihilationWin: false });
    place(b, 'B0', 60, 420);
    place(b, 'R0', 700, 420);
    const ctrl = { BLUE: once(() => ({ B0: { ability: { type: 'throw', item: 'decoy', x: 300, y: 420 } } })), RED: idle };
    untilDetonated(b, ctrl);
    steps(b, 90, ctrl);
    const p = new TeamPerception('RED');
    p.update(b);
    const id = b.decoys[0].id;
    expect(p.ghost(id)).not.toBeNull();
    const d = b.decoys[0];
    place(b, 'R0', d.x + (SUPPORT_ITEMS.decoy.revealRange ?? 70) - 20, d.y);
    steps(b, 1, ctrl);
    expect(b.decoys[0].revealed).toBe(true);
    p.update(b);
    expect(p.ghost(id)).toBeNull();
  });

  it('撃たれると正体が分かり、ダメージは戦績・主力機体に入らない', () => {
    const b = makeBattle([unit('d', 'none', {}, { support: 'decoy' })], [unit('a', 'ar', { attack: 5 })], { annihilationWin: false });
    place(b, 'B0', 60, 420);
    place(b, 'R0', 520, 420);
    const ctrl = {
      BLUE: once(() => ({ B0: { ability: { type: 'throw', item: 'decoy', x: 300, y: 420 } } })),
      RED: scripted((bb: Battle): Cmds => (bb.decoys[0] ? { R0: { targetId: bb.decoys[0].id } } : {})),
    };
    untilDetonated(b, ctrl);
    steps(b, 40, ctrl);
    const rec = b.supportLog[0];
    expect(rec.decoyDamage).toBeGreaterThan(0);
    expect(b.decoys.length === 0 || b.decoys[0].revealed).toBe(true);
    expect(b.unitById.get('B0')!.hpMilli).toBe(b.unitById.get('B0')!.maxHpMilli);
    expect(b.unitById.get('R0')!.stats.damageDealt).toBe(0);
  });

  it('戦術AIは見えている囮を攻撃目標に選ぶことがある(誤認)', () => {
    const b = makeBattle([unit('d', 'ar', {}, { support: 'decoy' })], [unit('a', 'ar'), unit('c', 'none')], { annihilationWin: false });
    place(b, 'B0', 40, 160);
    place(b, 'R0', 700, 160);
    place(b, 'R1', 900, 600);
    const ai = createControllers('tactical', 'tactical');
    const ctrl = { BLUE: once(() => ({ B0: { ability: { type: 'throw', item: 'decoy', x: 300, y: 160 } } })), RED: ai.RED };
    untilDetonated(b, ctrl);
    steps(b, 150, ctrl);
    expect(b.supportLog[0].decoyTargetSec).toBeGreaterThan(0);
  });
});

describe('EMP', () => {
  it('範囲内の敵を鈍らせ、電子装備(レーザー・設置物)を止める。味方と壁の向こうには効かない', () => {
    const b = makeBattle(
      [unit('e', 'none', {}, { support: 'emp' }), unit('v', 'none', { hp: 5 })],
      [unit('l', 'laser', { hp: 5 }), unit('w', 'laser', { hp: 5 })],
      { annihilationWin: false },
    );
    place(b, 'B0', 150, 420);
    place(b, 'B1', 260, 470);
    place(b, 'R0', 330, 470);
    place(b, 'R1', 400, 320); // 壁(336..368, 272..368)の向こう
    const ctrl = {
      BLUE: once(() => ({ B0: { ability: { type: 'throw', item: 'emp', x: 330, y: 440 } } })),
      RED: scripted((): Cmds => ({ R0: { targetId: 'B1' } })),
    };
    untilDetonated(b, ctrl);
    const r0 = b.unitById.get('R0')!;
    expect(r0.empTicks).toBeGreaterThan(0);
    expect(b.unitById.get('R1')!.empTicks).toBe(0);
    expect(b.unitById.get('B1')!.empTicks).toBe(0);
    expect(b.supportLog[0].empUnits).toBe(1);
    // EMP中はレーザーを撃てない
    const hp = b.unitById.get('B1')!.hpMilli;
    steps(b, r0.empTicks - 2, ctrl);
    expect(b.unitById.get('B1')!.hpMilli).toBe(hp);
    steps(b, 20, ctrl);
    expect(b.unitById.get('B1')!.hpMilli).toBeLessThan(hp);
  });

  it('EMP中は移動速度が設定値の倍率になる', () => {
    const run = (emp: boolean) => {
      const b = makeBattle([unit('e', 'none')], [unit('m', 'none', { speed: 3 })], { annihilationWin: false });
      place(b, 'R0', 500, 420);
      if (emp) b.unitById.get('R0')!.empTicks = 200;
      steps(b, 60, { BLUE: idle, RED: scripted((): Cmds => ({ R0: { moveX: -1, moveY: 0 } })) });
      return 500 - b.unitById.get('R0')!.x;
    };
    const ratio = run(true) / run(false);
    expect(ratio).toBeGreaterThan((SUPPORT_ITEMS.emp.slowMul ?? 0.55) - 0.06);
    expect(ratio).toBeLessThan((SUPPORT_ITEMS.emp.slowMul ?? 0.55) + 0.06);
  });

  it('敵の設置物とシールドを停止する', () => {
    const b = makeBattle([unit('e', 'none', {}, { support: 'emp' })], [unit('t', 'turret'), unit('s', 'none', {}, { module: 'shield' })], { annihilationWin: false });
    place(b, 'B0', 150, 420);
    place(b, 'R0', 330, 440);
    place(b, 'R1', 340, 500);
    steps(b, 40, { BLUE: idle, RED: scripted((bb): Cmds => (bb.tick === 0 ? { R0: { ability: { type: 'deploy', kind: 'turret' } }, R1: { ability: { type: 'shield' } } } : {})) });
    expect(b.deployables.length).toBe(1);
    expect(b.shields.length).toBe(1);
    const startLog = b.supportLog.length;
    for (let k = 0; k < 60 && b.supportLog[startLog]?.detonateTick == null; k++)
      b.step({ BLUE: scripted((): Cmds => ({ B0: { ability: { type: 'throw', item: 'emp', x: 330, y: 460 } } })), RED: idle });
    expect(b.deployables[0].empTicks).toBeGreaterThan(0);
    expect(b.shields[0].empTicks).toBeGreaterThan(0);
  });
});

describe('シールドジェネレーター', () => {
  it('外から入る敵の弾・ビームを止め、内側からの射撃は通す。近接は防がない', () => {
    const b = makeBattle(
      [unit('s', 'ar', { hp: 5 }, { module: 'shield' })],
      [unit('g', 'ar', { hp: 5 }), unit('l', 'laser', { hp: 5 }), unit('k', 'blade', { hp: 5 })],
      { annihilationWin: false },
    );
    place(b, 'B0', 300, 440);
    place(b, 'R0', 480, 440);
    place(b, 'R1', 300, 600);
    place(b, 'R2', 700, 100);
    steps(b, 1, { BLUE: scripted((): Cmds => ({ B0: { ability: { type: 'shield' } } })), RED: idle });
    expect(b.shields.length).toBe(1);
    const ctrl = { BLUE: scripted((): Cmds => ({ B0: { targetId: 'R0' } })), RED: scripted((): Cmds => ({ R0: { targetId: 'B0' }, R1: { targetId: 'B0' } })) };
    steps(b, 45, ctrl);
    const b0 = b.unitById.get('B0')!;
    expect(b0.hpMilli).toBe(b0.maxHpMilli);
    expect(b.supportLog[0].absorbed).toBeGreaterThan(0);
    // 内側からの射撃は通る
    expect(b.unitById.get('R0')!.hpMilli).toBeLessThan(b.unitById.get('R0')!.maxHpMilli);
    // 近接は防がない
    place(b, 'R2', 300, 462);
    steps(b, 20, { BLUE: idle, RED: scripted((): Cmds => ({ R2: { targetId: 'B0' } })) });
    expect(b0.hpMilli).toBeLessThan(b0.maxHpMilli);
  });

  it('耐久を超えると壊れ、使用回数・クールダウンを守る', () => {
    const b = makeBattle([unit('s', 'none', {}, { module: 'shield' })], [unit('g', 'lmg', { attack: 5 })], { annihilationWin: false });
    place(b, 'B0', 300, 440);
    place(b, 'R0', 520, 440);
    const def = MODULES.shield;
    steps(b, 2, { BLUE: scripted((): Cmds => ({ B0: { ability: { type: 'shield' } } })), RED: idle });
    expect(b.shields.length).toBe(1);
    expect(b.unitById.get('B0')!.moduleState.uses).toBe(def.uses - 1);
    steps(b, Math.round(def.duration * 30) - 10, { BLUE: idle, RED: scripted((): Cmds => ({ R0: { targetId: 'B0' } })) });
    expect(b.shields.length).toBe(0);
    expect(b.events.some((e) => e.type === 'shield_down')).toBe(true);
    expect(b.supportLog[0].absorbed).toBeLessThanOrEqual(def.hp + 60);
  });

  it('戦術AIは長射程に撃たれるとシールドを張る', () => {
    const b = makeBattle([unit('s', 'ar', { hp: 3 }, { module: 'shield' })], [unit('r', 'sr', { attack: 3 })], { annihilationWin: false });
    place(b, 'B0', 200, 420);
    place(b, 'R0', 600, 420);
    const ai = createControllers('tactical', 'tactical');
    steps(b, 150, ai);
    expect(b.supportLog.some((r) => r.item === 'shield' && r.team === 'BLUE')).toBe(true);
  });
});

describe('第2段の装備と編成', () => {
  it('費用は予算に含まれ、不正な装備は拒否される', () => {
    const base = unitCost(unit('a', 'ar'));
    expect(unitCost(unit('a', 'ar', {}, { support: 'decoy' }))).toBe(base + SUPPORT_ITEMS.decoy.cost);
    expect(unitCost(unit('a', 'ar', {}, { support: 'emp', module: 'shield' }))).toBe(base + SUPPORT_ITEMS.emp.cost + MODULES.shield.cost);
    const bad = validateTeam([unit('a', 'ar', {}, { module: 'jetpack' as never })], DEFAULT_MATCH_CONFIG, null, 'BLUE');
    expect(bad.ok).toBe(false);
  });

  it('デコイ・EMP・シールドを使う試合も同一seedで再現でき、陣営順に依存しない', () => {
    const mk = (order?: ['BLUE', 'RED'] | ['RED', 'BLUE']) => {
      const blue = [unit('a', 'ar', { hp: 3 }, { support: 'decoy', module: 'shield' }), unit('b', 'smg', {}, { support: 'emp' }), unit('c', 'none', {}, { support: 'smoke' })];
      const red = [unit('x', 'sr', { attack: 3 }, { module: 'shield' }), unit('y', 'laser', {}, { support: 'emp' }), unit('z', 'turret', {}, { support: 'decoy' })];
      const b = makeBattle(blue, red, { seed: 7, teamOrder: order });
      b.runToEnd(createControllers('tactical', 'tactical'));
      return b;
    };
    const a = mk();
    const c = mk(['RED', 'BLUE']);
    const d = mk();
    expect(JSON.stringify(a.result)).toBe(JSON.stringify(d.result));
    expect(a.events.length).toBe(d.events.length);
    expect(JSON.stringify(a.result)).toBe(JSON.stringify(c.result));
  });
});
