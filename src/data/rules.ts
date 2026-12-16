import type { MatchConfig, TacticId } from '../shared/types';

/** ルーム設定の初期値(仕様 9章) */
export const DEFAULT_MATCH_CONFIG: MatchConfig = {
  roundsToWin: 3,
  maxRounds: 15,
  prepTimeSec: 45,
  battleTimeSec: 60,
  openingTimeSec: 3,
  budget: 400,
  minUnits: 1,
  maxUnits: 8,
  annihilationWin: true,
  cumulativeWeightPct: 80,
  mapSelection: 'randomAll',
  mapList: [],
};

/** ルーム設定の許容範囲(サーバーで検証) */
export const MATCH_CONFIG_LIMITS = {
  roundsToWin: [1, 10],
  maxRounds: [1, 30],
  prepTimeSec: [5, 300],
  battleTimeSec: [10, 300],
  openingTimeSec: [0, 10],
  budget: [35, 2000],
  minUnits: [1, 8],
  maxUnits: [1, 8],
  cumulativeWeightPct: [0, 100],
} as const;

/**
 * 戦闘シミュレーションの調整値。仕様に明記のない細部の暫定値。
 * 変更理由は docs/DESIGN.md に記録する。
 */
export interface BattleRules {
  tickRate: number;
  /** 同一チーム・同一セルへの清掃寄与の上限(進捗/秒)。null で無制限 */
  teamContributionCapPerSec: number | null;
  /** 接触がなくなった進捗の自然減衰(進捗/秒)。0 で保持(既定) */
  progressDecayPerSec: number;
  /** 移動経路サンプリング間隔(ワールド単位) */
  cleanSampleSpacing: number;
  /** 機体同士の押し出し反復回数 */
  collisionIterations: number;
  /** イベントログに fire/hit を残すか(重い) */
  verboseEvents: boolean;
  /** 双方全滅時に残り時間を高速計算するか(全滅勝利OFF時) */
  fastForwardMutualWipe: boolean;
}

export const DEFAULT_BATTLE_RULES: BattleRules = {
  tickRate: 30,
  teamContributionCapPerSec: 6,
  progressDecayPerSec: 0,
  cleanSampleSpacing: 6,
  collisionIterations: 2,
  verboseEvents: true,
  fastForwardMutualWipe: true,
};

export interface TacticDefinition {
  id: TacticId;
  label: string;
  description: string;
}

export const TACTICS: Record<TacticId, TacticDefinition> = {
  auto: { id: 'auto', label: '自動最適化', description: '状況に応じて役割を変更(既定)' },
  clean: { id: 'clean', label: '清掃優先', description: '未占有床や敵床を効率的に清掃し、危険を避ける' },
  hunt: { id: 'hunt', label: '敵機体優先', description: '撃破の期待価値が高い敵を攻撃' },
  flank: { id: 'flank', label: '遊撃・裏取り', description: '敵清掃機や手薄なエリアを狙う' },
  defend: { id: 'defend', label: 'エリア防衛', description: '高価値な占有床への侵入を阻止' },
  escort: { id: 'escort', label: '護衛', description: '味方清掃機の進路と生存を確保' },
  kite: { id: 'kite', label: '距離維持', description: '適正射程を維持しながら清掃・攻撃' },
  support: { id: 'support', label: '味方支援', description: '回復・援護・設置物で貢献' },
  assault: { id: 'assault', label: '集中突破', description: '味方と連携して敵防衛を崩す' },
};

export const TACTIC_IDS = Object.keys(TACTICS) as TacticId[];
