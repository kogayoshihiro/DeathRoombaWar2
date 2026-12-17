import { MODULES, PERCEPTION, SUPPORT_ITEMS, moduleDef, supportDef } from '../data/equipment';
import { DEFAULT_BATTLE_RULES, type BattleRules } from '../data/rules';
import { statValue, UNIT_RADIUS } from '../data/stats';
import { WEAPONS } from '../data/weapons';
import {
  type AreaEffectState,
  type BattleEvent,
  type BattleEventType,
  type BattleResult,
  type DecoyState,
  type DeployableKind,
  type DeployableState,
  type GrenadeState,
  type MapDefinition,
  type ProjectileState,
  type ScoreState,
  type ShieldState,
  type SupportUseRecord,
  type TeamConfig,
  type ThrownItem,
  type TeamId,
  type UnitCommand,
  type UnitState,
  type WeaponDefinition,
  TEAMS,
  otherTeam,
  teamIndex,
} from '../shared/types';
import { GameMap, gameMapFor } from './gameMap';
import { Rng, deriveSeed } from './rng';
import { bothBreakdowns, scoreWinner } from './scoring';
import { PROGRESS_FULL, TerritoryGrid } from './territory';

export interface BattleSetup {
  map: MapDefinition;
  teams: Record<TeamId, TeamConfig>;
  seed: number;
  battleTimeSec: number;
  openingTimeSec: number;
  annihilationWin: boolean;
  cumulativeWeightPct: number;
  rules?: Partial<BattleRules>;
  /** テスト用: 陣営の処理順(結果が変わらないことを検証する) */
  teamOrder?: [TeamId, TeamId];
}

/** 陣営ごとの意思決定。AIはこのインターフェースを実装する(シミュレーションはAIに依存しない) */
export interface TeamController {
  decide(battle: Battle, team: TeamId): Map<string, UnitCommand>;
}

export const DEPLOYABLE_RADIUS: Record<DeployableKind, number> = { drone: 7, turret: 10, mine: 6 };
const DRONE_SPEED = 150;
/** デコイの当たり判定(主力機体と同じ大きさに見せる) */
export const DECOY_RADIUS = UNIT_RADIUS;
/** EMPで止まる電子装備(メインウェポン側) */
const ELECTRONIC_WEAPONS = new Set(['laser', 'heal', 'drone', 'turret', 'mine']);
const DRONE_LEASH = 260;
const UNIT_ACCEL = 900;
const Q = 1024; // 押し出し量の量子化(順序非依存の合算のため)

const milli = (v: number) => Math.round(v * 1000);
const quant = (v: number) => Math.round(v * Q) / Q;

interface Pending {
  dmg: number;
  heal: number;
  topSource: string | null;
  topAmount: number;
}

/**
 * 戦闘シミュレーション(描画非依存)。固定tick、シード付き乱数で決定論的に動作する。
 * tick処理順: AI判断 → 移動・衝突 → 攻撃/回復/設置 → 破壊 → 清掃寄与 → 所有権 → 累積得点 → 勝敗
 */
export class Battle {
  readonly setup: BattleSetup;
  readonly rules: BattleRules;
  readonly map: GameMap;
  readonly territory: TerritoryGrid;
  readonly units: UnitState[] = [];
  readonly unitById = new Map<string, UnitState>();
  deployables: DeployableState[] = [];
  projectiles: ProjectileState[] = [];
  readonly events: BattleEvent[] = [];
  readonly score: ScoreState;
  readonly tickRate: number;
  readonly dt: number;
  readonly totalTicks: number;
  readonly openingTicks: number;
  tick = 0;
  result: BattleResult | null = null;
  /** 所有権が変わったセル(直近 step) */
  changedCells: number[] = [];
  /** 占有率推移 [tick, blue, red] */
  readonly timeline: [number, number, number][] = [];
  /** 直近tickの照射(描画用) [sourceId, targetId, kind] */
  beams: { from: string; to: string; kind: 'laser' | 'heal' }[] = [];
  /** 直近tickの爆発(描画用) */
  explosions: { x: number; y: number; r: number }[] = [];
  /** 直近tickの近接攻撃(描画用) */
  slashes: { from: string; to: string }[] = [];
  /** 飛行中の投擲物 */
  grenades: GrenadeState[] = [];
  /** 煙幕・炎上 */
  effects: AreaEffectState[] = [];
  /** 直近tickのフラッシュ・EMP炸裂(描画用) */
  flashes: { x: number; y: number; r: number; team: TeamId; kind?: 'emp' }[] = [];
  /** 支援装備の使用記録(分析用) */
  readonly supportLog: SupportUseRecord[] = [];
  /** デコイ */
  decoys: DecoyState[] = [];
  /** シールドジェネレーターの障壁 */
  shields: ShieldState[] = [];
  private readonly pendingDecoy = new Map<string, number>();
  private readonly pendingShield = new Map<string, number>();

  private readonly order: number[];
  private readonly unitRng = new Map<string, Rng>();
  private readonly shotCounter = new Map<string, number>();
  private readonly deployCounter = new Map<string, number>();
  private readonly pendingUnit: Pending[] = [];
  private readonly pendingDep = new Map<string, Pending>();
  private lastCommands: Record<TeamId, Map<string, UnitCommand>> = { BLUE: new Map(), RED: new Map() };
  private readonly itemCounter = new Map<string, number>();
  /** 妨害中の機体 → 原因のフラッシュ記録 */
  private readonly blindBy = new Map<string, number>();
  /** 前tickに炎上範囲内にいた機体 → 原因のモロトフ記録 */
  private burningBy = new Map<string, number>();
  /** 着弾時に炎上範囲内にいた敵機(排除判定用) */
  private readonly fireInside = new Map<number, string[]>();

  constructor(setup: BattleSetup) {
    this.setup = setup;
    this.rules = { ...DEFAULT_BATTLE_RULES, ...(setup.rules ?? {}) };
    this.map = gameMapFor(setup.map);
    this.territory = new TerritoryGrid(this.map);
    this.tickRate = this.rules.tickRate;
    this.dt = 1 / this.tickRate;
    this.totalTicks = Math.round(setup.battleTimeSec * this.tickRate);
    this.openingTicks = Math.round(setup.openingTimeSec * this.tickRate);
    this.score = {
      ownedCells: [0, 0],
      cumulativeCellTicks: [0, 0],
      elapsedTicks: 0,
      totalCells: this.territory.totalCells,
    };
    for (const team of TEAMS) {
      const cfg = setup.teams[team];
      cfg.units.forEach((uc, index) => {
        const slot = this.map.spawnSlots[team][index % this.map.spawnSlots[team].length];
        const w = WEAPONS[uc.weapon];
        const sup = supportDef(uc.support);
        const maxHp = milli(statValue('hp', uc.stats.hp));
        const id = `${team === 'BLUE' ? 'B' : 'R'}${index}`;
        const u: UnitState = {
          id,
          team,
          index,
          name: uc.name || id,
          weapon: uc.weapon,
          tactic: uc.tactic,
          x: slot.x,
          y: slot.y,
          prevX: slot.x,
          prevY: slot.y,
          vx: 0,
          vy: 0,
          facing: team === 'BLUE' ? 0 : Math.PI,
          radius: UNIT_RADIUS,
          hpMilli: maxHp,
          maxHpMilli: maxHp,
          alive: true,
          speed: statValue('speed', uc.stats.speed) * w.moveSpeedMul,
          attackMul: statValue('attack', uc.stats.attack),
          cleanRadius: statValue('cleanRange', uc.stats.cleanRange),
          cleanRate: statValue('cleanRate', uc.stats.cleanRate),
          levels: { ...uc.stats },
          initialTarget: uc.initialTarget ? { ...uc.initialTarget } : null,
          weaponState: {
            ammo: w.magazine,
            cooldown: 0,
            reloadTimer: 0,
            abilityCooldown: 0,
            deployTimer: 0,
            beamTargetId: null,
            aim: 0,
            aimTargetId: null,
          },
          support: sup ? sup.id : 'none',
          module: moduleDef(uc.module)?.id ?? 'none',
          supportState: { uses: sup ? sup.uses : 0, cooldown: 0 },
          blindTicks: 0,
          empTicks: 0,
          moduleState: { uses: moduleDef(uc.module)?.uses ?? 0, cooldown: 0 },
          stats: {
            damageDealt: 0,
            damageTaken: 0,
            healingDone: 0,
            kills: 0,
            cellsCaptured: 0,
            cleanContribution: 0,
            deathTick: null,
          },
        };
        this.units.push(u);
        this.unitById.set(id, u);
        this.unitRng.set(id, new Rng(deriveSeed(setup.seed, 'unit', id)));
        this.pendingUnit.push({ dmg: 0, heal: 0, topSource: null, topAmount: 0 });
      });
    }
    const first = setup.teamOrder?.[0] ?? 'BLUE';
    const idx = this.units.map((_, i) => i);
    this.order = [...idx.filter((i) => this.units[i].team === first), ...idx.filter((i) => this.units[i].team !== first)];
    this.emit('phase', null, null, 0);
  }

  // ------------------------------------------------------------------ 参照用ヘルパ

  get phase(): 'OPENING' | 'AUTOBATTLE' | 'ENDED' {
    if (this.result) return 'ENDED';
    return this.tick < this.openingTicks ? 'OPENING' : 'AUTOBATTLE';
  }
  get remainingSec(): number {
    return Math.max(0, (this.totalTicks - this.tick) / this.tickRate);
  }
  get elapsedSec(): number {
    return this.tick / this.tickRate;
  }
  hp(u: UnitState | DeployableState): number {
    return u.hpMilli / 1000;
  }
  maxHp(u: UnitState | DeployableState): number {
    return u.maxHpMilli / 1000;
  }
  weaponOf(u: UnitState): WeaponDefinition {
    return WEAPONS[u.weapon];
  }
  aliveUnits(team?: TeamId): UnitState[] {
    return this.units.filter((u) => u.alive && (!team || u.team === team));
  }
  activeDeployables(ownerId: string, kind?: DeployableKind): number {
    let n = 0;
    for (const d of this.deployables) if (d.alive && d.ownerId === ownerId && (!kind || d.kind === kind)) n++;
    return n;
  }
  lastCommandFor(u: UnitState): UnitCommand | undefined {
    return this.lastCommands[u.team].get(u.id);
  }
  /** 煙幕の現在半径(展開中は小さい) */
  effectRadius(e: AreaEffectState): number {
    if (e.kind !== 'smoke') return e.radius;
    const bloom = Math.max(1, Math.round((SUPPORT_ITEMS.smoke.bloomTime ?? 0.5) * this.tickRate));
    return e.radius * Math.min(1, 0.35 + (0.65 * e.age) / bloom);
  }

  /** 線分が煙幕を通るか(至近距離は見える) */
  smokeBlocks(ax: number, ay: number, bx: number, by: number): boolean {
    if (this.effects.length === 0) return false;
    const sx = bx - ax;
    const sy = by - ay;
    const l2 = sx * sx + sy * sy;
    if (l2 <= PERCEPTION.smokeCloseRange * PERCEPTION.smokeCloseRange) return false;
    for (const e of this.effects) {
      if (e.kind !== 'smoke') continue;
      const r = this.effectRadius(e);
      const t = Math.max(0, Math.min(1, ((e.x - ax) * sx + (e.y - ay) * sy) / l2));
      const dx = ax + sx * t - e.x;
      const dy = ay + sy * t - e.y;
      if (dx * dx + dy * dy < r * r) return true;
    }
    return false;
  }

  /** 点が煙幕の中にあるか(余白 margin を含む) */
  inSmoke(x: number, y: number, margin = 0): boolean {
    for (const e of this.effects) {
      if (e.kind !== 'smoke') continue;
      const r = this.effectRadius(e) + margin;
      if ((x - e.x) * (x - e.x) + (y - e.y) * (y - e.y) < r * r) return true;
    }
    return false;
  }

  /** 視線が通るか(壁と煙幕)。距離は見ない */
  canSee(ax: number, ay: number, bx: number, by: number): boolean {
    return this.map.lineOfSight(ax, ay, bx, by) && !this.smokeBlocks(ax, ay, bx, by);
  }

  /** 機体の視界(光学センサー妨害中は短い) */
  visionRangeOf(u: { blindTicks: number }): number {
    return u.blindTicks > 0 ? SUPPORT_ITEMS.flash.blindVision ?? 40 : PERCEPTION.visionRange;
  }

  /** 機体から点が見えるか(視界距離・壁・煙幕・妨害) */
  unitCanSee(u: { x: number; y: number; blindTicks: number }, x: number, y: number): boolean {
    const r = this.visionRangeOf(u);
    const dx = x - u.x;
    const dy = y - u.y;
    if (dx * dx + dy * dy > r * r) return false;
    return this.canSee(u.x, u.y, x, y);
  }

  aiSeed(team: TeamId): number {
    return deriveSeed(this.setup.seed, 'ai', team);
  }

  private emit(type: BattleEventType, actor: string | null, target: string | null, value: number): void {
    if (!this.rules.verboseEvents && (type === 'fire' || type === 'hit' || type === 'heal')) return;
    this.events.push({ tick: this.tick, type, actor, target, value });
  }

  // ------------------------------------------------------------------ tick

  /** 1tick進める。controllers は AI 判断(処理順の1番目) */
  step(controllers: Record<TeamId, TeamController>): void {
    if (this.result) return;
    // 1. AI判断(入力確定済み状態の参照のみ。状態は変更しない)
    const cmds: Record<TeamId, Map<string, UnitCommand>> = { BLUE: new Map(), RED: new Map() };
    const teamOrder = this.setup.teamOrder ?? (['BLUE', 'RED'] as const);
    for (const t of teamOrder) cmds[t] = controllers[t].decide(this, t);
    this.stepWithCommands(cmds);
  }

  stepWithCommands(cmds: Record<TeamId, Map<string, UnitCommand>>): void {
    if (this.result) return;
    this.lastCommands = cmds;
    this.changedCells = [];
    this.beams = [];
    this.explosions = [];
    this.slashes = [];
    this.flashes = [];
    const wasOpening = this.tick < this.openingTicks;

    // 2. 移動・衝突
    this.moveUnits(cmds);
    // 3. 攻撃/回復/設置
    this.resolveCombat(cmds);
    // 4. 破壊処理
    this.applyDamage();
    // 5-6. 生存機の清掃寄与 → 所有権更新
    this.clean();
    // 7. 累積得点
    this.score.ownedCells[0] = this.territory.owned[0];
    this.score.ownedCells[1] = this.territory.owned[1];
    this.score.cumulativeCellTicks[0] += this.territory.owned[0];
    this.score.cumulativeCellTicks[1] += this.territory.owned[1];
    this.tick++;
    this.score.elapsedTicks = this.tick;
    if (this.tick % 15 === 0 || this.tick === 1) {
      this.timeline.push([this.tick, this.territory.share(0), this.territory.share(1)]);
    }
    if (wasOpening && this.tick >= this.openingTicks) this.emit('phase', null, null, 1);
    // 8. 勝敗判定
    this.checkVictory();
  }

  runToEnd(controllers: Record<TeamId, TeamController>, maxTicks = Infinity): BattleResult {
    let n = 0;
    while (!this.result && n++ < maxTicks) this.step(controllers);
    return this.result!;
  }

  // ------------------------------------------------------------------ 移動

  private moveUnits(cmds: Record<TeamId, Map<string, UnitCommand>>): void {
    const dt = this.dt;
    for (const i of this.order) {
      const u = this.units[i];
      u.prevX = u.x;
      u.prevY = u.y;
      if (!u.alive) continue;
      const c = cmds[u.team].get(u.id);
      let mx = c?.moveX ?? 0;
      let my = c?.moveY ?? 0;
      if (!Number.isFinite(mx) || !Number.isFinite(my)) mx = my = 0;
      const len = Math.hypot(mx, my);
      if (len > 1) {
        mx /= len;
        my /= len;
      }
      if (u.weaponState.deployTimer > 0) mx = my = 0;
      const sp = u.empTicks > 0 ? u.speed * (SUPPORT_ITEMS.emp.slowMul ?? 0.55) : u.speed;
      const tvx = mx * sp;
      const tvy = my * sp;
      const dvx = tvx - u.vx;
      const dvy = tvy - u.vy;
      const dv = Math.hypot(dvx, dvy);
      const maxDv = UNIT_ACCEL * dt;
      if (dv > maxDv) {
        u.vx += (dvx / dv) * maxDv;
        u.vy += (dvy / dv) * maxDv;
      } else {
        u.vx = tvx;
        u.vy = tvy;
      }
      const p = this.map.resolveCircle(u.x + u.vx * dt, u.y + u.vy * dt, u.radius);
      u.x = p.x;
      u.y = p.y;
      if (Math.hypot(u.vx, u.vy) > 5) u.facing = Math.atan2(u.vy, u.vx);
    }
    // 機体同士の押し出し(ヤコビ法: 全ペアの押し出し量を先に集計してから適用 → 順序非依存)
    const alive = this.order.filter((i) => this.units[i].alive);
    const px = new Float64Array(this.units.length);
    const py = new Float64Array(this.units.length);
    for (let it = 0; it < this.rules.collisionIterations; it++) {
      px.fill(0);
      py.fill(0);
      let any = false;
      for (let a = 0; a < alive.length; a++)
        for (let b = a + 1; b < alive.length; b++) {
          const ia = Math.min(alive[a], alive[b]);
          const ib = Math.max(alive[a], alive[b]);
          const A = this.units[ia];
          const B = this.units[ib];
          const dx = B.x - A.x;
          const dy = B.y - A.y;
          const minD = A.radius + B.radius;
          const d2 = dx * dx + dy * dy;
          if (d2 >= minD * minD) continue;
          const d = Math.sqrt(d2);
          let nx = 1;
          let ny = 0;
          if (d > 1e-6) {
            nx = dx / d;
            ny = dy / d;
          }
          const push = (minD - d) / 2;
          const qx = quant(nx * push);
          const qy = quant(ny * push);
          px[ia] -= qx;
          py[ia] -= qy;
          px[ib] += qx;
          py[ib] += qy;
          any = true;
        }
      if (!any) break;
      for (const i of alive) {
        if (px[i] === 0 && py[i] === 0) continue;
        const u = this.units[i];
        const p = this.map.resolveCircle(u.x + px[i], u.y + py[i], u.radius);
        u.x = p.x;
        u.y = p.y;
      }
    }
  }

  // ------------------------------------------------------------------ 戦闘

  private findTarget(id: string | null): { x: number; y: number; vx: number; vy: number; radius: number; team: TeamId; isUnit: boolean; alive: boolean } | null {
    if (!id) return null;
    const u = this.unitById.get(id);
    if (u) return { x: u.x, y: u.y, vx: u.vx, vy: u.vy, radius: u.radius, team: u.team, isUnit: true, alive: u.alive };
    const d = this.deployables.find((dd) => dd.id === id);
    if (d && d.kind !== 'mine') return { x: d.x, y: d.y, vx: 0, vy: 0, radius: DEPLOYABLE_RADIUS[d.kind], team: d.team, isUnit: false, alive: d.alive };
    const dc = this.decoys.find((o) => o.id === id);
    if (dc) return { x: dc.x, y: dc.y, vx: dc.vx, vy: dc.vy, radius: DECOY_RADIUS, team: dc.team, isUnit: false, alive: dc.alive };
    return null;
  }

  private addDamage(targetId: string, amountMilli: number, sourceUnitId: string, isFire = false): void {
    if (amountMilli <= 0) return;
    if (targetId.includes('~d')) {
      // デコイ(戦績には数えない)
      if (this.decoys.some((o) => o.id === targetId)) {
        this.pendingDecoy.set(targetId, (this.pendingDecoy.get(targetId) ?? 0) + amountMilli);
        this.emit('hit', sourceUnitId, targetId, amountMilli / 1000);
        return;
      }
    }
    const u = this.unitById.get(targetId);
    if (u && !isFire) {
      // 支援装備の効果を受けた敵への追撃(分析用)
      const src = this.unitById.get(sourceUnitId);
      const bi = this.blindBy.get(targetId);
      if (bi !== undefined && u.blindTicks > 0 && src && this.supportLog[bi].team === src.team) this.supportLog[bi].followupDamage += amountMilli / 1000;
      const fi = this.burningBy.get(targetId);
      if (fi !== undefined && src && this.supportLog[fi].team === src.team) this.supportLog[fi].followupDamage += amountMilli / 1000;
    }
    let p: Pending | undefined;
    if (u) p = this.pendingUnit[this.units.indexOf(u)];
    else {
      p = this.pendingDep.get(targetId);
      if (!p) {
        p = { dmg: 0, heal: 0, topSource: null, topAmount: 0 };
        this.pendingDep.set(targetId, p);
      }
    }
    p.dmg += amountMilli;
    if (amountMilli > p.topAmount || (amountMilli === p.topAmount && p.topSource !== null && sourceUnitId < p.topSource)) {
      p.topAmount = amountMilli;
      p.topSource = sourceUnitId;
    }
    const src = this.unitById.get(sourceUnitId);
    if (src) src.stats.damageDealt += amountMilli / 1000;
    this.emit('hit', sourceUnitId, targetId, amountMilli / 1000);
  }

  private nextShotId(sourceId: string): string {
    const n = (this.shotCounter.get(sourceId) ?? 0) + 1;
    this.shotCounter.set(sourceId, n);
    return `${sourceId}#${n}`;
  }

  private spawnProjectile(
    sourceId: string,
    ownerUnitId: string,
    team: TeamId,
    x: number,
    y: number,
    angle: number,
    speed: number,
    damage: number,
    range: number,
    weapon: UnitState['weapon'],
  ): void {
    this.projectiles.push({
      id: this.nextShotId(sourceId),
      team,
      sourceId,
      ownerUnitId,
      x,
      y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      damageMilli: milli(damage),
      rangeLeft: range,
      weapon,
    });
  }

  /**
   * 照準の更新(aimTime を持つ武器)。このtickの移動速度が aimMaxSpeed を超えると照準が解ける。
   * 射程内に見えている目標がある間だけ進み、目標を替えると aimRetargetKeep の割合だけ残る。
   */
  private updateAim(u: UnitState, w: WeaponDefinition, tid: string | null, tgt: ReturnType<Battle['findTarget']>): void {
    const ws = u.weaponState;
    if (Math.hypot(u.vx, u.vy) > w.aimMaxSpeed + 1e-6) {
      ws.aim = 0;
      ws.aimTargetId = null;
      return;
    }
    if (!tid || !tgt || !tgt.alive || tgt.team === u.team) return;
    if (Math.hypot(tgt.x - u.x, tgt.y - u.y) > w.range + tgt.radius || !this.unitCanSee(u, tgt.x, tgt.y)) return;
    if (ws.aimTargetId !== tid) {
      ws.aim = Math.min(ws.aim, w.aimRetargetKeep);
      ws.aimTargetId = tid;
    }
    ws.aim = Math.min(1, ws.aim + this.dt / w.aimTime);
  }

  private resolveCombat(cmds: Record<TeamId, Map<string, UnitCommand>>): void {
    const dt = this.dt;
    this.syncShields();
    for (const i of this.order) {
      const u = this.units[i];
      if (!u.alive) continue;
      const w = WEAPONS[u.weapon];
      const ws = u.weaponState;
      const cmd = cmds[u.team].get(u.id);
      ws.beamTargetId = null;
      if (ws.cooldown > 0) ws.cooldown = Math.max(0, ws.cooldown - dt);
      if (ws.abilityCooldown > 0) ws.abilityCooldown = Math.max(0, ws.abilityCooldown - dt);
      if (u.supportState.cooldown > 0) u.supportState.cooldown = Math.max(0, u.supportState.cooldown - dt);
      if (u.blindTicks > 0 && --u.blindTicks === 0) this.blindBy.delete(u.id);
      if (u.empTicks > 0) u.empTicks--;
      if (u.moduleState.cooldown > 0) u.moduleState.cooldown = Math.max(0, u.moduleState.cooldown - dt);
      const emp = u.empTicks > 0 && ELECTRONIC_WEAPONS.has(u.weapon);
      if (ws.reloadTimer > 0) {
        ws.reloadTimer -= dt;
        if (ws.reloadTimer <= 1e-9) {
          ws.reloadTimer = 0;
          ws.ammo = w.magazine;
          this.emit('reload', u.id, null, 0);
        }
      }
      // 設置
      if (ws.deployTimer > 0) {
        ws.deployTimer -= dt;
        if (ws.deployTimer <= 1e-9) {
          ws.deployTimer = 0;
          this.spawnDeployable(u, w);
        }
        continue;
      }
      const ab = cmd?.ability ?? null;
      if (ab?.type === 'throw') this.tryThrow(u, ab.item, ab.x, ab.y, ab.tag ?? '');
      if (ab?.type === 'shield') this.tryShield(u, ab.tag ?? '');
      if (ab?.type === 'reload' && ws.reloadTimer <= 0 && ws.ammo < w.magazine && (w.kind === 'gun' || w.kind === 'beam' || w.kind === 'heal')) {
        ws.reloadTimer = w.reloadTime;
        ws.aim = 0;
      }
      if (
        ab?.type === 'deploy' &&
        !emp &&
        ab.kind === w.kind &&
        ws.abilityCooldown <= 0 &&
        this.activeDeployables(u.id, ab.kind) < w.maxActive
      ) {
        ws.deployTimer = w.deployTime;
        ws.abilityCooldown = w.cooldown;
        if (ws.deployTimer <= 0) this.spawnDeployable(u, w);
        continue;
      }
      if (ws.reloadTimer > 0 || emp) {
        ws.aim = 0;
        continue;
      }
      const tid = cmd?.targetId ?? null;
      const tgt = this.findTarget(tid);
      // 照準(覗き込み): 止まっている間だけ進む。動く・目標を見失う・装填すると解ける
      if (w.aimTime > 0) this.updateAim(u, w, tid, tgt);
      if (!tgt || !tgt.alive || !tid) continue;
      const dx = tgt.x - u.x;
      const dy = tgt.y - u.y;
      const dist = Math.hypot(dx, dy);
      if (w.kind === 'heal') {
        if (tgt.team !== u.team || !tgt.isUnit || tid === u.id) continue;
        if (dist > w.range || ws.ammo <= 0) continue;
        if (!this.unitCanSee(u, tgt.x, tgt.y)) continue;
        const t = this.unitById.get(tid)!;
        if (t.hpMilli >= t.maxHpMilli) continue;
        const amt = milli(w.damage * dt * (0.5 + 0.5 * u.attackMul));
        this.pendingUnit[this.units.indexOf(t)].heal += amt;
        u.stats.healingDone += Math.min(amt, t.maxHpMilli - t.hpMilli) / 1000;
        ws.ammo--;
        ws.beamTargetId = tid;
        this.beams.push({ from: u.id, to: tid, kind: 'heal' });
        if (ws.ammo <= 0) ws.reloadTimer = w.reloadTime;
        continue;
      }
      if (tgt.team === u.team) continue;
      const mul = w.scalesWithAttack ? u.attackMul : 1;
      switch (w.kind) {
        case 'melee': {
          if (ws.cooldown > 0 || dist > w.range + (tgt.radius - UNIT_RADIUS)) break;
          if (!this.unitCanSee(u, tgt.x, tgt.y)) break;
          ws.cooldown += w.fireInterval;
          u.facing = Math.atan2(dy, dx);
          this.addDamage(tid, milli(w.damage * mul), u.id);
          this.slashes.push({ from: u.id, to: tid });
          this.emit('fire', u.id, tid, 0);
          break;
        }
        case 'gun': {
          if (ws.cooldown > 0 || ws.ammo <= 0 || dist > w.range + tgt.radius) break;
          if (!this.unitCanSee(u, tgt.x, tgt.y)) break;
          const aimed = w.aimTime <= 0 || ws.aim >= 1 - 1e-9;
          if (!aimed && cmd?.holdFire) break;
          const spread = aimed ? w.spread : w.hipSpread;
          const rng = this.unitRng.get(u.id)!;
          // 単純な線形予測で偏差射撃
          const tFlight = dist / w.projectileSpeed;
          const ax = tgt.x + tgt.vx * tFlight - u.x;
          const ay = tgt.y + tgt.vy * tFlight - u.y;
          const base = Math.atan2(ay, ax);
          u.facing = base;
          const mx = u.x + Math.cos(base) * (u.radius + 2);
          const my = u.y + Math.sin(base) * (u.radius + 2);
          for (let p = 0; p < w.pellets; p++) {
            const a = base + (rng.next() * 2 - 1) * spread;
            this.spawnProjectile(u.id, u.id, u.team, mx, my, a, w.projectileSpeed, w.damage * mul, w.range * 1.1, u.weapon);
          }
          ws.ammo--;
          ws.cooldown += w.fireInterval;
          this.emit('fire', u.id, tid, aimed ? 1 : 0);
          if (ws.ammo <= 0) {
            ws.reloadTimer = w.reloadTime;
            ws.aim = 0;
          }
          break;
        }
        case 'beam': {
          if (ws.ammo <= 0 || dist > w.range + tgt.radius) break;
          if (!this.unitCanSee(u, tgt.x, tgt.y)) break;
          u.facing = Math.atan2(dy, dx);
          const sh = this.shieldBlockingBeam(u, tgt);
          if (sh) this.absorb(sh, milli(w.damage * dt * mul));
          else this.addDamage(tid, milli(w.damage * dt * mul), u.id);
          ws.ammo--;
          ws.beamTargetId = tid;
          this.beams.push({ from: u.id, to: tid, kind: 'laser' });
          if (ws.ammo <= 0) ws.reloadTimer = w.reloadTime;
          break;
        }
        default:
          break;
      }
    }

    // 設置物の行動(ID順)
    for (const d of this.deployables) {
      if (!d.alive) continue;
      const owner = this.unitById.get(d.ownerId)!;
      const w = WEAPONS[owner.weapon];
      d.ttl--;
      if (d.cooldown > 0) d.cooldown = Math.max(0, d.cooldown - dt);
      if (d.blindTicks > 0) d.blindTicks--;
      if (d.empTicks > 0) {
        d.empTicks--;
        continue;
      }
      if (d.kind === 'mine') {
        if (!d.armed) {
          d.armTimer -= dt;
          if (d.armTimer <= 1e-9) d.armed = true;
          continue;
        }
        const trig = this.units.some(
          (e) => e.alive && e.team !== d.team && Math.hypot(e.x - d.x, e.y - d.y) <= w.triggerRadius + e.radius,
        );
        if (trig) {
          d.alive = false;
          this.explosions.push({ x: d.x, y: d.y, r: w.blastRadius });
          this.emit('explode', d.id, null, 0);
          for (const e of this.units) {
            if (!e.alive || e.team === d.team) continue;
            const dist = Math.hypot(e.x - d.x, e.y - d.y);
            if (dist > w.blastRadius + e.radius) continue;
            if (!this.map.lineOfSight(d.x, d.y, e.x, e.y)) continue;
            const fall = 1 - 0.5 * Math.min(1, Math.max(0, dist - e.radius) / w.blastRadius);
            this.addDamage(e.id, milli(w.deployDamage * d.attackMul * fall), d.ownerId);
          }
        }
        continue;
      }
      // drone / turret: 最寄りの射線が通る敵主力機体を攻撃
      let best: UnitState | null = null;
      let bestD = Infinity;
      const searchR = d.kind === 'drone' ? DRONE_LEASH : w.deployRange;
      for (const e of this.units) {
        if (!e.alive || e.team === d.team) continue;
        const ref = d.kind === 'drone' ? owner : d;
        const dd = Math.hypot(e.x - ref.x, e.y - ref.y);
        if (dd > searchR) continue;
        const de = Math.hypot(e.x - d.x, e.y - d.y);
        if (de < bestD || (de === bestD && best && e.id < best.id)) {
          bestD = de;
          best = e;
        }
      }
      if (d.kind === 'drone') {
        let gx: number;
        let gy: number;
        if (best) {
          const ang = Math.atan2(d.y - best.y, d.x - best.x);
          gx = best.x + Math.cos(ang) * 95;
          gy = best.y + Math.sin(ang) * 95;
        } else {
          const n = parseInt(d.id.slice(d.id.lastIndexOf('drone') + 5), 10) || 0;
          gx = owner.x + (n % 2 === 0 ? -24 : 24);
          gy = owner.y - 22;
        }
        const ddx = gx - d.x;
        const ddy = gy - d.y;
        const dl = Math.hypot(ddx, ddy);
        if (dl > 1) {
          const s = Math.min(dl, DRONE_SPEED * dt);
          d.x = Math.max(4, Math.min(this.map.width - 4, d.x + (ddx / dl) * s));
          d.y = Math.max(4, Math.min(this.map.height - 4, d.y + (ddy / dl) * s));
        }
      }
      if (best && d.cooldown <= 0) {
        const dist = Math.hypot(best.x - d.x, best.y - d.y);
        if (dist <= w.deployRange + best.radius && this.unitCanSee(d, best.x, best.y)) {
          const rng = this.unitRng.get(owner.id)!;
          const ang = Math.atan2(best.y - d.y, best.x - d.x) + (rng.next() * 2 - 1) * 0.06;
          d.facing = ang;
          this.spawnProjectile(d.id, owner.id, d.team, d.x, d.y, ang, 560, w.deployDamage * d.attackMul, w.deployRange * 1.15, owner.weapon);
          d.cooldown += w.deployFireInterval;
        }
      }
    }

    // 弾の移動と命中(命中先は全機体の移動後の位置で判定。ダメージは集計のみ)
    const keep: ProjectileState[] = [];
    for (const p of this.projectiles) {
      const sp = Math.hypot(p.vx, p.vy);
      const step = Math.min(sp * dt, p.rangeLeft);
      const ex = p.x + (p.vx / sp) * step;
      const ey = p.y + (p.vy / sp) * step;
      const tw = this.map.raycast(p.x, p.y, ex, ey);
      let bestT = tw;
      let hitId: string | null = null;
      const segX = ex - p.x;
      const segY = ey - p.y;
      const segL2 = segX * segX + segY * segY;
      const testCircle = (id: string, cx: number, cy: number, r: number) => {
        // 線分と円の最初の交点
        const fx = p.x - cx;
        const fy = p.y - cy;
        const b = 2 * (fx * segX + fy * segY);
        const c = fx * fx + fy * fy - r * r;
        let t: number;
        if (c <= 0) t = 0;
        else {
          if (segL2 < 1e-9) return;
          const disc = b * b - 4 * segL2 * c;
          if (disc < 0) return;
          t = (-b - Math.sqrt(disc)) / (2 * segL2);
          if (t < 0 || t > 1) return;
        }
        if (t < bestT || (t === bestT && hitId !== null && id < hitId)) {
          bestT = t;
          hitId = id;
        }
      };
      for (const e of this.units) if (e.alive && e.team !== p.team) testCircle(e.id, e.x, e.y, e.radius);
      for (const d of this.deployables)
        if (d.alive && d.team !== p.team && d.kind !== 'mine') testCircle(d.id, d.x, d.y, DEPLOYABLE_RADIUS[d.kind]);
      for (const d of this.decoys) if (d.alive && d.team !== p.team) testCircle(d.id, d.x, d.y, DECOY_RADIUS);
      // 敵の障壁: 外から入ってくる弾を止める(内側から撃った弾は通す)
      let shieldHit: ShieldState | null = null;
      for (const sh of this.shields) {
        if (!sh.alive || sh.team === p.team || sh.empTicks > 0) continue;
        const fx = p.x - sh.x;
        const fy = p.y - sh.y;
        const c = fx * fx + fy * fy - sh.radius * sh.radius;
        if (c <= 0 || segL2 < 1e-9) continue;
        const bq = 2 * (fx * segX + fy * segY);
        const disc = bq * bq - 4 * segL2 * c;
        if (disc < 0) continue;
        const t = (-bq - Math.sqrt(disc)) / (2 * segL2);
        if (t < 0 || t > 1) continue;
        if (t < bestT || (t === bestT && shieldHit === null)) {
          bestT = t;
          shieldHit = sh;
        }
      }
      if (shieldHit) {
        this.absorb(shieldHit, p.damageMilli);
        continue;
      }
      if (hitId !== null) {
        this.addDamage(hitId, p.damageMilli, p.ownerUnitId);
        continue;
      }
      if (tw < 1) continue;
      p.x = ex;
      p.y = ey;
      p.rangeLeft -= step;
      if (p.rangeLeft > 0.5) keep.push(p);
    }
    this.projectiles = keep;

    this.updateGrenades();
    this.updateEffects();
    this.updateDecoys(cmds);
    this.updateShields();
  }

  // ------------------------------------------------------------------ 支援装備

  private nextItemId(ownerId: string, prefix: string): string {
    const k = `${ownerId}~${prefix}`;
    const n = (this.itemCounter.get(k) ?? 0) + 1;
    this.itemCounter.set(k, n);
    return `${ownerId}~${prefix}${n}`;
  }

  /** 投擲(使用回数・クールダウン・射程・妨害を検証) */
  private tryThrow(u: UnitState, item: ThrownItem, x: number, y: number, tag: string): boolean {
    const def = supportDef(u.support);
    if (!def || def.id !== item) return false;
    const ss = u.supportState;
    if (ss.uses <= 0 || ss.cooldown > 0 || u.blindTicks > 0 || u.weaponState.deployTimer > 0) return false;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
    let dx = x - u.x;
    let dy = y - u.y;
    let d = Math.hypot(dx, dy);
    if (d > def.throwRange) {
      dx *= def.throwRange / d;
      dy *= def.throwRange / d;
      d = def.throwRange;
    }
    const tx = Math.max(4, Math.min(this.map.width - 4, u.x + dx));
    const ty = Math.max(4, Math.min(this.map.height - 4, u.y + dy));
    ss.uses--;
    ss.cooldown = def.cooldown;
    u.weaponState.cooldown = Math.max(u.weaponState.cooldown, def.throwTime);
    if (d > 1) u.facing = Math.atan2(dy, dx);
    const logIndex = this.supportLog.length;
    this.supportLog.push({
      tick: this.tick,
      item,
      team: u.team,
      ownerId: u.id,
      tag: String(tag).slice(0, 32),
      x: tx,
      y: ty,
      detonateTick: null,
      blinded: 0,
      followupDamage: 0,
      fireDamage: 0,
      enemiesInside: 0,
      displaced: 0,
      screenLineSec: 0,
      decoyTargetSec: 0,
      decoyDamage: 0,
      empUnits: 0,
      empDeployables: 0,
      absorbed: 0,
    });
    this.grenades.push({
      id: this.nextItemId(u.id, 'g'),
      item,
      team: u.team,
      ownerId: u.id,
      x: u.x,
      y: u.y,
      sx: u.x,
      sy: u.y,
      tx,
      ty,
      remaining: Math.hypot(tx - u.x, ty - u.y),
      logIndex,
    });
    this.grenades.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    this.emit('throw', u.id, item, d);
    return true;
  }

  private updateGrenades(): void {
    if (this.grenades.length === 0) return;
    const keep: GrenadeState[] = [];
    for (const g of this.grenades) {
      const def = SUPPORT_ITEMS[g.item];
      const step = Math.min(def.throwSpeed * this.dt, g.remaining);
      const len = Math.hypot(g.tx - g.x, g.ty - g.y);
      let ex = g.tx;
      let ey = g.ty;
      if (len > 1e-6) {
        ex = g.x + ((g.tx - g.x) / len) * step;
        ey = g.y + ((g.ty - g.y) / len) * step;
      }
      // 壁に当たったら手前で止まって起爆
      const t = this.map.raycast(g.x, g.y, ex, ey);
      if (t < 1) {
        const back = Math.max(0, t - 4 / Math.max(1, step));
        g.x += (ex - g.x) * back;
        g.y += (ey - g.y) * back;
        this.detonate(g);
        continue;
      }
      g.x = ex;
      g.y = ey;
      g.remaining -= step;
      if (g.remaining <= 0.5) {
        this.detonate(g);
        continue;
      }
      keep.push(g);
    }
    this.grenades = keep;
  }

  private detonate(g: GrenadeState): void {
    const def = SUPPORT_ITEMS[g.item];
    const rec = this.supportLog[g.logIndex];
    rec.detonateTick = this.tick;
    rec.x = g.x;
    rec.y = g.y;
    this.emit('detonate', g.ownerId, g.item, 0);
    if (g.item === 'decoy') {
      // 投擲方向へしばらく進む(静止した的より機体らしく見せる)
      const dl = Math.hypot(g.tx - g.sx, g.ty - g.sy);
      const ux = dl > 1e-6 ? (g.tx - g.sx) / dl : 1;
      const uy = dl > 1e-6 ? (g.ty - g.sy) / dl : 0;
      const sp = def.driftSpeed ?? 0;
      const hp = milli(def.hp ?? 40);
      this.decoys.push({
        id: this.nextItemId(g.ownerId, 'd'),
        team: g.team,
        ownerId: g.ownerId,
        x: g.x,
        y: g.y,
        vx: ux * sp,
        vy: uy * sp,
        facing: Math.atan2(uy, ux),
        hpMilli: hp,
        maxHpMilli: hp,
        alive: true,
        revealed: false,
        ttl: Math.round(def.duration * this.tickRate),
        age: 0,
        logIndex: g.logIndex,
      });
      this.decoys.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      return;
    }
    if (g.item === 'emp') {
      this.flashes.push({ x: g.x, y: g.y, r: def.radius, team: g.team, kind: 'emp' });
      const full = Math.round(def.duration * this.tickRate);
      for (const u of this.units) {
        if (!u.alive || u.team === g.team) continue;
        if (Math.hypot(u.x - g.x, u.y - g.y) > def.radius + u.radius || !this.map.lineOfSight(g.x, g.y, u.x, u.y)) continue;
        u.empTicks = Math.max(u.empTicks, full);
        rec.empUnits++;
        this.emit('emp', g.ownerId, u.id, def.duration);
      }
      for (const d of this.deployables) {
        if (!d.alive || d.team === g.team) continue;
        if (Math.hypot(d.x - g.x, d.y - g.y) > def.radius || !this.map.lineOfSight(g.x, g.y, d.x, d.y)) continue;
        d.empTicks = Math.max(d.empTicks, full);
        rec.empDeployables++;
      }
      for (const sh of this.shields) {
        if (!sh.alive || sh.team === g.team) continue;
        if (Math.hypot(sh.x - g.x, sh.y - g.y) > def.radius + sh.radius) continue;
        sh.empTicks = Math.max(sh.empTicks, full);
        rec.empDeployables++;
      }
      return;
    }
    if (g.item === 'flash') {
      this.flashes.push({ x: g.x, y: g.y, r: def.radius, team: g.team });
      const R = def.radius;
      const minF = def.minBlindFrac ?? 0.4;
      const full = def.duration * this.tickRate;
      for (const u of this.units) {
        if (!u.alive || u.team === g.team) continue;
        const d = Math.hypot(u.x - g.x, u.y - g.y);
        if (d > R + u.radius || !this.canSee(g.x, g.y, u.x, u.y)) continue;
        let f = 1 - (1 - minF) * Math.min(1, d / R);
        // 炸裂点に背を向けていれば効果が弱い
        if (d > 1 && Math.cos(u.facing) * (g.x - u.x) + Math.sin(u.facing) * (g.y - u.y) < 0) f *= def.facingAwayMul ?? 0.6;
        const ticks = Math.round(full * f);
        if (ticks > u.blindTicks) {
          u.blindTicks = ticks;
          this.blindBy.set(u.id, g.logIndex);
        }
        rec.blinded++;
        this.emit('blind', g.ownerId, u.id, ticks / this.tickRate);
      }
      for (const d of this.deployables) {
        if (!d.alive || d.team === g.team || d.kind === 'mine') continue;
        const dd = Math.hypot(d.x - g.x, d.y - g.y);
        if (dd > R || !this.canSee(g.x, g.y, d.x, d.y)) continue;
        d.blindTicks = Math.max(d.blindTicks, Math.round(full * (1 - (1 - minF) * Math.min(1, dd / R))));
      }
      return;
    }
    const e: AreaEffectState = {
      id: this.nextItemId(g.ownerId, 'e'),
      kind: g.item === 'smoke' ? 'smoke' : 'fire',
      team: g.team,
      ownerId: g.ownerId,
      x: g.x,
      y: g.y,
      radius: def.radius,
      age: 0,
      ttl: Math.round(def.duration * this.tickRate),
      logIndex: g.logIndex,
    };
    if (e.kind === 'fire') {
      const inside = this.units.filter((u) => u.alive && u.team !== g.team && Math.hypot(u.x - g.x, u.y - g.y) <= def.radius).map((u) => u.id);
      rec.enemiesInside = inside.length;
      this.fireInside.set(g.logIndex, inside);
    }
    this.effects.push(e);
    this.effects.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  private updateEffects(): void {
    const burning = new Map<string, number>();
    const keep: AreaEffectState[] = [];
    for (const e of this.effects) {
      e.age++;
      const rec = this.supportLog[e.logIndex];
      if (e.kind === 'fire') {
        const def = SUPPORT_ITEMS.molotov;
        const per = milli((def.dps ?? 0) * this.dt);
        for (const u of this.units) {
          if (!u.alive || u.team === e.team) continue;
          if (Math.hypot(u.x - e.x, u.y - e.y) > e.radius + u.radius * 0.5) continue;
          this.addDamage(u.id, per, e.ownerId, true);
          rec.fireDamage += per / 1000;
          burning.set(u.id, e.logIndex);
        }
        for (const d of this.deployables) {
          if (!d.alive || d.team === e.team || d.kind === 'drone') continue;
          if (Math.hypot(d.x - e.x, d.y - e.y) > e.radius) continue;
          this.addDamage(d.id, per, e.ownerId, true);
          rec.fireDamage += per / 1000;
        }
        if (e.age === Math.round(1.5 * this.tickRate)) {
          for (const id of this.fireInside.get(e.logIndex) ?? []) {
            const u = this.unitById.get(id)!;
            if (u.alive && Math.hypot(u.x - e.x, u.y - e.y) > e.radius) rec.displaced++;
          }
        }
      } else if (e.age % 15 === 0) {
        // 遮蔽量の計測: 射程内で壁に遮られていない敵→味方の射線のうち、この煙が遮ったもの
        const r = this.effectRadius(e);
        let n = 0;
        for (const a of this.units) {
          if (!a.alive || a.team === e.team) continue;
          const wr = WEAPONS[a.weapon];
          if (wr.kind !== 'gun' && wr.kind !== 'beam') continue;
          for (const v of this.units) {
            if (!v.alive || v.team !== e.team) continue;
            const sx = v.x - a.x;
            const sy = v.y - a.y;
            const l2 = sx * sx + sy * sy;
            if (l2 > (wr.range + v.radius) ** 2 || l2 <= PERCEPTION.smokeCloseRange ** 2) continue;
            const t = Math.max(0, Math.min(1, ((e.x - a.x) * sx + (e.y - a.y) * sy) / l2));
            const dx = a.x + sx * t - e.x;
            const dy = a.y + sy * t - e.y;
            if (dx * dx + dy * dy >= r * r) continue;
            if (this.map.lineOfSight(a.x, a.y, v.x, v.y)) n++;
          }
        }
        rec.screenLineSec += n * 0.5;
      }
      if (e.age >= e.ttl) {
        this.fireInside.delete(e.logIndex);
        continue;
      }
      keep.push(e);
    }
    this.effects = keep;
    this.burningBy = burning;
  }

  /** デコイの移動・寿命・正体の露見(近距離で敵に見られる)・敵に狙われた時間の計測 */
  private updateDecoys(cmds: Record<TeamId, Map<string, UnitCommand>>): void {
    if (this.decoys.length === 0) return;
    const def = SUPPORT_ITEMS.decoy;
    const driftTicks = Math.round((def.driftTime ?? 0) * this.tickRate);
    const reveal = def.revealRange ?? 70;
    for (const d of this.decoys) {
      if (!d.alive) continue;
      d.age++;
      d.ttl--;
      if (d.age <= driftTicks && (d.vx !== 0 || d.vy !== 0)) {
        const p = this.map.resolveCircle(d.x + d.vx * this.dt, d.y + d.vy * this.dt, DECOY_RADIUS);
        if (Math.hypot(p.x - d.x, p.y - d.y) < Math.hypot(d.vx, d.vy) * this.dt * 0.3) d.vx = d.vy = 0;
        d.x = p.x;
        d.y = p.y;
      } else d.vx = d.vy = 0;
      const rec = this.supportLog[d.logIndex];
      for (const [, c] of cmds[otherTeam(d.team)]) if (c.targetId === d.id) rec.decoyTargetSec += this.dt;
      if (!d.revealed) {
        for (const e of this.units) {
          if (!e.alive || e.team === d.team) continue;
          if (Math.hypot(e.x - d.x, e.y - d.y) <= reveal && this.unitCanSee(e, d.x, d.y)) {
            d.revealed = true;
            this.emit('decoy_revealed', e.id, d.id, 0);
            break;
          }
        }
      }
    }
  }

  /** 追従型の障壁を展開した機体の位置へ動かす(移動の後、射撃の解決の前) */
  private syncShields(): void {
    if (this.shields.length === 0 || !MODULES.shield.follow) return;
    for (const sh of this.shields) {
      const o = this.unitById.get(sh.ownerId);
      if (sh.alive && o?.alive) {
        sh.x = o.x;
        sh.y = o.y;
      }
    }
  }

  private updateShields(): void {
    for (const sh of this.shields) {
      if (!sh.alive) continue;
      sh.age++;
      sh.ttl--;
      if (sh.empTicks > 0) sh.empTicks--;
    }
  }

  /** 障壁が射撃を止める(ダメージは集計し、破壊処理でまとめて適用) */
  private absorb(sh: ShieldState, amountMilli: number): void {
    this.pendingShield.set(sh.id, (this.pendingShield.get(sh.id) ?? 0) + amountMilli);
    this.supportLog[sh.logIndex].absorbed += amountMilli / 1000;
  }

  /** ビームの照射先が敵の障壁の中で、照射元が外なら障壁が受ける */
  private shieldBlockingBeam(u: UnitState, tgt: { x: number; y: number }): ShieldState | null {
    let best: ShieldState | null = null;
    for (const sh of this.shields) {
      if (!sh.alive || sh.team === u.team || sh.empTicks > 0) continue;
      const r2 = sh.radius * sh.radius;
      if ((tgt.x - sh.x) ** 2 + (tgt.y - sh.y) ** 2 > r2 || (u.x - sh.x) ** 2 + (u.y - sh.y) ** 2 <= r2) continue;
      if (!best || sh.id < best.id) best = sh;
    }
    return best;
  }

  /** シールドジェネレーター: 足元に障壁を張る */
  private tryShield(u: UnitState, tag: string): boolean {
    const def = moduleDef(u.module);
    if (!def || def.id !== 'shield') return false;
    const ms = u.moduleState;
    if (ms.uses <= 0 || ms.cooldown > 0 || u.empTicks > 0 || u.weaponState.deployTimer > 0) return false;
    ms.uses--;
    ms.cooldown = def.cooldown;
    u.weaponState.cooldown = Math.max(u.weaponState.cooldown, def.deployTime);
    const logIndex = this.supportLog.length;
    this.supportLog.push({
      tick: this.tick,
      item: 'shield',
      team: u.team,
      ownerId: u.id,
      tag: String(tag).slice(0, 32),
      x: u.x,
      y: u.y,
      detonateTick: this.tick,
      blinded: 0,
      followupDamage: 0,
      fireDamage: 0,
      enemiesInside: 0,
      displaced: 0,
      screenLineSec: 0,
      decoyTargetSec: 0,
      decoyDamage: 0,
      empUnits: 0,
      empDeployables: 0,
      absorbed: 0,
    });
    const hp = milli(def.hp);
    this.shields.push({
      id: this.nextItemId(u.id, 's'),
      team: u.team,
      ownerId: u.id,
      x: u.x,
      y: u.y,
      radius: def.radius,
      hpMilli: hp,
      maxHpMilli: hp,
      alive: true,
      ttl: Math.round(def.duration * this.tickRate),
      age: 0,
      empTicks: 0,
      logIndex,
    });
    this.shields.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    this.emit('shield_up', u.id, null, 0);
    return true;
  }

  private spawnDeployable(u: UnitState, w: WeaponDefinition): void {
    const kind = w.kind as DeployableKind;
    if (kind !== 'drone' && kind !== 'turret' && kind !== 'mine') return;
    if (this.activeDeployables(u.id, kind) >= w.maxActive) return;
    const n = (this.deployCounter.get(u.id) ?? 0) + 1;
    this.deployCounter.set(u.id, n);
    const hp = milli(w.deployableHp);
    const d: DeployableState = {
      id: `${u.id}:${kind}${n}`,
      kind,
      team: u.team,
      ownerId: u.id,
      x: u.x,
      y: u.y,
      hpMilli: hp,
      maxHpMilli: hp,
      alive: true,
      ttl: Math.round(w.lifetime * this.tickRate),
      cooldown: 0.3,
      armed: kind !== 'mine',
      armTimer: w.armTime,
      attackMul: w.scalesWithAttack ? u.attackMul : 1,
      facing: u.facing,
      blindTicks: 0,
      empTicks: 0,
    };
    this.deployables.push(d);
    this.deployables.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    this.emit('deploy', u.id, d.id, 0);
  }

  // ------------------------------------------------------------------ 破壊処理

  private applyDamage(): void {
    for (const i of this.order) {
      const u = this.units[i];
      const p = this.pendingUnit[i];
      if (u.alive && (p.dmg > 0 || p.heal > 0)) {
        u.stats.damageTaken += p.dmg / 1000;
        u.hpMilli = Math.min(u.maxHpMilli, u.hpMilli - p.dmg + p.heal);
        if (p.heal > 0) this.emit('heal', null, u.id, p.heal / 1000);
        if (u.hpMilli <= 0) {
          u.hpMilli = 0;
          u.alive = false;
          u.vx = u.vy = 0;
          u.stats.deathTick = this.tick;
          const killer = p.topSource ? this.unitById.get(p.topSource) : undefined;
          if (killer) killer.stats.kills++;
          this.emit('kill', p.topSource, u.id, 0);
        }
      }
      p.dmg = 0;
      p.heal = 0;
      p.topSource = null;
      p.topAmount = 0;
    }
    for (const d of this.deployables) {
      const p = this.pendingDep.get(d.id);
      if (d.alive && p && p.dmg > 0) {
        d.hpMilli -= p.dmg;
        if (d.hpMilli <= 0) {
          d.hpMilli = 0;
          d.alive = false;
          this.emit('deployable_destroyed', p.topSource, d.id, 0);
        }
      }
      // 寿命切れ / 子機は本体の破壊で停止
      if (d.alive && (d.ttl <= 0 || (d.kind === 'drone' && !this.unitById.get(d.ownerId)!.alive))) {
        d.alive = false;
        this.emit('deployable_destroyed', null, d.id, 1);
      }
    }
    this.pendingDep.clear();
    this.deployables = this.deployables.filter((d) => d.alive);
    // デコイ: 被弾で正体が分かる
    for (const d of this.decoys) {
      const dmg = this.pendingDecoy.get(d.id) ?? 0;
      if (d.alive && dmg > 0) {
        this.supportLog[d.logIndex].decoyDamage += Math.min(dmg, d.hpMilli) / 1000;
        d.hpMilli -= dmg;
        if (!d.revealed) {
          d.revealed = true;
          this.emit('decoy_revealed', null, d.id, 1);
        }
        if (d.hpMilli <= 0) {
          d.hpMilli = 0;
          d.alive = false;
        }
      }
      if (d.alive && d.ttl <= 0) d.alive = false;
    }
    this.pendingDecoy.clear();
    this.decoys = this.decoys.filter((d) => d.alive);
    for (const sh of this.shields) {
      const dmg = this.pendingShield.get(sh.id) ?? 0;
      if (sh.alive && dmg > 0) sh.hpMilli -= dmg;
      if (sh.alive && (sh.hpMilli <= 0 || sh.ttl <= 0)) {
        sh.hpMilli = Math.max(0, sh.hpMilli);
        sh.alive = false;
        this.emit('shield_down', sh.ownerId, sh.id, sh.hpMilli <= 0 ? 1 : 0);
      }
    }
    this.pendingShield.clear();
    this.shields = this.shields.filter((sh) => sh.alive);
  }

  // ------------------------------------------------------------------ 清掃

  private readonly scratchAmt = new Map<number, number>();

  private clean(): void {
    const cs = this.map.cellSize;
    const tickAmount = (rate: number) => Math.round(rate * this.dt * PROGRESS_FULL);
    for (const i of this.order) {
      const u = this.units[i];
      if (!u.alive) continue;
      const dist = Math.hypot(u.x - u.prevX, u.y - u.prevY);
      const K = Math.max(1, Math.ceil(dist / this.rules.cleanSampleSpacing));
      const total = tickAmount(u.cleanRate);
      const per = Math.floor(total / K);
      const R = u.cleanRadius;
      const R2 = R * R;
      const acc = this.scratchAmt;
      acc.clear();
      for (let k = 0; k < K; k++) {
        const t = (k + 0.5) / K;
        const sx = u.prevX + (u.x - u.prevX) * t;
        const sy = u.prevY + (u.y - u.prevY) * t;
        const amt = k === K - 1 ? total - per * (K - 1) : per;
        const c0 = Math.max(0, Math.floor((sx - R) / cs));
        const c1 = Math.min(this.map.cols - 1, Math.floor((sx + R) / cs));
        const r0 = Math.max(0, Math.floor((sy - R) / cs));
        const r1 = Math.min(this.map.rows - 1, Math.floor((sy + R) / cs));
        for (let r = r0; r <= r1; r++)
          for (let c = c0; c <= c1; c++) {
            const ci = r * this.map.cols + c;
            if (!this.territory.cleanable[ci]) continue;
            const cx = (c + 0.5) * cs;
            const cy = (r + 0.5) * cs;
            const ddx = cx - sx;
            const ddy = cy - sy;
            if (ddx * ddx + ddy * ddy > R2) continue;
            if (!this.map.lineOfSight(sx, sy, cx, cy)) continue;
            acc.set(ci, (acc.get(ci) ?? 0) + amt);
          }
      }
      const ti = teamIndex(u.team);
      let sum = 0;
      for (const [ci, amt] of acc) {
        this.territory.addContribution(ti, ci, amt, i);
        sum += amt;
      }
      u.stats.cleanContribution += sum / PROGRESS_FULL;
    }
    const cap = this.rules.teamContributionCapPerSec === null ? null : Math.round(this.rules.teamContributionCapPerSec * this.dt * PROGRESS_FULL);
    const decay = Math.round(this.rules.progressDecayPerSec * this.dt * PROGRESS_FULL);
    const res = this.territory.resolve(cap, decay);
    this.changedCells = res.changed;
    const cnt = [0, 0];
    for (let k = 0; k < res.changed.length; k++) {
      const ui = res.capturedBy[k];
      if (ui >= 0) this.units[ui].stats.cellsCaptured++;
      cnt[res.capturedTeam[k] - 1]++;
    }
    if (cnt[0] > 0) this.emit('capture', 'BLUE', null, cnt[0]);
    if (cnt[1] > 0) this.emit('capture', 'RED', null, cnt[1]);
  }

  // ------------------------------------------------------------------ 勝敗判定

  private checkVictory(): void {
    const aliveB = this.units.some((u) => u.alive && u.team === 'BLUE');
    const aliveR = this.units.some((u) => u.alive && u.team === 'RED');
    const wpct = this.setup.cumulativeWeightPct;
    const finalTick = this.tick >= this.totalTicks;
    if (this.setup.annihilationWin) {
      if (!aliveB && !aliveR) {
        const b = bothBreakdowns(this.score, wpct, this.tick);
        const w = scoreWinner(b);
        this.finish({ winner: w, reason: w ? 'mutual_annihilation' : 'draw', endTick: this.tick, early: !finalTick, scores: b });
        return;
      }
      if (!aliveB || !aliveR) {
        const b = bothBreakdowns(this.score, wpct, this.tick);
        this.finish({ winner: aliveB ? 'BLUE' : 'RED', reason: 'annihilation', endTick: this.tick, early: !finalTick, scores: b });
        return;
      }
    } else if (!aliveB && !aliveR && !finalTick && this.rules.fastForwardMutualWipe) {
      // 双方全滅(全滅勝利OFF): 占有状態を固定して残り時間を一括加算
      const rem = this.totalTicks - this.tick;
      this.score.cumulativeCellTicks[0] += this.territory.owned[0] * rem;
      this.score.cumulativeCellTicks[1] += this.territory.owned[1] * rem;
      this.tick = this.totalTicks;
      this.score.elapsedTicks = this.tick;
      this.timeline.push([this.tick, this.territory.share(0), this.territory.share(1)]);
    }
    if (this.tick >= this.totalTicks) {
      const b = bothBreakdowns(this.score, wpct, this.totalTicks);
      const w = scoreWinner(b);
      this.finish({ winner: w, reason: w ? 'score' : 'draw', endTick: this.tick, early: false, scores: b });
    }
  }

  private finish(r: BattleResult): void {
    this.result = r;
    if (this.timeline.length === 0 || this.timeline[this.timeline.length - 1][0] !== this.tick)
      this.timeline.push([this.tick, this.territory.share(0), this.territory.share(1)]);
    this.emit('end', r.winner, r.reason, r.endTick);
  }

  /** 現在の陣営の生存主力機体数 */
  aliveCount(team: TeamId): number {
    let n = 0;
    for (const u of this.units) if (u.alive && u.team === team) n++;
    return n;
  }

  enemyOf(team: TeamId): TeamId {
    return otherTeam(team);
  }
}
