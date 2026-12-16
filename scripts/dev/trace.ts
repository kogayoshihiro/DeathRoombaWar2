// 開発用: 1試合の行動推移を表示する
import { createControllers } from '../../src/ai';
import { getMap } from '../../src/data/maps';
import { clonePresetUnits } from '../../src/data/presets';
import { Battle } from '../../src/simulation/battle';
import type { AiProfileId } from '../../src/shared/types';
const [map = 'warehouse', a = 'balanced', b = 'balanced', aiB = 'turtle', ann = 'off', seed = '1'] = process.argv.slice(2);
const bt = new Battle({ map: getMap(map), teams: { BLUE: { team: 'BLUE', units: clonePresetUnits(a) }, RED: { team: 'RED', units: clonePresetUnits(b) } }, seed: Number(seed), battleTimeSec: 60, openingTimeSec: 3, annihilationWin: ann === 'on', cumulativeWeightPct: 80, rules: { verboseEvents: false } });
const c = createControllers('tactical', aiB as AiProfileId, { debug: true });
while (!bt.result) {
  bt.step(c);
  if (bt.tick % 150 === 0) {
    console.log(`t=${bt.elapsedSec.toFixed(0)} share B=${(bt.territory.share(0)*100).toFixed(1)} R=${(bt.territory.share(1)*100).toFixed(1)} pWin=${c.BLUE.world?.pWin.toFixed(2)}`);
    for (const u of bt.units) {
      const d = c[u.team].debugFor(u.id);
      console.log(`  ${u.id} ${u.weapon.padEnd(5)} ${u.alive ? 'hp'+bt.hp(u).toFixed(0).padStart(3) : 'DEAD '} (${u.x.toFixed(0)},${u.y.toFixed(0)}) ${d?.role ?? ''} ${d?.action ?? ''} | ${d?.reason ?? ''} | top: ${d?.candidates.slice(0,3).map(x=>x.label+':'+x.utility.toFixed(0)).join(' ')}`);
    }
  }
}
console.log(bt.result);
