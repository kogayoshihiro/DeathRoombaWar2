import { createControllers } from '../../src/ai';
import { getMap } from '../../src/data/maps';
import { clonePresetUnits } from '../../src/data/presets';
import { Battle } from '../../src/simulation/battle';
const [map='warehouse', opp='fightOnly'] = process.argv.slice(2);
const bt = new Battle({ map: getMap(map), teams: { BLUE: { team: 'BLUE', units: clonePresetUnits('balanced') }, RED: { team: 'RED', units: clonePresetUnits('balanced') } }, seed: 1, battleTimeSec: 60, openingTimeSec: 3, annihilationWin: false, cumulativeWeightPct: 80, rules: { verboseEvents: false } });
const c = createControllers('tactical', opp as never, { debug: true });
while (!bt.result && bt.tick < 30 * 26) {
  bt.step(c);
  if (bt.tick % 30 === 0 && bt.tick >= 150) {
    const line = bt.units.filter(u => u.weapon !== 'none').map(u => { const d = c[u.team].debugFor(u.id); const cmd = bt.lastCommandFor(u); return `${u.id}:${u.alive ? bt.hp(u).toFixed(0) : 'X'} ${(d?.action ?? '').slice(0,8)} t=${cmd?.targetId ?? '-'} a${u.weaponState.ammo}${u.weaponState.reloadTimer>0?'R':''} (${u.x.toFixed(0)},${u.y.toFixed(0)})`; });
    console.log(`t${bt.elapsedSec.toFixed(0)} ` + line.join(' | '));
  }
}
