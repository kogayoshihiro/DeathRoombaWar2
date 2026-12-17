import { MODULES, SUPPORT_ITEMS, type SupportItemDefinition } from '../data/equipment';
import { WEAPONS } from '../data/weapons';
import { ownerOf, type AbilityCommand, type ThrownItem, type UnitState, type Vec2 } from '../shared/types';
import type { Battle } from '../simulation/battle';
import type { TeamWorld } from './worldModel';

// =====================================================================================
// 支援装備の運用(チーム戦術AIの一部)。0.5秒ごとの戦術更新で「作戦」を立て、複数機で連携させる。
//  - 煙幕前進(smoke-push): 長射程の敵と味方の接近路の間に煙を張り、煙が広がってから前進・接近
//  - 閃光突入(flash-breach): 味方2機以上が交戦距離に入ってから閃光を投げ、妨害中に一斉に攻撃
//  - 焼夷排除(molotov-flush): 陣取る・清掃中・密集した敵に炎を置き、追い出された敵を味方が狙う
//  - 煙幕援護(smoke-cover): 対抗できない長射程の敵に撃たれている味方と敵の間に煙を張る
//  - 閃光防御(flash-defense): 近距離戦が不利な味方に迫る近接・短射程の敵を妨害
//  - 囮誘引(decoy-lure): 味方を撃っている敵の射界の、味方から離れた位置にデコイを置き、射撃を逸らす間に味方が攻める
//  - EMP減速(emp-slow): 距離を取ろうとする長射程の敵を鈍らせ、接近中の味方が追いつく
//  - EMP無力化(emp-disable): タレット・地雷・子機・シールド・電子武装の敵が固まる所を止め、その間に味方が攻める
//  - 障壁(shield-cover): 長射程の射撃を受ける味方(自機を含む)の位置にシールドを張る(特殊モジュール。作戦ではなく各機の判断)
// 投擲者は射程と射線(投擲物が壁に当たらないこと)を確保してから投げる。
// 過剰使用を避けるため、作戦ごとに成立条件(参加機数・影響する敵の数)と陣営内の再使用間隔を設ける。
// teamOps=false の比較用AIは連携せず、各機が自分の状況だけで使う(solo)。
// =====================================================================================

export type OpKind =
  | 'smoke-push'
  | 'smoke-cover'
  | 'flash-breach'
  | 'flash-defense'
  | 'molotov-flush'
  | 'molotov-deny'
  | 'decoy-lure'
  | 'emp-slow'
  | 'emp-disable'
  | 'shield-cover'
  | 'solo'
  | 'reactive';

export interface SupportOp {
  id: number;
  kind: OpKind;
  item: ThrownItem;
  thrower: string;
  point: Vec2;
  /** 作戦の主目標(敵) */
  targetId: string | null;
  /** 連携する味方(投擲者を含む場合がある) */
  members: string[];
  phase: 'stage' | 'throw' | 'thrown' | 'exec' | 'done';
  created: number;
  /** この tick までに投擲できなければ中止 */
  deadline: number;
  logIndex: number | null;
  thrownTick: number;
  execUntil: number;
  /** 効果を受ける見込みの敵 */
  affected: string[];
  value: number;
  /** 分析: 煙幕前進で、展開時と3秒後の味方→目標の平均距離 */
  distAtExec: number | null;
  distAfter: number | null;
  /** 分析: 作戦参加機の追撃ダメージ(実行中) */
  memberDamage: number;
  reason: string;
}

/** 分析用の作戦統計 */
export interface OpStats {
  planned: number;
  thrown: number;
  aborted: number;
  byKind: Record<string, { planned: number; thrown: number }>;
}

export interface PlannerHost {
  readonly battle: Battle;
  readonly world: TeamWorld | null;
  readonly team: UnitState['team'];
  actionOf(unitId: string): { type: string; targetId?: string } | null;
  forceEval(unitId: string): void;
}

const dist = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y);
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
/** 実験用: 作戦による攻撃評価の補正の強さ(ROOMBA_OPS_ATTACK_MOD、既定 1) */
const ATTACK_MOD_SCALE = Number((typeof process !== 'undefined' && process.env?.ROOMBA_OPS_ATTACK_MOD) || 1);
const MAX_ACTIVE_OPS = 2;
const KIND_GAP_SEC = 2.5;

export class SupportPlanner {
  readonly host: PlannerHost;
  readonly teamOps: boolean;
  ops: SupportOp[] = [];
  readonly history: SupportOp[] = [];
  readonly stats: OpStats = { planned: 0, thrown: 0, aborted: 0, byKind: {} };
  private nextId = 1;
  private lastStart = new Map<OpKind, number>();
  private shieldPlanned: { x: number; y: number; tick: number }[] = [];

  constructor(host: PlannerHost, teamOps: boolean) {
    this.host = host;
    this.teamOps = teamOps;
  }

  reset(): void {
    this.ops = [];
    this.lastStart.clear();
  }

  private get b(): Battle {
    return this.host.battle;
  }
  private get w(): TeamWorld {
    return this.host.world!;
  }

  private allies(): UnitState[] {
    return this.b.units.filter((u) => u.alive && u.team === this.host.team);
  }

  private carrierReady(u: UnitState, soon = 1): boolean {
    return u.alive && u.support !== 'none' && u.supportState.uses > 0 && u.supportState.cooldown <= soon && u.blindTicks === 0;
  }

  /** 投擲物が壁に当たらずに届くか */
  private clearThrow(from: Vec2, p: Vec2, def: SupportItemDefinition): boolean {
    return dist(from, p) <= def.throwRange - 4 && this.w.map.lineOfSight(from.x, from.y, p.x, p.y);
  }

  private snap(p: Vec2): Vec2 | null {
    const m = this.w.map;
    const x = clamp(p.x, 8, m.width - 8);
    const y = clamp(p.y, 8, m.height - 8);
    const i = this.w.nav.nearestWalkable(x, y, 2);
    return i >= 0 ? m.cellCenter(i) : null;
  }

  // ------------------------------------------------------------------ 計画(0.5秒ごと)

  plan(): void {
    const b = this.b;
    // 作戦の更新・終了
    for (const op of this.ops) {
      const t = b.unitById.get(op.thrower)!;
      if ((op.phase === 'stage' || op.phase === 'throw') && (!t.alive || b.tick > op.deadline || t.supportState.uses <= 0 || t.blindTicks > 0)) {
        op.phase = 'done';
        this.stats.aborted++;
      }
      if (op.phase === 'exec' && b.tick > op.execUntil) op.phase = 'done';
      if ((op.phase === 'stage' || op.phase === 'throw') && op.targetId && !this.w.perception.ghost(op.targetId) && op.kind !== 'smoke-cover') {
        op.phase = 'done';
        this.stats.aborted++;
      }
    }
    this.ops = this.ops.filter((op) => op.phase !== 'done');
    if (!this.teamOps) return;
    if (this.ops.length >= MAX_ACTIVE_OPS) return;
    const busy = new Set(this.ops.map((o) => o.thrower));
    const carriers = this.allies().filter((u) => this.carrierReady(u) && !busy.has(u.id));
    if (carriers.length === 0) return;
    let best: SupportOp | null = null;
    for (const c of carriers) {
      for (const op of this.generate(c)) {
        const last = this.lastStart.get(op.kind) ?? -1e9;
        if (b.tick - last < KIND_GAP_SEC * b.tickRate) continue;
        if (this.ops.some((o) => o.targetId && o.targetId === op.targetId && o.item === op.item)) continue;
        if (!best || op.value > best.value) best = op;
      }
    }
    if (best) this.start(best);
  }

  private start(op: SupportOp): void {
    op.id = this.nextId++;
    this.ops.push(op);
    this.history.push(op);
    this.lastStart.set(op.kind, this.b.tick);
    this.stats.planned++;
    const k = (this.stats.byKind[op.kind] ??= { planned: 0, thrown: 0 });
    k.planned++;
    for (const m of op.members) this.host.forceEval(m);
  }

  private newOp(kind: OpKind, item: ThrownItem, thrower: UnitState, point: Vec2, targetId: string | null, members: string[], value: number, reason: string, phase: SupportOp['phase'] = 'throw', waitSec = 2.5): SupportOp {
    return {
      id: 0,
      kind,
      item,
      thrower: thrower.id,
      point,
      targetId,
      members,
      phase,
      created: this.b.tick,
      deadline: this.b.tick + Math.round(waitSec * this.b.tickRate),
      logIndex: null,
      thrownTick: -1,
      execUntil: 0,
      affected: [],
      value,
      distAtExec: null,
      distAfter: null,
      memberDamage: 0,
      reason,
    };
  }

  /** 投擲者が投擲位置まで移動するのにかかる時間の見込み */
  private reachSec(c: UnitState, p: Vec2, def: SupportItemDefinition): number {
    const d = dist(c, p);
    if (d <= def.throwRange - 10) return 0;
    return (d - def.throwRange + 20) / Math.max(30, c.speed);
  }

  private generate(c: UnitState): SupportOp[] {
    switch (c.support) {
      case 'smoke':
        return [...this.genSmokePush(c), ...this.genSmokeCover(c)];
      case 'flash':
        return [...this.genFlashBreach(c), ...this.genFlashDefense(c)];
      case 'molotov':
        return this.genMolotov(c);
      case 'decoy':
        return this.genDecoy(c);
      case 'emp':
        return [...this.genEmpSlow(c), ...this.genEmpDisable(c)];
      default:
        return [];
    }
  }

  /** 目標の射線のうち煙が遮る割合(味方の現在位置と、目標へ向かう途中の位置で評価) */
  private coverage(t: Vec2, members: UnitState[], p: Vec2, r: number): number {
    let s = 0;
    for (const m of members) {
      let blocked = 0;
      const samples = [0, 0.35, 0.65];
      for (const f of samples) {
        const q = { x: m.x + (t.x - m.x) * f, y: m.y + (t.y - m.y) * f };
        if (dist(q, t) < 40) continue;
        const sx = q.x - t.x;
        const sy = q.y - t.y;
        const l2 = sx * sx + sy * sy;
        const tt = clamp(((p.x - t.x) * sx + (p.y - t.y) * sy) / l2, 0, 1);
        const dx = t.x + sx * tt - p.x;
        const dy = t.y + sy * tt - p.y;
        if (dx * dx + dy * dy < r * r) blocked++;
      }
      s += blocked / samples.length;
    }
    return s;
  }

  private genSmokePush(c: UnitState): SupportOp[] {
    const w = this.w;
    const b = this.b;
    const def = SUPPORT_ITEMS.smoke;
    const out: SupportOp[] = [];
    const allies = this.allies();
    for (const t of w.perception.enemies()) {
      if (w.perception.ageSec(t.id, b) > 1.5) continue;
      const tm = w.metrics.get(t.id) ?? w.unitMetrics(b, t);
      if (tm.dps <= 0 || tm.range < 200) continue;
      // 前進する味方: 射程で劣る(または同等の)武装機。清掃機は援護対象として数える
      const pushers = allies.filter((a) => {
        const am = w.metrics.get(a.id);
        if (!am || !am.armed || a.blindTicks > 0) return false;
        if (am.range > tm.range + 30) return false;
        const pd = w.pathDist(a.id, t.x, t.y);
        return Number.isFinite(pd) && pd < 650;
      });
      const covered = allies.filter((a) => {
        const am = w.metrics.get(a.id);
        return am && !am.armed && dist(a, t) < tm.range + 120;
      });
      const group = [...pushers, ...covered];
      if (pushers.length === 0 || group.length < 2) continue;
      const exposed = group.filter((a) => dist(a, t) < tm.range + 160).length;
      if (exposed === 0) continue;
      const cx = group.reduce((s, a) => s + a.x, 0) / group.length;
      const cy = group.reduce((s, a) => s + a.y, 0) / group.length;
      const base = Math.atan2(cy - t.y, cx - t.x);
      let bestP: Vec2 | null = null;
      let bestCov = 0;
      // 目標に近いほど広い角度を遮れるが、投擲役が射程に入るまで前に出ると撃たれる
      // 煙を目標の上に置くと、煙の中で至近距離の撃ち合いになる(単発火力の高い長射程が有利)。
      // 煙の向こう側の縁から味方の射程内に出られる距離に置く
      const minRange = Math.min(...pushers.map((a) => w.metrics.get(a.id)!.range));
      for (const [f, da] of [
        [160, 0],
        [200, 0],
        [240, 0],
        [290, 0],
        [200, 0.35],
        [200, -0.35],
      ] as const) {
        const p0 = { x: t.x + Math.cos(base + da) * f, y: t.y + Math.sin(base + da) * f };
        const p = this.snap(p0);
        if (!p || dist(p, t) < def.radius + 60 || dist(p, t) - def.radius * 0.6 > minRange) continue;
        if (this.reachSec(c, p, def) > 0.6) continue;
        let cov = this.coverage(t, group, p, def.radius * 0.9);
        // 投擲役が目標の射程内まで出る必要があるなら割り引く
        if (this.reachSec(c, p, def) > 0 && dist(c, t) - (dist(c, p) - def.throwRange) < tm.range + 20) cov *= 0.6;
        if (cov > bestCov) {
          bestCov = cov;
          bestP = p;
        }
      }
      if (!bestP || bestCov < 1.2) continue;
      const value = bestCov * tm.dps * 4 + (exposed * 10);
      out.push(
        this.newOp('smoke-push', 'smoke', c, bestP, t.id, pushers.map((a) => a.id), value, `長射程${t.id}の射線${bestCov.toFixed(1)}本分を遮断して${pushers.length}機で前進`),
      );
    }
    return out;
  }

  private genSmokeCover(c: UnitState): SupportOp[] {
    const w = this.w;
    const b = this.b;
    const def = SUPPORT_ITEMS.smoke;
    const out: SupportOp[] = [];
    for (const v of this.allies()) {
      const vm = w.metrics.get(v.id);
      if (!vm) continue;
      const danger = w.dangerAt(v.x, v.y);
      if (danger < 20) continue;
      // 対抗できない長射程の脅威
      let threat: UnitState | null = null;
      let td = Infinity;
      for (const e of w.perception.enemies()) {
        if (!w.perception.contact(e.id)?.visible) continue;
        const em = w.metrics.get(e.id) ?? w.unitMetrics(b, e);
        if (em.dps <= 0 || em.range < 200) continue;
        const d = dist(v, e);
        if (d > em.range + 20 || d < 120) continue;
        if (vm.armed && vm.range > em.range - 60) continue;
        if (!b.canSee(e.x, e.y, v.x, v.y)) continue;
        if (d < td) {
          td = d;
          threat = e;
        }
      }
      if (!threat) continue;
      const f = Math.min(80, td * 0.4);
      const p = this.snap({ x: v.x + ((threat.x - v.x) / td) * f, y: v.y + ((threat.y - v.y) / td) * f });
      if (!p || this.reachSec(c, p, def) > 0.5) continue;
      const pd = clamp((danger * 4) / Math.max(1, vm.hp), 0, 1);
      const value = vm.value * pd;
      if (value < 15) continue;
      out.push(this.newOp('smoke-cover', 'smoke', c, p, threat.id, [v.id], value, `${v.id}を長射程${threat.id}から遮蔽`, 'throw', 1.2));
    }
    return out;
  }

  private genFlashBreach(c: UnitState): SupportOp[] {
    const w = this.w;
    const b = this.b;
    const def = SUPPORT_ITEMS.flash;
    const out: SupportOp[] = [];
    const allies = this.allies();
    for (const e of w.perception.enemies()) {
      const ct = w.perception.contact(e.id);
      if (!ct || b.tick - ct.lastSeenTick > 10) continue;
      const p = this.snap({ x: e.x + e.vx * 0.4, y: e.y + e.vy * 0.4 });
      if (!p) continue;
      if (this.reachSec(c, p, def) > 2) continue;
      const blinded = w.perception.enemies().filter((o) => dist(o, p) <= def.radius * 0.85 && b.canSee(p.x, p.y, o.x, o.y));
      if (blinded.length === 0) continue;
      // 妨害時間内に交戦できる味方
      const window = def.duration * 0.6;
      const members = allies.filter((a) => {
        const am = w.metrics.get(a.id);
        if (!am || !am.armed || am.dps <= 0 || a.blindTicks > 0) return false;
        const pd = w.pathDist(a.id, e.x, e.y);
        return Number.isFinite(pd) && (pd - am.range * 0.9) / am.speed <= window + 1.5;
      });
      if (members.length < 2) continue;
      const dps = members.reduce((s, a) => s + (w.metrics.get(a.id)?.dps ?? 0), 0);
      let value = 0;
      for (const o of blinded) {
        const om = w.metrics.get(o.id) ?? w.unitMetrics(b, o);
        value += om.value * clamp((dps * def.duration * 0.7) / Math.max(1, om.hp), 0, 1) + om.dps * def.duration;
      }
      if (value < 25) continue;
      const op = this.newOp('flash-breach', 'flash', c, p, e.id, members.map((a) => a.id), value, `${members.length}機で${e.id}周辺${blinded.length}機に突入`, 'stage', 3.5);
      op.affected = blinded.map((o) => o.id);
      out.push(op);
    }
    return out;
  }

  private genFlashDefense(c: UnitState): SupportOp[] {
    const w = this.w;
    const b = this.b;
    const def = SUPPORT_ITEMS.flash;
    const out: SupportOp[] = [];
    for (const e of w.perception.enemies()) {
      if (!w.perception.contact(e.id)?.visible) continue;
      const em = w.metrics.get(e.id) ?? w.unitMetrics(b, e);
      if (!em.armed || em.range > 160) continue;
      for (const v of this.allies()) {
        const vm = w.metrics.get(v.id);
        if (!vm || dist(v, e) > 150) continue;
        if (vm.armed && vm.dps * vm.hp > em.dps * em.hp * 0.9) continue; // 自力で勝てる
        if (this.reachSec(c, e, def) > 0.3 || !this.clearThrow(c, e, def)) continue;
        const value = vm.value * 0.8 + em.dps * def.duration;
        out.push(this.newOp('flash-defense', 'flash', c, { x: e.x, y: e.y }, e.id, [v.id], value, `${v.id}に迫る${e.id}を妨害`, 'throw', 1));
        break;
      }
    }
    return out;
  }

  private genMolotov(c: UnitState): SupportOp[] {
    const w = this.w;
    const b = this.b;
    const def = SUPPORT_ITEMS.molotov;
    const out: SupportOp[] = [];
    const enemies = w.perception.enemies();
    const allies = this.allies();
    for (const e of enemies) {
      const ct = w.perception.contact(e.id);
      if (!ct || b.tick - ct.lastSeenTick > 15) continue;
      const em = w.metrics.get(e.id) ?? w.unitMetrics(b, e);
      const sp = Math.hypot(e.vx, e.vy);
      const flight = dist(c, e) / def.throwSpeed;
      const p = this.snap({ x: e.x + e.vx * flight, y: e.y + e.vy * flight });
      if (!p || this.reachSec(c, p, def) > 1.5) continue;
      const cluster = enemies.filter((o) => dist(o, p) <= def.radius + 8);
      const camping = sp < 30 && em.range >= 200;
      const onOurFloor = b.territory.owner[w.map.cellIndexAt(e.x, e.y)] === ownerOf(this.host.team) && em.captureRate > 0.5;
      const slow = sp < Math.max(30, em.speed * 0.45);
      if (!(camping || cluster.length >= 2 || (onOurFloor && slow))) continue;
      // 炎で受けるダメージ(逃げるまでの時間)と、追い出しの価値
      const stay = camping ? 2.2 : 1.2;
      let value = 0;
      for (const o of cluster) {
        const om = w.metrics.get(o.id) ?? w.unitMetrics(b, o);
        value += ((def.dps ?? 0) * stay / Math.max(1, om.hp)) * om.value;
      }
      if (camping) value += em.dps * 3;
      if (onOurFloor) value += em.captureRate * w.cellValue * 3;
      const members = allies.filter((a) => {
        const am = w.metrics.get(a.id);
        return am && am.armed && am.dps > 0 && dist(a, p) < am.range + 120;
      });
      value *= 1 + 0.25 * Math.min(2, members.length);
      if (value < 20) continue;
      const kind: OpKind = onOurFloor && !camping ? 'molotov-deny' : 'molotov-flush';
      const op = this.newOp(kind, 'molotov', c, p, e.id, members.map((a) => a.id), value, `${camping ? '陣取る' : cluster.length >= 2 ? '密集した' : '自陣を清掃中の'}${e.id}を炎で排除`, 'throw', 1.5);
      op.affected = cluster.map((o) => o.id);
      out.push(op);
    }
    return out;
  }

  /** 敵 e から味方が撃たれているか(射程内・射線あり) */
  private threatened(e: UnitState, allies: UnitState[]): UnitState[] {
    const em = this.w.metrics.get(e.id) ?? this.w.unitMetrics(this.b, e);
    return allies.filter((a) => dist(a, e) <= em.range + 30 && this.b.canSee(e.x, e.y, a.x, a.y));
  }

  private genDecoy(c: UnitState): SupportOp[] {
    const w = this.w;
    const b = this.b;
    const def = SUPPORT_ITEMS.decoy;
    const out: SupportOp[] = [];
    const allies = this.allies();
    for (const e of w.perception.enemies()) {
      if (!w.perception.contact(e.id)?.visible) continue;
      const em = w.metrics.get(e.id) ?? w.unitMetrics(b, e);
      if (!em.armed || em.dps <= 0 || em.range < 120) continue;
      const hit = this.threatened(e, allies);
      if (hit.length === 0) continue;
      // 敵の射界の中で、味方から離れた位置(敵から見て味方と別方向)
      const cx = hit.reduce((sum, a) => sum + a.x, 0) / hit.length;
      const cy = hit.reduce((sum, a) => sum + a.y, 0) / hit.length;
      const base = Math.atan2(cy - e.y, cx - e.x);
      let best: Vec2 | null = null;
      let bestS = -Infinity;
      for (const da of [0.7, -0.7, 1.1, -1.1]) {
        for (const f of [0.55, 0.75]) {
          const p = this.snap({ x: e.x + Math.cos(base + da) * em.range * f, y: e.y + Math.sin(base + da) * em.range * f });
          if (!p || !this.clearThrow(c, p, def) || !b.canSee(e.x, e.y, p.x, p.y)) continue;
          const sep = Math.min(...hit.map((a) => dist(a, p)));
          if (sep < 110) continue;
          // 敵が近い方を狙いやすい(最寄りの目標を選ぶAIほど騙されやすい)
          const sc = sep * 0.3 - dist(e, p) * 0.5;
          if (sc > bestS) {
            bestS = sc;
            best = p;
          }
        }
      }
      if (!best) continue;
      const members = allies.filter((a) => {
        const am = w.metrics.get(a.id);
        return am && am.armed && am.dps > 0 && dist(a, e) < am.range + 160;
      });
      const value = em.dps * 3 + hit.length * 12 + members.length * 8;
      if (value < 30) continue;
      out.push(this.newOp('decoy-lure', 'decoy', c, best, e.id, members.map((a) => a.id), value, `${e.id}の射撃を囮に逸らし${members.length}機で攻撃`, 'throw', 1.2));
    }
    return out;
  }

  private genEmpSlow(c: UnitState): SupportOp[] {
    const w = this.w;
    const b = this.b;
    const def = SUPPORT_ITEMS.emp;
    const out: SupportOp[] = [];
    const allies = this.allies();
    for (const e of w.perception.enemies()) {
      const ct = w.perception.contact(e.id);
      if (!ct?.visible) continue;
      const em = w.metrics.get(e.id) ?? w.unitMetrics(b, e);
      if (!em.armed || em.range < 200) continue;
      // 射程で劣り、まだ届かない距離から詰めようとしている味方
      const closers = allies.filter((a) => {
        const am = w.metrics.get(a.id);
        if (!am || !am.armed || am.range >= em.range - 40) return false;
        const d = dist(a, e);
        return d > am.range && d < am.range + 260;
      });
      if (closers.length === 0) continue;
      const flight = dist(c, e) / def.throwSpeed;
      const p = this.snap({ x: e.x + e.vx * flight, y: e.y + e.vy * flight });
      if (!p || this.reachSec(c, p, def) > 0.4 || !this.clearThrow(c, p, def)) continue;
      const hitN = w.perception.enemies().filter((o) => dist(o, p) <= def.radius * 0.85).length;
      const value = em.value * 0.35 + em.dps * def.duration * 0.6 + closers.length * 10 + (hitN - 1) * 15;
      if (value < 30) continue;
      const op = this.newOp('emp-slow', 'emp', c, p, e.id, closers.map((a) => a.id), value, `距離を取る${e.id}を減速し${closers.length}機で接近`, 'throw', 1);
      op.affected = [e.id];
      out.push(op);
    }
    return out;
  }

  private genEmpDisable(c: UnitState): SupportOp[] {
    const w = this.w;
    const b = this.b;
    const def = SUPPORT_ITEMS.emp;
    // 電子装備の位置と価値
    const pts: { p: Vec2; v: number; id: string }[] = [];
    for (const d of w.perception.deployables.values()) pts.push({ p: d, v: d.kind === 'turret' ? 30 : 15, id: d.id });
    for (const e of w.perception.enemies()) {
      if (!w.perception.contact(e.id)?.visible) continue;
      const k = WEAPONS[e.weapon].kind;
      if (e.weapon === 'laser' || k === 'heal' || k === 'drone' || k === 'turret' || k === 'mine') pts.push({ p: e, v: 18, id: e.id });
    }
    for (const sh of b.shields) if (sh.team !== this.host.team && sh.alive) pts.push({ p: sh, v: 35, id: sh.id });
    if (pts.length === 0) return [];
    let best: { p: Vec2; v: number; ids: string[] } | null = null;
    for (const cand of pts) {
      const p = this.snap(cand.p);
      if (!p || this.reachSec(c, p, def) > 0.6) continue;
      const inside = pts.filter((q) => dist(q.p, p) <= def.radius * 0.85);
      const v = inside.reduce((sum, q) => sum + q.v, 0);
      if (!best || v > best.v) best = { p, v, ids: inside.map((q) => q.id) };
    }
    if (!best || best.v < 35) return [];
    const allies = this.allies();
    const members = allies.filter((a) => {
      const am = w.metrics.get(a.id);
      return am && am.armed && am.dps > 0 && dist(a, best!.p) < am.range + 140;
    });
    if (members.length === 0) return [];
    const value = best.v * (1 + 0.2 * Math.min(3, members.length));
    const op = this.newOp('emp-disable', 'emp', c, best.p, null, members.map((a) => a.id), value, `電子装備${best.ids.length}件を停止して${members.length}機で攻撃`, 'throw', 1.2);
    op.affected = best.ids;
    return [op];
  }

  /** 特殊モジュール(シールド)の展開判断。長射程の射撃を受けている味方(自機を含む)を守る */
  shieldCommand(u: UnitState): AbilityCommand {
    if (u.module !== 'shield' || u.moduleState.uses <= 0 || u.moduleState.cooldown > 0 || u.empTicks > 0) return null;
    const w = this.w;
    const b = this.b;
    const def = MODULES.shield;
    // 既に味方の障壁の中・同じtickに近くの味方が張るなら張らない
    if (b.shields.some((sh) => sh.team === u.team && sh.alive && dist(sh, u) < sh.radius * 0.7)) return null;
    if (this.shieldPlanned.some((p) => p.tick === b.tick && dist(p, u) < def.radius)) return null;
    const near = this.allies().filter((a) => dist(a, u) <= def.radius * 0.85);
    let protectedN = 0;
    let threat = 0;
    for (const a of near) {
      for (const e of w.perception.enemies()) {
        if (!w.perception.contact(e.id)?.visible) continue;
        const k = WEAPONS[e.weapon].kind;
        if (k !== 'gun' && k !== 'beam') continue;
        const em = w.metrics.get(e.id) ?? w.unitMetrics(b, e);
        const d = dist(a, e);
        // 障壁の外から撃ってくる敵だけが対象(近すぎる敵は中に入ってくる)
        if (d < def.radius + 40 || d > em.range + 20 || !b.canSee(e.x, e.y, a.x, a.y)) continue;
        threat += em.dps;
        protectedN++;
        break;
      }
    }
    if (protectedN === 0) return null;
    const dangerNow = w.dangerAt(u.x, u.y);
    const value = threat * 2 + protectedN * 12 + dangerNow * 0.3;
    if (value < 45) return null;
    this.stats.planned++;
    this.stats.thrown++;
    const k = (this.stats.byKind['shield-cover'] ??= { planned: 0, thrown: 0 });
    k.planned++;
    k.thrown++;
    this.shieldPlanned = this.shieldPlanned.filter((p) => p.tick === b.tick);
    this.shieldPlanned.push({ x: u.x, y: u.y, tick: b.tick });
    return { type: 'shield', tag: 'shield-cover' };
  }

  // ------------------------------------------------------------------ 実行(毎tick)

  /** 作戦の進行(投擲・着弾の検出)。毎tick、機体の行動決定より前に呼ぶ */
  tick(): void {
    const b = this.b;
    for (const op of this.ops) {
      if (op.phase === 'stage') {
        // 突入役が交戦距離に入ったら投擲へ
        const tgt = op.targetId ? this.w.perception.ghost(op.targetId) : null;
        if (!tgt) continue;
        let ready = 0;
        for (const id of op.members) {
          const m = b.unitById.get(id);
          const mm = this.w.metrics.get(id);
          if (!m?.alive || !mm) continue;
          if (dist(m, tgt) <= mm.range * 1.05 + 20) ready++;
        }
        if (ready >= Math.min(2, op.members.length) || b.tick > op.deadline - 20) {
          op.phase = 'throw';
          op.point = this.snap({ x: tgt.x + tgt.vx * 0.3, y: tgt.y + tgt.vy * 0.3 }) ?? op.point;
        }
      }
      if (op.phase === 'thrown' && op.logIndex === null) {
        // シミュレーション側の使用記録を探す(同tickに他機も投げ得るため所有者とtickで照合)
        for (let i = b.supportLog.length - 1; i >= 0; i--) {
          const r = b.supportLog[i];
          if (r.tick < op.thrownTick) break;
          if (r.ownerId === op.thrower) {
            op.logIndex = i;
            break;
          }
        }
        if (op.logIndex === null && b.tick - op.thrownTick > 2) {
          op.phase = 'throw'; // 投擲が受理されなかった
          this.stats.thrown--;
          this.stats.byKind[op.kind].thrown--;
        }
      }
      if (op.phase === 'thrown' && op.logIndex !== null) {
        const rec = b.supportLog[op.logIndex];
        if (rec.detonateTick !== null) {
          const def = SUPPORT_ITEMS[op.item];
          op.phase = 'exec';
          const bloom = op.item === 'smoke' ? Math.round((def.bloomTime ?? 0.5) * b.tickRate) : 0;
          const frac = op.item === 'flash' ? 0.9 : op.item === 'molotov' ? 0.6 : op.item === 'decoy' ? 0.5 : op.item === 'emp' ? 0.9 : 0.85;
          op.execUntil = b.tick + Math.round(def.duration * b.tickRate * frac) + bloom;
          op.point = { x: rec.x, y: rec.y };
          const t = op.targetId ? this.w.perception.ghost(op.targetId) : null;
          if (t && op.kind === 'smoke-push') op.distAtExec = this.meanDist(op.members, t);
          for (const m of op.members) this.host.forceEval(m);
        }
      }
      if (op.phase === 'exec' && op.kind === 'smoke-push' && op.distAfter === null && op.distAtExec !== null && b.tick >= op.execUntil - Math.round(SUPPORT_ITEMS.smoke.duration * b.tickRate * 0.85) + 90) {
        const t = op.targetId ? b.unitById.get(op.targetId) : null;
        op.distAfter = t ? this.meanDist(op.members, t) : op.distAtExec;
      }
    }
  }

  private meanDist(ids: string[], t: Vec2): number {
    let s = 0;
    let n = 0;
    for (const id of ids) {
      const m = this.b.unitById.get(id);
      if (!m?.alive) continue;
      s += dist(m, t);
      n++;
    }
    return n ? s / n : 0;
  }

  /** 投擲コマンド(作戦の投擲者 or 単独使用) */
  throwCommand(u: UnitState): AbilityCommand {
    const b = this.b;
    if (!this.carrierReady(u, 0) || u.supportState.cooldown > 0) return null;
    const def = SUPPORT_ITEMS[u.support as ThrownItem];
    const op = this.ops.find((o) => o.thrower === u.id && o.phase === 'throw');
    if (op) {
      if (!this.clearThrow(u, op.point, def)) return null;
      op.phase = 'thrown';
      op.thrownTick = b.tick;
      this.stats.thrown++;
      this.stats.byKind[op.kind].thrown++;
      return { type: 'throw', item: op.item, x: op.point.x, y: op.point.y, tag: op.kind };
    }
    if (this.teamOps) {
      // 作戦に組み込まれていない機体は、目前の脅威に対してだけ反射的に使う(作戦の邪魔をしない)
      if (this.ops.some((o) => o.thrower === u.id || (o.members.includes(u.id) && o.phase !== 'exec'))) return null;
      if (this.ops.some((o) => o.item === u.support && o.phase !== 'done' && this.b.tick - o.created < 3 * this.b.tickRate)) return null;
      return this.soloThrow(u, def, true);
    }
    return this.soloThrow(u, def, false);
  }

  /** 連携なしの単独使用(比較用AI) */
  private soloThrow(u: UnitState, def: SupportItemDefinition, reactive: boolean): AbilityCommand {
    const w = this.w;
    const tag = reactive ? 'reactive' : 'solo';
    let near: UnitState | null = null;
    let nd = Infinity;
    for (const e of w.perception.enemies(u.id)) {
      if (!w.perception.sees(u.id, e.id)) continue;
      const d = dist(u, e);
      if (d < nd) {
        nd = d;
        near = e;
      }
    }
    if (!near || nd > def.throwRange - 10) return null;
    let p: Vec2 | null = null;
    if (reactive) {
      // 反射的使用は自分が実際に危ない時だけ(過剰使用の抑制)
      const um = w.metrics.get(u.id);
      if (!um || w.dangerAt(u.x, u.y) < 20 || um.hp > um.maxHp * 0.75) return null;
      if (def.id === 'molotov' && nd > 160) return null;
    }
    if (def.id === 'smoke') {
      if (w.dangerAt(u.x, u.y) < 20) return null;
      const f = Math.min(80, nd * 0.4);
      p = this.snap({ x: u.x + ((near.x - u.x) / nd) * f, y: u.y + ((near.y - u.y) / nd) * f });
    } else if (def.id === 'flash' || def.id === 'emp') {
      if (nd > 220) return null;
      p = { x: near.x, y: near.y };
    } else if (def.id === 'decoy') {
      // 自分から横へ離れた位置に置く
      if (w.dangerAt(u.x, u.y) < 20) return null;
      const ang = Math.atan2(near.y - u.y, near.x - u.x) + Math.PI / 2;
      p = this.snap({ x: u.x + Math.cos(ang) * 140, y: u.y + Math.sin(ang) * 140 });
    } else {
      p = { x: near.x + near.vx * (nd / def.throwSpeed), y: near.y + near.vy * (nd / def.throwSpeed) };
    }
    if (!p || !this.clearThrow(u, p, def)) return null;
    this.stats.planned++;
    this.stats.thrown++;
    const k = (this.stats.byKind[tag] ??= { planned: 0, thrown: 0 });
    k.planned++;
    k.thrown++;
    return { type: 'throw', item: def.id, x: p.x, y: p.y, tag };
  }

  /** 投擲者・連携機の移動目標の上書き */
  moveOverride(u: UnitState): { goal: Vec2; speedF: number; attackTarget: string | null } | null {
    const b = this.b;
    for (const op of this.ops) {
      if (op.thrower === u.id && (op.phase === 'throw' || op.phase === 'stage')) {
        const def = SUPPORT_ITEMS[op.item];
        if (op.phase === 'stage') break;
        if (this.clearThrow(u, op.point, def)) return null;
        return { goal: op.point, speedF: 1, attackTarget: null };
      }
    }
    for (const op of this.ops) {
      if (!op.members.includes(u.id)) continue;
      const tgt = op.targetId ? this.w.perception.ghost(op.targetId) ?? b.unitById.get(op.targetId) ?? null : null;
      if (op.kind === 'flash-breach' && op.phase === 'stage' && tgt) {
        // 交戦距離の外にいる突入役は目標へ寄せる(射程内では通常の位置取りに任せる。足を止めると撃たれる)
        const mm = this.w.metrics.get(u.id);
        if (mm && dist(u, tgt) > mm.range * 1.05 + 20) return { goal: { x: tgt.x, y: tgt.y }, speedF: 1, attackTarget: tgt.id };
      }
      if (op.kind === 'smoke-push' && (op.phase === 'throw' || op.phase === 'thrown') && tgt && op.thrower !== u.id) {
        // 煙が広がるまでは目標の射程の外で待つ(射程内にいれば足を止めて撃ち合う)
        const tm = this.w.metrics.get(tgt.id);
        if (tm && dist(u, tgt) < tm.range + 60 && dist(u, tgt) > tm.range - 10) return { goal: { x: u.x, y: u.y }, speedF: 0, attackTarget: null };
      }
      if (op.kind === 'smoke-push' && op.phase === 'exec' && tgt) {
        // 煙の中を通って接近する: 煙より遠くにいる間は煙へ向かう
        // 煙の中心の目標側(向こう側の縁の手前)まで進み、そこから射程内の目標を撃つ
        const r = SUPPORT_ITEMS.smoke.radius * 0.45;
        const dpt = Math.max(1, dist(op.point, tgt));
        const exit = { x: op.point.x + ((tgt.x - op.point.x) / dpt) * r, y: op.point.y + ((tgt.y - op.point.y) / dpt) * r };
        if (dist(u, tgt) > dist(exit, tgt) + 10 && dist(u, exit) > 18) return { goal: exit, speedF: 1, attackTarget: tgt.id };
      }
    }
    return null;
  }

  /** 攻撃評価への補正(作戦の目標・妨害中の敵) */
  attackMod(u: UnitState, e: UnitState): { bonus: number; riskMul: number } {
    const r = this.attackModRaw(u, e);
    if (ATTACK_MOD_SCALE === 1) return r;
    return { bonus: r.bonus * ATTACK_MOD_SCALE, riskMul: 1 - (1 - r.riskMul) * ATTACK_MOD_SCALE };
  }

  private attackModRaw(u: UnitState, e: UnitState): { bonus: number; riskMul: number } {
    let bonus = 0;
    let riskMul = 1;
    for (const op of this.ops) {
      if (op.phase !== 'exec' && !(op.kind === 'flash-breach' && op.phase !== 'done')) continue;
      const member = op.members.includes(u.id);
      if (op.item === 'flash' && op.phase === 'exec' && op.logIndex !== null && dist(e, op.point) <= SUPPORT_ITEMS.flash.radius) {
        // 妨害中(見込み)の敵: 反撃が弱い
        riskMul = Math.min(riskMul, 0.3);
        bonus += member ? 60 : 25;
      } else if (op.kind === 'flash-breach' && member && e.id === op.targetId) {
        bonus += 25;
      } else if (op.kind === 'smoke-push' && member && e.id === op.targetId) {
        riskMul = Math.min(riskMul, 0.5);
        bonus += 40;
      } else if (op.item === 'molotov' && op.phase === 'exec' && (op.affected.includes(e.id) || e.id === op.targetId)) {
        bonus += member ? 35 : 15;
        riskMul = Math.min(riskMul, 0.8);
      } else if (op.kind === 'decoy-lure' && op.phase === 'exec' && e.id === op.targetId) {
        // 目標が囮を撃っている間に攻める
        bonus += member ? 35 : 15;
        riskMul = Math.min(riskMul, 0.6);
      } else if (op.item === 'emp' && op.phase === 'exec' && (op.affected.includes(e.id) || e.id === op.targetId)) {
        bonus += member ? 40 : 15;
        riskMul = Math.min(riskMul, 0.7);
      }
    }
    return { bonus, riskMul };
  }

  /** デバッグ表示用 */
  opLabel(unitId: string): string | null {
    for (const op of this.ops) {
      if (op.thrower === unitId) return `${op.kind}(${op.phase}) 投擲`;
      if (op.members.includes(unitId)) return `${op.kind}(${op.phase}) 連携`;
    }
    return null;
  }
}
