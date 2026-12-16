import type { BattleResult, DeployableKind, RoundSummary, ScoreState, TeamId, UnitSummary, WeaponId } from '../shared/types';
import type { Battle } from './battle';

/** 描画・通信用の軽量スナップショット(ローカル/オンライン共通) */
export interface UnitSnap {
  id: string;
  team: TeamId;
  name: string;
  weapon: WeaponId;
  x: number;
  y: number;
  facing: number;
  hp: number;
  maxHp: number;
  alive: boolean;
  reloading: boolean;
  deploying: boolean;
  cleanRadius: number;
}

export interface DeployableSnap {
  id: string;
  kind: DeployableKind;
  team: TeamId;
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  armed: boolean;
}

export interface ProjectileSnap {
  id: string;
  team: TeamId;
  x: number;
  y: number;
  vx: number;
  vy: number;
  weapon: WeaponId;
}

export interface BattleSnapshot {
  tick: number;
  totalTicks: number;
  openingTicks: number;
  units: UnitSnap[];
  deployables: DeployableSnap[];
  projectiles: ProjectileSnap[];
  beams: { from: string; to: string; kind: 'laser' | 'heal' }[];
  slashes: { from: string; to: string }[];
  explosions: { x: number; y: number; r: number }[];
  score: ScoreState;
  /** 床面差分 [cellIndex, owner, ...](full=true なら全セルの所有者) */
  cells: number[];
  full: boolean;
  /** 挑戦中セルの進捗(描画用、粗く量子化) [cellIndex, challenger, progress0-15, ...] */
  progress?: number[];
  result: BattleResult | null;
}

const r1 = (v: number) => Math.round(v * 10) / 10;

export function makeSnapshot(b: Battle, opts: { full?: boolean; changed?: number[]; withProgress?: boolean } = {}): BattleSnapshot {
  const cells: number[] = [];
  if (opts.full) {
    for (let i = 0; i < b.territory.size; i++) cells.push(b.territory.owner[i]);
  } else {
    for (const i of opts.changed ?? b.changedCells) cells.push(i, b.territory.owner[i]);
  }
  let progress: number[] | undefined;
  if (opts.withProgress) {
    progress = [];
    const t = b.territory;
    for (let i = 0; i < t.size; i++) if (t.challenger[i] !== 0) progress.push(i, t.challenger[i], Math.min(15, Math.floor((t.progress[i] / 1_000_000) * 16)));
  }
  return {
    tick: b.tick,
    totalTicks: b.totalTicks,
    openingTicks: b.openingTicks,
    units: b.units.map((u) => ({
      id: u.id,
      team: u.team,
      name: u.name,
      weapon: u.weapon,
      x: r1(u.x),
      y: r1(u.y),
      facing: Math.round(u.facing * 100) / 100,
      hp: Math.round(u.hpMilli / 100) / 10,
      maxHp: u.maxHpMilli / 1000,
      alive: u.alive,
      reloading: u.weaponState.reloadTimer > 0,
      deploying: u.weaponState.deployTimer > 0,
      cleanRadius: u.cleanRadius,
    })),
    deployables: b.deployables.map((d) => ({
      id: d.id,
      kind: d.kind,
      team: d.team,
      x: r1(d.x),
      y: r1(d.y),
      hp: Math.round(d.hpMilli / 100) / 10,
      maxHp: d.maxHpMilli / 1000,
      armed: d.armed,
    })),
    projectiles: b.projectiles.map((p) => ({ id: p.id, team: p.team, x: r1(p.x), y: r1(p.y), vx: r1(p.vx), vy: r1(p.vy), weapon: p.weapon })),
    beams: b.beams.slice(),
    slashes: b.slashes.slice(),
    explosions: b.explosions.slice(),
    score: { ...b.score, ownedCells: [...b.score.ownedCells] as [number, number], cumulativeCellTicks: [...b.score.cumulativeCellTicks] as [number, number] },
    cells,
    full: !!opts.full,
    progress,
    result: b.result,
  };
}

export function summarizeUnits(b: Battle): UnitSummary[] {
  return b.units.map((u) => ({
    id: u.id,
    team: u.team,
    name: u.name,
    weapon: u.weapon,
    damageDealt: Math.round(u.stats.damageDealt),
    damageTaken: Math.round(u.stats.damageTaken),
    healingDone: Math.round(u.stats.healingDone),
    kills: u.stats.kills,
    cellsCaptured: u.stats.cellsCaptured,
    cleanContribution: Math.round(u.stats.cleanContribution * 10) / 10,
    survivalSec: Math.round(((u.stats.deathTick ?? b.tick) / b.tickRate) * 10) / 10,
    alive: u.alive,
  }));
}

export function summarizeRound(b: Battle, round: number): RoundSummary {
  if (!b.result) throw new Error('battle not finished');
  return {
    round,
    mapId: b.setup.map.id,
    result: b.result,
    timeline: b.timeline.slice(),
    units: summarizeUnits(b),
  };
}
