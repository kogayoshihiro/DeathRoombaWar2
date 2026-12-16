// ヘッドレス対戦CLI。描画なしで高速に対戦し、CSV/JSONへ結果を出力する。
//   npm run headless -- --map open_arena --a balanced --b all_cleaners --games 100 --swap --out bench-results/x.csv
// オプション:
//   --map <id|all>        マップ(既定 all)
//   --a/--b <preset>      編成(プリセットID)
//   --ai-a/--ai-b <id>    AI(tactical|cleanOnly|fightOnly|turtle|nearest)
//   --games <n>           seed数(既定 20)
//   --seed <n>            開始seed(既定 1)
//   --swap                陣営入替込み(各seedで両側)
//   --annihilation on|off 全滅勝利(既定 on)
//   --cum <0-100>         累積占有面積の重み(既定 80)
//   --time <sec>          戦闘時間(既定 60)
//   --out <file.csv|json> 出力先
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { MAP_IDS } from '../src/data/maps';
import { PRESETS } from '../src/data/presets';
import { presetExists, runMatchup, summarize, toCsv, type GameRow } from '../src/simulation/benchmark';
import type { AiProfileId } from '../src/shared/types';

function arg(name: string, def?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return def;
  const v = process.argv[i + 1];
  return v === undefined || v.startsWith('--') ? 'true' : v;
}

const mapArg = arg('map', 'all')!;
const maps = mapArg === 'all' ? MAP_IDS : mapArg.split(',');
const compA = arg('a', 'balanced')!;
const compB = arg('b', 'balanced')!;
for (const c of [compA, compB])
  if (!presetExists(c)) {
    console.error(`unknown preset ${c}. available: ${PRESETS.map((p) => p.id).join(', ')}`);
    process.exit(1);
  }
const games = Number(arg('games', '20'));
const seed0 = Number(arg('seed', '1'));
const swap = arg('swap') === 'true';
const annihilation = arg('annihilation', 'on') !== 'off';
const cum = Number(arg('cum', '80'));
const time = Number(arg('time', '60'));
const out = arg('out');
const aiA = (arg('ai-a', 'tactical') as AiProfileId) ?? 'tactical';
const aiB = (arg('ai-b', 'tactical') as AiProfileId) ?? 'tactical';

const rows: GameRow[] = [];
const t0 = Date.now();
for (const map of maps) {
  const seeds = Array.from({ length: games }, (_, i) => seed0 + i);
  const r = runMatchup({ map, compA, compB, aiA, aiB, seeds, annihilation, cumulativeWeightPct: cum, swap, battleTimeSec: time });
  rows.push(...r);
  const s = summarize(r);
  console.log(
    `${map.padEnd(12)} ${compA}(${aiA}) vs ${compB}(${aiB}) n=${s.games} ` +
      `A勝率=${(s.winRateA * 100).toFixed(1)}% 引分=${(s.drawRate * 100).toFixed(1)}% 全滅決着=${(s.annihilationRate * 100).toFixed(0)}% ` +
      `時間=${s.avgDurationSec.toFixed(1)}s 平均占有A/B=${(s.avgShareA * 100).toFixed(1)}/${(s.avgShareB * 100).toFixed(1)}% 点差=${s.avgScoreDiff.toFixed(0)}`,
  );
}
const all = summarize(rows);
console.log(`\n全体 n=${all.games} (seed ${seed0}..${seed0 + games - 1}${swap ? ', 陣営入替込み' : ''}, 全滅${annihilation ? 'ON' : 'OFF'}, 累積${cum}%)`);
console.log(JSON.stringify(all, null, 2));
console.log(`elapsed ${((Date.now() - t0) / 1000).toFixed(1)}s`);
if (out) {
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, out.endsWith('.json') ? JSON.stringify({ summary: all, rows }, null, 2) : toCsv(rows));
  console.log(`wrote ${out}`);
}
