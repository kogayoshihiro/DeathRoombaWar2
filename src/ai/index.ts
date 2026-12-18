import type { AiProfileId, TeamId } from '../shared/types';
import type { TeamController } from '../simulation/battle';
import { TacticalAI, type ActionType } from './tacticalAI';
import type { Region, TeamWorld } from './worldModel';

export { TacticalAI } from './tacticalAI';
export type { UnitDebug, Candidate, Role } from './tacticalAI';

export const AI_PROFILES: Record<AiProfileId, { label: string; description: string }> = {
  tactical: { label: '戦術AI', description: '清掃と戦闘の期待価値を比較する標準AI(両陣営共通)。支援装備はチーム作戦として連携して使う' },
  tacticalLegacy: { label: '戦術AI(旧版)', description: '比較用: 集結・遮蔽・戦略層を追加する前の戦術AI' },
  tacticalSolo: { label: '戦術AI(装備は単独使用)', description: '比較用: 支援装備を連携せず、各機が自分の状況だけで使う' },
  tacticalNoShare: { label: '戦術AI(索敵共有なし)', description: '比較用: 各機は自分で見た敵だけを知る(チーム戦術層は全機の情報を使う)' },
  tacticalNoGear: { label: '戦術AI(装備不使用)', description: '比較用: 支援装備を使わない' },
  omniscient: { label: '戦術AI(全知)', description: '比較用: 知覚の制限なし。視界・煙幕に関係なく敵の位置を知る(射撃には視線が必要)' },
  cleanOnly: { label: '清掃のみ', description: '比較用: 清掃区域の選択だけを行う(射程内の敵には発砲)' },
  fightOnly: { label: '戦闘のみ', description: '比較用: 常に敵機を攻撃する(敵がいなければ清掃)' },
  turtle: { label: '自陣待機', description: '比較用: 自陣側1/3に留まり清掃・迎撃のみ行う' },
  nearest: { label: '最寄り優先', description: '比較用: 武装機は最寄りの敵、非武装機は最寄りの床へ向かう単純AI' },
};

/** 自陣側(スポーン側)の領域か */
function inOwnZone(world: TeamWorld, x: number): boolean {
  const third = world.map.width / 3;
  return world.team === 'BLUE' ? x < third : x > world.map.width - third;
}

export function createController(profile: AiProfileId = 'tactical', opts: { debug?: boolean } = {}): TacticalAI {
  const all: ActionType[] = ['initial', 'clean', 'attack', 'retreat', 'escort', 'defend', 'heal', 'deploy'];
  switch (profile) {
    case 'cleanOnly':
      return new TacticalAI({ profile, actions: new Set(['initial', 'clean']), debug: opts.debug });
    case 'fightOnly':
      return new TacticalAI({ profile, actions: new Set(['initial', 'attack', 'clean', 'heal', 'deploy']), actionBias: { attack: 100000 }, debug: opts.debug });
    case 'turtle':
      return new TacticalAI({
        profile,
        actions: new Set(all),
        regionFilter: (r: Region, w: TeamWorld) => inOwnZone(w, r.center.x),
        attackFilter: (e, w) => inOwnZone(w, e.x) || Math.abs(e.x - (w.team === 'BLUE' ? w.map.width / 3 : (2 * w.map.width) / 3)) < 60,
        debug: opts.debug,
      });
    case 'tacticalLegacy':
      return new TacticalAI({ profile, actions: new Set(all), legacy: true, debug: opts.debug });
    case 'tacticalSolo':
      return new TacticalAI({ profile, actions: new Set(all), teamOps: false, debug: opts.debug });
    case 'tacticalNoShare':
      return new TacticalAI({ profile, actions: new Set(all), shareInfo: false, debug: opts.debug });
    case 'tacticalNoGear':
      return new TacticalAI({ profile, actions: new Set(all), useSupport: false, debug: opts.debug });
    case 'omniscient':
      return new TacticalAI({ profile, actions: new Set(all), omniscient: true, debug: opts.debug });
    case 'nearest':
      return new TacticalAI({ profile, actions: new Set(['initial', 'clean', 'attack', 'heal']), naive: true, debug: opts.debug });
    default:
      return new TacticalAI({ profile: 'tactical', actions: new Set(all), debug: opts.debug });
  }
}

export function createControllers(
  blue: AiProfileId = 'tactical',
  red: AiProfileId = 'tactical',
  opts: { debug?: boolean } = {},
): Record<TeamId, TeamController & TacticalAI> {
  return { BLUE: createController(blue, opts), RED: createController(red, opts) };
}
