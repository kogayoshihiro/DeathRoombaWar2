import { clonePresetUnits, getPreset } from '../data/presets';
import type { AiProfileId, TeamId, UnitConfig } from '../shared/types';
import { runHeadless } from './headless';

/** 1試合の記録(陣営入替を考慮し、A/B は編成側の視点) */
export interface GameRow {
  map: string;
  seed: number;
  compA: string;
  compB: string;
  aiA: AiProfileId;
  aiB: AiProfileId;
  /** A が BLUE 側か */
  aIsBlue: boolean;
  annihilation: boolean;
  cumulativeWeightPct: number;
  winner: 'A' | 'B' | 'DRAW';
  reason: string;
  durationSec: number;
  avgShareA: number;
  avgShareB: number;
  finalShareA: number;
  finalShareB: number;
  scoreA: number;
  scoreB: number;
  firstContactSec: number | null;
  idleA: number;
  idleB: number;
  overlapA: number;
  overlapB: number;
  comeback: boolean;
  unitsA: number;
  unitsB: number;
  aliveA: number;
  aliveB: number;
  aiMsPerSecA: number;
  aiMsPerSecB: number;
  wallMs: number;
  // 支援装備(A/B)
  throwsA: number;
  throwsB: number;
  smokeA: number;
  flashA: number;
  molotovA: number;
  smokeB: number;
  flashB: number;
  molotovB: number;
  wastedA: number;
  wastedB: number;
  blindedA: number;
  blindedB: number;
  followA: number;
  followB: number;
  fireDmgA: number;
  fireDmgB: number;
  displacedA: number;
  displacedB: number;
  screenA: number;
  screenB: number;
  useSecA: number | null;
  useSecB: number | null;
  opsA: number;
  opsB: number;
  abortA: number;
  abortB: number;
  pushAdvA: number | null;
  pushAdvB: number | null;
  tagsA: string;
  tagsB: string;
  decoyA: number;
  decoyB: number;
  empA: number;
  empB: number;
  shieldA: number;
  shieldB: number;
  decoyTgtA: number;
  decoyTgtB: number;
  empHitsA: number;
  empHitsB: number;
  absorbedA: number;
  absorbedB: number;
}

export interface MatchupSpec {
  map: string;
  compA: string;
  compB: string;
  aiA?: AiProfileId;
  aiB?: AiProfileId;
  seeds: number[];
  annihilation: boolean;
  cumulativeWeightPct: number;
  /** 陣営入替込み(各seedで両側を実行) */
  swap: boolean;
  battleTimeSec?: number;
}

/** プリセット以外の比較用編成(プリセット探索で登録する)。プリセットIDより優先 */
export const EXTRA_COMPS = new Map<string, UnitConfig[]>();

function unitsOf(comp: string): UnitConfig[] {
  const x = EXTRA_COMPS.get(comp);
  if (x) return x.map((u) => ({ ...u, stats: { ...u.stats }, initialTarget: null }));
  return clonePresetUnits(comp);
}

export function runGame(spec: MatchupSpec, seed: number, aIsBlue: boolean): GameRow {
  const A = unitsOf(spec.compA);
  const B = unitsOf(spec.compB);
  const aiA = spec.aiA ?? 'tactical';
  const aiB = spec.aiB ?? 'tactical';
  const { metrics: m } = runHeadless({
    mapId: spec.map,
    blue: aIsBlue ? A : B,
    red: aIsBlue ? B : A,
    blueAi: aIsBlue ? aiA : aiB,
    redAi: aIsBlue ? aiB : aiA,
    seed,
    annihilationWin: spec.annihilation,
    cumulativeWeightPct: spec.cumulativeWeightPct,
    battleTimeSec: spec.battleTimeSec,
  });
  const a: TeamId = aIsBlue ? 'BLUE' : 'RED';
  const b: TeamId = aIsBlue ? 'RED' : 'BLUE';
  const r = m.result;
  return {
    map: spec.map,
    seed,
    compA: spec.compA,
    compB: spec.compB,
    aiA,
    aiB,
    aIsBlue,
    annihilation: spec.annihilation,
    cumulativeWeightPct: spec.cumulativeWeightPct,
    winner: r.winner === null ? 'DRAW' : r.winner === a ? 'A' : 'B',
    reason: r.reason,
    durationSec: m.durationSec,
    avgShareA: m.avgShare[a],
    avgShareB: m.avgShare[b],
    finalShareA: m.finalShare[a],
    finalShareB: m.finalShare[b],
    scoreA: r.scores[a].total,
    scoreB: r.scores[b].total,
    firstContactSec: m.firstContactSec,
    idleA: m.idleRatio[a],
    idleB: m.idleRatio[b],
    overlapA: m.overlapRatio[a],
    overlapB: m.overlapRatio[b],
    comeback: m.comeback,
    unitsA: A.length,
    unitsB: B.length,
    aliveA: m.aliveAtEnd[a],
    aliveB: m.aliveAtEnd[b],
    aiMsPerSecA: m.aiMs[a] / Math.max(0.1, m.durationSec),
    aiMsPerSecB: m.aiMs[b] / Math.max(0.1, m.durationSec),
    wallMs: m.wallMs,
    throwsA: m.support[a].throws,
    throwsB: m.support[b].throws,
    smokeA: m.support[a].smoke,
    flashA: m.support[a].flash,
    molotovA: m.support[a].molotov,
    smokeB: m.support[b].smoke,
    flashB: m.support[b].flash,
    molotovB: m.support[b].molotov,
    wastedA: m.support[a].wasted,
    wastedB: m.support[b].wasted,
    blindedA: m.support[a].blinded,
    blindedB: m.support[b].blinded,
    followA: m.support[a].followupDamage,
    followB: m.support[b].followupDamage,
    fireDmgA: m.support[a].fireDamage,
    fireDmgB: m.support[b].fireDamage,
    displacedA: m.support[a].displaced,
    displacedB: m.support[b].displaced,
    screenA: m.support[a].screenLineSec,
    screenB: m.support[b].screenLineSec,
    useSecA: m.support[a].meanUseSec,
    useSecB: m.support[b].meanUseSec,
    opsA: m.support[a].opsPlanned,
    opsB: m.support[b].opsPlanned,
    abortA: m.support[a].opsAborted,
    abortB: m.support[b].opsAborted,
    pushAdvA: m.support[a].pushAdvance,
    pushAdvB: m.support[b].pushAdvance,
    tagsA: m.support[a].tags,
    tagsB: m.support[b].tags,
    decoyA: m.support[a].decoy,
    decoyB: m.support[b].decoy,
    empA: m.support[a].emp,
    empB: m.support[b].emp,
    shieldA: m.support[a].shield,
    shieldB: m.support[b].shield,
    decoyTgtA: m.support[a].decoyTargetSec,
    decoyTgtB: m.support[b].decoyTargetSec,
    empHitsA: m.support[a].empHits,
    empHitsB: m.support[b].empHits,
    absorbedA: m.support[a].absorbed,
    absorbedB: m.support[b].absorbed,
  };
}

export function runMatchup(spec: MatchupSpec, onRow?: (r: GameRow) => void): GameRow[] {
  const rows: GameRow[] = [];
  for (const s of spec.seeds) {
    for (const aIsBlue of spec.swap ? [true, false] : [true]) {
      const row = runGame(spec, s, aIsBlue);
      rows.push(row);
      onRow?.(row);
    }
  }
  return rows;
}

export interface Summary {
  compA: string;
  compB: string;
  aiA: string;
  aiB: string;
  map: string;
  annihilation: boolean;
  cumulativeWeightPct: number;
  games: number;
  winRateA: number;
  drawRate: number;
  winRateAasBlue: number;
  winRateAasRed: number;
  annihilationRate: number;
  avgDurationSec: number;
  avgShareA: number;
  avgShareB: number;
  finalShareA: number;
  finalShareB: number;
  avgScoreDiff: number;
  avgFirstContactSec: number | null;
  idleA: number;
  idleB: number;
  overlapA: number;
  overlapB: number;
  comebackRate: number;
  aiMsPerSec: number;
}

const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

export function summarize(rows: GameRow[]): Summary {
  const r0 = rows[0];
  const blue = rows.filter((r) => r.aIsBlue);
  const red = rows.filter((r) => !r.aIsBlue);
  const fc = rows.map((r) => r.firstContactSec).filter((x): x is number => x !== null);
  return {
    compA: r0.compA,
    compB: r0.compB,
    aiA: r0.aiA,
    aiB: r0.aiB,
    map: [...new Set(rows.map((r) => r.map))].join('+'),
    annihilation: r0.annihilation,
    cumulativeWeightPct: r0.cumulativeWeightPct,
    games: rows.length,
    winRateA: avg(rows.map((r) => (r.winner === 'A' ? 1 : 0))),
    drawRate: avg(rows.map((r) => (r.winner === 'DRAW' ? 1 : 0))),
    winRateAasBlue: avg(blue.map((r) => (r.winner === 'A' ? 1 : 0))),
    winRateAasRed: avg(red.map((r) => (r.winner === 'A' ? 1 : 0))),
    annihilationRate: avg(rows.map((r) => (r.reason === 'annihilation' ? 1 : 0))),
    avgDurationSec: avg(rows.map((r) => r.durationSec)),
    avgShareA: avg(rows.map((r) => r.avgShareA)),
    avgShareB: avg(rows.map((r) => r.avgShareB)),
    finalShareA: avg(rows.map((r) => r.finalShareA)),
    finalShareB: avg(rows.map((r) => r.finalShareB)),
    avgScoreDiff: avg(rows.map((r) => r.scoreA - r.scoreB)),
    avgFirstContactSec: fc.length ? avg(fc) : null,
    idleA: avg(rows.map((r) => r.idleA)),
    idleB: avg(rows.map((r) => r.idleB)),
    overlapA: avg(rows.map((r) => r.overlapA)),
    overlapB: avg(rows.map((r) => r.overlapB)),
    comebackRate: avg(rows.map((r) => (r.comeback ? 1 : 0))),
    aiMsPerSec: avg(rows.map((r) => (r.aiMsPerSecA + r.aiMsPerSecB) / 2)),
  };
}

export function toCsv(rows: object[]): string {
  if (rows.length === 0) return '';
  const keys = Object.keys(rows[0]);
  const esc = (v: unknown) => {
    const s = v === null || v === undefined ? '' : typeof v === 'number' ? (Number.isInteger(v) ? String(v) : v.toFixed(4)) : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [keys.join(','), ...rows.map((r) => keys.map((k) => esc((r as Record<string, unknown>)[k])).join(','))].join('\n') + '\n';
}

export function presetExists(id: string): boolean {
  try {
    getPreset(id);
    return true;
  } catch {
    return false;
  }
}
