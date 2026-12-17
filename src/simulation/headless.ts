import { createControllers, type TacticalAI } from '../ai';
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
  support: Record<TeamId, SupportMetrics>;
}

/** 支援装備の使用と効果(陣営別) */
export interface SupportMetrics {
  throws: number;
  smoke: number;
  flash: number;
  molotov: number;
  decoy: number;
  emp: number;
  shield: number;
  /** デコイが敵の攻撃目標になっていた時間(機・秒)・受けたダメージ */
  decoyTargetSec: number;
  decoyDamage: number;
  /** EMPで妨害した敵機・設置物 */
  empHits: number;
  /** シールドが止めたダメージ */
  absorbed: number;
  /** 効果なし(閃光で誰も妨害せず/炎に敵が入らず/煙が射線を遮らず) */
  wasted: number;
  blinded: number;
  followupDamage: number;
  fireDamage: number;
  displaced: number;
  screenLineSec: number;
  /** 平均使用時刻(秒) */
  meanUseSec: number | null;
  opsPlanned: number;
  opsAborted: number;
  /** 作戦の種類別の投擲数 "smoke-push:2|flash-breach:1" */
  tags: string;
  /** 煙幕前進: 展開後3秒で目標との平均距離が縮んだ量(作戦の平均) */
  pushAdvance: number | null;
}

function supportMetrics(battle: Battle, team: TeamId, ai: TacticalAI): SupportMetrics {
  const recs = battle.supportLog.filter((r) => r.team === team);
  const tags = new Map<string, number>();
  let wasted = 0;
  for (const r of recs) {
    tags.set(r.tag || 'manual', (tags.get(r.tag || 'manual') ?? 0) + 1);
    const none =
      r.item === 'flash'
        ? r.blinded === 0
        : r.item === 'molotov'
          ? r.fireDamage === 0
          : r.item === 'decoy'
            ? r.decoyTargetSec === 0 && r.decoyDamage === 0
            : r.item === 'emp'
              ? r.empUnits + r.empDeployables === 0
              : r.item === 'shield'
                ? r.absorbed === 0
                : r.screenLineSec === 0;
    if (none && r.detonateTick !== null) wasted++;
  }
  const sum = (f: (r: (typeof recs)[number]) => number) => recs.reduce((s, r) => s + f(r), 0);
  const pushes = ai.support.history.filter((o) => o.kind === 'smoke-push' && o.distAtExec !== null && o.distAfter !== null);
  return {
    throws: recs.length,
    smoke: recs.filter((r) => r.item === 'smoke').length,
    flash: recs.filter((r) => r.item === 'flash').length,
    molotov: recs.filter((r) => r.item === 'molotov').length,
    decoy: recs.filter((r) => r.item === 'decoy').length,
    emp: recs.filter((r) => r.item === 'emp').length,
    shield: recs.filter((r) => r.item === 'shield').length,
    decoyTargetSec: sum((r) => r.decoyTargetSec),
    decoyDamage: sum((r) => r.decoyDamage),
    empHits: sum((r) => r.empUnits + r.empDeployables),
    absorbed: sum((r) => r.absorbed),
    wasted,
    blinded: sum((r) => r.blinded),
    followupDamage: sum((r) => r.followupDamage),
    fireDamage: sum((r) => r.fireDamage),
    displaced: sum((r) => r.displaced),
    screenLineSec: sum((r) => r.screenLineSec),
    meanUseSec: recs.length ? sum((r) => r.tick) / recs.length / battle.tickRate : null,
    opsPlanned: ai.support.stats.planned,
    opsAborted: ai.support.stats.aborted,
    tags: [...tags].map(([k, v]) => `${k}:${v}`).join('|'),
    pushAdvance: pushes.length ? pushes.reduce((s, o) => s + (o.distAtExec! - o.distAfter!), 0) / pushes.length : null,
  };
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
      support: { BLUE: supportMetrics(battle, 'BLUE', ctrl.BLUE), RED: supportMetrics(battle, 'RED', ctrl.RED) },
    },
  };
}
