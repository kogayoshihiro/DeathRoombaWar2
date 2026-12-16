import { describe, expect, it } from 'vitest';
import { getMap } from '../src/data/maps';
import { GameMap } from '../src/simulation/gameMap';
import { PROGRESS_FULL, TerritoryGrid } from '../src/simulation/territory';
import type { MapDefinition } from '../src/shared/types';
import { idle, makeBattle, place, scripted, steps, unit } from './helpers';

const thinWallMap: MapDefinition = {
  ...getMap('open_arena'),
  id: 'test_thin_wall',
  walls: [{ x: 480, y: 160, w: 16, h: 320 }],
};

function cellsWithin(b: ReturnType<typeof makeBattle>, x: number, y: number, r: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < b.territory.size; i++) {
    if (!b.territory.cleanable[i]) continue;
    const p = b.map.cellCenter(i);
    if (Math.hypot(p.x - x, p.y - y) <= r) out.push(i);
  }
  return out;
}

describe('TerritoryGrid の解決規則', () => {
  const map = new GameMap(getMap('open_arena'));
  const cell = map.cellIndexAt(300, 120);

  it('同量の同時清掃では進捗が変化しない', () => {
    const t = new TerritoryGrid(map);
    t.addContribution(0, cell, 300_000, 0);
    t.addContribution(1, cell, 300_000, 1);
    t.resolve(null, 0);
    expect(t.progress[cell]).toBe(0);
    expect(t.challenger[cell]).toBe(0);
  });

  it('同時清掃は寄与の差を用いる', () => {
    const t = new TerritoryGrid(map);
    t.addContribution(0, cell, 500_000, 0);
    t.addContribution(1, cell, 200_000, 1);
    t.resolve(null, 0);
    expect(t.challenger[cell]).toBe(1);
    expect(t.progress[cell]).toBe(300_000);
  });

  it('逆側の寄与は既存進捗を打ち消し、残余が逆側の進捗になる', () => {
    const t = new TerritoryGrid(map);
    t.addContribution(1, cell, 500_000, 1);
    t.resolve(null, 0);
    t.addContribution(0, cell, 700_000, 0);
    t.resolve(null, 0);
    expect(t.challenger[cell]).toBe(1);
    expect(t.progress[cell]).toBe(200_000);
  });

  it('蓄積が1に達したら所有権が移り進捗0。余剰は蓄積しない', () => {
    const t = new TerritoryGrid(map);
    t.addContribution(0, cell, PROGRESS_FULL + 400_000, 0);
    const r = t.resolve(null, 0);
    expect(r.changed).toEqual([cell]);
    expect(t.owner[cell]).toBe(1);
    expect(t.progress[cell]).toBe(0);
    t.addContribution(0, cell, 900_000, 0);
    t.resolve(null, 0);
    expect(t.progress[cell]).toBe(0);
    expect(t.owned[0]).toBe(1);
  });

  it('所有者の清掃は敵の進捗を打ち消す', () => {
    const t = new TerritoryGrid(map);
    t.setOwner(cell, 1);
    t.addContribution(1, cell, 600_000, 1);
    t.resolve(null, 0);
    expect(t.challenger[cell]).toBe(2);
    t.addContribution(0, cell, 1_000_000, 0);
    t.resolve(null, 0);
    expect(t.challenger[cell]).toBe(0);
    expect(t.progress[cell]).toBe(0);
    expect(t.owner[cell]).toBe(1);
  });

  it('敵所有セルも中立と同様に上書きできる', () => {
    const t = new TerritoryGrid(map);
    t.setOwner(cell, 2);
    t.addContribution(0, cell, PROGRESS_FULL, 0);
    t.resolve(null, 0);
    expect(t.owner[cell]).toBe(1);
    expect(t.owned).toEqual([1, 0]);
  });

  it('寄与の上限を適用できる', () => {
    const t = new TerritoryGrid(map);
    t.addContribution(0, cell, 900_000, 0);
    t.resolve(100_000, 0);
    expect(t.progress[cell]).toBe(100_000);
  });

  it('接触がない進捗は保持され、減衰は設定で有効化できる', () => {
    const t = new TerritoryGrid(map);
    t.addContribution(0, cell, 500_000, 0);
    t.resolve(null, 0);
    t.resolve(null, 0);
    expect(t.progress[cell]).toBe(500_000);
    t.resolve(null, 100_000);
    expect(t.progress[cell]).toBe(400_000);
  });

  it('処理順(陣営・機体)で結果が変わらない', () => {
    const a = new TerritoryGrid(map);
    const b = new TerritoryGrid(map);
    const seq: [0 | 1, number, number][] = [
      [0, 333_333, 0],
      [1, 250_000, 5],
      [0, 111_111, 2],
      [1, 444_444, 4],
    ];
    for (const [t, v, k] of seq) a.addContribution(t, cell, v, k);
    for (const [t, v, k] of [...seq].reverse()) b.addContribution(t, cell, v, k);
    a.resolve(null, 0);
    b.resolve(null, 0);
    expect(a.progress[cell]).toBe(b.progress[cell]);
    expect(a.challenger[cell]).toBe(b.challenger[cell]);
  });
});

describe('戦闘中の清掃', () => {
  it('中立床を清掃速度×接触時間で獲得する(Lv1: 1.25秒)', () => {
    const b = makeBattle([unit('a')], [unit('z')]);
    place(b, 'B0', 296, 120);
    place(b, 'R0', 700, 520);
    const under = b.map.cellIndexAt(296, 120);
    steps(b, 37);
    expect(b.territory.owner[under]).toBe(0);
    steps(b, 1);
    expect(b.territory.owner[under]).toBe(1);
    // 清掃範囲 Lv1=18 内のセル中心は全て獲得
    for (const i of cellsWithin(b, 296, 120, 18)) expect(b.territory.owner[i]).toBe(1);
    for (const i of cellsWithin(b, 296, 120, 40)) if (!cellsWithin(b, 296, 120, 18).includes(i)) expect(b.territory.owner[i]).toBe(0);
  });

  it('清掃範囲・速度の性能が反映される', () => {
    const b = makeBattle([unit('a', 'none', { cleanRange: 5, cleanRate: 5 })], [unit('z')]);
    place(b, 'B0', 296, 120);
    place(b, 'R0', 700, 520);
    steps(b, 10); // 3.2/s → 0.3125s ≒ 10tick
    const n = cellsWithin(b, 296, 120, 42).length;
    expect(b.territory.owned[0]).toBe(n);
    expect(n).toBeGreaterThan(20);
  });

  it('敵所有の床を上書きする', () => {
    const b = makeBattle([unit('a')], [unit('z')]);
    place(b, 'B0', 296, 120);
    place(b, 'R0', 700, 520);
    const under = b.map.cellIndexAt(296, 120);
    b.territory.setOwner(under, 2);
    steps(b, 38);
    expect(b.territory.owner[under]).toBe(1);
  });

  it('両陣営が同じ性能で同じセルを清掃すると進捗が進まない', () => {
    const b = makeBattle([unit('a')], [unit('z')]);
    place(b, 'B0', 296, 120);
    place(b, 'R0', 296 + 24, 120);
    const mid = b.map.cellIndexAt(296 + 8, 120);
    steps(b, 60, { BLUE: idle, RED: idle });
    // 中間セルは両者の範囲内(同量)
    expect(b.territory.owner[mid]).toBe(0);
    expect(b.territory.progress[mid]).toBe(0);
  });

  it('壁越しのセルは清掃しない', () => {
    const b = makeBattle([unit('a', 'none', { cleanRange: 5, cleanRate: 5 })], [unit('z')], { map: thinWallMap });
    place(b, 'B0', 480 - 12, 320);
    place(b, 'R0', 100, 600);
    steps(b, 40);
    const behind = b.map.cellIndexAt(504, 320);
    expect(Math.hypot(504 - 468, 0)).toBeLessThan(42);
    expect(b.territory.owner[behind]).toBe(0);
    expect(b.territory.progress[behind]).toBe(0);
    expect(b.territory.owner[b.map.cellIndexAt(456, 320)]).toBe(1);
  });

  it('高速移動でも通過経路のセルを飛ばさない', () => {
    const b2 = makeBattle([unit('a', 'none', { speed: 5, cleanRate: 1, cleanRange: 1 })], [unit('z')]);
    place(b2, 'B0', 120, 80);
    place(b2, 'R0', 800, 600);
    b2.unitById.get('B0')!.vx = b2.unitById.get('B0')!.speed;
    steps(b2, 15, { BLUE: scripted(() => ({ B0: { moveX: 1, moveY: 0 } })), RED: idle });
    const endX = b2.unitById.get('B0')!.x;
    for (let c = Math.floor(130 / 16); c < Math.floor((endX - 10) / 16); c++) {
      const i = 5 * b2.map.cols + c; // y=80 → row 5
      expect(b2.territory.progress[i] > 0 || b2.territory.owner[i] === 1).toBe(true);
    }
  });

  it('破壊された機体は清掃を停止し、破壊されたtickの清掃も行わない。既占有床は保持する', () => {
    const b = makeBattle([unit('a')], [unit('z', 'blade')]);
    place(b, 'B0', 296, 200);
    place(b, 'R0', 296 + 28, 200);
    steps(b, 40); // B0 の足元を獲得
    const under = b.map.cellIndexAt(296, 200);
    expect(b.territory.owner[under]).toBe(1);
    // R0 の範囲外で B0 の範囲内のセル
    const far = b.map.cellIndexAt(296 - 16, 200);
    b.territory.setOwner(far, 0);
    const before = b.territory.progress[far];
    b.unitById.get('B0')!.hpMilli = 1;
    b.step({ BLUE: idle, RED: scripted(() => ({ R0: { targetId: 'B0' } })) });
    expect(b.unitById.get('B0')!.alive).toBe(false);
    expect(b.territory.progress[far]).toBe(before);
    steps(b, 30);
    expect(b.territory.progress[far]).toBe(before);
    expect(b.territory.owner[under]).toBe(1);
  });

  it('初期移動中(冒頭3秒)も清掃・得点は有効', () => {
    const b = makeBattle([unit('a')], [unit('z')]);
    steps(b, 60);
    expect(b.tick).toBeLessThan(b.openingTicks);
    expect(b.score.cumulativeCellTicks[0]).toBeGreaterThan(0);
  });
});
