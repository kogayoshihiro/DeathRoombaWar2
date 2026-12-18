// duel スイートの結果を集計する: npx tsx scripts/duel-report.ts <games.csv>
// A の勝ち点(勝ち=1、引分=0.5)を全体・マップ別・全滅ON/OFF別・編成別に表示する。95%区間は正規近似。
import { readFileSync } from 'node:fs';
const [file] = process.argv.slice(2);
const lines = readFileSync(file, 'utf8').trim().split('\n');
const head = lines[0].split(',');
const rows = lines.slice(1).map((l) => Object.fromEntries(l.split(',').map((v, i) => [head[i], v])));
const pts = (r: Record<string, string>) => (r.winner === 'A' ? 1 : r.winner === 'DRAW' ? 0.5 : 0);
function line(label: string, rs: Record<string, string>[]): string {
  const n = rs.length;
  const p = rs.reduce((s, r) => s + pts(r), 0) / Math.max(1, n);
  const ci = 1.96 * Math.sqrt((p * (1 - p)) / Math.max(1, n));
  const share = rs.reduce((s, r) => s + Number(r.avgShareA) - Number(r.avgShareB), 0) / Math.max(1, n);
  return `${label.padEnd(28)} n=${String(n).padStart(4)}  A ${(p * 100).toFixed(1).padStart(5)}% ±${(ci * 100).toFixed(1)}  占有差 ${(share * 100).toFixed(1)}pt`;
}
console.log(line('全体', rows));
const by = (k: string, f = (r: Record<string, string>) => r[k]) => {
  const g = new Map<string, Record<string, string>[]>();
  for (const r of rows) g.set(f(r), [...(g.get(f(r)) ?? []), r]);
  for (const [key, rs] of [...g].sort()) console.log(line(`  ${k}=${key}`, rs));
};
by('annihilation');
by('map');
by('compA');
by('mirror', (r) => (r.compA === r.compB ? 'same' : 'cross'));
