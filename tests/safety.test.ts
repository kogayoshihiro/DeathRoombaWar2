import { describe, expect, it } from 'vitest';
import { createControllers } from '../src/ai';
import { getMap } from '../src/data/maps';
import { clonePresetUnits } from '../src/data/presets';
import { WEAPONS } from '../src/data/weapons';
import { gameMapFor } from '../src/simulation/gameMap';
import type { UnitCommand } from '../src/shared/types';
import { idle, makeBattle, place, scripted, steps, unit } from './helpers';

// 仕様 14.1: 壁抜け・負HP・無限設置・射線無視の防止、初期移動の経路不能

describe('不正状態の防止', () => {
  it('壁抜けしない(高速で壁へ押し付け続けても壁セルに入らない)', () => {
    const b = makeBattle([unit('a', 'none', { speed: 5 }), unit('b', 'none', { speed: 5 })], [unit('z')]);
    place(b, 'B0', 300, 300); // open_arena の壁 x336..368, y272..368 の手前
    place(b, 'B1', 352, 230); // 壁の上側から下へ
    const gm = gameMapFor(getMap('open_arena'));
    const ctrl = { BLUE: scripted(() => ({ B0: { moveX: 1, moveY: 0.05 }, B1: { moveX: 0.02, moveY: 1 } })), RED: idle };
    for (let i = 0; i < 150; i++) {
      b.step(ctrl);
      for (const id of ['B0', 'B1']) {
        const u = b.unitById.get(id)!;
        expect(gm.solid[gm.cellIndexAt(u.x, u.y)]).toBe(0);
        // 中心から半径分の距離に壁がない
        expect(gm.distanceToSolid(u.x, u.y)).toBeGreaterThanOrEqual(u.radius - 0.5);
      }
    }
    // (壁の縁に沿って滑ることはあるが、壁の内部を通過しない)
  });

  it('マップ外へ出ない', () => {
    const b = makeBattle([unit('a', 'none', { speed: 5 })], [unit('z')]);
    place(b, 'B0', 40, 40);
    const ctrl = { BLUE: scripted(() => ({ B0: { moveX: -1, moveY: -1 } })), RED: idle };
    steps(b, 60, ctrl);
    const u = b.unitById.get('B0')!;
    expect(u.x).toBeGreaterThanOrEqual(u.radius);
    expect(u.y).toBeGreaterThanOrEqual(u.radius);
  });

  it('HPは負にならず、過剰ダメージでも0で止まる', () => {
    const b = makeBattle([unit('s', 'sr', { attack: 5 })], [unit('t', 'none', { hp: 1 })], { annihilationWin: false });
    place(b, 'B0', 300, 200);
    place(b, 'R0', 450, 200);
    const ctrl = { BLUE: scripted(() => ({ B0: { targetId: 'R0' } })), RED: idle };
    steps(b, 120, ctrl);
    const t = b.unitById.get('R0')!;
    expect(t.alive).toBe(false);
    expect(t.hpMilli).toBe(0);
    // AI同士の通常戦闘でも負HPなし
    const g = makeBattle(clonePresetUnits('all_attack'), clonePresetUnits('heavy_few'), { annihilationWin: false });
    const c = createControllers();
    for (let i = 0; i < 900 && !g.result; i++) {
      g.step(c);
      for (const u of g.units) expect(u.hpMilli).toBeGreaterThanOrEqual(0);
      for (const d of g.deployables) expect(d.hpMilli).toBeGreaterThanOrEqual(0);
    }
  });

  it('射線が壁で遮られた目標には命中しない', () => {
    for (const w of ['sr', 'ar', 'laser', 'sg'] as const) {
      const b = makeBattle([unit('s', w, { attack: 5 })], [unit('t', 'none', { hp: 5 })], { annihilationWin: false });
      place(b, 'B0', 300, 320);
      place(b, 'R0', 404, 320); // 間に壁 x336..368
      const ctrl = { BLUE: scripted(() => ({ B0: { targetId: 'R0' } })), RED: idle };
      steps(b, 150, ctrl);
      expect(b.unitById.get('R0')!.stats.damageTaken, w).toBe(0);
    }
  });

  it('回復は壁越しに届かない', () => {
    const b = makeBattle([unit('m', 'heal'), unit('a', 'none', { hp: 5 })], [unit('z')]);
    place(b, 'B0', 300, 320);
    place(b, 'B1', 404, 320);
    const a = b.unitById.get('B1')!;
    a.hpMilli = Math.floor(a.maxHpMilli / 2);
    const before = a.hpMilli;
    steps(b, 90, { BLUE: scripted(() => ({ B0: { targetId: 'B1' } })), RED: idle });
    expect(a.hpMilli).toBe(before);
  });

  it('設置物は上限・クールダウンを超えて増えない(地雷・タレット・ドローン)', () => {
    for (const w of ['mine', 'turret', 'drone'] as const) {
      const def = WEAPONS[w];
      const b = makeBattle([unit('d', w)], [unit('z')], { annihilationWin: false });
      place(b, 'B0', 300, 200);
      // 毎tick設置を要求し続ける
      const ctrl = { BLUE: scripted(() => ({ B0: { ability: { type: 'deploy', kind: w } } })), RED: idle };
      let maxSeen = 0;
      let created = new Set<string>();
      for (let i = 0; i < 30 * 40; i++) {
        b.step(ctrl);
        const n = b.activeDeployables('B0', w);
        maxSeen = Math.max(maxSeen, n);
        expect(n).toBeLessThanOrEqual(def.maxActive);
        for (const d of b.deployables) created.add(d.id);
      }
      expect(maxSeen, w).toBe(def.maxActive);
      // 40秒間の総設置数はクールダウン・寿命から見た上限以内
      const bound = Math.ceil(40 / def.cooldown) + def.maxActive;
      expect(created.size, w).toBeLessThanOrEqual(bound);
      created = new Set();
    }
  });

  it('設置物の寿命で消え、通路を永続的に塞がない', () => {
    const b = makeBattle([unit('d', 'turret')], [unit('z')], { annihilationWin: false });
    place(b, 'B0', 300, 200);
    let once = true;
    const ctrl = {
      BLUE: scripted((): Record<string, Partial<UnitCommand>> => {
        if (!once) return {};
        once = false;
        return { B0: { ability: { type: 'deploy', kind: 'turret' } } };
      }),
      RED: idle,
    };
    steps(b, 30, ctrl);
    expect(b.activeDeployables('B0', 'turret')).toBe(1);
    steps(b, Math.ceil(WEAPONS.turret.lifetime * 30) + 5, ctrl);
    expect(b.activeDeployables('B0', 'turret')).toBe(0);
  });
});

describe('初期移動: 経路不能', () => {
  it('到達不能な初期移動先(検証を迂回して壁内を指定)でも停止せず、3秒後に通常AIへ移行する', () => {
    // 壁の内部は UI/サーバーの検証で拒否されるが、シミュレーション側も安全に扱う
    const b = makeBattle([unit('a', 'none', {}, { initialTarget: { x: 352, y: 320 } }), unit('b')], [unit('z')]);
    const c = createControllers();
    const start = { x: b.unitById.get('B0')!.x, y: b.unitById.get('B0')!.y };
    for (let i = 0; i < 95; i++) b.step(c);
    const mem = c.BLUE.memory.get('B0')!;
    expect(mem.action?.type).not.toBe('initial');
    const u = b.unitById.get('B0')!;
    expect(Math.hypot(u.x - start.x, u.y - start.y)).toBeGreaterThan(10);
    // 清掃もしている
    expect(b.score.ownedCells[0]).toBeGreaterThan(0);
  });
});
