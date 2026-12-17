import { describe, expect, it } from 'vitest';
import { createControllers } from '../src/ai';
import { WEAPONS } from '../src/data/weapons';
import type { Battle } from '../src/simulation/battle';
import type { UnitCommand } from '../src/shared/types';
import { idle, makeBattle, place, scripted, unit } from './helpers';

// SR の照準(覗き込み): 止まって照準してから撃つ。動くと照準が解け、照準前の射撃は大きく散る

type Cmds = Record<string, Partial<UnitCommand>>;
const SR = WEAPONS.sr;
const AIM_TICKS = Math.ceil(SR.aimTime * 30);

function setup(red = [unit('t', 'none', { hp: 5 })]) {
  const b = makeBattle([unit('s', 'sr')], red, { annihilationWin: false, openingTimeSec: 0, rules: { verboseEvents: true } });
  place(b, 'B0', 100, 150);
  place(b, 'R0', 400, 150);
  if (red.length > 1) place(b, 'R1', 400, 200);
  return b;
}
const fires = (b: Battle) => b.events.filter((e) => e.type === 'fire' && e.actor === 'B0');

describe('SRの照準', () => {
  it('止まっていると aimTime で照準が完了し、照準完了まで撃たない(holdFire)', () => {
    const b = setup();
    const ctrl = { BLUE: scripted((): Cmds => ({ B0: { targetId: 'R0', holdFire: true } })), RED: idle };
    let firstAim = -1;
    for (let i = 0; i < 60; i++) {
      b.step(ctrl);
      if (firstAim < 0 && b.unitById.get('B0')!.weaponState.aim >= 1) firstAim = b.tick;
    }
    expect(firstAim).toBeGreaterThanOrEqual(AIM_TICKS - 1);
    expect(firstAim).toBeLessThanOrEqual(AIM_TICKS + 1);
    const f = fires(b);
    expect(f.length).toBeGreaterThan(0);
    expect(f[0].tick).toBeGreaterThanOrEqual(AIM_TICKS - 1);
    expect(f.every((e) => e.value === 1)).toBe(true);
  });

  it('動いていると照準できず、撃つと腰だめ(hipSpread)になる', () => {
    const b = setup();
    const ctrl = { BLUE: scripted((bb): Cmds => ({ B0: { targetId: 'R0', moveY: Math.floor(bb.tick / 20) % 2 ? 1 : -1 } })), RED: idle };
    let maxAim = 0;
    for (let i = 0; i < 150; i++) {
      b.step(ctrl);
      if (i > 10) maxAim = Math.max(maxAim, b.unitById.get('B0')!.weaponState.aim);
    }
    // 切り返しで一瞬だけ速度が落ちるtickを除き照準は進まない
    expect(maxAim).toBeLessThan(0.25);
    const f = fires(b);
    expect(f.length).toBeGreaterThan(0);
    expect(f.every((e) => e.value === 0)).toBe(true);
  });

  it('止まって照準してから撃つ方が動きながら撃つより当たる', () => {
    const hits = (move: boolean) => {
      const b = setup();
      const ctrl = { BLUE: scripted((bb): Cmds => ({ B0: move ? { targetId: 'R0', moveY: Math.floor(bb.tick / 20) % 2 ? 1 : -1 } : { targetId: 'R0', holdFire: true } })), RED: idle };
      for (let i = 0; i < 300; i++) b.step(ctrl);
      return b.events.filter((e) => e.type === 'hit' && e.actor === 'B0').length / Math.max(1, fires(b).length);
    };
    expect(hits(false)).toBeGreaterThan(0.9);
    expect(hits(true)).toBeLessThan(0.5);
  });

  it('装填で照準が解け、目標を替えると照準の一部だけ残る', () => {
    const b = setup([unit('t', 'none', { hp: 5 }), unit('t2', 'none', { hp: 5 })]);
    let cmd: Cmds = { B0: { targetId: 'R0', holdFire: true } };
    const ctrl = { BLUE: scripted((): Cmds => cmd), RED: idle };
    for (let i = 0; i < AIM_TICKS + 2; i++) b.step(ctrl);
    const ws = b.unitById.get('B0')!.weaponState;
    expect(ws.aim).toBe(1);
    cmd = { B0: { targetId: 'R1', holdFire: true } };
    b.step(ctrl);
    expect(ws.aim).toBeLessThanOrEqual(SR.aimRetargetKeep + 1 / SR.aimTime / 30 + 1e-9);
    expect(ws.aimTargetId).toBe('R1');
    for (let i = 0; i < AIM_TICKS; i++) b.step(ctrl);
    ws.ammo = 2;
    cmd = { B0: { targetId: 'R1', holdFire: true, ability: { type: 'reload' } } };
    b.step(ctrl);
    expect(ws.reloadTimer).toBeGreaterThan(0);
    expect(ws.aim).toBe(0);
  });

  it('戦術AIのSRは射程外の敵に対して止まって照準してから撃つ', () => {
    const b = makeBattle([unit('s', 'sr', { speed: 3 })], [unit('a', 'ar')], { annihilationWin: false, openingTimeSec: 0, rules: { verboseEvents: true } });
    place(b, 'B0', 100, 150);
    place(b, 'R0', 430, 150);
    const ai = createControllers('tactical', 'tactical', {});
    const ctrl = { BLUE: ai.BLUE, RED: idle };
    const speeds: number[] = [];
    let ev = 0;
    for (let i = 0; i < 120; i++) {
      b.step(ctrl);
      for (; ev < b.events.length; ev++) {
        const e = b.events[ev];
        if (e.type === 'fire' && e.actor === 'B0') {
          const s = b.unitById.get('B0')!;
          speeds.push(Math.hypot(s.vx, s.vy));
          expect(e.value).toBe(1);
        }
      }
    }
    expect(speeds.length).toBeGreaterThan(0);
    for (const v of speeds) expect(v).toBeLessThanOrEqual(SR.aimMaxSpeed);
  });
});
