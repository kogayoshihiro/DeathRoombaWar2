import type { AreaEffectKind, BattleResult, DeployableKind, ModuleId, RoundSummary, ScoreState, SupportId, TeamId, ThrownItem, UnitSummary, WeaponId } from '../shared/types';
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
  support: SupportId;
  supportUses: number;
  /** 光学センサー妨害中か */
  blind: boolean;
  /** EMP妨害中か */
  emp: boolean;
  module: ModuleId;
  moduleUses: number;
  /** 照準の進み具合(0..1、照準のある武器で照準中のみ) */
  aim?: number;
  /** 照準中の目標 */
  aimTarget?: string;
}

export interface DecoySnap {
  id: string;
  team: TeamId;
  /** 見た目の元になった機体 */
  ownerId: string;
  x: number;
  y: number;
  facing: number;
  revealed: boolean;
}

export interface ShieldSnap {
  id: string;
  team: TeamId;
  x: number;
  y: number;
  r: number;
  hp: number;
  maxHp: number;
  life: number;
  emp: boolean;
}

export interface GrenadeSnap {
  id: string;
  item: ThrownItem;
  team: TeamId;
  x: number;
  y: number;
  sx: number;
  sy: number;
  tx: number;
  ty: number;
  /** AIが付けた使用目的(観戦表示用) */
  tag: string;
}

export interface EffectSnap {
  id: string;
  kind: AreaEffectKind;
  team: TeamId;
  x: number;
  y: number;
  /** 現在半径 */
  r: number;
  /** 残り時間の比率 0..1 */
  life: number;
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
  /** EMPで停止中 */
  emp?: boolean;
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
  grenades: GrenadeSnap[];
  effects: EffectSnap[];
  /** フラッシュ・EMPの炸裂 */
  flashes: { x: number; y: number; r: number; team: TeamId; kind?: 'emp' }[];
  decoys: DecoySnap[];
  shields: ShieldSnap[];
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
      support: u.support,
      supportUses: u.supportState.uses,
      blind: u.blindTicks > 0,
      emp: u.empTicks > 0,
      aim: u.weaponState.aim > 0 ? Math.round(u.weaponState.aim * 100) / 100 : undefined,
      aimTarget: u.weaponState.aim > 0 && u.weaponState.aimTargetId ? u.weaponState.aimTargetId : undefined,
      module: u.module,
      moduleUses: u.moduleState.uses,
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
      emp: d.empTicks > 0 || undefined,
    })),
    projectiles: b.projectiles.map((p) => ({ id: p.id, team: p.team, x: r1(p.x), y: r1(p.y), vx: r1(p.vx), vy: r1(p.vy), weapon: p.weapon })),
    beams: b.beams.slice(),
    slashes: b.slashes.slice(),
    explosions: b.explosions.slice(),
    grenades: b.grenades.map((g) => ({ id: g.id, item: g.item, team: g.team, x: r1(g.x), y: r1(g.y), sx: r1(g.sx), sy: r1(g.sy), tx: r1(g.tx), ty: r1(g.ty), tag: b.supportLog[g.logIndex]?.tag ?? '' })),
    effects: b.effects.map((e) => ({ id: e.id, kind: e.kind, team: e.team, x: r1(e.x), y: r1(e.y), r: r1(b.effectRadius(e)), life: Math.round((1 - e.age / e.ttl) * 100) / 100 })),
    flashes: b.flashes.slice(),
    decoys: b.decoys.map((d) => ({ id: d.id, team: d.team, ownerId: d.ownerId, x: r1(d.x), y: r1(d.y), facing: Math.round(d.facing * 100) / 100, revealed: d.revealed })),
    shields: b.shields.map((sh) => ({ id: sh.id, team: sh.team, x: r1(sh.x), y: r1(sh.y), r: sh.radius, hp: Math.round(sh.hpMilli / 100) / 10, maxHp: sh.maxHpMilli / 1000, life: Math.round((sh.ttl / Math.max(1, sh.ttl + sh.age)) * 100) / 100, emp: sh.empTicks > 0 })),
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
