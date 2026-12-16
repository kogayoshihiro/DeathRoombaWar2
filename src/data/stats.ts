import type { StatKey, StatLevels } from '../shared/types';

export interface StatDefinition {
  key: StatKey;
  label: string;
  unit: string;
  min: number;
  max: number;
  description: string;
}

/** 性能段階の最小/最大(試作値) */
export const STAT_LEVEL_MIN = 1;
export const STAT_LEVEL_MAX = 5;

/** 基本機体費 / 追加段階あたりの強化費(暫定) */
export const COST_RULES = {
  baseUnitCost: 35,
  costPerExtraLevel: 5,
} as const;

/** 機体半径(初期版は固定サイズ) */
export const UNIT_RADIUS = 12;

export const STAT_DEFS: Record<StatKey, StatDefinition> = {
  speed: { key: 'speed', label: 'すばやさ', unit: 'u/s', min: 55, max: 155, description: 'ワールド単位/秒' },
  hp: { key: 'hp', label: 'HP', unit: 'HP', min: 60, max: 220, description: '最大HP' },
  attack: { key: 'attack', label: '攻撃', unit: 'x', min: 0.6, max: 1.6, description: '武器ダメージ倍率' },
  cleanRange: { key: 'cleanRange', label: '清掃範囲', unit: 'u', min: 18, max: 42, description: '清掃半径' },
  cleanRate: { key: 'cleanRate', label: '清掃速度', unit: '/s', min: 0.8, max: 3.2, description: '1秒あたりのセル清掃進捗' },
};

/** レベル→実数値(中間は線形補間) */
export function statValue(key: StatKey, level: number): number {
  const d = STAT_DEFS[key];
  const l = Math.min(STAT_LEVEL_MAX, Math.max(STAT_LEVEL_MIN, level));
  const t = (l - STAT_LEVEL_MIN) / (STAT_LEVEL_MAX - STAT_LEVEL_MIN);
  return d.min + (d.max - d.min) * t;
}

export function defaultLevels(): StatLevels {
  return { speed: 1, hp: 1, attack: 1, cleanRange: 1, cleanRate: 1 };
}

export function upgradeCost(levels: StatLevels): number {
  let c = 0;
  for (const k of Object.keys(levels) as StatKey[]) c += (levels[k] - STAT_LEVEL_MIN) * COST_RULES.costPerExtraLevel;
  return c;
}
