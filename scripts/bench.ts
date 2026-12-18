// ヘッドレス比較実験スイート(仕様 14.2)。worker_threads で並列実行し CSV/JSON/Markdown を出力する。
//   npm run bench -- --suite comps --games 100
//   npm run bench -- --suite rules --games 50
//   npm run bench -- --suite ai --games 50
//   npm run bench -- --suite rr --games 10 [--comps a,b,c]   総当たり(全組合せ・全滅ON/OFF)
//   npm run bench -- --suite cross --games 4 --comps a,b --vs c,d --aiA tactical,tacticalNoGear   交差比較
// オプション: --suite comps|rules|ai|rr|cross|all  --games <seed数>  --maps <id,...>  --workers <n>  --out <dir>
import { mkdirSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { MAP_IDS } from '../src/data/maps';
import { summarize, toCsv, type GameRow, type MatchupSpec, type Summary } from '../src/simulation/benchmark';
import type { AiProfileId } from '../src/shared/types';

function arg(name: string, def: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}
const suite = arg('suite', 'comps');
const games = Number(arg('games', '10'));
const maps = arg('maps', MAP_IDS.join(',')).split(',');
const workers = Number(arg('workers', String(Math.max(1, cpus().length))));
const outDir = arg('out', 'bench-results');
const seeds = Array.from({ length: games }, (_, i) => i + 1);

// 比較する編成(仕様 14.2)
const COMPS = ['balanced', 'all_cleaners', 'fast_few', 'swarm', 'heavy_few', 'all_attack', 'sr_camp', 'fortress', 'sustain', 'clean_escort'];
const specs: MatchupSpec[] = [];
const add = (s: Omit<MatchupSpec, 'seeds' | 'swap'>) => specs.push({ ...s, seeds, swap: true });

if (suite === 'comps' || suite === 'all') {
  // 各編成 vs 均衡型(基準)、全マップ、標準ルール
  for (const c of COMPS) if (c !== 'balanced') for (const map of maps) add({ map, compA: c, compB: 'balanced', annihilation: true, cumulativeWeightPct: 80 });
  // 全滅OFF でも比較
  for (const c of COMPS) if (c !== 'balanced') for (const map of maps) add({ map, compA: c, compB: 'balanced', annihilation: false, cumulativeWeightPct: 80 });
}
if (suite === 'rules' || suite === 'all') {
  // ルール比較: 全滅ON/OFF × 累積比率 0/50/80/100%(代表的な対戦)
  const pairs: [string, string][] = [['all_attack', 'all_cleaners'], ['clean_escort', 'all_attack'], ['fast_few', 'heavy_few']];
  for (const [a, b] of pairs)
    for (const ann of [true, false])
      for (const cum of [0, 50, 80, 100]) for (const map of maps) add({ map, compA: a, compB: b, annihilation: ann, cumulativeWeightPct: cum });
}
if (suite === 'rr') {
  // 総当たり: 各編成ペア(A<B) × 全マップ × 全滅ON/OFF、累積80%
  const list = arg('comps', [...COMPS, 'drone_laser'].join(',')).split(',');
  for (let i = 0; i < list.length; i++)
    for (let j = i + 1; j < list.length; j++)
      for (const ann of [true, false]) for (const map of maps) add({ map, compA: list[i], compB: list[j], annihilation: ann, cumulativeWeightPct: 80 });
}
if (suite === 'cross') {
  // 交差比較: --comps の各編成(A, AI は --aiA の各プロファイル) × --vs の各編成(B, 戦術AI)。全マップ × 全滅ON/OFF
  const listA = arg('comps', 'smoke_push,flash_breach,molotov_siege,support_unit,gear_spam').split(',');
  const listB = arg('vs', [...COMPS, 'drone_laser'].join(',')).split(',');
  const ais = arg('aiA', 'tactical').split(',') as AiProfileId[];
  for (const ai of ais)
    for (const a of listA)
      for (const b of listB) for (const ann of [true, false]) for (const map of maps) add({ map, compA: a, compB: b, aiA: ai, aiB: 'tactical', annihilation: ann, cumulativeWeightPct: 80 });
}
if (suite === 'duel') {
  // AI同士の比較: 各編成の同編成対決と、編成どうしの交差を --aiA と --aiB で戦わせる。全マップ × 全滅ON/OFF
  const list = arg('comps', 'balanced,clean_escort,fast_few,sr_camp,heavy_few').split(',');
  const aiA = arg('aiA', 'tactical') as AiProfileId;
  const aiB = arg('aiB', 'tacticalLegacy') as AiProfileId;
  const cross = arg('cross', '1') === '1';
  for (const a of list)
    for (const b of list) {
      if (a !== b && !cross) continue;
      for (const ann of [true, false]) for (const map of maps) add({ map, compA: a, compB: b, aiA, aiB, annihilation: ann, cumulativeWeightPct: 80 });
    }
}
if (suite === 'ai' || suite === 'all') {
  for (const ai of ['cleanOnly', 'fightOnly', 'turtle', 'nearest'] as AiProfileId[])
    for (const ann of [true, false]) for (const map of maps) add({ map, compA: 'balanced', compB: 'balanced', aiA: 'tactical', aiB: ai, annihilation: ann, cumulativeWeightPct: 80 });
}
if (specs.length === 0) {
  console.error('unknown suite');
  process.exit(1);
}

interface Job {
  id: number;
  spec: MatchupSpec;
  seed: number;
  aIsBlue: boolean;
  key: number;
}
const jobs: Job[] = [];
specs.forEach((spec, key) => {
  for (const seed of spec.seeds) for (const aIsBlue of [true, false]) jobs.push({ id: jobs.length, spec, seed, aIsBlue, key });
});
console.log(`suite=${suite} matchups=${specs.length} games=${jobs.length} workers=${workers}`);
const rowsByKey = new Map<number, GameRow[]>();
const t0 = Date.now();
let done = 0;
let next = 0;

await new Promise<void>((resolve) => {
  let active = 0;
  for (let w = 0; w < Math.min(workers, jobs.length); w++) {
    const worker = new Worker(new URL('./bench-worker.ts', import.meta.url), { execArgv: ['--import', 'tsx'] });
    active++;
    const feed = () => {
      if (next >= jobs.length) {
        worker.terminate();
        if (--active === 0) resolve();
        return;
      }
      const j = jobs[next++];
      worker.postMessage({ id: j.id, spec: j.spec, seed: j.seed, aIsBlue: j.aIsBlue });
    };
    worker.on('message', (m: { id: number; row: GameRow }) => {
      const j = jobs[m.id];
      if (!rowsByKey.has(j.key)) rowsByKey.set(j.key, []);
      rowsByKey.get(j.key)!.push(m.row);
      done++;
      if (done % 50 === 0 || done === jobs.length) {
        const el = (Date.now() - t0) / 1000;
        process.stdout.write(`\r${done}/${jobs.length} games  ${el.toFixed(0)}s  eta ${((el / done) * (jobs.length - done)).toFixed(0)}s   `);
      }
      feed();
    });
    worker.on('error', (e) => {
      console.error(e);
      process.exit(1);
    });
    feed();
  }
});
console.log();

const summaries: Summary[] = [];
const allRows: GameRow[] = [];
specs.forEach((_, k) => {
  const rows = rowsByKey.get(k)!.sort((a, b) => a.seed - b.seed || Number(b.aIsBlue) - Number(a.aIsBlue));
  allRows.push(...rows);
  summaries.push(summarize(rows));
});
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
mkdirSync(outDir, { recursive: true });
const base = join(outDir, `${suite}-${stamp}`);
writeFileSync(`${base}-games.csv`, toCsv(allRows));
writeFileSync(`${base}-summary.csv`, toCsv(summaries));
writeFileSync(`${base}.json`, JSON.stringify({ suite, games, maps, conditions: 'seed 1..N, 陣営入替込み', summaries }, null, 2));
const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
const md = [
  `# Benchmark: ${suite}`,
  '',
  `- 実行日時: ${new Date().toISOString()}`,
  `- 条件: seed 1..${games}、陣営入替込み(各組合せ ${games * 2} 試合)、マップ ${maps.join(', ')}`,
  `- 総試合数: ${jobs.length}、所要 ${((Date.now() - t0) / 1000).toFixed(0)} 秒`,
  '',
  '| A | B | AI(A/B) | マップ | 全滅 | 累積% | n | A勝率 | 引分 | A勝率(青/赤) | 全滅決着 | 平均時間 | 平均占有A/B | 最終占有A/B | 点差(A-B) | 初交戦 | 逆転率 |',
  '|---|---|---|---|---|---:|---:|---:|---:|---|---:|---:|---|---|---:|---:|---:|',
  ...summaries.map(
    (s) =>
      `| ${s.compA} | ${s.compB} | ${s.aiA}/${s.aiB} | ${s.map} | ${s.annihilation ? 'ON' : 'OFF'} | ${s.cumulativeWeightPct} | ${s.games} | ${pct(s.winRateA)} | ${pct(s.drawRate)} | ${pct(s.winRateAasBlue)}/${pct(s.winRateAasRed)} | ${pct(s.annihilationRate)} | ${s.avgDurationSec.toFixed(1)}s | ${pct(s.avgShareA)}/${pct(s.avgShareB)} | ${pct(s.finalShareA)}/${pct(s.finalShareB)} | ${s.avgScoreDiff.toFixed(0)} | ${s.avgFirstContactSec?.toFixed(1) ?? '-'}s | ${pct(s.comebackRate)} |`,
  ),
  '',
].join('\n');
writeFileSync(`${base}.md`, md);
console.log(`wrote ${base}.{md,json,-games.csv,-summary.csv}`);
