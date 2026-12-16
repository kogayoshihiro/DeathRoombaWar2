import { makeBattle, place, unit, idle, scripted } from '../../tests/helpers';
const b = makeBattle([unit('m', 'heal'), unit('a', 'ar', { hp: 5 })], [unit('z')]);
place(b, 'B0', 300, 300); place(b, 'B1', 380, 300);
const hurt = b.unitById.get('B1')!; hurt.hpMilli = 50000;
for (let i = 0; i < 10; i++) b.step({ BLUE: scripted(() => ({ B0: { targetId: 'B1' } })), RED: idle });
console.log(hurt.hpMilli, b.unitById.get('B0')!.weaponState, b.events.filter(e=>e.type==='heal').length);
