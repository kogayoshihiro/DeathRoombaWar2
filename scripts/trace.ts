// 1試合の経過を表示する(支援装備の投擲・炸裂・妨害・撃破と、2秒ごとの各機の行動)。
//   npx tsx scripts/trace.ts <編成A(BLUE)> <編成B(RED)> <map> [seed] [aiA] [aiB]
import { createControllers } from '../src/ai';
import { getMap } from '../src/data/maps';
import { clonePresetUnits } from '../src/data/presets';
import { Battle } from '../src/simulation/battle';
const [a, b, map, seedS, aiA, aiB] = process.argv.slice(2);
const battle = new Battle({ map: getMap(map), teams: { BLUE: { team: 'BLUE', units: clonePresetUnits(a) }, RED: { team: 'RED', units: clonePresetUnits(b) } }, seed: Number(seedS ?? 1), battleTimeSec: 60, openingTimeSec: 3, annihilationWin: true, cumulativeWeightPct: 80, rules: { verboseEvents: false } });
const ctrl = createControllers((aiA ?? 'tactical') as never, (aiB ?? 'tactical') as never, { debug: true });
let ev = 0;
while (!battle.result) {
  battle.step(ctrl);
  for (; ev < battle.events.length; ev++) {
    const e = battle.events[ev];
    if (['kill', 'throw', 'detonate', 'blind'].includes(e.type)) console.log((e.tick / 30).toFixed(1), e.type, e.actor, e.target, typeof e.value === 'number' ? e.value.toFixed(1) : e.value);
  }
  if (battle.tick % Number(process.env.TRACE_EVERY ?? 60) === 0) {
    const line = battle.units.filter((u) => u.alive).map((u) => {
      const d = ctrl[u.team].debugFor(u.id);
      return `${u.id}(${u.x.toFixed(0)},${u.y.toFixed(0)} ${Math.round(u.hpMilli / 1000)}hp ${d?.action ?? ''})`;
    });
    console.log(`t=${battle.elapsedSec.toFixed(0)}`, line.join(' '));
  }
}
console.log(battle.result.winner, battle.result.reason);
for (const r of battle.supportLog) console.log(JSON.stringify(r));
