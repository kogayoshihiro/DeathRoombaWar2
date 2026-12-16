import { createController } from '../../src/ai';
import { makeBattle, place, unit } from '../../tests/helpers';
const target = { x: 300, y: 200 };
const b = makeBattle([unit('a', 'none', { speed: 3, hp: 5 }, { initialTarget: target })], [unit('g', 'ar', { attack: 1 })]);
place(b, 'R0', 200, 120);
const c = createController('tactical');
const ctrl = { BLUE: c, RED: createController('fightOnly') };
for (let i = 0; i < 85; i++) { b.step(ctrl); const u = b.unitById.get('B0')!, r = b.unitById.get('R0')!; if (i % 8 === 0) console.log(i, c.debugFor('B0')?.action, `(${u.x.toFixed(0)},${u.y.toFixed(0)}) R(${r.x.toFixed(0)},${r.y.toFixed(0)}) hp${b.hp(u).toFixed(0)}`, JSON.stringify(b.lastCommandFor(u)), c.memory.get('B0')!.path.map(p=>`${p.x.toFixed(0)},${p.y.toFixed(0)}`).join(' ')); }
