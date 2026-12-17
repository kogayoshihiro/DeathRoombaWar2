import raw from './equipment.json';
import type { ModuleId, SupportId } from '../shared/types';
export type { ModuleId, SupportId } from '../shared/types';

// 支援装備(サブウェポン・支援装備スロット)と特殊モジュールの定義。
// 調整値は equipment.json にまとめ、コードには振る舞いだけを書く。

export const SUPPORT_IDS: readonly SupportId[] = ['none', 'smoke', 'flash', 'molotov', 'decoy', 'emp'];
export const MODULE_IDS: readonly ModuleId[] = ['none', 'shield'];

export interface SupportItemDefinition {
  id: Exclude<SupportId, 'none'>;
  name: string;
  /** 盤面表示用の1文字 */
  short: string;
  slot: 'sub';
  cost: number;
  /** 1ラウンドの使用回数 */
  uses: number;
  /** 使用後の再使用待ち(秒) */
  cooldown: number;
  /** 効果範囲(半径) */
  radius: number;
  /** 効果時間(秒)。フラッシュは最大の妨害時間 */
  duration: number;
  /** 投擲の最大距離 */
  throwRange: number;
  /** 投擲物の速度(u/s) */
  throwSpeed: number;
  /** 投擲動作中は射撃できない(秒) */
  throwTime: number;
  /** スモーク: 展開完了までの時間 */
  bloomTime?: number;
  /** フラッシュ: 範囲端での効果時間の比率 */
  minBlindFrac?: number;
  /** フラッシュ: 炸裂点に背を向けていた場合の倍率 */
  facingAwayMul?: number;
  /** フラッシュ: 妨害中の視界 */
  blindVision?: number;
  /** モロトフ: 毎秒ダメージ */
  dps?: number;
  /** デコイ: 耐久 */
  hp?: number;
  /** デコイ: 着弾後に投擲方向へ進む速度と時間 */
  driftSpeed?: number;
  driftTime?: number;
  /** デコイ: この距離以内で見られると正体が分かる */
  revealRange?: number;
  /** EMP: 移動速度の倍率 */
  slowMul?: number;
  description: string;
}

export interface ModuleDefinition {
  id: Exclude<ModuleId, 'none'>;
  name: string;
  short: string;
  slot: 'module';
  cost: number;
  uses: number;
  cooldown: number;
  /** 障壁の半径 */
  radius: number;
  /** 障壁の持続時間(秒) */
  duration: number;
  /** 障壁の耐久 */
  hp: number;
  /** 展開直後に射撃できない時間 */
  deployTime: number;
  /** 障壁が展開した機体に追従するか(false なら設置位置に固定) */
  follow: boolean;
  description: string;
}

export interface PerceptionConfig {
  /** 視界距離 */
  visionRange: number;
  /** この距離以内なら煙越しでも見える */
  smokeCloseRange: number;
  /** 最終確認位置を保持する時間(秒) */
  forgetSec: number;
  /** 地雷を発見できる距離 */
  mineSpotRange: number;
  /** 味方と索敵情報を共有するか */
  shareInfo: boolean;
}

export interface EquipmentConfig {
  perception: PerceptionConfig;
  items: Record<Exclude<SupportId, 'none'>, SupportItemDefinition>;
  modules: Record<Exclude<ModuleId, 'none'>, ModuleDefinition>;
}

type Json = Record<string, unknown>;
function deepMerge(base: Json, over: Json): Json {
  const out: Json = { ...base };
  for (const [k, v] of Object.entries(over)) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' ? deepMerge(base[k] as Json, v as Json) : v;
  }
  return out;
}

function load(): EquipmentConfig {
  let cfg = raw as unknown as Json;
  // 比較実験用の上書き(ベンチマークのみで使用)
  const env = typeof process !== 'undefined' ? process.env?.ROOMBA_EQUIPMENT : undefined;
  if (env) cfg = deepMerge(cfg, JSON.parse(env) as Json);
  const c = cfg as unknown as EquipmentConfig;
  for (const [id, it] of Object.entries(c.items)) (it as SupportItemDefinition).id = id as SupportItemDefinition['id'];
  for (const [id, it] of Object.entries(c.modules)) (it as ModuleDefinition).id = id as ModuleDefinition['id'];
  return c;
}

export const EQUIPMENT: EquipmentConfig = load();
export const SUPPORT_ITEMS = EQUIPMENT.items;
export const MODULES = EQUIPMENT.modules;
export const PERCEPTION = EQUIPMENT.perception;

export function supportDef(id: SupportId | undefined): SupportItemDefinition | null {
  return id && id !== 'none' ? SUPPORT_ITEMS[id] ?? null : null;
}

export function supportCost(id: SupportId | undefined): number {
  return supportDef(id)?.cost ?? 0;
}

export function moduleDef(id: ModuleId | undefined): ModuleDefinition | null {
  return id && id !== 'none' ? MODULES[id] ?? null : null;
}

export function moduleCost(id: ModuleId | undefined): number {
  return moduleDef(id)?.cost ?? 0;
}

export const SUPPORT_LABEL: Record<SupportId, string> = {
  none: 'なし',
  smoke: SUPPORT_ITEMS.smoke.name,
  flash: SUPPORT_ITEMS.flash.name,
  molotov: SUPPORT_ITEMS.molotov.name,
  decoy: SUPPORT_ITEMS.decoy.name,
  emp: SUPPORT_ITEMS.emp.name,
};
export const MODULE_LABEL: Record<ModuleId, string> = { none: 'なし', shield: MODULES.shield.name };
