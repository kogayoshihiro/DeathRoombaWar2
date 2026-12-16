// ベンチマークの試合別CSV(*-games.csv)を任意の列で集計し、Markdown 表を出力する。
//   npm run bench:report -- bench-results/comps-XXXX-games.csv --by annihilation,compA
//   npm run bench:report -- bench-results/rr-XXXX-games.csv --matrix [--annihilation true|false]
// 勝率には Wilson 法の95%信頼区間を付ける(標本数 n を必ず併記)。
// --matrix: 総当たり用。各編成の全体勝率(A/B どちらの立場の試合も含む)と、行=編成 vs 列=相手 の勝率表。
import { readFileSync } from 'node:fs';

const file = process.argv[2];
const byIdx = process.argv.indexOf('--by');
const by = (byIdx > 0 ? process.argv[byIdx + 1] : 'compA,compB,annihilation').split(',');
if (!file) {
  console.error('usage: bench-report <games.csv> [--by col1,col2]');
  process.exit(1);
}
const [head, ...lines] = readFileSync(file, 'utf8').trim().split('\n');
const cols = head.split(',');
const rows = lines.map((l) => Object.fromEntries(l.split(',').map((v, i) => [cols[i], v])) as Record<string, string>);

function wilson(k: number, n: number, z = 1.96): [number, number] {
  if (n === 0) return [0, 0];
  const p = k / n;
  const d = 1 + (z * z) / n;
  const c = p + (z * z) / (2 * n);
  const r = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return [Math.max(0, (c - r) / d), Math.min(1, (c + r) / d)];
}
const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);

if (process.argv.includes('--matrix')) {
  const ai = process.argv.indexOf('--annihilation');
  const annFilter = ai > 0 ? process.argv[ai + 1] : null;
  const rs = annFilter ? rows.filter((r) => r.annihilation === annFilter) : rows;
  const comps = [...new Set(rs.flatMap((r) => [r.compA, r.compB]))];
  // 勝ち点: 勝ち1・引分0.5
  const stat = new Map<string, { w: number; n: number }>();
  const key = (a: string, b: string) => `${a}|${b}`;
  const add = (a: string, b: string, pts: number) => {
    const k = key(a, b);
    const v = stat.get(k) ?? { w: 0, n: 0 };
    v.w += pts;
    v.n++;
    stat.set(k, v);
  };
  for (const r of rs) {
    const pa = r.winner === 'A' ? 1 : r.winner === 'B' ? 0 : 0.5;
    add(r.compA, r.compB, pa);
    add(r.compB, r.compA, 1 - pa);
  }
  const overall = comps.map((c) => {
    let w = 0;
    let n = 0;
    for (const o of comps) {
      const v = stat.get(key(c, o));
      if (v) {
        w += v.w;
        n += v.n;
      }
    }
    return { c, w, n };
  });
  overall.sort((a, b) => b.w / b.n - a.w / a.n);
  console.log(`対象: ${annFilter === null ? '全滅ON/OFF合算' : `全滅${annFilter === 'true' ? 'ON' : 'OFF'}`}、${rs.length} 試合(引分は0.5勝)\n`);
  console.log('| 編成 | n | 全体勝率 [95%CI] |');
  console.log('|---|---:|---|');
  for (const o of overall) {
    const [lo, hi] = wilson(Math.round(o.w), o.n);
    console.log(`| ${o.c} | ${o.n} | ${pct(o.w / o.n)} [${(lo * 100).toFixed(0)}–${(hi * 100).toFixed(0)}] |`);
  }
  const order = overall.map((o) => o.c);
  console.log(`\n| 行 vs 列 | ${order.join(' | ')} |`);
  console.log(`|---|${order.map(() => '---:').join('|')}|`);
  for (const a of order)
    console.log(`| ${a} | ${order.map((b) => (a === b ? '-' : stat.get(key(a, b)) ? `${Math.round((stat.get(key(a, b))!.w / stat.get(key(a, b))!.n) * 100)}` : '')).join(' | ')} |`);
  process.exit(0);
}

const groups = new Map<string, Record<string, string>[]>();
for (const r of rows) {
  const k = by.map((c) => r[c]).join(' | ');
  if (!groups.has(k)) groups.set(k, []);
  groups.get(k)!.push(r);
}
console.log(`| ${by.join(' | ')} | n | A勝率 [95%CI] | 引分 | 全滅決着 | 平均時間 | 平均占有A/B | 最終占有A/B | 逆転率 |`);
console.log(`|${by.map(() => '---').join('|')}|---:|---|---:|---:|---:|---|---|---:|`);
for (const k of [...groups.keys()].sort()) {
  const rs = groups.get(k)!;
  const n = rs.length;
  const w = rs.filter((r) => r.winner === 'A').length;
  const d = rs.filter((r) => r.winner !== 'A' && r.winner !== 'B').length;
  const [lo, hi] = wilson(w, n);
  const num = (c: string) => mean(rs.map((r) => Number(r[c])));
  console.log(
    `| ${k} | ${n} | ${pct(w / n)} [${(lo * 100).toFixed(0)}–${(hi * 100).toFixed(0)}] | ${pct(d / n)} | ${pct(rs.filter((r) => r.reason === 'annihilation').length / n)} | ${num('durationSec').toFixed(1)}s | ${pct(num('avgShareA'))}/${pct(num('avgShareB'))} | ${pct(num('finalShareA'))}/${pct(num('finalShareB'))} | ${pct(rs.filter((r) => r.comeback === 'true' || r.comeback === '1').length / n)} |`,
  );
}
