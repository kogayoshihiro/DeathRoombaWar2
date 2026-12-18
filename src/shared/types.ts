// 共有型定義。編成データ(不変)と戦闘状態(可変)を分離し、全てID参照・シリアライズ可能にする。

export type TeamId = 'BLUE' | 'RED';
export const TEAMS: readonly TeamId[] = ['BLUE', 'RED'];
export const otherTeam = (t: TeamId): TeamId => (t === 'BLUE' ? 'RED' : 'BLUE');
export const teamIndex = (t: TeamId): 0 | 1 => (t === 'BLUE' ? 0 : 1);

/** セル所有者。0=NEUTRAL, 1=BLUE, 2=RED */
export const NEUTRAL = 0;
export const OWNER_BLUE = 1;
export const OWNER_RED = 2;
export type CellOwner = 0 | 1 | 2;
export const ownerOf = (t: TeamId): CellOwner => (t === 'BLUE' ? 1 : 2);

export interface Vec2 {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type StatKey = 'speed' | 'hp' | 'attack' | 'cleanRange' | 'cleanRate';
export const STAT_KEYS: readonly StatKey[] = ['speed', 'hp', 'attack', 'cleanRange', 'cleanRate'];
export type StatLevels = Record<StatKey, number>;

export type WeaponId =
  | 'none'
  | 'blade'
  | 'smg'
  | 'ar'
  | 'sr'
  | 'sg'
  | 'lmg'
  | 'laser'
  | 'drone'
  | 'heal'
  | 'turret'
  | 'mine';

/** サブウェポン・支援装備スロット */
export type SupportId = 'none' | 'smoke' | 'flash' | 'molotov' | 'decoy' | 'emp';
/** 特殊モジュールスロット */
export type ModuleId = 'none' | 'shield';
export type ThrownItem = Exclude<SupportId, 'none'>;

export type TacticId =
  | 'auto'
  | 'clean'
  | 'hunt'
  | 'flank'
  | 'defend'
  | 'escort'
  | 'kite'
  | 'support'
  | 'assault';

export type AiProfileId = 'tactical' | 'tacticalLegacy' | 'tacticalSolo' | 'tacticalNoShare' | 'tacticalNoGear' | 'omniscient' | 'cleanOnly' | 'fightOnly' | 'turtle' | 'nearest';

// ---------------------------------------------------------------- 編成(不変)

export interface UnitConfig {
  id: string;
  name: string;
  stats: StatLevels;
  /** メインウェポン */
  weapon: WeaponId;
  /** サブウェポン・支援装備(任意) */
  support?: SupportId;
  /** 特殊モジュール(任意) */
  module?: ModuleId;
  tactic: TacticId;
  /** 冒頭の初期移動先(ワールド座標)。null/未指定ならAIが決める */
  initialTarget?: Vec2 | null;
}

export interface TeamConfig {
  team: TeamId;
  units: UnitConfig[];
  aiProfile?: AiProfileId;
}

export type MapSelectionMode = 'sequence' | 'randomList' | 'randomAll';

export interface MatchConfig {
  roundsToWin: number;
  maxRounds: number;
  prepTimeSec: number;
  battleTimeSec: number;
  openingTimeSec: number;
  budget: number;
  minUnits: number;
  maxUnits: number;
  annihilationWin: boolean;
  /** 累積占有面積の重み(0..100)。終了時面積の重みは 100 - この値 */
  cumulativeWeightPct: number;
  mapSelection: MapSelectionMode;
  mapList: string[];
}

// ---------------------------------------------------------------- データ定義

export type WeaponKind = 'none' | 'melee' | 'gun' | 'beam' | 'heal' | 'drone' | 'turret' | 'mine';

export interface WeaponDefinition {
  id: WeaponId;
  name: string;
  kind: WeaponKind;
  cost: number;
  /** 最大射程(中心間距離) */
  range: number;
  /** AIが維持したい適正距離 */
  preferredRange: number;
  /** 1発あたりダメージ(beam/heal は毎秒量) */
  damage: number;
  pellets: number;
  projectileSpeed: number;
  /** 連射間隔(秒) */
  fireInterval: number;
  magazine: number;
  reloadTime: number;
  /** 拡散(ラジアン, 左右の最大ずれ) */
  spread: number;
  /** 攻撃倍率を適用するか */
  scalesWithAttack: boolean;
  /** 設置物/子機: 同時に存在できる上限 */
  maxActive: number;
  /** 設置物/子機: 再設置クールダウン(秒) */
  cooldown: number;
  /** 設置物/子機: 寿命(秒) */
  lifetime: number;
  deployableHp: number;
  /** 設置物/子機の武器パラメータ */
  deployRange: number;
  deployDamage: number;
  deployFireInterval: number;
  /** 地雷: 起爆半径 / 爆風半径 / 起動時間 */
  triggerRadius: number;
  blastRadius: number;
  armTime: number;
  /** 設置に要する静止時間(秒) */
  deployTime: number;
  /** 移動速度倍率(重量武器) */
  moveSpeedMul: number;
  /**
   * 照準(覗き込み)に要する時間(秒)。0なら照準なしで常に spread で撃つ。
   * 照準中は aimMaxSpeed 以下まで止まっている必要があり、それより速く動くと照準が解ける。
   * 照準が完了していない射撃は hipSpread の拡散になる(腰だめ撃ち)。
   */
  aimTime: number;
  /** 照準を維持できる最高速度(ワールド単位/秒) */
  aimMaxSpeed: number;
  /** 照準未完了時の拡散(ラジアン) */
  hipSpread: number;
  /** 目標を切り替えた時に残る照準の割合(0..1) */
  aimRetargetKeep: number;
  description: string;
  recommendedTactics: TacticId[];
}

export interface MapDefinition {
  id: string;
  name: string;
  description: string;
  width: number;
  height: number;
  cellSize: number;
  symmetry: 'mirrorX' | 'rotate180';
  /** 壁・障害物(セル境界に整列した矩形) */
  walls: Rect[];
  spawns: Record<TeamId, Rect>;
  /** ナビゲーション設定。グリッドは壁から生成する */
  navigation: { cellSize: number; unitRadius: number };
}

// ---------------------------------------------------------------- 戦闘状態(可変)

export interface TerritoryCell {
  cleanable: boolean;
  owner: CellOwner;
  /** 0=なし, 1=BLUE, 2=RED */
  challenger: CellOwner;
  /** 0..1 */
  progress: number;
}

export interface WeaponState {
  ammo: number;
  cooldown: number;
  reloadTimer: number;
  /** 設置物クールダウン */
  abilityCooldown: number;
  /** 設置動作の残り時間 */
  deployTimer: number;
  /** beam/heal の照射先 */
  beamTargetId: string | null;
  /** 照準の進み具合(0..1、aimTime のある武器のみ) */
  aim: number;
  /** 照準中の目標 */
  aimTargetId: string | null;
}

export interface UnitStats {
  damageDealt: number;
  damageTaken: number;
  healingDone: number;
  kills: number;
  /** 所有権変更に寄与したセル数(分析値) */
  cellsCaptured: number;
  /** 清掃寄与量の合計(分析値) */
  cleanContribution: number;
  deathTick: number | null;
}

export interface UnitState {
  id: string;
  team: TeamId;
  index: number;
  name: string;
  weapon: WeaponId;
  tactic: TacticId;
  x: number;
  y: number;
  prevX: number;
  prevY: number;
  vx: number;
  vy: number;
  facing: number;
  radius: number;
  /** HP は内部的にミリHP整数で保持(順序非依存の合算のため) */
  hpMilli: number;
  maxHpMilli: number;
  alive: boolean;
  speed: number;
  attackMul: number;
  cleanRadius: number;
  cleanRate: number;
  levels: StatLevels;
  initialTarget: Vec2 | null;
  weaponState: WeaponState;
  support: SupportId;
  module: ModuleId;
  supportState: SupportState;
  /** 光学センサー妨害の残りtick */
  blindTicks: number;
  /** EMP妨害の残りtick(移動が鈍り、電子装備が止まる) */
  empTicks: number;
  /** 特殊モジュールの残り使用回数・再使用待ち */
  moduleState: SupportState;
  stats: UnitStats;
}

export interface SupportState {
  /** 残り使用回数 */
  uses: number;
  /** 再使用待ち(秒) */
  cooldown: number;
}

/** 飛行中の投擲物 */
export interface GrenadeState {
  id: string;
  item: ThrownItem;
  team: TeamId;
  ownerId: string;
  x: number;
  y: number;
  /** 投擲開始点・着弾予定点(描画の放物線用) */
  sx: number;
  sy: number;
  tx: number;
  ty: number;
  /** 残り飛行距離 */
  remaining: number;
  /** 使用記録の番号(分析用) */
  logIndex: number;
}

/** デコイ(敵の知覚に機体として映る囮) */
export interface DecoyState {
  id: string;
  team: TeamId;
  ownerId: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  facing: number;
  hpMilli: number;
  maxHpMilli: number;
  alive: boolean;
  /** 敵に正体を見破られたか(近距離で確認・被弾) */
  revealed: boolean;
  ttl: number;
  age: number;
  logIndex: number;
}

/** シールドジェネレーターが張る障壁(外から入る敵の弾・ビームを止める) */
export interface ShieldState {
  id: string;
  team: TeamId;
  ownerId: string;
  x: number;
  y: number;
  radius: number;
  hpMilli: number;
  maxHpMilli: number;
  alive: boolean;
  ttl: number;
  age: number;
  /** EMPで停止中の残りtick */
  empTicks: number;
  logIndex: number;
}

export type AreaEffectKind = 'smoke' | 'fire';

/** 煙幕・炎上などの範囲効果 */
export interface AreaEffectState {
  id: string;
  kind: AreaEffectKind;
  team: TeamId;
  ownerId: string;
  x: number;
  y: number;
  /** 最大半径 */
  radius: number;
  /** 経過tick / 総tick */
  age: number;
  ttl: number;
  logIndex: number;
}

/** 支援装備の使用記録(分析・検証用。シミュレーション結果には影響しない) */
export interface SupportUseRecord {
  tick: number;
  item: ThrownItem | 'shield';
  team: TeamId;
  ownerId: string;
  /** AIが付けた使用目的(例: smoke-push) */
  tag: string;
  x: number;
  y: number;
  /** 着弾tick */
  detonateTick: number | null;
  /** フラッシュで妨害した敵機数 */
  blinded: number;
  /** 効果を受けた敵への味方の追撃ダメージ(妨害中・炎上範囲内) */
  followupDamage: number;
  /** モロトフの与ダメージ */
  fireDamage: number;
  /** 着弾時に範囲内にいた敵機 */
  enemiesInside: number;
  /** 着弾時に範囲内にいた敵が1.5秒後に範囲外へ出た数 */
  displaced: number;
  /** スモーク: 射程内の敵→味方の射線を遮った量(本・秒) */
  screenLineSec: number;
  /** デコイ: 敵がデコイを攻撃目標にしていた時間(機・秒)と、デコイが受けたダメージ */
  decoyTargetSec: number;
  decoyDamage: number;
  /** EMP: 妨害した敵機・敵設置物の数 */
  empUnits: number;
  empDeployables: number;
  /** シールド: 止めた敵の射撃ダメージ */
  absorbed: number;
}

export type DeployableKind = 'drone' | 'turret' | 'mine';

export interface DeployableState {
  id: string;
  kind: DeployableKind;
  team: TeamId;
  ownerId: string;
  x: number;
  y: number;
  hpMilli: number;
  maxHpMilli: number;
  alive: boolean;
  /** 残り寿命(tick) */
  ttl: number;
  cooldown: number;
  armed: boolean;
  armTimer: number;
  attackMul: number;
  facing: number;
  /** 光学センサー妨害の残りtick */
  blindTicks: number;
  /** EMP停止の残りtick */
  empTicks: number;
}

export interface ProjectileState {
  id: string;
  team: TeamId;
  sourceId: string;
  /** 撃破時に戦績を加算する主力機体ID */
  ownerUnitId: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  damageMilli: number;
  rangeLeft: number;
  weapon: WeaponId;
}

export type BattleEventType =
  | 'phase'
  | 'fire'
  | 'hit'
  | 'heal'
  | 'kill'
  | 'deploy'
  | 'deployable_destroyed'
  | 'explode'
  | 'capture'
  | 'reload'
  | 'throw'
  | 'detonate'
  | 'blind'
  | 'emp'
  | 'decoy_revealed'
  | 'shield_up'
  | 'shield_down'
  | 'end';

export interface BattleEvent {
  tick: number;
  type: BattleEventType;
  actor: string | null;
  target: string | null;
  value: number;
}

export interface ScoreState {
  /** 各陣営の現在所有セル数 [BLUE, RED] */
  ownedCells: [number, number];
  /** 累積セルtick数 [BLUE, RED] */
  cumulativeCellTicks: [number, number];
  elapsedTicks: number;
  /** 清掃可能セル総数 N */
  totalCells: number;
}

export type BattleEndReason = 'annihilation' | 'score' | 'mutual_annihilation' | 'draw';

export interface BattleResult {
  winner: TeamId | null;
  reason: BattleEndReason;
  endTick: number;
  /** 早期終了(全滅)か */
  early: boolean;
  scores: Record<TeamId, ScoreBreakdown>;
}

export interface ScoreBreakdown {
  /** 平均占有率 C */
  averageShare: number;
  /** 終了時占有率 F */
  finalShare: number;
  cumulativePoints: number;
  finalPoints: number;
  total: number;
  /** 判定に使う丸め前の厳密値(整数) */
  exactKey: number;
}

export type RoundPhase =
  | 'MAP_REVEAL'
  | 'PREPARATION'
  | 'LOCKED'
  | 'OPENING'
  | 'AUTOBATTLE'
  | 'ROUND_RESULT'
  | 'NEXT_ROUND'
  | 'MATCH_RESULT';

export interface RoundSummary {
  round: number;
  mapId: string;
  result: BattleResult;
  /** 占有率推移 [tick, blueShare, redShare][] */
  timeline: [number, number, number][];
  units: UnitSummary[];
}

export interface UnitSummary {
  id: string;
  team: TeamId;
  name: string;
  weapon: WeaponId;
  damageDealt: number;
  damageTaken: number;
  healingDone: number;
  kills: number;
  cellsCaptured: number;
  cleanContribution: number;
  survivalSec: number;
  alive: boolean;
}

export interface RoundState {
  round: number;
  phase: RoundPhase;
  mapId: string;
  seed: number;
  formations: Partial<Record<TeamId, TeamConfig>>;
  ready: Record<TeamId, boolean>;
  result: RoundSummary | null;
}

export interface MatchState {
  config: MatchConfig;
  round: RoundState;
  wins: Record<TeamId, number>;
  draws: number;
  history: RoundSummary[];
  winner: TeamId | null | 'DRAW';
  finished: boolean;
}

// ---------------------------------------------------------------- AIコマンド

export type AbilityCommand =
  | { type: 'deploy'; kind: DeployableKind }
  | { type: 'reload' }
  | { type: 'throw'; item: ThrownItem; x: number; y: number; tag?: string }
  | { type: 'shield'; tag?: string }
  | null;

export interface UnitCommand {
  /** 希望移動ベクトル(長さ0..1 = 最高速度に対する比率) */
  moveX: number;
  moveY: number;
  /** 攻撃/回復の対象ID(主力機体 or 設置物) */
  targetId: string | null;
  ability: AbilityCommand;
  /** 撃たずに照準だけ続ける(照準のある武器で、照準完了まで待つとき) */
  holdFire?: boolean;
}
