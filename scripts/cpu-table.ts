// CPUの編成選択表を作る: npx tsx scripts/cpu-table.ts <preset-search の games.csv>
// マップごとに、各プリセットの(同じ表の他プリセットに対する)平均勝ち点を src/data/cpu-presets.json に書き出す。
// 比較・検証用(category 'test')のプリセットは含めない。
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PRESETS } from '../src/data/presets';

const [file] = process.argv.slice(2);
const lines = readFileSync(file, 'utf8').trim().split('\n');
const head = lines[0].split(',');
const rows = lines.slice(1).map((l) => Object.fromEntries(l.split(',').map((v, i) => [head[i], v])));
const eligible = new Set(PRESETS.filter((p) => p.category !== 'test').map((p) => p.id));
const acc = new Map<string, Map<string, { s: number; n: number }>>();
for (const r of rows) {
  if (!eligible.has(r.compA) || !eligible.has(r.compB) || r.compA === r.compB) continue;
  const m = acc.get(r.map) ?? new Map();
  acc.set(r.map, m);
  const e = m.get(r.compA) ?? { s: 0, n: 0 };
  e.s += r.winner === 'A' ? 1 : r.winner === 'DRAW' ? 0.5 : 0;
  e.n++;
  m.set(r.compA, e);
}
const maps: Record<string, [string, number][]> = {};
for (const [map, m] of [...acc].sort()) maps[map] = [...m].map(([id, e]) => [id, Math.round((e.s / e.n) * 1000) / 1000] as [string, number]).sort((a, b) => b[1] - a[1]);
const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'data', 'cpu-presets.json');
writeFileSync(out, JSON.stringify({ note: `生成: scripts/cpu-table.ts ${file.split('/').pop()}。値は同じ表の他プリセットに対する平均勝ち点(全滅ON/OFF・陣営入替込み)`, maps }, null, 2) + '\n');
console.log(`wrote ${out}`);
