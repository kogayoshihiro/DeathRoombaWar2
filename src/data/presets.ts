import { moduleCost, supportCost } from './equipment';
import { STAT_KEYS, type ModuleId, type SupportId, type TacticId, type UnitConfig, type WeaponId } from '../shared/types';
import { COST_RULES, STAT_LEVEL_MIN, stepCost, upgradeCost } from './stats';
import { WEAPONS } from './weapons';

// 編成テンプレート(ベンチマーク用の比較編成を兼ねる)。予算400pt以内。

/** recommended: 推奨編成(対戦で使える強さを計測済み) / gear: 支援装備を使う編成 / test: 比較・検証用(仕様14.2の比較編成など。弱いものを含む) */
export type PresetCategory = 'recommended' | 'gear' | 'test';

export const PRESET_CATEGORY_LABEL: Record<PresetCategory, string> = {
  recommended: '推奨編成',
  gear: '支援装備を使う編成',
  test: '比較・検証用(弱いものを含む)',
};

export interface FormationPreset {
  id: string;
  name: string;
  description: string;
  category: PresetCategory;
  units: UnitConfig[];
}

type L = [number, number, number, number, number]; // speed, hp, attack, cleanRange, cleanRate

function u(i: number, name: string, weapon: WeaponId, tactic: TacticId, l: L, support: SupportId = 'none', module: ModuleId = 'none'): UnitConfig {
  return {
    id: `u${i}`,
    name,
    weapon,
    support,
    module,
    tactic,
    stats: { speed: l[0], hp: l[1], attack: l[2], cleanRange: l[3], cleanRate: l[4] },
    initialTarget: null,
  };
}

const CATEGORY: Record<string, PresetCategory> = {
  fast_few: 'recommended',
  shield_push: 'gear',
  // Phase 6 で支援装備の検証用に作った編成(smoke_push など)は、新しい推奨編成に対して勝ち点 19〜30% のため比較・検証用
};

function preset(id: string, name: string, description: string, list: [string, WeaponId, TacticId, L, SupportId?, ModuleId?][], category?: PresetCategory): FormationPreset {
  return { id, name, description, category: category ?? CATEGORY[id] ?? 'test', units: list.map((x, i) => u(i, x[0], x[1], x[2], x[3], x[4], x[5])) };
}

export const PRESETS: FormationPreset[] = [
  // ---- 推奨編成(プリセット探索で選んだもの。docs/BALANCE_LOG.md「AI強化・プリセット再設計」)
  preset('strike_team', '突撃小隊', 'AR3機が揃って前に出て敵を減らし、高速の清掃機1機が床を広げる。迷ったらこれ', [
    ['AR-1', 'ar', 'assault', [3, 4, 3, 1, 1]],
    ['AR-2', 'ar', 'assault', [3, 3, 3, 1, 1]],
    ['AR-3', 'ar', 'auto', [3, 3, 3, 1, 1]],
    ['Sweeper', 'none', 'clean', [4, 1, 1, 4, 4]],
  ], 'recommended'),
  preset('skirmish_trio', '高速武装清掃', '高速で清掃も得意な武装機3機。各自が床を広げ、出会った敵は撃つ。障壁前進に強くレーザー戦線に弱い', [
    ['Dash-1', 'smg', 'auto', [4, 3, 3, 4, 3]],
    ['Dash-2', 'smg', 'flank', [4, 3, 3, 4, 3]],
    ['Dash-3', 'ar', 'auto', [4, 3, 3, 4, 3]],
  ], 'recommended'),
  preset('laser_line', 'レーザー戦線', 'レーザー2機が射線を維持して削り、護衛のARが止めを刺す。高速機に強く障壁に弱い', [
    ['Laser-1', 'laser', 'kite', [4, 3, 3, 1, 1]],
    ['Laser-2', 'laser', 'auto', [3, 3, 3, 1, 1]],
    ['AR', 'ar', 'escort', [3, 3, 3, 1, 1]],
    ['Sweeper', 'none', 'clean', [4, 1, 1, 4, 4]],
  ], 'recommended'),
  preset('shield_wall', '障壁前進', 'シールドを張ったAR2機が射撃を防ぎながら前に出る。レーザー・射撃戦に強く高速機に弱い', [
    ['AR-SH1', 'ar', 'assault', [3, 3, 3, 1, 1], 'none', 'shield'],
    ['AR-SH2', 'ar', 'auto', [3, 3, 3, 1, 1], 'none', 'shield'],
    ['SMG', 'smg', 'flank', [3, 2, 3, 1, 1]],
    ['Sweeper', 'none', 'clean', [3, 1, 1, 4, 4]],
  ], 'recommended'),
  preset('heavy_duo', '重装2機+清掃', '高HP・高火力のARとLMGが撃ち合いに勝ち、清掃機2機が床を取る', [
    ['Heavy-AR', 'ar', 'auto', [3, 4, 3, 1, 1]],
    ['Heavy-LMG', 'lmg', 'auto', [2, 4, 3, 1, 1]],
    ['Sweeper-1', 'none', 'clean', [3, 1, 1, 4, 4]],
    ['Sweeper-2', 'none', 'clean', [3, 1, 1, 4, 4]],
  ], 'recommended'),
  preset('escort_pairs', 'ペア行動', '清掃機に護衛を1機ずつ付けた2組。床を取りながら、近づく敵を護衛が迎え撃つ', [
    ['Guard-AR', 'ar', 'escort', [3, 4, 3, 1, 1]],
    ['Sweeper-1', 'none', 'clean', [4, 1, 1, 4, 4]],
    ['Guard-SMG', 'smg', 'escort', [3, 3, 3, 1, 1]],
    ['Sweeper-2', 'none', 'clean', [4, 1, 1, 4, 4]],
  ], 'recommended'),
  preset('smoke_strike', '煙幕突撃', '煙幕で射線を切り、閃光で妨害してからAR2機とSMGが一斉に入る', [
    ['AR-S', 'ar', 'assault', [3, 3, 3, 1, 1], 'smoke'],
    ['AR-F', 'ar', 'assault', [3, 3, 3, 1, 1], 'flash'],
    ['SMG', 'smg', 'assault', [3, 3, 3, 1, 1]],
    ['Sweeper', 'none', 'clean', [3, 1, 1, 4, 4]],
  ], 'gear'),
  preset('molotov_anvil', '焼夷包囲', '炎で陣取る敵を追い出し、待ち構えるLMGとARが出てきた所を撃つ', [
    ['AR-M', 'ar', 'auto', [3, 3, 3, 1, 1], 'molotov'],
    ['LMG', 'lmg', 'defend', [3, 3, 3, 1, 1]],
    ['SMG-M', 'smg', 'flank', [3, 2, 3, 1, 1], 'molotov'],
    ['Sweeper', 'none', 'clean', [3, 1, 1, 4, 4]],
  ], 'gear'),
  // ---- 従来の編成(仕様 14.2 の比較編成を含む)
  preset('balanced', '均衡型', '清掃機・射撃機・遊撃機のバランス型', [
    ['AR-1', 'ar', 'auto', [3, 3, 2, 2, 2]],
    ['AR-2', 'ar', 'escort', [3, 3, 2, 2, 2]],
    ['Sweeper', 'none', 'clean', [3, 1, 1, 3, 3]],
    ['SMG', 'smg', 'flank', [3, 2, 2, 2, 2]],
    ['Mop', 'none', 'clean', [2, 1, 1, 2, 3]],
  ]),
  preset('all_cleaners', '全機清掃特化', '武装なしの清掃機6機', [
    ['Clean-1', 'none', 'clean', [3, 1, 1, 3, 3]],
    ['Clean-2', 'none', 'clean', [3, 1, 1, 3, 3]],
    ['Clean-3', 'none', 'clean', [3, 1, 1, 3, 3]],
    ['Clean-4', 'none', 'clean', [3, 1, 1, 3, 3]],
    ['Clean-5', 'none', 'clean', [3, 1, 1, 3, 3]],
    ['Clean-6', 'none', 'clean', [3, 1, 1, 3, 3]],
  ]),
  preset('fast_few', '高速少数型', '高速SMG機3機', [
    ['Dash-1', 'smg', 'auto', [4, 3, 3, 4, 3]],
    ['Dash-2', 'smg', 'flank', [4, 3, 3, 4, 3]],
    ['Dash-3', 'smg', 'auto', [4, 3, 3, 4, 3]],
  ]),
  preset('swarm', '多数低コスト型', '低コスト機8機', [
    ['Bit-1', 'none', 'clean', [2, 1, 1, 2, 1]],
    ['Bit-2', 'none', 'clean', [2, 1, 1, 2, 1]],
    ['Bit-3', 'none', 'clean', [2, 1, 1, 2, 1]],
    ['Bit-4', 'none', 'clean', [2, 1, 1, 2, 1]],
    ['Bit-5', 'none', 'clean', [2, 1, 1, 2, 1]],
    ['Sting-1', 'smg', 'auto', [1, 1, 1, 1, 1]],
    ['Sting-2', 'smg', 'escort', [1, 1, 1, 1, 1]],
    ['Sting-3', 'smg', 'flank', [1, 1, 1, 1, 1]],
  ]),
  preset('heavy_few', '少数重装型', '高HP・高火力の3機', [
    ['Tank-LMG', 'lmg', 'auto', [3, 3, 3, 2, 2]],
    ['Tank-AR', 'ar', 'assault', [3, 4, 4, 2, 2]],
    ['Tank-SG', 'sg', 'escort', [3, 4, 4, 2, 2]],
  ]),
  preset('all_attack', '全機攻撃特化', 'AR装備の攻撃機5機', [
    ['Gun-1', 'ar', 'hunt', [2, 2, 2, 1, 1]],
    ['Gun-2', 'ar', 'hunt', [2, 2, 2, 1, 1]],
    ['Gun-3', 'ar', 'assault', [2, 2, 3, 1, 1]],
    ['Gun-4', 'ar', 'assault', [2, 3, 3, 1, 1]],
    ['Gun-5', 'ar', 'hunt', [2, 3, 3, 1, 1]],
  ]),
  preset('sr_camp', 'SR待ち', 'SR3機で射線を確保し、清掃機2機が床を取る', [
    ['Snipe-1', 'sr', 'defend', [1, 3, 3, 1, 1]],
    ['Snipe-2', 'sr', 'kite', [1, 3, 3, 1, 1]],
    ['Snipe-3', 'sr', 'defend', [1, 3, 3, 1, 1]],
    ['Clean-1', 'none', 'clean', [2, 1, 1, 3, 3]],
    ['Clean-2', 'none', 'clean', [2, 1, 1, 3, 3]],
  ]),
  preset('fortress', '地雷・タレット防衛', 'タレットと地雷で清掃区域を守る', [
    ['Turret-1', 'turret', 'defend', [1, 3, 3, 2, 2]],
    ['Turret-2', 'turret', 'defend', [1, 3, 3, 2, 2]],
    ['Mine-1', 'mine', 'defend', [2, 1, 3, 1, 1]],
    ['Mine-2', 'mine', 'flank', [2, 1, 3, 1, 1]],
    ['Clean', 'none', 'clean', [1, 1, 1, 3, 3]],
  ]),
  preset('sustain', '回復耐久', '回復機2機で前衛を支える', [
    ['Medic-1', 'heal', 'support', [2, 2, 1, 1, 1]],
    ['Medic-2', 'heal', 'support', [2, 3, 1, 1, 1]],
    ['Guard-1', 'ar', 'auto', [1, 3, 2, 1, 1]],
    ['Guard-2', 'ar', 'auto', [1, 3, 2, 1, 1]],
    ['Heavy', 'lmg', 'defend', [1, 3, 1, 1, 1]],
    ['Mop', 'none', 'clean', [1, 1, 1, 1, 1]],
  ]),
  preset('clean_escort', '清掃機＋護衛', '高性能清掃機2機を護衛3機が守る', [
    ['Sweeper-1', 'none', 'clean', [3, 1, 1, 3, 3]],
    ['Sweeper-2', 'none', 'clean', [3, 1, 1, 3, 3]],
    ['Escort-1', 'ar', 'escort', [3, 3, 3, 1, 1]],
    ['Escort-2', 'ar', 'escort', [3, 3, 3, 1, 1]],
    ['Escort-3', 'sg', 'escort', [2, 3, 1, 1, 1]],
  ]),
  preset('drone_laser', '子機＋レーザー', '子機とレーザーで距離を保って削る', [
    ['Drone-1', 'drone', 'support', [2, 2, 3, 1, 1]],
    ['Drone-2', 'drone', 'kite', [2, 2, 3, 1, 1]],
    ['Laser-1', 'laser', 'kite', [2, 2, 3, 1, 1]],
    ['Laser-2', 'laser', 'auto', [2, 2, 3, 1, 1]],
    ['Clean', 'none', 'clean', [2, 1, 1, 3, 3]],
  ]),
  // ---- 支援装備を使う編成(Phase 6)
  preset('smoke_push', '煙幕前進', '煙幕で長射程の射線を切り、短中射程機で距離を詰める', [
    ['AR-S1', 'ar', 'assault', [3, 3, 2, 1, 1], 'smoke'],
    ['AR-S2', 'ar', 'auto', [3, 3, 2, 1, 1], 'smoke'],
    ['SMG', 'smg', 'assault', [4, 2, 2, 1, 1]],
    ['Sweeper', 'none', 'clean', [3, 1, 1, 3, 3]],
    ['Mop', 'none', 'clean', [2, 1, 1, 2, 3]],
  ]),
  preset('flash_breach', '閃光突入', '閃光で敵の光学センサーを妨害し、短射程機が一斉に突入する', [
    ['SMG-F1', 'smg', 'assault', [3, 2, 2, 1, 1], 'flash'],
    ['SG-F2', 'sg', 'assault', [3, 3, 2, 1, 1], 'flash'],
    ['SMG', 'smg', 'hunt', [3, 2, 2, 1, 1]],
    ['AR', 'ar', 'auto', [3, 2, 2, 1, 1]],
    ['Sweeper', 'none', 'clean', [3, 1, 1, 3, 3]],
  ]),
  preset('molotov_siege', '焼夷排除', '炎で陣取る敵・清掃中の敵を追い出し、出てきた所を射撃する', [
    ['AR-M1', 'ar', 'auto', [3, 3, 2, 1, 1], 'molotov'],
    ['AR-M2', 'ar', 'hunt', [3, 2, 2, 1, 1], 'molotov'],
    ['LMG', 'lmg', 'defend', [2, 3, 2, 1, 1]],
    ['Sweeper', 'none', 'clean', [3, 1, 1, 3, 3]],
    ['Mop', 'none', 'clean', [2, 1, 1, 2, 3]],
  ]),
  preset('support_unit', '支援専用機入り', '武装なしの支援専用機(煙幕・閃光)が清掃しながら味方を援護', [
    ['Smoker', 'none', 'support', [3, 2, 1, 3, 2], 'smoke'],
    ['Flasher', 'none', 'support', [3, 2, 1, 2, 2], 'flash'],
    ['AR-1', 'ar', 'auto', [3, 3, 3, 1, 1]],
    ['SMG', 'smg', 'assault', [3, 3, 2, 1, 1]],
    ['Sweeper', 'none', 'clean', [3, 1, 1, 3, 3]],
  ]),
  preset('gear_spam', '全機装備', '全機が支援装備を持つ(過剰使用の検証用)。清掃機も煙幕を持つ', [
    ['AR-S', 'ar', 'auto', [2, 2, 2, 1, 1], 'smoke'],
    ['AR-F', 'ar', 'assault', [2, 2, 2, 1, 1], 'flash'],
    ['SMG-F', 'smg', 'assault', [2, 2, 1, 1, 1], 'flash'],
    ['SMG-M', 'smg', 'hunt', [2, 2, 1, 1, 1], 'molotov'],
    ['Sweep-S', 'none', 'clean', [3, 1, 1, 3, 2], 'smoke'],
  ]),
  preset('shield_push', 'シールド前進', 'シールドを張った射撃機が長射程の射線の中で前進・清掃する(第2段)', [
    ['AR-SH1', 'ar', 'assault', [3, 2, 2, 1, 1], 'none', 'shield'],
    ['AR-SH2', 'ar', 'auto', [3, 3, 2, 1, 1], 'none', 'shield'],
    ['SMG', 'smg', 'assault', [3, 2, 2, 1, 1]],
    ['Sweeper', 'none', 'clean', [3, 1, 1, 3, 3]],
    ['Mop', 'none', 'clean', [2, 1, 1, 2, 3]],
  ]),
  preset('emp_hunt', 'EMP追撃', 'EMPで距離を取る長射程や設置物を止め、高速の短射程機が詰める(第2段)', [
    ['SMG-E1', 'smg', 'hunt', [4, 2, 2, 1, 1], 'emp'],
    ['SMG-E2', 'smg', 'hunt', [4, 2, 2, 1, 1], 'emp'],
    ['AR', 'ar', 'auto', [3, 3, 2, 1, 1]],
    ['Sweeper', 'none', 'clean', [3, 1, 1, 3, 3]],
    ['Mop', 'none', 'clean', [2, 1, 1, 2, 3]],
  ]),
  preset('decoy_feint', 'デコイ陽動', 'デコイで敵の射撃を逸らし、その間に攻める(第2段)', [
    ['AR-D1', 'ar', 'auto', [3, 3, 2, 1, 1], 'decoy'],
    ['SMG-D2', 'smg', 'flank', [4, 2, 2, 1, 1], 'decoy'],
    ['AR', 'ar', 'assault', [3, 3, 2, 1, 1]],
    ['Sweeper', 'none', 'clean', [3, 1, 1, 3, 3]],
    ['Mop', 'none', 'clean', [2, 1, 1, 2, 3]],
  ]),
  preset('full_kit', '全機フル装備', '全機がサブ・支援装備とシールドを持つ(過剰使用の検証用、第2段)', [
    ['AR-1', 'ar', 'auto', [2, 2, 2, 1, 1], 'smoke', 'shield'],
    ['AR-2', 'ar', 'assault', [2, 2, 2, 1, 1], 'emp', 'shield'],
    ['SMG', 'smg', 'assault', [2, 2, 1, 1, 1], 'flash', 'shield'],
    ['Sweep', 'none', 'clean', [2, 1, 1, 2, 2], 'decoy', 'shield'],
  ]),
  preset('sr_shield', 'SR待ち+シールド', 'SR待ち型がシールドを持つ場合(対抗手段の対称性の確認用、第2段)', [
    ['Snipe-1', 'sr', 'defend', [1, 2, 2, 1, 1], 'none', 'shield'],
    ['Snipe-2', 'sr', 'kite', [1, 2, 2, 1, 1], 'none', 'shield'],
    ['Snipe-3', 'sr', 'defend', [1, 3, 3, 1, 1]],
    ['Clean-1', 'none', 'clean', [2, 1, 1, 3, 3]],
    ['Clean-2', 'none', 'clean', [2, 1, 1, 3, 3]],
  ]),
  preset('phase1', '基本4機(試作)', 'Phase1の固定編成: AR×2・ブレード・清掃機', [
    ['AR-1', 'ar', 'auto', [2, 2, 1, 1, 1]],
    ['AR-2', 'ar', 'auto', [2, 2, 1, 1, 1]],
    ['Blade', 'blade', 'auto', [3, 2, 1, 1, 1]],
    ['Cleaner', 'none', 'clean', [1, 1, 1, 2, 2]],
  ]),
];

const unitCostOf = (u: UnitConfig) => COST_RULES.baseUnitCost + upgradeCost(u.stats) + WEAPONS[u.weapon].cost + supportCost(u.support) + moduleCost(u.module);

/**
 * 予算超過の編成を、節約額が最大の1段階から順に下げて予算内に収める(強化費表の比較実験・プリセット再調整用)。
 * 同額なら高いレベル、次に機体の並び順で選ぶ。
 */
export function fitToBudget(units: UnitConfig[], budget: number): UnitConfig[] {
  const out = units.map((u) => ({ ...u, stats: { ...u.stats } }));
  const total = () => out.reduce((a, u) => a + unitCostOf(u), 0);
  while (total() > budget) {
    let best: { i: number; k: (typeof STAT_KEYS)[number]; save: number; lv: number } | null = null;
    out.forEach((u, i) => {
      for (const k of STAT_KEYS) {
        const lv = u.stats[k];
        if (lv <= STAT_LEVEL_MIN) continue;
        const save = stepCost(k, lv - 1);
        if (!best || save > best.save || (save === best.save && lv > best.lv)) best = { i, k, save, lv };
      }
    });
    if (!best) break;
    const b = best as { i: number; k: (typeof STAT_KEYS)[number] };
    out[b.i].stats[b.k]--;
  }
  return out;
}

// 比較実験用: ROOMBA_FIT_PRESETS=1 で強化費表の変更後もプリセットを予算400pt内に自動調整する
if (typeof process !== 'undefined' && process.env?.ROOMBA_FIT_PRESETS) for (const p of PRESETS) p.units = fitToBudget(p.units, 400);

export function getPreset(id: string): FormationPreset {
  const p = PRESETS.find((x) => x.id === id);
  if (!p) throw new Error(`unknown preset: ${id}`);
  return p;
}

export function clonePresetUnits(id: string): UnitConfig[] {
  return getPreset(id).units.map((x) => ({ ...x, stats: { ...x.stats }, initialTarget: null }));
}
