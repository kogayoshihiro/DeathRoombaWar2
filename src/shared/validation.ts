import { MODULE_IDS, moduleCost, SUPPORT_IDS, supportCost } from '../data/equipment';
import { MAPS } from '../data/maps';
import { MATCH_CONFIG_LIMITS, TACTICS } from '../data/rules';
import { COST_RULES, STAT_LEVEL_MAX, STAT_LEVEL_MIN, upgradeCost } from '../data/stats';
import { WEAPONS } from '../data/weapons';
import { gameMapFor } from '../simulation/gameMap';
import { otherTeam, STAT_KEYS, type MapDefinition, type MatchConfig, type TeamId, type UnitConfig } from './types';

type CostFields = Pick<UnitConfig, 'stats' | 'weapon' | 'support' | 'module'>;

/** 機体費 = 基本費 + 強化費 + メインウェポン + 支援装備 + 特殊モジュール */
export function unitCost(u: CostFields): number {
  const w = WEAPONS[u.weapon];
  return COST_RULES.baseUnitCost + upgradeCost(u.stats) + (w ? w.cost : 0) + supportCost(u.support) + moduleCost(u.module);
}

export function teamCost(units: CostFields[]): number {
  return units.reduce((s, u) => s + unitCost(u), 0);
}

export interface ValidationResult {
  ok: boolean;
  errors: string[];
}

/** 初期移動先が指定可能か(歩行可能・到達可能・敵スポーン外) */
export function validateInitialTarget(map: MapDefinition, team: TeamId, p: { x: number; y: number }): string | null {
  if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return '座標が不正です';
  const gm = gameMapFor(map);
  if (p.x < 0 || p.y < 0 || p.x > gm.width || p.y > gm.height) return 'マップ外です';
  if (!gm.isStandable(p.x, p.y)) return '歩行可能領域ではありません';
  if (!gm.cleanable[gm.cellIndexAt(p.x, p.y)]) return '到達不能な領域です';
  if (gm.inRect(p, map.spawns[otherTeam(team)])) return '敵スポーン領域は指定できません';
  return null;
}

/** 編成の検証(サーバー・クライアント共通) */
export function validateTeam(units: unknown, cfg: MatchConfig, map: MapDefinition | null, team: TeamId): ValidationResult {
  const errors: string[] = [];
  if (!Array.isArray(units)) return { ok: false, errors: ['編成データが不正です'] };
  if (units.length < cfg.minUnits || units.length > cfg.maxUnits)
    errors.push(`機体数は${cfg.minUnits}〜${cfg.maxUnits}機です(現在${units.length}機)`);
  const ids = new Set<string>();
  units.forEach((raw, i) => {
    const u = raw as UnitConfig;
    const label = `機体${i + 1}`;
    if (!u || typeof u !== 'object') {
      errors.push(`${label}: データが不正です`);
      return;
    }
    if (typeof u.id !== 'string' || !u.id || ids.has(u.id)) errors.push(`${label}: IDが不正または重複しています`);
    ids.add(u.id);
    if (typeof u.name !== 'string' || u.name.length > 16) errors.push(`${label}: 名前は16文字以内です`);
    if (!u.stats || typeof u.stats !== 'object') errors.push(`${label}: 性能が不正です`);
    else
      for (const k of STAT_KEYS) {
        const v = u.stats[k];
        if (!Number.isInteger(v) || v < STAT_LEVEL_MIN || v > STAT_LEVEL_MAX)
          errors.push(`${label}: ${k} は ${STAT_LEVEL_MIN}〜${STAT_LEVEL_MAX} の整数です`);
      }
    if (!(u.weapon in WEAPONS)) errors.push(`${label}: メインウェポンが不正です`);
    if (u.support !== undefined && !SUPPORT_IDS.includes(u.support)) errors.push(`${label}: 支援装備が不正です`);
    if (u.module !== undefined && !MODULE_IDS.includes(u.module)) errors.push(`${label}: 特殊モジュールが不正です`);
    if (!(u.tactic in TACTICS)) errors.push(`${label}: 戦術が不正です`);
    if (u.initialTarget != null) {
      if (!map) errors.push(`${label}: マップ未確定のため初期移動先を検証できません`);
      else {
        const e = validateInitialTarget(map, team, u.initialTarget);
        if (e) errors.push(`${label}: 初期移動先 - ${e}`);
      }
    }
  });
  if (errors.length === 0) {
    const cost = teamCost(units as UnitConfig[]);
    if (cost > cfg.budget) errors.push(`予算超過です(${cost}/${cfg.budget}pt)`);
  }
  return { ok: errors.length === 0, errors };
}

/** ルーム設定の検証と正規化 */
export function validateMatchConfig(raw: unknown): { ok: boolean; errors: string[]; config: MatchConfig | null } {
  const errors: string[] = [];
  if (!raw || typeof raw !== 'object') return { ok: false, errors: ['設定が不正です'], config: null };
  const c = raw as MatchConfig;
  const num = (k: keyof typeof MATCH_CONFIG_LIMITS, integer = true) => {
    const v = c[k] as unknown;
    const [lo, hi] = MATCH_CONFIG_LIMITS[k];
    if (typeof v !== 'number' || !Number.isFinite(v) || (integer && !Number.isInteger(v)) || v < lo || v > hi)
      errors.push(`${k} は ${lo}〜${hi} の範囲で指定してください`);
  };
  num('roundsToWin');
  num('maxRounds');
  num('prepTimeSec');
  num('battleTimeSec');
  num('openingTimeSec');
  num('budget');
  num('minUnits');
  num('maxUnits');
  num('cumulativeWeightPct');
  if (typeof c.annihilationWin !== 'boolean') errors.push('annihilationWin は真偽値です');
  if (c.minUnits > c.maxUnits) errors.push('機体数の下限が上限を超えています');
  if (c.roundsToWin > c.maxRounds) errors.push('先取ラウンド数が最大ラウンド数を超えています');
  if (c.openingTimeSec >= c.battleTimeSec) errors.push('初期移動時間は戦闘時間より短くしてください');
  if (!['sequence', 'randomList', 'randomAll'].includes(c.mapSelection)) errors.push('マップ選択方式が不正です');
  if (!Array.isArray(c.mapList)) errors.push('マップリストが不正です');
  else {
    for (const id of c.mapList) if (!(id in MAPS)) errors.push(`不明なマップ: ${id}`);
    if (c.mapSelection !== 'randomAll' && c.mapList.length === 0) errors.push('マップリストが空です');
  }
  if (c.budget < COST_RULES.baseUnitCost * c.minUnits) errors.push('予算が最小機体数の基本費を下回っています');
  if (errors.length) return { ok: false, errors, config: null };
  return {
    ok: true,
    errors,
    config: {
      roundsToWin: c.roundsToWin,
      maxRounds: c.maxRounds,
      prepTimeSec: c.prepTimeSec,
      battleTimeSec: c.battleTimeSec,
      openingTimeSec: c.openingTimeSec,
      budget: c.budget,
      minUnits: c.minUnits,
      maxUnits: c.maxUnits,
      annihilationWin: c.annihilationWin,
      cumulativeWeightPct: c.cumulativeWeightPct,
      mapSelection: c.mapSelection,
      mapList: [...c.mapList],
    },
  };
}
