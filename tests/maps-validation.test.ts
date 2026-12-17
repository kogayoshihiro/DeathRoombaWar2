import { describe, expect, it } from 'vitest';
import { navFor } from '../src/ai/navigation';
import { MAPS, MAP_IDS } from '../src/data/maps';
import { PRESETS } from '../src/data/presets';
import { stepCost } from '../src/data/stats';
import { DEFAULT_MATCH_CONFIG } from '../src/data/rules';
import { GameMap } from '../src/simulation/gameMap';
import { teamCost, unitCost, validateInitialTarget, validateMatchConfig, validateTeam } from '../src/shared/validation';
import { unit } from './helpers';

describe('マップ', () => {
  for (const id of MAP_IDS) {
    describe(id, () => {
      const def = MAPS[id];
      const m = new GameMap(def);
      const nav = navFor(m);

      it('左右対称または回転対称', () => {
        const key = (c: number, r: number) => m.solid[r * m.cols + c];
        for (let r = 0; r < m.rows; r++)
          for (let c = 0; c < m.cols; c++) {
            const mc = m.cols - 1 - c;
            const mr = def.symmetry === 'rotate180' ? m.rows - 1 - r : r;
            expect(key(c, r)).toBe(key(mc, mr));
          }
      });

      it('スポーンに最大8機を重複せず配置できる', () => {
        for (const team of ['BLUE', 'RED'] as const) {
          const slots = m.spawnSlots[team];
          expect(slots.length).toBeGreaterThanOrEqual(8);
          for (const s of slots) expect(m.isStandable(s.x, s.y)).toBe(true);
          for (let i = 0; i < slots.length; i++)
            for (let j = i + 1; j < slots.length; j++) expect(Math.hypot(slots[i].x - slots[j].x, slots[i].y - slots[j].y)).toBeGreaterThanOrEqual(24);
        }
      });

      it('全清掃可能床に両陣営が到達可能(最小清掃範囲で届く)', () => {
        const fields = (['BLUE', 'RED'] as const).map((t) => nav.distanceField(m.spawnSlots[t][0].x, m.spawnSlots[t][0].y));
        // 各清掃可能セルについて、最小清掃半径(18)以内に両陣営が到達できるノードが存在するか
        for (let i = 0; i < m.cols * m.rows; i++) {
          if (!m.cleanable[i]) continue;
          const p = m.cellCenter(i);
          for (const f of fields) {
            let ok = false;
            for (let dr = -2; dr <= 2 && !ok; dr++)
              for (let dc = -2; dc <= 2 && !ok; dc++) {
                const c = (i % m.cols) + dc;
                const r = Math.floor(i / m.cols) + dr;
                if (c < 0 || r < 0 || c >= m.cols || r >= m.rows) continue;
                const j = r * m.cols + c;
                if (!Number.isFinite(f[j])) continue;
                // ノード中心から壁際まで機体が寄れる位置を考慮
                const q = m.cellCenter(j);
                const toward = Math.max(0, Math.hypot(q.x - p.x, q.y - p.y) - Math.max(0, m.clearance[j] - m.unitRadius));
                if (toward <= 18) ok = true;
              }
            expect(ok, `cell ${i} (${p.x},${p.y}) unreachable`).toBe(true);
          }
        }
      });

      it('スポーン間に射線が通らない(開始直後に撃ち合えない)', () => {
        // 両スポーン領域内の8単位刻みの全点対で射線を調べる
        const pts = (r: { x: number; y: number; w: number; h: number }) => {
          const o: [number, number][] = [];
          for (let x = r.x + 12; x <= r.x + r.w - 12; x += 8) for (let y = r.y + 12; y <= r.y + r.h - 12; y += 8) o.push([x, y]);
          return o;
        };
        const bp = pts(def.spawns.BLUE);
        const rp = pts(def.spawns.RED);
        let los = 0;
        for (const a of bp) for (const b of rp) if (m.lineOfSight(a[0], a[1], b[0], b[1])) los++;
        expect(los).toBe(0);
      });

      it('清掃可能面積が両陣営で共通かつ十分', () => {
        expect(m.cleanableCount).toBeGreaterThan(m.cols * m.rows * 0.7);
      });

      it('単一の狭路封鎖で大半を確保できない(中央を横断する経路が複数ある)', () => {
        // 中央列で通行可能な連続区間の数
        const mid = Math.floor(m.cols / 2);
        let gaps = 0;
        let inGap = false;
        for (let r = 0; r < m.rows; r++) {
          const open = !m.solid[r * m.cols + mid] && !m.solid[r * m.cols + mid - 1];
          if (open && !inGap) gaps++;
          inGap = open;
        }
        expect(gaps).toBeGreaterThanOrEqual(2);
      });
    });
  }
});

describe('編成の検証', () => {
  const cfg = DEFAULT_MATCH_CONFIG;
  const map = MAPS.open_arena;
  it('コスト計算: 基本35 + 逓増する強化費 + 装備', () => {
    expect(unitCost(unit('a'))).toBe(35);
    // HP・攻撃: 5/10/20/30、その他: 5/5/10/10 (累計)
    expect(unitCost(unit('a', 'ar', { hp: 3 }))).toBe(35 + 15 + 20);
    expect(unitCost(unit('a', 'none', { hp: 5, attack: 5 }))).toBe(35 + 65 + 65);
    expect(unitCost(unit('a', 'none', { speed: 5, cleanRange: 4, cleanRate: 2 }))).toBe(35 + 30 + 20 + 5);
    // 最大強化(全Lv5)でも1機は予算内
    expect(unitCost(unit('a', 'none', { speed: 5, hp: 5, attack: 5, cleanRange: 5, cleanRate: 5 }))).toBe(35 + 65 * 2 + 30 * 3);
    expect(stepCost('hp', 4)).toBe(30);
    expect(stepCost('speed', 1)).toBe(5);
  });
  it('全プリセットが予算・機体数内', () => {
    for (const p of PRESETS) {
      const r = validateTeam(p.units, cfg, map, 'BLUE');
      expect(r.errors, p.id).toEqual([]);
      expect(teamCost(p.units)).toBeLessThanOrEqual(400);
    }
  });
  it('予算超過・機体数違反・不正な性能を拒否', () => {
    const rich = Array.from({ length: 4 }, (_, i) => unit(`u${i}`, 'sr', { hp: 5, attack: 5, speed: 5 }));
    expect(validateTeam(rich, cfg, map, 'BLUE').ok).toBe(false);
    expect(validateTeam([], cfg, map, 'BLUE').ok).toBe(false);
    expect(validateTeam(Array.from({ length: 9 }, (_, i) => unit(`u${i}`)), cfg, map, 'BLUE').ok).toBe(false);
    expect(validateTeam([unit('a', 'none', { hp: 6 })], cfg, map, 'BLUE').ok).toBe(false);
    expect(validateTeam([unit('a', 'none', { hp: 1.5 })], cfg, map, 'BLUE').ok).toBe(false);
    expect(validateTeam([unit('a', 'rocket' as never)], cfg, map, 'BLUE').ok).toBe(false);
    expect(validateTeam([unit('a'), unit('a')], cfg, map, 'BLUE').ok).toBe(false);
    expect(validateTeam('x', cfg, map, 'BLUE').ok).toBe(false);
  });
  it('初期移動先: 歩行可能領域のみ、敵スポーン不可', () => {
    expect(validateInitialTarget(map, 'BLUE', { x: 300, y: 300 })).toBeNull();
    const w = map.walls[0];
    expect(validateInitialTarget(map, 'BLUE', { x: w.x + 4, y: w.y + 4 })).not.toBeNull();
    const rs = map.spawns.RED;
    expect(validateInitialTarget(map, 'BLUE', { x: rs.x + rs.w / 2, y: rs.y + rs.h / 2 })).not.toBeNull();
    expect(validateInitialTarget(map, 'RED', { x: rs.x + rs.w / 2, y: rs.y + rs.h / 2 })).toBeNull();
    expect(validateInitialTarget(map, 'BLUE', { x: -5, y: 10 })).not.toBeNull();
    expect(validateInitialTarget(map, 'BLUE', { x: NaN, y: 10 })).not.toBeNull();
  });
});

describe('ルーム設定の検証', () => {
  it('既定値は有効', () => {
    expect(validateMatchConfig(DEFAULT_MATCH_CONFIG).ok).toBe(true);
  });
  it('範囲外・整合性違反・空リストを拒否', () => {
    expect(validateMatchConfig({ ...DEFAULT_MATCH_CONFIG, cumulativeWeightPct: 120 }).ok).toBe(false);
    expect(validateMatchConfig({ ...DEFAULT_MATCH_CONFIG, minUnits: 5, maxUnits: 3 }).ok).toBe(false);
    expect(validateMatchConfig({ ...DEFAULT_MATCH_CONFIG, mapSelection: 'sequence', mapList: [] }).ok).toBe(false);
    expect(validateMatchConfig({ ...DEFAULT_MATCH_CONFIG, mapList: ['nope'] }).ok).toBe(false);
    expect(validateMatchConfig({ ...DEFAULT_MATCH_CONFIG, roundsToWin: 9, maxRounds: 5 }).ok).toBe(false);
    expect(validateMatchConfig(null).ok).toBe(false);
  });
  it('全滅OFF・累積100%・終了時100% を設定可能', () => {
    expect(validateMatchConfig({ ...DEFAULT_MATCH_CONFIG, annihilationWin: false, cumulativeWeightPct: 100 }).ok).toBe(true);
    expect(validateMatchConfig({ ...DEFAULT_MATCH_CONFIG, cumulativeWeightPct: 0 }).ok).toBe(true);
  });
});
