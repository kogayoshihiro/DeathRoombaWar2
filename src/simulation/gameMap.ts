import type { MapDefinition, Rect, TeamId, Vec2 } from '../shared/types';

/**
 * マップの実行時表現。壁はセル境界に整列した矩形で、セル単位の solid グリッドに展開する。
 * 射線・壁越し清掃判定・衝突はこのグリッドを用いる(描画ピクセルとは独立)。
 */
export class GameMap {
  readonly def: MapDefinition;
  readonly cellSize: number;
  readonly cols: number;
  readonly rows: number;
  readonly width: number;
  readonly height: number;
  /** 壁セル */
  readonly solid: Uint8Array;
  /** 清掃可能セル(非壁かつスポーンから到達可能) */
  readonly cleanable: Uint8Array;
  readonly cleanableCount: number;
  /** セル中心から最寄りの壁/外周までの距離 */
  readonly clearance: Float32Array;
  readonly spawnSlots: Record<TeamId, Vec2[]>;
  readonly unitRadius: number;

  constructor(def: MapDefinition) {
    this.def = def;
    this.cellSize = def.cellSize;
    this.cols = Math.round(def.width / def.cellSize);
    this.rows = Math.round(def.height / def.cellSize);
    this.width = def.width;
    this.height = def.height;
    this.unitRadius = def.navigation.unitRadius;
    const n = this.cols * this.rows;
    this.solid = new Uint8Array(n);
    for (const w of def.walls) {
      const c0 = Math.floor(w.x / this.cellSize);
      const r0 = Math.floor(w.y / this.cellSize);
      const c1 = Math.ceil((w.x + w.w) / this.cellSize);
      const r1 = Math.ceil((w.y + w.h) / this.cellSize);
      for (let r = Math.max(0, r0); r < Math.min(this.rows, r1); r++)
        for (let c = Math.max(0, c0); c < Math.min(this.cols, c1); c++) this.solid[r * this.cols + c] = 1;
    }
    // 到達可能領域: BLUE スポーン中心から非壁セルを4近傍で塗る
    this.cleanable = new Uint8Array(n);
    const sp = def.spawns.BLUE;
    const start = this.cellIndexAt(sp.x + sp.w / 2, sp.y + sp.h / 2);
    const stack = [start];
    this.cleanable[start] = 1;
    while (stack.length) {
      const i = stack.pop()!;
      const c = i % this.cols;
      const r = (i - c) / this.cols;
      const nb = [
        [c + 1, r],
        [c - 1, r],
        [c, r + 1],
        [c, r - 1],
      ];
      for (const [nc, nr] of nb) {
        if (nc < 0 || nr < 0 || nc >= this.cols || nr >= this.rows) continue;
        const j = nr * this.cols + nc;
        if (this.solid[j] || this.cleanable[j]) continue;
        this.cleanable[j] = 1;
        stack.push(j);
      }
    }
    let cnt = 0;
    for (let i = 0; i < n; i++) cnt += this.cleanable[i];
    this.cleanableCount = cnt;

    this.clearance = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const p = this.cellCenter(i);
      this.clearance[i] = this.solid[i] ? 0 : this.distanceToSolid(p.x, p.y);
    }
    this.spawnSlots = { BLUE: this.makeSlots('BLUE'), RED: this.makeSlots('RED') };
  }

  private makeSlots(team: TeamId): Vec2[] {
    const r = this.def.spawns[team];
    const facingRight = r.x + r.w / 2 < this.width / 2;
    const cols = [r.x + r.w * 0.3, r.x + r.w * 0.7];
    const front = facingRight ? cols[1] : cols[0];
    const back = facingRight ? cols[0] : cols[1];
    const rowsY = [0, 1, 2, 3].map((k) => r.y + r.h * ((k + 0.5) / 4));
    const order = [1, 2, 0, 3];
    const out: Vec2[] = [];
    for (const x of [front, back]) for (const k of order) out.push({ x, y: rowsY[k] });
    return out;
  }

  cellIndexAt(x: number, y: number): number {
    const c = Math.min(this.cols - 1, Math.max(0, Math.floor(x / this.cellSize)));
    const r = Math.min(this.rows - 1, Math.max(0, Math.floor(y / this.cellSize)));
    return r * this.cols + c;
  }

  cellCenter(i: number): Vec2 {
    const c = i % this.cols;
    const r = (i - c) / this.cols;
    return { x: (c + 0.5) * this.cellSize, y: (r + 0.5) * this.cellSize };
  }

  isSolidCell(c: number, r: number): boolean {
    if (c < 0 || r < 0 || c >= this.cols || r >= this.rows) return true;
    return this.solid[r * this.cols + c] === 1;
  }

  isSolidAt(x: number, y: number): boolean {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return true;
    return this.solid[Math.floor(y / this.cellSize) * this.cols + Math.floor(x / this.cellSize)] === 1;
  }

  /** 点から最寄りの壁セル/外周までの距離 */
  distanceToSolid(x: number, y: number, maxR = 96): number {
    let best = Math.min(x, y, this.width - x, this.height - y);
    const cs = this.cellSize;
    const c0 = Math.floor((x - maxR) / cs);
    const c1 = Math.floor((x + maxR) / cs);
    const r0 = Math.floor((y - maxR) / cs);
    const r1 = Math.floor((y + maxR) / cs);
    for (let r = r0; r <= r1; r++)
      for (let c = c0; c <= c1; c++) {
        if (c < 0 || r < 0 || c >= this.cols || r >= this.rows) continue;
        if (!this.solid[r * this.cols + c]) continue;
        const nx = Math.max(c * cs, Math.min(x, (c + 1) * cs));
        const ny = Math.max(r * cs, Math.min(y, (r + 1) * cs));
        const d = Math.hypot(x - nx, y - ny);
        if (d < best) best = d;
      }
    return best;
  }

  /**
   * 線分 (x0,y0)-(x1,y1) と壁の最初の交差位置を t∈[0,1] で返す(交差なしは 1)。
   * Amanatides-Woo のグリッド走査。
   */
  raycast(x0: number, y0: number, x1: number, y1: number): number {
    const cs = this.cellSize;
    const dx = x1 - x0;
    const dy = y1 - y0;
    let c = Math.floor(x0 / cs);
    let r = Math.floor(y0 / cs);
    if (this.isSolidCell(c, r)) return 0;
    const cEnd = Math.floor(x1 / cs);
    const rEnd = Math.floor(y1 / cs);
    const stepC = dx > 0 ? 1 : -1;
    const stepR = dy > 0 ? 1 : -1;
    const tDeltaC = dx !== 0 ? Math.abs(cs / dx) : Infinity;
    const tDeltaR = dy !== 0 ? Math.abs(cs / dy) : Infinity;
    let tMaxC = dx !== 0 ? ((dx > 0 ? (c + 1) * cs : c * cs) - x0) / dx : Infinity;
    let tMaxR = dy !== 0 ? ((dy > 0 ? (r + 1) * cs : r * cs) - y0) / dy : Infinity;
    let guard = 0;
    while (c !== cEnd || r !== rEnd) {
      if (guard++ > 512) break;
      let t: number;
      if (tMaxC < tMaxR) {
        t = tMaxC;
        tMaxC += tDeltaC;
        c += stepC;
      } else {
        t = tMaxR;
        tMaxR += tDeltaR;
        r += stepR;
      }
      if (t > 1) break;
      if (this.isSolidCell(c, r)) return Math.max(0, t);
    }
    return 1;
  }

  lineOfSight(x0: number, y0: number, x1: number, y1: number): boolean {
    return this.raycast(x0, y0, x1, y1) >= 1;
  }

  /** 太さを持つ射線(機体が通過可能か) */
  sweepClear(x0: number, y0: number, x1: number, y1: number, radius: number): boolean {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) return !this.isSolidAt(x0, y0);
    const nx = (-dy / len) * radius;
    const ny = (dx / len) * radius;
    return (
      this.lineOfSight(x0, y0, x1, y1) &&
      this.lineOfSight(x0 + nx, y0 + ny, x1 + nx, y1 + ny) &&
      this.lineOfSight(x0 - nx, y0 - ny, x1 - nx, y1 - ny)
    );
  }

  /** 円を壁と外周から押し出した座標を返す */
  resolveCircle(x: number, y: number, radius: number): Vec2 {
    const cs = this.cellSize;
    for (let iter = 0; iter < 3; iter++) {
      let moved = false;
      const c0 = Math.floor((x - radius) / cs);
      const c1 = Math.floor((x + radius) / cs);
      const r0 = Math.floor((y - radius) / cs);
      const r1 = Math.floor((y + radius) / cs);
      for (let r = r0; r <= r1; r++)
        for (let c = c0; c <= c1; c++) {
          if (c < 0 || r < 0 || c >= this.cols || r >= this.rows) continue;
          if (!this.solid[r * this.cols + c]) continue;
          const rx = c * cs;
          const ry = r * cs;
          const nx = Math.max(rx, Math.min(x, rx + cs));
          const ny = Math.max(ry, Math.min(y, ry + cs));
          let ddx = x - nx;
          let ddy = y - ny;
          const d2 = ddx * ddx + ddy * ddy;
          if (d2 >= radius * radius) continue;
          let d = Math.sqrt(d2);
          if (d < 1e-6) {
            // 中心が壁内: 最も近い辺へ押し出す
            const left = x - rx;
            const right = rx + cs - x;
            const top = y - ry;
            const bottom = ry + cs - y;
            const m = Math.min(left, right, top, bottom);
            if (m === left) (ddx = -1), (ddy = 0), (d = -left);
            else if (m === right) (ddx = 1), (ddy = 0), (d = -right);
            else if (m === top) (ddx = 0), (ddy = -1), (d = -top);
            else (ddx = 0), (ddy = 1), (d = -bottom);
            x += ddx * (radius - d);
            y += ddy * (radius - d);
          } else {
            const push = radius - d;
            x += (ddx / d) * push;
            y += (ddy / d) * push;
          }
          moved = true;
        }
      x = Math.max(radius, Math.min(this.width - radius, x));
      y = Math.max(radius, Math.min(this.height - radius, y));
      if (!moved) break;
    }
    return { x, y };
  }

  /** 機体が静止できる位置か(壁・外周から半径以上離れている) */
  isStandable(x: number, y: number, radius = this.unitRadius): boolean {
    if (this.isSolidAt(x, y)) return false;
    return this.distanceToSolid(x, y, radius + this.cellSize) >= radius - 0.01;
  }

  inRect(p: Vec2, r: Rect): boolean {
    return p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
  }
}

const cache = new Map<string, GameMap>();
/** MapDefinition から GameMap を生成(IDでキャッシュ) */
export function gameMapFor(def: MapDefinition): GameMap {
  let m = cache.get(def.id);
  if (!m || m.def !== def) {
    m = new GameMap(def);
    cache.set(def.id, m);
  }
  return m;
}
