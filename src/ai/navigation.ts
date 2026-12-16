import type { Vec2 } from '../shared/types';
import type { GameMap } from '../simulation/gameMap';

const SQRT2 = Math.SQRT2;
const DIRS: [number, number, number][] = [
  [1, 0, 1],
  [-1, 0, 1],
  [0, 1, 1],
  [0, -1, 1],
  [1, 1, SQRT2],
  [1, -1, SQRT2],
  [-1, 1, SQRT2],
  [-1, -1, SQRT2],
];

/** 最小ヒープ(ノード番号と優先度) */
class Heap {
  private ids: number[] = [];
  private pri: number[] = [];
  get size(): number {
    return this.ids.length;
  }
  clear(): void {
    this.ids.length = 0;
    this.pri.length = 0;
  }
  push(id: number, p: number): void {
    const ids = this.ids;
    const pri = this.pri;
    let i = ids.length;
    ids.push(id);
    pri.push(p);
    while (i > 0) {
      const par = (i - 1) >> 1;
      if (pri[par] < p || (pri[par] === p && ids[par] <= id)) break;
      ids[i] = ids[par];
      pri[i] = pri[par];
      i = par;
    }
    ids[i] = id;
    pri[i] = p;
  }
  pop(): number {
    const ids = this.ids;
    const pri = this.pri;
    const top = ids[0];
    const lastId = ids.pop()!;
    const lastP = pri.pop()!;
    if (ids.length > 0) {
      let i = 0;
      const n = ids.length;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        let mp = lastP;
        let mid = lastId;
        if (l < n && (pri[l] < mp || (pri[l] === mp && ids[l] < mid))) {
          m = l;
          mp = pri[l];
          mid = ids[l];
        }
        if (r < n && (pri[r] < mp || (pri[r] === mp && ids[r] < mid))) {
          m = r;
        }
        if (m === i) break;
        ids[i] = ids[m];
        pri[i] = pri[m];
        i = m;
      }
      ids[i] = lastId;
      pri[i] = lastP;
    }
    return top;
  }
}

/**
 * ナビゲーショングリッド。床セルと同じ解像度のノードを持ち、
 * 機体が通れない幅1セルの隙間は辺を張らない。壁際はコストを上乗せして中央寄りの経路を選ぶ。
 */
export class NavGrid {
  readonly map: GameMap;
  readonly cols: number;
  readonly rows: number;
  readonly walkable: Uint8Array;
  readonly baseCost: Float32Array;
  private readonly heap = new Heap();
  private readonly g: Float32Array;
  private readonly from: Int32Array;
  private readonly closed: Uint8Array;
  /** 隣接ノード(8方向, -1=なし)と移動長 */
  private readonly adj: Int32Array;
  private readonly adjLen: Float32Array;

  constructor(map: GameMap) {
    this.map = map;
    this.cols = map.cols;
    this.rows = map.rows;
    const n = this.cols * this.rows;
    this.walkable = new Uint8Array(n);
    this.baseCost = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      this.walkable[i] = map.cleanable[i];
      this.baseCost[i] = map.clearance[i] < map.unitRadius + 1 ? 1.6 : 1;
    }
    this.g = new Float32Array(n);
    this.from = new Int32Array(n);
    this.closed = new Uint8Array(n);
    this.adj = new Int32Array(n * 8).fill(-1);
    this.adjLen = new Float32Array(n * 8);
    for (let i = 0; i < n; i++) {
      if (!this.walkable[i]) continue;
      const c = i % this.cols;
      const r = (i - c) / this.cols;
      DIRS.forEach(([dc, dr, len], k) => {
        if (!this.canStep(c, r, dc, dr)) return;
        this.adj[i * 8 + k] = (r + dr) * this.cols + (c + dc);
        this.adjLen[i * 8 + k] = len;
      });
    }
  }

  private ok(c: number, r: number): boolean {
    return c >= 0 && r >= 0 && c < this.cols && r < this.rows && this.walkable[r * this.cols + c] === 1;
  }

  /** (c,r) から方向 (dc,dr) へ移動可能か */
  canStep(c: number, r: number, dc: number, dr: number): boolean {
    const nc = c + dc;
    const nr = r + dr;
    if (!this.ok(nc, nr)) return false;
    if (dc !== 0 && dr !== 0) {
      // 斜め: 角を切らない
      return this.ok(c + dc, r) && this.ok(c, r + dr);
    }
    // 直交: 通路幅が2セル以上あること
    if (dc !== 0) return (this.ok(c, r - 1) && this.ok(nc, r - 1)) || (this.ok(c, r + 1) && this.ok(nc, r + 1));
    return (this.ok(c - 1, r) && this.ok(c - 1, nr)) || (this.ok(c + 1, r) && this.ok(c + 1, nr));
  }

  nodeAt(x: number, y: number): number {
    return this.map.cellIndexAt(x, y);
  }

  /** 最寄りの歩行可能ノード */
  nearestWalkable(x: number, y: number, maxRing = 8): number {
    const cs = this.map.cellSize;
    const c0 = Math.min(this.cols - 1, Math.max(0, Math.floor(x / cs)));
    const r0 = Math.min(this.rows - 1, Math.max(0, Math.floor(y / cs)));
    if (this.walkable[r0 * this.cols + c0] && this.map.clearance[r0 * this.cols + c0] >= this.map.unitRadius) return r0 * this.cols + c0;
    let best = -1;
    let bestD = Infinity;
    for (let ring = 0; ring <= maxRing; ring++) {
      for (let r = r0 - ring; r <= r0 + ring; r++)
        for (let c = c0 - ring; c <= c0 + ring; c++) {
          if (Math.max(Math.abs(r - r0), Math.abs(c - c0)) !== ring) continue;
          if (!this.ok(c, r)) continue;
          const i = r * this.cols + c;
          const p = this.map.cellCenter(i);
          // 壁際より中央寄りを優先
          const d = Math.hypot(p.x - x, p.y - y) + (this.map.clearance[i] < this.map.unitRadius ? 12 : 0);
          if (d < bestD) {
            bestD = d;
            best = i;
          }
        }
      if (best >= 0 && ring >= 1) break;
    }
    if (best < 0 && this.walkable[r0 * this.cols + c0]) return r0 * this.cols + c0;
    return best;
  }

  /**
   * A* 経路探索。danger は追加コスト(ノード別、省略可)。到達不能なら null。
   */
  findPath(sx: number, sy: number, gx: number, gy: number, danger?: Float32Array | null, dangerWeight = 0): Vec2[] | null {
    const start = this.nearestWalkable(sx, sy);
    const goal = this.nearestWalkable(gx, gy);
    if (start < 0 || goal < 0) return null;
    if (start === goal) return [{ x: gx, y: gy }];
    const cols = this.cols;
    const g = this.g;
    const closed = this.closed;
    g.fill(Infinity);
    closed.fill(0);
    this.from.fill(-1);
    const heap = this.heap;
    heap.clear();
    const gc = goal % cols;
    const gr = (goal - gc) / cols;
    const h = (i: number) => {
      const c = i % cols;
      const r = (i - c) / cols;
      const dx = Math.abs(c - gc);
      const dy = Math.abs(r - gr);
      return Math.max(dx, dy) + (SQRT2 - 1) * Math.min(dx, dy);
    };
    g[start] = 0;
    heap.push(start, h(start));
    let found = false;
    let guard = 0;
    while (heap.size > 0 && guard++ < 20000) {
      const cur = heap.pop();
      if (closed[cur]) continue;
      closed[cur] = 1;
      if (cur === goal) {
        found = true;
        break;
      }
      for (let k = cur * 8, ke = k + 8; k < ke; k++) {
        const nb = this.adj[k];
        if (nb < 0 || closed[nb]) continue;
        const len = this.adjLen[k];
        let cost = len * this.baseCost[nb];
        if (danger && dangerWeight > 0) cost += len * dangerWeight * danger[nb];
        const ng = g[cur] + cost;
        if (ng < g[nb]) {
          g[nb] = ng;
          this.from[nb] = cur;
          heap.push(nb, ng + h(nb));
        }
      }
    }
    if (!found) return null;
    const nodes: number[] = [];
    for (let cur = goal; cur !== -1; cur = this.from[cur]) nodes.push(cur);
    nodes.reverse();
    const pts = nodes.map((i) => this.map.cellCenter(i));
    pts[pts.length - 1] = this.map.isStandable(gx, gy) ? { x: gx, y: gy } : pts[pts.length - 1];
    return this.smooth({ x: sx, y: sy }, pts);
  }

  /** 視線が通る範囲で経由点を間引く(機体半径分の太さで判定) */
  smooth(start: Vec2, pts: Vec2[]): Vec2[] {
    const out: Vec2[] = [];
    let anchor = start;
    let i = 0;
    const r = this.map.unitRadius - 1;
    while (i < pts.length) {
      let j = pts.length - 1;
      while (j > i && !this.map.sweepClear(anchor.x, anchor.y, pts[j].x, pts[j].y, r)) j--;
      out.push(pts[j]);
      anchor = pts[j];
      i = j + 1;
    }
    return out;
  }

  /**
   * 1点からの経路距離場(ワールド単位)。到達不能は Infinity。
   */
  distanceField(sx: number, sy: number, out?: Float32Array, danger?: Float32Array | null, dangerWeight = 0): Float32Array {
    const n = this.cols * this.rows;
    const dist = out ?? new Float32Array(n);
    dist.fill(Infinity);
    const start = this.nearestWalkable(sx, sy);
    if (start < 0) return dist;
    const cs = this.map.cellSize;
    const heap = this.heap;
    heap.clear();
    dist[start] = 0;
    heap.push(start, 0);
    const done = this.closed;
    done.fill(0);
    while (heap.size > 0) {
      const cur = heap.pop();
      if (done[cur]) continue;
      done[cur] = 1;
      for (let k = cur * 8, ke = k + 8; k < ke; k++) {
        const nb = this.adj[k];
        if (nb < 0 || done[nb]) continue;
        const len = this.adjLen[k];
        let cost = len * cs;
        if (danger && dangerWeight > 0) cost += len * cs * dangerWeight * danger[nb];
        const nd = dist[cur] + cost;
        if (nd < dist[nb]) {
          dist[nb] = nd;
          heap.push(nb, nd);
        }
      }
    }
    return dist;
  }

  /** 距離場から点への距離(ワールド単位) */
  distanceTo(field: Float32Array, x: number, y: number): number {
    const i = this.nearestWalkable(x, y, 3);
    if (i < 0) return Infinity;
    return field[i];
  }
}

const navCache = new WeakMap<GameMap, NavGrid>();
export function navFor(map: GameMap): NavGrid {
  let n = navCache.get(map);
  if (!n) {
    n = new NavGrid(map);
    navCache.set(map, n);
  }
  return n;
}
