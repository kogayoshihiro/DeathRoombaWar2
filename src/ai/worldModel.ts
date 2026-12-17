import { WEAPONS, weaponBurstDps, weaponSustainedDps } from '../data/weapons';
import { otherTeam, ownerOf, type TeamId, type UnitState, type Vec2 } from '../shared/types';
import type { Battle } from '../simulation/battle';
import type { GameMap } from '../simulation/gameMap';
import { projectedScoreIfEndedNow } from '../simulation/scoring';
import { NavGrid, navFor } from './navigation';
import { TeamPerception } from './perception';
import { SUPPORT_ITEMS } from '../data/equipment';

/** AIの粗い領域(得点予測・清掃区域分担用) */
export interface Region {
  idx: number;
  /** 歩行可能な代表点 */
  center: Vec2;
  cells: number[];
  total: number;
  neutral: number;
  own: number;
  enemy: number;
  /** 敵が挑戦中の自陣セル数 */
  threatened: number;
  /** 敵の到達見込み(0..1.5) */
  enemyArrival: number;
  /** 味方の存在(0..) */
  friendlyPresence: number;
  /** 保持確率の推定 */
  holdP: number;
  /** 平均危険度(dps) */
  danger: number;
}

export interface UnitMetrics {
  captureRate: number; // cells/s
  dps: number;
  range: number;
  preferredRange: number;
  speed: number;
  hp: number;
  maxHp: number;
  armed: boolean;
  value: number;
}

export const REGION_CELLS = 5;

/**
 * 距離場は危険度を含まないため両陣営で同一。同じtick・同じ位置の計算結果を共有して負荷を半減する
 * (キーは機体IDと位置。敵の最終確認位置から計算した場の共有は、同じ位置なら結果も同じなので情報漏れにならない)。
 */
const fieldCache = new WeakMap<Battle, { tick: number; fields: Map<string, Float32Array>; pool: Float32Array[] }>();
function sharedField(b: Battle, nav: NavGrid, u: UnitState): Float32Array {
  let c = fieldCache.get(b);
  if (!c) {
    c = { tick: -1, fields: new Map(), pool: [] };
    fieldCache.set(b, c);
  }
  if (c.tick !== b.tick) {
    c.tick = b.tick;
    c.fields = new Map();
  }
  const key = `${u.id}@${Math.round(u.x)},${Math.round(u.y)}`;
  let f = c.fields.get(key);
  if (!f) {
    f = nav.distanceField(u.x, u.y);
    c.fields.set(key, f);
  }
  return f;
}

/**
 * 陣営視点の世界モデル。チーム戦術AIの周期(0.5秒)で更新する。
 * 敵の情報は知覚(TeamPerception)を通したもの(視界内の位置・最終確認位置)だけを使う。
 * 味方の状態・占有状態・公開スコア・煙幕や炎の位置は公開情報として直接参照する。
 */
export class TeamWorld {
  readonly team: TeamId;
  readonly enemy: TeamId;
  readonly map: GameMap;
  readonly nav: NavGrid;
  readonly regions: Region[] = [];
  readonly regionOfCell: Int16Array;
  readonly regionCols: number;
  readonly regionRows: number;
  /** セルごとの危険度(敵の脅威dps) */
  readonly danger: Float32Array;
  /** 経路コスト用の正規化危険度 */
  readonly dangerNorm: Float32Array;
  readonly fields = new Map<string, Float32Array>();
  readonly metrics = new Map<string, UnitMetrics>();
  remaining = 0;
  /** 中立セル1つを獲得・保持した場合の価値(pt, 保持確率1) */
  cellValue = 0;
  vCellSec = 0;
  vCellEnd = 0;
  leadPts = 0;
  pWin = 0.5;
  /** 直近の占有変化(cells/s) [own, enemy] */
  trend: [number, number] = [0, 0];
  private shareHistory: { tick: number; own: number; enemy: number }[] = [];
  readonly ownOwner: number;
  readonly enemyOwner: number;
  readonly perception: TeamPerception;
  /** 知覚上の敵(最終確認位置の写し) */
  enemies: UnitState[] = [];

  constructor(battle: Battle, team: TeamId, shareInfo?: boolean, omniscient = false) {
    this.team = team;
    this.perception = new TeamPerception(team, shareInfo, omniscient);
    this.enemy = otherTeam(team);
    this.map = battle.map;
    this.nav = navFor(battle.map);
    this.ownOwner = ownerOf(team);
    this.enemyOwner = ownerOf(this.enemy);
    const m = this.map;
    this.regionCols = Math.ceil(m.cols / REGION_CELLS);
    this.regionRows = Math.ceil(m.rows / REGION_CELLS);
    this.regionOfCell = new Int16Array(m.cols * m.rows).fill(-1);
    for (let rr = 0; rr < this.regionRows; rr++)
      for (let rc = 0; rc < this.regionCols; rc++) {
        const cells: number[] = [];
        let sx = 0;
        let sy = 0;
        for (let r = rr * REGION_CELLS; r < Math.min(m.rows, (rr + 1) * REGION_CELLS); r++)
          for (let c = rc * REGION_CELLS; c < Math.min(m.cols, (rc + 1) * REGION_CELLS); c++) {
            const i = r * m.cols + c;
            if (!m.cleanable[i]) continue;
            cells.push(i);
            const p = m.cellCenter(i);
            sx += p.x;
            sy += p.y;
          }
        if (cells.length === 0) continue;
        const idx = this.regions.length;
        for (const i of cells) this.regionOfCell[i] = idx;
        const cx = sx / cells.length;
        const cy = sy / cells.length;
        const ni = this.nav.nearestWalkable(cx, cy);
        this.regions.push({
          idx,
          center: ni >= 0 ? m.cellCenter(ni) : { x: cx, y: cy },
          cells,
          total: cells.length,
          neutral: cells.length,
          own: 0,
          enemy: 0,
          threatened: 0,
          enemyArrival: 0,
          friendlyPresence: 0,
          holdP: 1,
          danger: 0,
        });
      }
    this.danger = new Float32Array(m.cols * m.rows);
    this.dangerNorm = new Float32Array(m.cols * m.rows);
  }

  regionAt(x: number, y: number): Region | null {
    const i = this.regionOfCell[this.map.cellIndexAt(x, y)];
    return i >= 0 ? this.regions[i] : null;
  }

  unitMetrics(b: Battle, u: UnitState): UnitMetrics {
    const w = WEAPONS[u.weapon];
    const R = u.cleanRadius;
    const c = Math.min(u.cleanRate, b.rules.teamContributionCapPerSec ?? Infinity);
    // 円形範囲を敷き詰めながら移動する清掃モデル: 面積/(滞在時間+移動時間)
    const area = 2.6 * R * R;
    const captureRate = area / (1 / c + (2 * R) / u.speed) / (this.map.cellSize * this.map.cellSize);
    let dps = 0;
    if (w.kind === 'gun') dps = weaponBurstDps(w) * u.attackMul * 0.62 * (w.magazine * w.fireInterval) / (w.magazine * w.fireInterval + w.reloadTime * 0.5);
    else if (w.kind === 'melee' || w.kind === 'beam') dps = weaponBurstDps(w) * u.attackMul * 0.85;
    else if (w.kind === 'drone' || w.kind === 'turret') dps = weaponSustainedDps(w) * u.attackMul;
    else if (w.kind === 'mine') dps = 8 * u.attackMul;
    const rem = Math.max(0, b.remainingSec);
    const hp = b.hp(u);
    let value = captureRate * Math.min(rem, 25) * this.cellValue * 0.5 + dps * Math.min(rem, 20) * 0.15 * (this.remainingFrac(b) * 0.5 + 0.5);
    if (w.kind === 'heal') value += w.damage * Math.min(rem, 20) * 0.15;
    value = Math.max(value, 5);
    return {
      captureRate,
      dps,
      range: w.kind === 'drone' ? 240 : w.kind === 'mine' ? 0 : w.range,
      preferredRange: w.preferredRange,
      speed: u.speed,
      hp,
      maxHp: b.maxHp(u),
      armed: w.kind !== 'none' && w.kind !== 'heal',
      value,
    };
  }

  remainingFrac(b: Battle): number {
    return b.totalTicks > 0 ? Math.max(0, (b.totalTicks - b.tick) / b.totalTicks) : 0;
  }

  update(b: Battle): void {
    const m = this.map;
    const N = Math.max(1, b.score.totalCells);
    const wc = b.setup.cumulativeWeightPct / 100;
    const wf = 1 - wc;
    const T = b.totalTicks / b.tickRate;
    this.remaining = b.remainingSec;
    this.vCellSec = (10000 * wc) / (N * T);
    this.vCellEnd = (10000 * wf) / N;
    this.cellValue = this.vCellSec * this.remaining + this.vCellEnd;

    // 占有トレンド
    const ti = this.team === 'BLUE' ? 0 : 1;
    const ei = 1 - ti;
    this.shareHistory.push({ tick: b.tick, own: b.score.ownedCells[ti], enemy: b.score.ownedCells[ei] });
    while (this.shareHistory.length > 1 && b.tick - this.shareHistory[0].tick > 90) this.shareHistory.shift();
    const h0 = this.shareHistory[0];
    const dtSec = Math.max(1 / 30, (b.tick - h0.tick) / b.tickRate);
    this.trend = [(b.score.ownedCells[ti] - h0.own) / dtSec, (b.score.ownedCells[ei] - h0.enemy) / dtSec];

    // 得点差の見込み(今の占有率+トレンドで外挿)
    const projOwn = projectedScoreIfEndedNow(b.score, ti as 0 | 1, b.setup.cumulativeWeightPct, b.totalTicks);
    const projEnemy = projectedScoreIfEndedNow(b.score, ei as 0 | 1, b.setup.cumulativeWeightPct, b.totalTicks);
    const trendPts = (this.trend[0] - this.trend[1]) * Math.min(this.remaining, 15) * 0.5 * (this.vCellSec * this.remaining * 0.5 + this.vCellEnd);
    this.leadPts = projOwn - projEnemy + trendPts;
    const scale = 250 + 1500 * this.remainingFrac(b);
    this.pWin = 1 / (1 + Math.exp(-this.leadPts / scale));

    // 機体の指標・距離場(味方は実際の状態、敵は知覚上の状態)
    this.perception.update(b);
    this.enemies = this.perception.enemies();
    this.fields.clear();
    this.metrics.clear();
    for (const u of b.units) {
      if (!u.alive || u.team !== this.team) continue;
      this.metrics.set(u.id, this.unitMetrics(b, u));
      this.fields.set(u.id, sharedField(b, this.nav, u));
    }
    for (const e of this.enemies) {
      this.metrics.set(e.id, this.unitMetrics(b, e));
      this.fields.set(e.id, sharedField(b, this.nav, e));
    }

    // 危険度マップ(敵の射程と射線。2x2セル単位で射線判定して展開)
    this.danger.fill(0);
    const enemies = this.enemies;
    const fires = b.effects.filter((e) => e.kind === 'fire' && e.team === this.enemy);
    // 味方の障壁: 外から入る射撃(弾・ビーム)を止める
    const myShields = b.shields.filter((sh) => sh.team === this.team && sh.alive && sh.empTicks === 0);
    const fireDps = SUPPORT_ITEMS.molotov.dps ?? 0;
    for (let r = 0; r < m.rows; r += 2)
      for (let c = 0; c < m.cols; c += 2) {
        const x = (c + 1) * m.cellSize;
        const y = (r + 1) * m.cellSize;
        let d = 0;
        for (const e of enemies) {
          const em = this.metrics.get(e.id)!;
          if (em.dps <= 0 || em.range <= 0) continue;
          const dist = Math.hypot(e.x - x, e.y - y);
          const reach = em.range + 16;
          const approach = reach + em.speed * 1.2;
          if (dist > approach) continue;
          // 煙幕で射線が切れていれば撃たれない(視界は公開の煙幕位置から判断)
          const los = b.canSee(e.x, e.y, x, y);
          let f = dist <= reach ? (los ? 1 : 0.3) : los ? 0.45 : 0.2;
          if (WEAPONS[e.weapon].kind === 'melee') f = dist <= reach + 20 ? 1 : 0.6 * (1 - (dist - reach) / (approach - reach + 1));
          else if (myShields.length) {
            for (const sh of myShields) {
              const r2 = sh.radius * sh.radius;
              if ((x - sh.x) ** 2 + (y - sh.y) ** 2 < r2 && (e.x - sh.x) ** 2 + (e.y - sh.y) ** 2 > r2) {
                f *= 0.15;
                break;
              }
            }
          }
          d += em.dps * f;
        }
        for (const dep of this.perception.deployables.values()) {
          const w = WEAPONS[b.unitById.get(dep.ownerId)!.weapon];
          const dist = Math.hypot(dep.x - x, dep.y - y);
          if (dep.kind === 'turret' && dist <= w.deployRange + 16 && b.canSee(dep.x, dep.y, x, y))
            d += (w.deployDamage / w.deployFireInterval) * dep.attackMul * 0.6;
          else if (dep.kind === 'mine' && dist <= w.blastRadius + 16) d += 45;
        }
        // 敵の炎上範囲(通過・滞在で継続ダメージ)
        for (const f of fires) if (Math.hypot(f.x - x, f.y - y) <= f.radius + 18) d += fireDps * 3;
        for (let rr = r; rr < Math.min(m.rows, r + 2); rr++)
          for (let cc = c; cc < Math.min(m.cols, c + 2); cc++) {
            const i = rr * m.cols + cc;
            this.danger[i] = d;
            this.dangerNorm[i] = Math.min(6, d / 25);
          }
      }

    // 領域統計
    const own = this.ownOwner;
    const en = this.enemyOwner;
    const t = b.territory;
    const allies = b.units.filter((u) => u.alive && u.team === this.team);
    for (const reg of this.regions) {
      let o = 0;
      let e = 0;
      let thr = 0;
      let dsum = 0;
      for (const i of reg.cells) {
        const ow = t.owner[i];
        if (ow === own) {
          o++;
          if (t.challenger[i] === en) thr++;
        } else if (ow === en) e++;
        dsum += this.danger[i];
      }
      reg.own = o;
      reg.enemy = e;
      reg.neutral = reg.total - o - e;
      reg.threatened = thr;
      reg.danger = dsum / reg.total;
      let arrival = 0;
      for (const en2 of enemies) {
        const f = this.fields.get(en2.id);
        const dd = f ? f[this.nav.nearestWalkable(reg.center.x, reg.center.y, 3)] ?? Infinity : Infinity;
        if (!Number.isFinite(dd)) continue;
        const tt = dd / Math.max(30, en2.speed);
        arrival += Math.exp(-tt / 6) * (this.metrics.get(en2.id)!.armed ? 1 : 0.6);
      }
      reg.enemyArrival = Math.min(1.5, arrival);
      let fr = 0;
      for (const a of allies) {
        const dd = Math.hypot(a.x - reg.center.x, a.y - reg.center.y);
        fr += Math.exp(-dd / 160) * (this.metrics.get(a.id)!.armed ? 1 : 0.5);
      }
      reg.friendlyPresence = fr;
      reg.holdP = Math.max(0.25, Math.min(1, 1 - 0.5 * reg.enemyArrival + 0.25 * Math.min(1, fr)));
    }
  }

  dangerAt(x: number, y: number): number {
    return this.danger[this.map.cellIndexAt(x, y)];
  }

  /** 機体 u から点への経路距離 */
  pathDist(unitId: string, x: number, y: number): number {
    const f = this.fields.get(unitId);
    if (!f) return Infinity;
    const i = this.nav.nearestWalkable(x, y, 3);
    return i >= 0 ? f[i] : Infinity;
  }
}
