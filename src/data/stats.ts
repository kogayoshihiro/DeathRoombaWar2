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

/**
 * 基本機体費と強化費(暫定)。
 * levelStepCosts[stat][i] = レベル i+1 → i+2 に上げる費用。
 */
export interface CostRules {
  baseUnitCost: number;
  levelStepCosts: Record<StatKey, number[]>;
}

// 逓増制(2026-12-16 採用、docs/BALANCE_LOG.md 参照)。HP・攻撃は掛け合わせで戦闘力が伸びるため他より急に上げる。
// 累計: HP・攻撃 Lv2=5 / Lv3=15 / Lv4=35 / Lv5=65、その他 Lv2=5 / Lv3=10 / Lv4=20 / Lv5=30
const combat = [5, 10, 20, 30];
const utility = [5, 5, 10, 10];
export const COST_RULES: CostRules = {
  baseUnitCost: 35,
  levelStepCosts: { speed: utility, hp: combat, attack: combat, cleanRange: utility, cleanRate: utility },
};

// 比較実験用: 環境変数で強化費表を差し替える(例: ROOMBA_LEVEL_COSTS='{"hp":[5,10,15,20]}')
const envCosts = typeof process !== 'undefined' ? process.env?.ROOMBA_LEVEL_COSTS : undefined;
if (envCosts) Object.assign(COST_RULES.levelStepCosts, JSON.parse(envCosts) as Partial<Record<StatKey, number[]>>);

/** そのレベルまでの強化費の累計 */
export function levelCost(key: StatKey, level: number): number {
  const steps = COST_RULES.levelStepCosts[key];
  let c = 0;
  for (let i = 0; i < level - STAT_LEVEL_MIN; i++) c += steps[i];
  return c;
}

/** 1段階上げる/下げる費用(UI表示用) */
export function stepCost(key: StatKey, fromLevel: number): number {
  return COST_RULES.levelStepCosts[key][fromLevel - STAT_LEVEL_MIN] ?? 0;
}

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
  for (const k of Object.keys(levels) as StatKey[]) c += levelCost(k, levels[k]);
  return c;
}
