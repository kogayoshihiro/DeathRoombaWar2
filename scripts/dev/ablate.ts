import { TacticalAI, type ActionType } from '../../src/ai/tacticalAI';
import { createController } from '../../src/ai';
import { getMap, MAP_IDS } from '../../src/data/maps';
import { clonePresetUnits } from '../../src/data/presets';
import { Battle } from '../../src/simulation/battle';
const variant = process.argv[2] ?? 'noRetreat';
const opp = (process.argv[3] ?? 'fightOnly') as never;
const ann = process.argv[4] !== 'off';
const all: ActionType[] = ['initial', 'clean', 'attack', 'retreat', 'escort', 'defend', 'heal', 'deploy'];
const rs = Number(process.env.RISK ?? 1);
const mk = () => variant === 'risk' ? new TacticalAI({ actions: new Set(all), debug: false, riskScale: rs }) : variant === 'base' ? createController('tactical', { debug: false }) : new TacticalAI({ actions: new Set(all.filter((a) => !(variant === 'noRetreat' && a === 'retreat') && !(variant === 'noEscort' && a === 'escort'))), debug: false });
let wins = 0, n = 0;
for (const map of MAP_IDS) for (const seed of [1, 2]) for (const side of [0, 1]) {
  const A = clonePresetUnits('balanced'), B = clonePresetUnits('balanced');
  const bt = new Battle({ map: getMap(map), teams: { BLUE: { team: 'BLUE', units: A }, RED: { team: 'RED', units: B } }, seed, battleTimeSec: 60, openingTimeSec: 3, annihilationWin: ann, cumulativeWeightPct: 80, rules: { verboseEvents: false } });
  const c = side === 0 ? { BLUE: mk(), RED: createController(opp) } : { BLUE: createController(opp), RED: mk() };
  const r = bt.runToEnd(c);
  n++; if (r.winner === (side === 0 ? 'BLUE' : 'RED')) wins++;
}
console.log(variant, 'vs', opp, ann ? 'ON' : 'OFF', `${wins}/${n}`);
