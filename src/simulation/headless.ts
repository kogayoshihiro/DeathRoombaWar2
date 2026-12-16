import { createControllers } from '../ai';
import type { BattleRules } from '../data/rules';
import { getMap } from '../data/maps';
import type { AiProfileId, BattleResult, TeamId, UnitConfig } from '../shared/types';
import { Battle } from './battle';

export interface HeadlessOptions {
  mapId: string;
  blue: UnitConfig[];
  red: UnitConfig[];
  blueAi?: AiProfileId;
  redAi?: AiProfileId;
  seed: number;
  annihilationWin?: boolean;
  cumulativeWeightPct?: number;
  battleTimeSec?: number;
  openingTimeSec?: number;
  rules?: Partial<BattleRules>;
}

export interface HeadlessMetrics {
  result: BattleResult;
  durationSec: number;
  avgShare: Record<TeamId, number>;
  finalShare: Record<TeamId, number>;
  scoreDiff: number;
  firstContactSec: number | null;
  idleRatio: Record<TeamId, number>;
  overlapRatio: Record<TeamId, number>;
  comeback: boolean;
  aliveAtEnd: Record<TeamId, number>;
  aiMs: Record<TeamId, number>;
  wallMs: number;
}

/** 描画なしで1試合を最後まで実行し、比較実験用の指標を返す */
export function runHeadless(o: HeadlessOptions): { battle: Battle; metrics: HeadlessMetrics } {
  const t0 = performance.now();
  const battle = new Battle({
    map: getMap(o.mapId),
    teams: { BLUE: { team: 'BLUE', units: o.blue }, RED: { team: 'RED', units: o.red } },
    seed: o.seed,
    battleTimeSec: o.battleTimeSec ?? 60,
    openingTimeSec: o.openingTimeSec ?? 3,
    annihilationWin: o.annihilationWin ?? true,
    cumulativeWeightPct: o.cumulativeWeightPct ?? 80,
    rules: { verboseEvents: false, ...(o.rules ?? {}) },
  });
  const ctrl = createControllers(o.blueAi ?? 'tactical', o.redAi ?? 'tactical', { debug: false });
  let firstContact: number | null = null;
  const idle = { BLUE: 0, RED: 0 };
  const samples = { BLUE: 0, RED: 0 };
  const overlap = { BLUE: 0, RED: 0 };
  const overlapSamples = { BLUE: 0, RED: 0 };
  let leaderAt30: TeamId | null = null;
  while (!battle.result) {
    battle.step(ctrl);
    if (firstContact === null && battle.events.some((e) => e.type === 'kill') ) firstContact = battle.elapsedSec;
    if (firstContact === null) {
      for (const u of battle.units) {
        if (u.alive && u.stats.damageTaken > 0) {
          firstContact = battle.elapsedSec;
          break;
        }
      }
    }
    if (battle.tick % 10 === 0) {
      for (const u of battle.units) {
        if (!u.alive) continue;
        samples[u.team]++;
        if (Math.hypot(u.vx, u.vy) < 3 && !u.weaponState.beamTargetId && u.weaponState.cooldown <= 0) idle[u.team]++;
      }
      // 清掃重複率: 同陣営の他機と清掃範囲が大きく重なっている割合
      for (const u of battle.units) {
        if (!u.alive) continue;
        overlapSamples[u.team]++;
        if (battle.units.some((v) => v !== u && v.alive && v.team === u.team && Math.hypot(u.x - v.x, u.y - v.y) < (u.cleanRadius + v.cleanRadius) * 0.6)) overlap[u.team]++;
      }
    }
    if (battle.tick === Math.round(battle.totalTicks / 2)) {
      const d = battle.score.cumulativeCellTicks[0] - battle.score.cumulativeCellTicks[1];
      leaderAt30 = d > 0 ? 'BLUE' : d < 0 ? 'RED' : null;
    }
  }
  const r = battle.result!;
  return {
    battle,
    metrics: {
      result: r,
      durationSec: r.endTick / battle.tickRate,
      avgShare: { BLUE: r.scores.BLUE.averageShare, RED: r.scores.RED.averageShare },
      finalShare: { BLUE: r.scores.BLUE.finalShare, RED: r.scores.RED.finalShare },
      scoreDiff: r.scores.BLUE.total - r.scores.RED.total,
      firstContactSec: firstContact,
      idleRatio: { BLUE: idle.BLUE / Math.max(1, samples.BLUE), RED: idle.RED / Math.max(1, samples.RED) },
      overlapRatio: { BLUE: overlap.BLUE / Math.max(1, overlapSamples.BLUE), RED: overlap.RED / Math.max(1, overlapSamples.RED) },
      comeback: leaderAt30 !== null && r.winner !== null && r.winner !== leaderAt30,
      aliveAtEnd: { BLUE: battle.aliveCount('BLUE'), RED: battle.aliveCount('RED') },
      aiMs: { BLUE: ctrl.BLUE.cpuMs, RED: ctrl.RED.cpuMs },
      wallMs: performance.now() - t0,
    },
  };
}
