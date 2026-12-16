import { createController } from '../../src/ai';
import { makeBattle, place, unit, idle } from '../../tests/helpers';
const which = process.argv[2];
if (which === 'heal') {
  const b = makeBattle([unit('m', 'heal'), unit('a', 'ar', { hp: 5 }), unit('b2', 'ar', { hp: 5 })], [unit('z')]);
  place(b, 'B0', 300, 300); place(b, 'B1', 380, 300); place(b, 'B2', 300, 380); place(b, 'R0', 880, 600);
  const hurt = b.unitById.get('B1')!; hurt.hpMilli = Math.round(hurt.maxHpMilli * 0.3);
  const c = createController('tactical'); const ctrl = { BLUE: c, RED: idle };
  for (let i = 0; i < 60; i++) { b.step(ctrl); if (i % 10 === 0) { const d = c.debugFor('B0'); const m = b.unitById.get('B0')!; console.log(i, d?.action, d?.candidates.map(x => x.label + ':' + x.utility.toFixed(0)).join(' '), 'cmd', JSON.stringify(b.lastCommandFor(m)), 'ammo', m.weaponState.ammo, 'dist', Math.hypot(m.x - hurt.x, m.y - hurt.y).toFixed(0)); } }
}
if (which === 'sr') {
  const b = makeBattle([unit('s', 'sr', { speed: 3, hp: 3 })], [unit('k', 'blade', { speed: 1, hp: 5 })], { annihilationWin: false });
  place(b, 'B0', 360, 320); place(b, 'R0', 560, 320);
  const c = createController('tactical'); const ctrl = { BLUE: c, RED: createController('fightOnly') };
  for (let i = 0; i < 300; i++) { b.step(ctrl); if (i % 15 === 0) { const d = c.debugFor('B0'); const s = b.unitById.get('B0')!, k = b.unitById.get('R0')!; console.log(i, d?.action, (d?.candidates ?? []).slice(0,4).map(x => x.label + ':' + x.utility.toFixed(0)).join(' '), `s(${s.x.toFixed(0)},${s.y.toFixed(0)}) k(${k.x.toFixed(0)},${k.y.toFixed(0)}) d=${Math.hypot(s.x-k.x,s.y-k.y).toFixed(0)} mv=${b.lastCommandFor(s)?.moveX.toFixed(2)},${b.lastCommandFor(s)?.moveY.toFixed(2)}`); } }
}
