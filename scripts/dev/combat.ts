import { createControllers } from '../../src/ai';
import { getMap, MAP_IDS } from '../../src/data/maps';
import { clonePresetUnits } from '../../src/data/presets';
import { Battle } from '../../src/simulation/battle';
const opp = (process.argv[2] ?? 'fightOnly') as never;
const comp = process.argv[3] ?? 'balanced';
for (const map of MAP_IDS) for (const seed of [1, 2]) {
  const bt = new Battle({ map: getMap(map), teams: { BLUE: { team: 'BLUE', units: clonePresetUnits(comp) }, RED: { team: 'RED', units: clonePresetUnits(comp) } }, seed, battleTimeSec: 60, openingTimeSec: 3, annihilationWin: false, cumulativeWeightPct: 80, rules: { verboseEvents: false } });
  const r = bt.runToEnd(createControllers('tactical', opp, { debug: false }));
  const s = (t: string) => { const us = bt.units.filter(u => u.team === t); return `dmg=${us.reduce((a, u) => a + u.stats.damageDealt, 0).toFixed(0)} kills=${us.reduce((a, u) => a + u.stats.kills, 0)} alive=${us.filter(u => u.alive).length} share=${(r.scores[t as 'BLUE'].averageShare * 100).toFixed(1)}`; };
  console.log(map, seed, r.winner, '| tac', s('BLUE'), '| opp', s('RED'));
}
