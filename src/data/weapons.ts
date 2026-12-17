import type { WeaponDefinition, WeaponId } from '../shared/types';

// 武器・特殊装備の定義(試作値)。数値はベンチマークで調整する前提で、均衡は保証しない。
// 変更履歴は docs/BALANCE_LOG.md に記録する。

const base: Omit<WeaponDefinition, 'id' | 'name' | 'kind' | 'cost' | 'description' | 'recommendedTactics'> = {
  range: 0,
  preferredRange: 0,
  damage: 0,
  pellets: 1,
  projectileSpeed: 0,
  fireInterval: 1,
  magazine: 1,
  reloadTime: 1,
  spread: 0,
  scalesWithAttack: true,
  maxActive: 0,
  cooldown: 0,
  lifetime: 0,
  deployableHp: 0,
  deployRange: 0,
  deployDamage: 0,
  deployFireInterval: 1,
  triggerRadius: 0,
  blastRadius: 0,
  armTime: 0,
  deployTime: 0,
  moveSpeedMul: 1,
  aimTime: 0,
  aimMaxSpeed: 0,
  hipSpread: 0,
  aimRetargetKeep: 0,
};

const WEAPON_TABLE: Record<WeaponId, WeaponDefinition> = {
  none: {
    ...base,
    id: 'none',
    name: 'なし',
    kind: 'none',
    cost: 0,
    scalesWithAttack: false,
    description: '清掃特化。攻撃しない',
    recommendedTactics: ['clean', 'auto'],
  },
  blade: {
    ...base,
    id: 'blade',
    name: 'ブレード',
    kind: 'melee',
    cost: 12,
    range: 34,
    preferredRange: 24,
    damage: 15,
    fireInterval: 0.4,
    magazine: 999,
    reloadTime: 0,
    description: '近接。遮蔽を使い孤立した敵に接近',
    recommendedTactics: ['flank', 'hunt', 'auto'],
  },
  smg: {
    ...base,
    id: 'smg',
    name: 'SMG',
    kind: 'gun',
    cost: 16,
    range: 150,
    preferredRange: 90,
    damage: 4,
    projectileSpeed: 520,
    fireInterval: 0.085,
    magazine: 36,
    reloadTime: 1.6,
    spread: 0.13,
    description: '短射程・高連射。側面攻撃・追撃',
    recommendedTactics: ['flank', 'hunt', 'auto'],
  },
  ar: {
    ...base,
    id: 'ar',
    name: 'AR',
    kind: 'gun',
    cost: 20,
    range: 240,
    preferredRange: 170,
    damage: 7,
    projectileSpeed: 620,
    fireInterval: 0.18,
    magazine: 24,
    reloadTime: 2.0,
    spread: 0.05,
    description: '中射程・汎用。援護・集中攻撃',
    recommendedTactics: ['auto', 'assault', 'escort'],
  },
  sr: {
    ...base,
    id: 'sr',
    name: 'SR',
    kind: 'gun',
    cost: 24,
    range: 440,
    preferredRange: 330,
    damage: 40,
    projectileSpeed: 1150,
    fireInterval: 1.35,
    magazine: 4,
    reloadTime: 3.4,
    spread: 0.006,
    moveSpeedMul: 0.95,
    // 止まって覗き込まないと当たらない: 視認 → 停止 → 照準 0.8秒 → 射撃 → 長い装填
    aimTime: 0.8,
    aimMaxSpeed: 12,
    hipSpread: 0.3,
    aimRetargetKeep: 0.4,
    description: '長射程・高単発。止まって照準してから撃つ。射線確保・カイト',
    recommendedTactics: ['kite', 'defend', 'auto'],
  },
  sg: {
    ...base,
    id: 'sg',
    name: 'SG',
    kind: 'gun',
    cost: 18,
    range: 115,
    preferredRange: 60,
    damage: 6,
    pellets: 7,
    projectileSpeed: 480,
    fireInterval: 0.85,
    magazine: 5,
    reloadTime: 2.2,
    spread: 0.32,
    description: '至近距離散弾。角・狭路での迎撃',
    recommendedTactics: ['defend', 'escort', 'auto'],
  },
  lmg: {
    ...base,
    id: 'lmg',
    name: 'LMG',
    kind: 'gun',
    cost: 24,
    range: 270,
    preferredRange: 190,
    damage: 6,
    projectileSpeed: 580,
    fireInterval: 0.12,
    magazine: 60,
    reloadTime: 4.0,
    spread: 0.09,
    moveSpeedMul: 0.88,
    description: '継続火力・長い装填。通路制圧',
    recommendedTactics: ['defend', 'assault', 'auto'],
  },
  laser: {
    ...base,
    id: 'laser',
    name: 'レーザー',
    kind: 'beam',
    cost: 24,
    range: 250,
    preferredRange: 180,
    // 毎秒ダメージ
    damage: 32,
    // ammo = 照射可能tick数として扱う(3秒) / 冷却 1.6秒
    magazine: 90,
    reloadTime: 1.6,
    fireInterval: 0,
    description: '継続照射。射線維持',
    recommendedTactics: ['kite', 'auto', 'assault'],
  },
  drone: {
    ...base,
    id: 'drone',
    name: '子機ドローン',
    kind: 'drone',
    cost: 25,
    maxActive: 2,
    cooldown: 5,
    lifetime: 18,
    deployableHp: 22,
    deployRange: 140,
    deployDamage: 4,
    deployFireInterval: 0.3,
    deployTime: 0.3,
    range: 260,
    preferredRange: 220,
    description: '自律攻撃子機。本体は安全な経路を選択',
    recommendedTactics: ['support', 'kite', 'auto'],
  },
  heal: {
    ...base,
    id: 'heal',
    name: '回復',
    kind: 'heal',
    cost: 20,
    range: 130,
    preferredRange: 80,
    // 毎秒回復量(攻撃倍率の半分を適用)
    damage: 13,
    // ammo = 照射可能tick数(5秒) / 再充填 3秒
    magazine: 150,
    reloadTime: 3.0,
    description: '負傷した味方の生存を支援(自己回復不可)',
    recommendedTactics: ['support', 'escort', 'auto'],
  },
  turret: {
    ...base,
    id: 'turret',
    name: 'タレット',
    kind: 'turret',
    cost: 24,
    maxActive: 1,
    cooldown: 7,
    lifetime: 24,
    deployableHp: 55,
    deployRange: 210,
    deployDamage: 5,
    deployFireInterval: 0.25,
    deployTime: 0.6,
    range: 210,
    preferredRange: 150,
    description: '重要清掃領域や侵入経路に設置',
    recommendedTactics: ['defend', 'support', 'auto'],
  },
  mine: {
    ...base,
    id: 'mine',
    name: '地雷',
    kind: 'mine',
    cost: 18,
    maxActive: 3,
    cooldown: 3,
    lifetime: 30,
    deployableHp: 1,
    deployDamage: 48,
    triggerRadius: 22,
    blastRadius: 52,
    armTime: 1.0,
    deployTime: 0.4,
    range: 60,
    preferredRange: 60,
    description: '敵の予測経路や狭路の封鎖',
    recommendedTactics: ['defend', 'flank', 'auto'],
  },
};

/**
 * 比較実験用の上書き(ベンチマークのみで使用)。例:
 *   ROOMBA_WEAPONS='{"sr":{"aimTime":0,"reloadTime":2.6}}'
 */
function applyOverrides(t: Record<WeaponId, WeaponDefinition>): Record<WeaponId, WeaponDefinition> {
  const env = typeof process !== 'undefined' ? process.env?.ROOMBA_WEAPONS : undefined;
  if (!env) return t;
  const over = JSON.parse(env) as Partial<Record<WeaponId, Partial<WeaponDefinition>>>;
  for (const [id, o] of Object.entries(over)) if (t[id as WeaponId] && o) Object.assign(t[id as WeaponId], o);
  return t;
}

export const WEAPONS: Record<WeaponId, WeaponDefinition> = applyOverrides(WEAPON_TABLE);

export const WEAPON_IDS = Object.keys(WEAPONS) as WeaponId[];

/** 武器の理論DPS(攻撃倍率1.0、装填込みの平均) */
export function weaponSustainedDps(w: WeaponDefinition): number {
  switch (w.kind) {
    case 'gun': {
      const shotsPerMag = w.magazine;
      const cycle = shotsPerMag * w.fireInterval + w.reloadTime;
      return (w.damage * w.pellets * shotsPerMag) / cycle;
    }
    case 'melee':
      return w.damage / w.fireInterval;
    case 'beam': {
      const onTime = w.magazine / 30;
      return (w.damage * onTime) / (onTime + w.reloadTime);
    }
    case 'drone':
      return (w.deployDamage / w.deployFireInterval) * Math.min(w.maxActive, w.lifetime / (w.cooldown + 0.01)) * 0.6;
    case 'turret':
      return (w.deployDamage / w.deployFireInterval) * 0.6;
    case 'mine':
      return 10;
    default:
      return 0;
  }
}

/** 瞬間DPS(マガジン内) */
export function weaponBurstDps(w: WeaponDefinition): number {
  switch (w.kind) {
    case 'gun':
      return (w.damage * w.pellets) / w.fireInterval;
    case 'melee':
      return w.damage / w.fireInterval;
    case 'beam':
      return w.damage;
    default:
      return weaponSustainedDps(w);
  }
}

export function isArmed(id: WeaponId): boolean {
  const k = WEAPONS[id].kind;
  return k !== 'none' && k !== 'heal';
}
