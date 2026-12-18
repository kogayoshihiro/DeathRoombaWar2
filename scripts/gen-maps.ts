// マップJSON生成スクリプト。半面の壁定義(セル座標)から対称な全面のJSONを生成する。
// 生成物 src/data/maps/*.json はコミットする。実行: npm run gen:maps
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { MapDefinition, Rect } from '../src/shared/types';

const CELL = 16;
const W = 60; // cells
const H = 40;

type CRect = [number, number, number, number];

interface Src {
  id: string;
  name: string;
  description: string;
  symmetry: 'mirrorX' | 'rotate180';
  half: CRect[];
}

const SOURCES: Src[] = [
  {
    id: 'open_arena',
    name: 'Open Arena',
    description: '開けた床。長射程と高速清掃が活躍',
    symmetry: 'mirrorX',
    half: [
      [12, 6, 2, 3],
      [12, 31, 2, 3],
      [21, 17, 2, 6],
      [28, 18, 2, 4],
      [6, 3, 3, 2],
      [6, 35, 3, 2],
      // スポーン前の遮蔽(スポーンから中央・敵スポーンへの射線を切る)
      [8, 15, 2, 10],
      [15, 11, 3, 2],
      [15, 27, 3, 2],
      [28, 13, 2, 2],
      [28, 25, 2, 2],
    ],
  },
  {
    id: 'corridor',
    name: 'Corridor',
    description: '狭路と角。近接・地雷・SGが活躍',
    symmetry: 'mirrorX',
    half: [
      [7, 11, 17, 2],
      [7, 27, 17, 2],
      [22, 4, 2, 7],
      [22, 29, 2, 7],
      [28, 0, 2, 8],
      [28, 14, 2, 4],
      [28, 22, 2, 4],
      [28, 32, 2, 8],
      [14, 18, 2, 4],
      [12, 4, 2, 4],
      [12, 32, 2, 4],
      // スポーン前と中央の遮蔽(通路を一直線に見通せないようにする)
      [8, 14, 2, 4],
      [8, 22, 2, 4],
      [28, 13, 2, 1],
      [28, 26, 2, 1],
    ],
  },
  {
    id: 'warehouse',
    name: 'Warehouse',
    description: '遮蔽が多い倉庫。裏取り・複数経路が重要',
    symmetry: 'rotate180',
    half: [
      [7, 5, 3, 3],
      [15, 3, 4, 2],
      [23, 7, 2, 5],
      [11, 14, 2, 3],
      [18, 15, 4, 2],
      [7, 32, 3, 3],
      [15, 35, 4, 2],
      [23, 28, 2, 5],
      [11, 23, 2, 3],
      [18, 23, 4, 2],
      [27, 12, 3, 2],
      [27, 26, 3, 2],
      // スポーン前と中央の遮蔽(中央の帯を一直線に見通せないようにする)
      [8, 17, 2, 6],
      [29, 18, 2, 4],
    ],
  },
  {
    id: 'split_route',
    name: 'Split Route',
    description: '中央の仕切りで分かれた複数の清掃区域。部隊分割と護衛が重要',
    symmetry: 'mirrorX',
    half: [
      [12, 19, 14, 2],
      [20, 7, 2, 7],
      [20, 26, 2, 7],
      [7, 8, 7, 2],
      [7, 30, 7, 2],
      [27, 4, 3, 2],
      [27, 34, 3, 2],
      // スポーン前と中央の遮蔽(各通路を一直線に見通せないようにする)
      [9, 13, 2, 6],
      [9, 21, 2, 6],
      [28, 15, 2, 3],
      [28, 22, 2, 3],
    ],
  },
  {
    id: 'crossroads',
    name: 'Crossroads',
    description: '4つの大きな区画と十字路。中央の交差点を押さえるか、外周から回り込むか',
    symmetry: 'mirrorX',
    half: [
      // 左上・左下の区画(十字路の横の通りと縦の通りに面する)
      [11, 4, 10, 10],
      [11, 26, 10, 10],
      // 交差点の中央の柱と、横の通りの遮蔽
      [28, 17, 2, 6],
      [24, 19, 2, 2],
      // スポーン前の遮蔽
      [7, 13, 2, 14],
      // 外周の小さな遮蔽
      [5, 2, 3, 2],
      [5, 36, 3, 2],
      [24, 2, 2, 3],
      [24, 35, 2, 3],
    ],
  },
  {
    id: 'pillars',
    name: 'Pillars',
    description: '小さな柱が並ぶ広間。どこにでも遮蔽があり、射程より位置取りと集結が効く',
    symmetry: 'mirrorX',
    half: [
      // 3列 × 5行の柱(2×2)。列ごとに上下にずらして一直線の射線を切る
      [9, 4, 2, 2], [9, 12, 2, 2], [9, 19, 2, 2], [9, 26, 2, 2], [9, 34, 2, 2],
      [16, 8, 2, 2], [16, 15, 2, 2], [16, 23, 2, 2], [16, 30, 2, 2],
      [23, 4, 2, 2], [23, 12, 2, 2], [23, 19, 2, 2], [23, 26, 2, 2], [23, 34, 2, 2],
      [29, 9, 2, 2], [29, 16, 2, 2], [29, 22, 2, 2], [29, 29, 2, 2],
      // スポーン前の遮蔽
      [7, 12, 1, 16],
    ],
  },
  {
    id: 'ring',
    name: 'Ring',
    description: '中央の大きな塊を囲む環状路。北回りと南回りに部隊を分けるか、片側に集中するか',
    symmetry: 'mirrorX',
    half: [
      // 中央の塊(左半分。鏡映で1つの塊になる)
      [22, 13, 8, 14],
      // 環状路の内側の遮蔽
      [14, 8, 4, 2],
      [14, 30, 4, 2],
      [26, 5, 2, 3],
      [26, 32, 2, 3],
      // スポーン前の遮蔽と、塊の正面の遮蔽
      [8, 12, 2, 16],
      [15, 18, 2, 4],
    ],
  },
  {
    id: 'bastion',
    name: 'Bastion',
    description: '各陣営に3つの出入口を持つ囲いの拠点。拠点を守るか、中央の広場を取りに出るか',
    symmetry: 'mirrorX',
    half: [
      // 拠点の壁(上・下・前面)。出入口は上下の角と前面中央の3か所
      [7, 7, 9, 2],
      [7, 31, 9, 2],
      [15, 11, 2, 7],
      [15, 22, 2, 7],
      // 拠点内の遮蔽(前面の出入口からスポーンを見通せないようにする)
      [10, 18, 2, 4],
      // 中央の広場の遮蔽
      [22, 5, 3, 2],
      [22, 33, 3, 2],
      [21, 18, 2, 4],
      [28, 11, 2, 3],
      [28, 26, 2, 3],
      [27, 19, 3, 2],
    ],
  },
];

function mirror(r: CRect, sym: 'mirrorX' | 'rotate180'): CRect {
  const [x, y, w, h] = r;
  return sym === 'mirrorX' ? [W - x - w, y, w, h] : [W - x - w, H - y - h, w, h];
}

function toWorld(r: CRect): Rect {
  return { x: r[0] * CELL, y: r[1] * CELL, w: r[2] * CELL, h: r[3] * CELL };
}

function build(src: Src): MapDefinition {
  const seen = new Set<string>();
  const walls: Rect[] = [];
  for (const r of src.half) {
    for (const rr of [r, mirror(r, src.symmetry)]) {
      const k = rr.join(',');
      if (seen.has(k)) continue;
      seen.add(k);
      walls.push(toWorld(rr));
    }
  }
  const blueSpawn: CRect = [1, 12, 5, 16];
  const redSpawn = mirror(blueSpawn, src.symmetry);
  return {
    id: src.id,
    name: src.name,
    description: src.description,
    width: W * CELL,
    height: H * CELL,
    cellSize: CELL,
    symmetry: src.symmetry,
    walls,
    spawns: { BLUE: toWorld(blueSpawn), RED: toWorld(redSpawn) },
    navigation: { cellSize: CELL, unitRadius: 12 },
  };
}

const outDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'data', 'maps');
for (const s of SOURCES) {
  const m = build(s);
  writeFileSync(join(outDir, `${m.id}.json`), JSON.stringify(m, null, 2) + '\n');
  console.log(`wrote ${m.id}.json (${m.walls.length} walls)`);
}
