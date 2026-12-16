import { parentPort } from 'node:worker_threads';
import { runGame, type MatchupSpec } from '../src/simulation/benchmark';

parentPort!.on('message', (job: { id: number; spec: MatchupSpec; seed: number; aIsBlue: boolean }) => {
  const row = runGame(job.spec, job.seed, job.aIsBlue);
  parentPort!.postMessage({ id: job.id, row });
});
