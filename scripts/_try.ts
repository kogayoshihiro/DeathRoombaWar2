import { runGame } from '../src/simulation/benchmark';
const pairs = process.argv.slice(2);
for (const pr of pairs) {
  const [a, b, map] = pr.split(':');
  for (const seed of [1, 2, 3]) for (const blue of [true, false]) {
    const r = runGame({ map: map ?? 'warehouse', compA: a, compB: b, seeds: [seed], annihilation: true, cumulativeWeightPct: 80, swap: false }, seed, blue);
    console.log(a, 'vs', b, map, seed, blue ? 'A=BLUE' : 'A=RED', r.winner, r.reason, r.durationSec.toFixed(1), 'thr', r.throwsA, r.throwsB, 'tags', r.tagsA, '/', r.tagsB, 'blind', r.blindedA, 'follow', r.followA.toFixed(0), 'fire', r.fireDmgA.toFixed(0), 'scr', r.screenA, 'waste', r.wastedA, 'push', r.pushAdvA?.toFixed(0), 'ops', r.opsA, r.abortA, 'ms', r.wallMs.toFixed(0));
  }
}
