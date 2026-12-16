import type { CellOwner, TerritoryCell } from '../shared/types';
import type { GameMap } from './gameMap';

/** 進捗の内部単位。1セル = 1,000,000(整数で合算し、処理順序で結果が変わらないようにする) */
export const PROGRESS_FULL = 1_000_000;

/**
 * 床面グリッド(TerritoryGrid)。
 * 各セルは 所有者 / 挑戦陣営 / 進捗 を持つ。tickごとに両陣営の寄与を集計し、差分で解決する。
 */
export class TerritoryGrid {
  readonly size: number;
  readonly owner: Uint8Array;
  readonly challenger: Uint8Array;
  readonly progress: Int32Array;
  readonly cleanable: Uint8Array;
  readonly totalCells: number;
  /** 現在の所有セル数 [BLUE, RED] */
  readonly owned: [number, number] = [0, 0];

  /** 今tickの寄与(陣営別) */
  private readonly contrib: [Int32Array, Int32Array];
  /** 今tickの最大寄与機体(分析用) */
  private readonly topUnit: [Int32Array, Int32Array];
  private readonly topAmount: [Int32Array, Int32Array];
  private readonly touchedFlag: Uint8Array;
  private touched: number[] = [];

  constructor(map: GameMap) {
    this.size = map.cols * map.rows;
    this.owner = new Uint8Array(this.size);
    this.challenger = new Uint8Array(this.size);
    this.progress = new Int32Array(this.size);
    this.cleanable = map.cleanable;
    this.totalCells = map.cleanableCount;
    this.contrib = [new Int32Array(this.size), new Int32Array(this.size)];
    this.topUnit = [new Int32Array(this.size).fill(-1), new Int32Array(this.size).fill(-1)];
    this.topAmount = [new Int32Array(this.size), new Int32Array(this.size)];
    this.touchedFlag = new Uint8Array(this.size);
  }

  /** 寄与を追加する(teamIdx: 0=BLUE, 1=RED)。unitKey は分析用の機体番号 */
  addContribution(teamIdx: 0 | 1, cell: number, amount: number, unitKey: number): void {
    if (!this.cleanable[cell] || amount <= 0) return;
    this.contrib[teamIdx][cell] += amount;
    const ta = this.topAmount[teamIdx];
    const tu = this.topUnit[teamIdx];
    // 同tick内の機体ごとの寄与は呼び出し側で1回にまとめて渡す前提。同量なら機体番号の小さい方
    if (amount > ta[cell] || (amount === ta[cell] && (tu[cell] < 0 || unitKey < tu[cell]))) {
      ta[cell] = amount;
      tu[cell] = unitKey;
    }
    if (!this.touchedFlag[cell]) {
      this.touchedFlag[cell] = 1;
      this.touched.push(cell);
    }
  }

  /**
   * 寄与を解決し所有権を更新する。
   * @param capPerTick 同一陣営・同一セルの寄与上限(null で無制限)
   * @param decayPerTick 接触のない進捗の減衰量
   * @returns 所有権が変わったセルの一覧と、その獲得に最も寄与した機体番号
   */
  resolve(capPerTick: number | null, decayPerTick: number): { changed: number[]; capturedBy: number[]; capturedTeam: CellOwner[] } {
    const changed: number[] = [];
    const capturedBy: number[] = [];
    const capturedTeam: CellOwner[] = [];
    // セル番号順に処理(陣営順・機体順に依存しない)
    this.touched.sort((a, b) => a - b);
    for (const i of this.touched) {
      let b = this.contrib[0][i];
      let r = this.contrib[1][i];
      if (capPerTick !== null) {
        if (b > capPerTick) b = capPerTick;
        if (r > capPerTick) r = capPerTick;
      }
      const net = b - r;
      if (net !== 0) {
        const team: CellOwner = net > 0 ? 1 : 2;
        const before = this.owner[i];
        this.apply(i, team, Math.abs(net));
        if (this.owner[i] !== before) {
          changed.push(i);
          capturedBy.push(this.topUnit[team - 1][i]);
          capturedTeam.push(team);
        }
      }
      this.contrib[0][i] = 0;
      this.contrib[1][i] = 0;
      this.topAmount[0][i] = 0;
      this.topAmount[1][i] = 0;
      this.topUnit[0][i] = -1;
      this.topUnit[1][i] = -1;
    }
    if (decayPerTick > 0) {
      for (let i = 0; i < this.size; i++) {
        if (this.touchedFlag[i] || this.progress[i] === 0) continue;
        this.progress[i] = Math.max(0, this.progress[i] - decayPerTick);
        if (this.progress[i] === 0) this.challenger[i] = 0;
      }
    }
    for (const i of this.touched) this.touchedFlag[i] = 0;
    this.touched = [];
    return { changed, capturedBy, capturedTeam };
  }

  /** 純量 d を陣営 X が与える */
  private apply(i: number, x: CellOwner, d: number): void {
    const o = this.owner[i];
    let ch = this.challenger[i];
    let p = this.progress[i];
    if (o === x) {
      // 現在の所有者による清掃は敵の進捗を打ち消す。余剰は蓄積しない
      if (ch !== 0) {
        p -= d;
        if (p <= 0) {
          p = 0;
          ch = 0;
        }
      }
    } else {
      if (ch === x) p += d;
      else if (ch === 0) {
        ch = x;
        p = d;
      } else {
        // 逆側の寄与はまず既存進捗を打ち消し、残余が逆側の進捗となる
        p -= d;
        if (p < 0) {
          ch = x;
          p = -p;
        } else if (p === 0) ch = 0;
      }
      if (ch === x && p >= PROGRESS_FULL) {
        if (o !== 0) this.owned[o - 1]--;
        this.owner[i] = x;
        this.owned[x - 1]++;
        ch = 0;
        p = 0;
      }
    }
    this.challenger[i] = ch;
    this.progress[i] = p;
  }

  /** 双方の所有を強制設定(テスト・シナリオ用) */
  setOwner(i: number, o: CellOwner): void {
    if (!this.cleanable[i]) return;
    const prev = this.owner[i];
    if (prev !== 0) this.owned[prev - 1]--;
    this.owner[i] = o;
    if (o !== 0) this.owned[o - 1]++;
    this.challenger[i] = 0;
    this.progress[i] = 0;
  }

  cell(i: number): TerritoryCell {
    return {
      cleanable: this.cleanable[i] === 1,
      owner: this.owner[i] as CellOwner,
      challenger: this.challenger[i] as CellOwner,
      progress: this.progress[i] / PROGRESS_FULL,
    };
  }

  share(teamIdx: 0 | 1): number {
    return this.totalCells > 0 ? this.owned[teamIdx] / this.totalCells : 0;
  }
}
