import type { MapDefinition } from '../src/shared/types';
import testArena from './fixtures/test_arena.json';
import { Battle, type BattleSetup, type TeamController } from '../src/simulation/battle';
import type { StatLevels, TeamId, UnitCommand, UnitConfig, WeaponId } from '../src/shared/types';

export function unit(id: string, weapon: WeaponId = 'none', stats: Partial<StatLevels> = {}, extra: Partial<UnitConfig> = {}): UnitConfig {
  return {
    id,
    name: id,
    weapon,
    tactic: 'auto',
    stats: { speed: 1, hp: 1, attack: 1, cleanRange: 1, cleanRate: 1, ...stats },
    initialTarget: null,
    ...extra,
  };
}

/**
 * 機構のテスト用の固定マップ(2026-12-17 時点の Open Arena の配置)。
 * 実際のマップを調整してもテストの配置座標が壁に埋まらないよう分離している。
 */
export const TEST_ARENA = testArena as unknown as MapDefinition;

export function makeBattle(blue: UnitConfig[], red: UnitConfig[], over: Partial<BattleSetup> = {}): Battle {
  return new Battle({
    map: TEST_ARENA,
    teams: { BLUE: { team: 'BLUE', units: blue }, RED: { team: 'RED', units: red } },
    seed: 1,
    battleTimeSec: 60,
    openingTimeSec: 3,
    annihilationWin: true,
    cumulativeWeightPct: 80,
    ...over,
  });
}

/** 何もしない操作 */
export const idle: TeamController = { decide: () => new Map() };

/** 関数で命令を与える操作 */
export function scripted(fn: (b: Battle, team: TeamId) => Record<string, Partial<UnitCommand>>): TeamController {
  return {
    decide(b, team) {
      const out = new Map<string, UnitCommand>();
      for (const [id, c] of Object.entries(fn(b, team))) out.set(id, { moveX: 0, moveY: 0, targetId: null, ability: null, ...c });
      return out;
    },
  };
}

export function place(b: Battle, id: string, x: number, y: number): void {
  const u = b.unitById.get(id)!;
  u.x = u.prevX = x;
  u.y = u.prevY = y;
}

export function steps(b: Battle, n: number, ctrl: Record<TeamId, TeamController> = { BLUE: idle, RED: idle }): void {
  for (let i = 0; i < n && !b.result; i++) b.step(ctrl);
}
