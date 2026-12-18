import { parentPort } from 'node:worker_threads';
import { EXTRA_COMPS, runGame, type MatchupSpec } from '../src/simulation/benchmark';
import { CANDIDATES } from './preset-candidates';

for (const c of CANDIDATES) EXTRA_COMPS.set(c.id, c.units);
parentPort!.on('message', (job: { id: number; spec: MatchupSpec; seed: number; aIsBlue: boolean }) => {
  parentPort!.postMessage({ id: job.id, row: runGame(job.spec, job.seed, job.aIsBlue) });
});
