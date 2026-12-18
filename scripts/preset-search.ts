// プリセット探索: 候補編成(preset-candidates.ts)と既存プリセットを、基準となる編成群と全マップで戦わせて順位を出す。
//   npx tsx scripts/preset-search.ts [--games 1] [--pool a,b,...] [--cands id,...] [--out dir]
// 各候補 × 基準編成 × 全マップ × 全滅ON/OFF × seed × 陣営入替。結果は CSV と順位表(Markdown)。
import { mkdirSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { MAP_IDS } from '../src/data/maps';
import { PRESETS } from '../src/data/presets';
import { toCsv, type GameRow, type MatchupSpec } from '../src/simulation/benchmark';
import { CANDIDATES } from './preset-candidates';

function arg(name: string, def: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
}
const games = Number(arg('games', '1'));
const pool = arg('pool', 'balanced,fast_few,heavy_few,clean_escort,shield_push,smoke_push,molotov_siege,sr_camp').split(',');
const defaultCands = [...CANDIDATES.map((c) => c.id), ...PRESETS.filter((p) => p.id !== 'phase1').map((p) => p.id)];
const cands = arg('cands', defaultCands.join(',')).split(',');
const maps = arg('maps', MAP_IDS.join(',')).split(',');
const outDir = arg('out', 'bench-results/preset-search');
const workers = Number(arg('workers', String(cpus().length)));

interface Job {
  spec: MatchupSpec;
  seed: number;
  aIsBlue: boolean;
}
const jobs: Job[] = [];
for (const c of cands)
  for (const p of pool)
    for (const map of maps)
      for (const annihilation of [true, false])
        for (let seed = 1; seed <= games; seed++)
          for (const aIsBlue of [true, false]) jobs.push({ spec: { map, compA: c, compB: p, annihilation, cumulativeWeightPct: 80, seeds: [seed], swap: true }, seed, aIsBlue });
console.log(`candidates=${cands.length} pool=${pool.length} games=${jobs.length}`);
const rows: GameRow[] = [];
const t0 = Date.now();
let next = 0;
await new Promise<void>((resolve) => {
  let active = 0;
  for (let i = 0; i < Math.min(workers, jobs.length); i++) {
    const w = new Worker(new URL('./preset-search-worker.ts', import.meta.url), { execArgv: ['--import', 'tsx'] });
    active++;
    const feed = () => {
      if (next >= jobs.length) {
        void w.terminate();
        if (--active === 0) resolve();
        return;
      }
      const j = jobs[next++];
      w.postMessage({ id: next, spec: j.spec, seed: j.seed, aIsBlue: j.aIsBlue });
    };
    w.on('message', (m: { row: GameRow }) => {
      rows.push(m.row);
      if (rows.length % 500 === 0) process.stdout.write(`${rows.length}/${jobs.length} ${((Date.now() - t0) / 1000).toFixed(0)}s\n`);
      feed();
    });
    feed();
  }
});
mkdirSync(outDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
writeFileSync(join(outDir, `search-${stamp}-games.csv`), toCsv(rows));
const pts = (r: GameRow) => (r.winner === 'A' ? 1 : r.winner === 'DRAW' ? 0.5 : 0);
const rank = cands.map((c) => {
  const rs = rows.filter((r) => r.compA === c);
  const by = (f: (r: GameRow) => boolean) => {
    const x = rs.filter(f);
    return x.length ? x.reduce((s, r) => s + pts(r), 0) / x.length : 0;
  };
  const perMap = maps.map((m) => by((r) => r.map === m));
  const perPool = pool.map((p) => by((r) => r.compB === p));
  return { c, all: by(() => true), on: by((r) => r.annihilation), off: by((r) => !r.annihilation), perMap, perPool, n: rs.length };
});
rank.sort((a, b) => b.all - a.all);
const pct = (v: number) => `${(v * 100).toFixed(0)}%`;
const md = [
  `# プリセット探索 ${stamp}`,
  '',
  `基準編成: ${pool.join(', ')} / マップ: ${maps.join(', ')} / seed 1..${games}、全滅ON/OFF、陣営入替。各候補 n=${rank[0]?.n ?? 0}`,
  '',
  `| 候補 | 全体 | 全滅ON | 全滅OFF | ${maps.join(' | ')} | 最低(対基準編成) |`,
  `|---|---:|---:|---:|${maps.map(() => '---:').join('|')}|---|`,
  ...rank.map((r) => {
    const worst = r.perPool.map((v, i) => ({ v, p: pool[i] })).sort((a, b) => a.v - b.v)[0];
    return `| ${r.c} | ${pct(r.all)} | ${pct(r.on)} | ${pct(r.off)} | ${r.perMap.map(pct).join(' | ')} | ${worst.p} ${pct(worst.v)} |`;
  }),
].join('\n');
writeFileSync(join(outDir, `search-${stamp}.md`), md + '\n');
console.log(md);
