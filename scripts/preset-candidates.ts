// プリセット探索の候補編成。戦術の狙いごとに「型」を作り、性能の振り方を変えた版を用意する。
// 各版は基本の性能から、指定した優先順に予算400ptを使い切るまで強化する。
import { STAT_KEYS, type ModuleId, type StatKey, type SupportId, type TacticId, type UnitConfig, type WeaponId } from '../src/shared/types';
import { teamCost } from '../src/shared/validation';

type L = [number, number, number, number, number]; // speed, hp, attack, cleanRange, cleanRate
interface Spec {
  n: string;
  w: WeaponId;
  t: TacticId;
  base?: L;
  pri: StatKey[];
  s?: SupportId;
  m?: ModuleId;
}
export interface Candidate {
  id: string;
  name: string;
  description: string;
  units: UnitConfig[];
}

const S: StatKey = 'speed';
const HP: StatKey = 'hp';
const AT: StatKey = 'attack';
const CR: StatKey = 'cleanRange';
const RT: StatKey = 'cleanRate';
const FIGHT: StatKey[] = [HP, AT, S];
const CLEAN: StatKey[] = [RT, CR, S];
const SKIRM: StatKey[] = [S, AT, CR, RT, HP];

function build(specs: Spec[], budget = 400): UnitConfig[] {
  const units: UnitConfig[] = specs.map((x, i) => {
    const b = x.base ?? [1, 1, 1, 1, 1];
    return {
      id: `u${i}`,
      name: x.n,
      weapon: x.w,
      support: x.s ?? 'none',
      module: x.m ?? 'none',
      tactic: x.t,
      stats: Object.fromEntries(STAT_KEYS.map((k, j) => [k, b[j]])) as UnitConfig['stats'],
      initialTarget: null,
    };
  });
  // 各機の優先順に1段階ずつ、機体を順に回して強化する(予算内で上げられなくなるまで)
  const ptr = units.map(() => 0);
  let progress = true;
  while (progress) {
    progress = false;
    units.forEach((u, i) => {
      const pri = specs[i].pri;
      for (let tries = 0; tries < pri.length; tries++) {
        const k = pri[(ptr[i] + tries) % pri.length];
        if (u.stats[k] >= 5) continue;
        u.stats[k]++;
        if (teamCost(units) <= budget) {
          ptr[i] = (ptr[i] + tries + 1) % pri.length;
          progress = true;
          return;
        }
        u.stats[k]--;
      }
    });
  }
  return units;
}

const C: Candidate[] = [];
function add(id: string, name: string, description: string, variants: Record<string, Spec[]>): void {
  for (const [v, specs] of Object.entries(variants)) C.push({ id: `${id}.${v}`, name, description, units: build(specs) });
}

add('strike', '突撃小隊', 'AR3機が揃って前に出て敵を減らし、清掃機1機が床を取る', {
  a: [
    { n: 'AR-1', w: 'ar', t: 'assault', pri: FIGHT },
    { n: 'AR-2', w: 'ar', t: 'assault', pri: FIGHT },
    { n: 'AR-3', w: 'ar', t: 'auto', pri: FIGHT },
    { n: 'Sweeper', w: 'none', t: 'clean', base: [2, 1, 1, 2, 2], pri: CLEAN },
  ],
  b: [
    { n: 'AR-1', w: 'ar', t: 'assault', pri: [HP, AT, S, CR] },
    { n: 'AR-2', w: 'ar', t: 'auto', pri: [HP, AT, S, CR] },
    { n: 'SMG', w: 'smg', t: 'flank', pri: [S, HP, AT] },
    { n: 'Sweeper', w: 'none', t: 'clean', base: [2, 1, 1, 2, 2], pri: CLEAN },
  ],
});
add('armed_sweep', '武装清掃隊', '全機が武器を持ちつつ清掃も得意。各自が床を広げ、出会った敵は撃つ', {
  a: [
    { n: 'SMG-1', w: 'smg', t: 'auto', pri: SKIRM },
    { n: 'SMG-2', w: 'smg', t: 'auto', pri: SKIRM },
    { n: 'SMG-3', w: 'smg', t: 'auto', pri: SKIRM },
    { n: 'SMG-4', w: 'smg', t: 'flank', pri: SKIRM },
  ],
  b: [
    { n: 'AR-1', w: 'ar', t: 'auto', pri: SKIRM },
    { n: 'SMG-1', w: 'smg', t: 'auto', pri: SKIRM },
    { n: 'SMG-2', w: 'smg', t: 'auto', pri: SKIRM },
    { n: 'SMG-3', w: 'smg', t: 'flank', pri: SKIRM },
  ],
  c: [
    { n: 'SMG-1', w: 'smg', t: 'auto', pri: [S, AT, HP, CR, RT] },
    { n: 'SMG-2', w: 'smg', t: 'auto', pri: [S, AT, HP, CR, RT] },
    { n: 'SMG-3', w: 'smg', t: 'auto', pri: [S, AT, HP, CR, RT] },
  ],
});
add('anvil', '金床と槌', '重装LMGが中央で受け止め(金床)、高速SMG2機が側面から叩く(槌)。清掃機2機', {
  a: [
    { n: 'LMG', w: 'lmg', t: 'defend', pri: [HP, AT, HP, AT] },
    { n: 'SMG-1', w: 'smg', t: 'flank', pri: [S, AT, HP] },
    { n: 'SMG-2', w: 'smg', t: 'flank', pri: [S, AT, HP] },
    { n: 'Sweeper-1', w: 'none', t: 'clean', base: [2, 1, 1, 2, 2], pri: CLEAN },
    { n: 'Sweeper-2', w: 'none', t: 'clean', base: [2, 1, 1, 2, 2], pri: CLEAN },
  ],
});
add('pairs', 'ペア行動', '清掃機に護衛ARを1機ずつ付けた2組と、後方から援護するSR', {
  a: [
    { n: 'Guard-1', w: 'ar', t: 'escort', pri: FIGHT },
    { n: 'Sweeper-1', w: 'none', t: 'clean', base: [2, 1, 1, 2, 2], pri: CLEAN },
    { n: 'Guard-2', w: 'ar', t: 'escort', pri: FIGHT },
    { n: 'Sweeper-2', w: 'none', t: 'clean', base: [2, 1, 1, 2, 2], pri: CLEAN },
    { n: 'Snipe', w: 'sr', t: 'defend', pri: [AT, HP] },
  ],
  b: [
    { n: 'Guard-1', w: 'ar', t: 'escort', pri: FIGHT },
    { n: 'Sweeper-1', w: 'none', t: 'clean', base: [2, 1, 1, 2, 2], pri: CLEAN },
    { n: 'Guard-2', w: 'smg', t: 'escort', pri: [S, HP, AT] },
    { n: 'Sweeper-2', w: 'none', t: 'clean', base: [2, 1, 1, 2, 2], pri: CLEAN },
  ],
});
add('overwatch', 'SR援護', 'SR1機が後方から射線を取り、AR2機が前に出て、清掃機2機が床を取る', {
  a: [
    { n: 'Snipe', w: 'sr', t: 'defend', pri: [AT, HP] },
    { n: 'AR-1', w: 'ar', t: 'auto', pri: FIGHT },
    { n: 'AR-2', w: 'ar', t: 'escort', pri: FIGHT },
    { n: 'Sweeper-1', w: 'none', t: 'clean', base: [2, 1, 1, 2, 2], pri: CLEAN },
    { n: 'Sweeper-2', w: 'none', t: 'clean', base: [2, 1, 1, 2, 2], pri: CLEAN },
  ],
});
add('medic', '回復付き突撃', '回復機がAR3機を支え、撃ち合いを長く続ける', {
  a: [
    { n: 'Medic', w: 'heal', t: 'support', pri: [HP, S] },
    { n: 'AR-1', w: 'ar', t: 'assault', pri: FIGHT },
    { n: 'AR-2', w: 'ar', t: 'assault', pri: FIGHT },
    { n: 'AR-3', w: 'ar', t: 'auto', pri: [AT, S, CR, RT] },
  ],
  b: [
    { n: 'Medic', w: 'heal', t: 'support', pri: [HP, S] },
    { n: 'AR-1', w: 'ar', t: 'assault', pri: FIGHT },
    { n: 'SMG', w: 'smg', t: 'assault', pri: [S, HP, AT] },
    { n: 'Sweeper', w: 'none', t: 'clean', base: [2, 1, 1, 2, 2], pri: CLEAN },
  ],
});
add('ambush', '近接待ち伏せ', 'SG2機が角で待ち、ブレードが孤立した敵を狩る。清掃機2機', {
  a: [
    { n: 'SG-1', w: 'sg', t: 'defend', pri: [HP, AT, S] },
    { n: 'SG-2', w: 'sg', t: 'escort', pri: [HP, AT, S] },
    { n: 'Blade', w: 'blade', t: 'flank', pri: [S, HP, AT] },
    { n: 'Sweeper-1', w: 'none', t: 'clean', base: [2, 1, 1, 2, 2], pri: CLEAN },
    { n: 'Sweeper-2', w: 'none', t: 'clean', base: [2, 1, 1, 2, 2], pri: CLEAN },
  ],
});
add('smoke_strike', '煙幕突撃', '煙幕で射線を切り、閃光で妨害してからAR・SMGが一斉に入る', {
  a: [
    { n: 'AR-S', w: 'ar', t: 'assault', s: 'smoke', pri: FIGHT },
    { n: 'AR-F', w: 'ar', t: 'assault', s: 'flash', pri: FIGHT },
    { n: 'SMG', w: 'smg', t: 'assault', pri: [S, HP, AT] },
    { n: 'Sweeper', w: 'none', t: 'clean', base: [2, 1, 1, 2, 2], pri: CLEAN },
  ],
});
add('laser_line', 'レーザー戦線', 'レーザー2機が射線を維持して削り、ARが止めを刺す。清掃機2機', {
  a: [
    { n: 'Laser-1', w: 'laser', t: 'kite', pri: [AT, HP, S] },
    { n: 'Laser-2', w: 'laser', t: 'auto', pri: [AT, HP, S] },
    { n: 'AR', w: 'ar', t: 'escort', pri: FIGHT },
    { n: 'Sweeper-1', w: 'none', t: 'clean', base: [2, 1, 1, 2, 2], pri: CLEAN },
  ],
});
add('shield_wall', '障壁前進', 'シールドを張ったAR2機が前に出て、SMGと清掃機が続く', {
  a: [
    { n: 'AR-SH1', w: 'ar', t: 'assault', m: 'shield', pri: FIGHT },
    { n: 'AR-SH2', w: 'ar', t: 'auto', m: 'shield', pri: FIGHT },
    { n: 'SMG', w: 'smg', t: 'flank', pri: [S, AT, HP] },
    { n: 'Sweeper', w: 'none', t: 'clean', base: [2, 1, 1, 2, 2], pri: CLEAN },
  ],
});
add('wide_net', '広域清掃+遊撃', '清掃機3機が床を広く取り、SMG2機が敵の清掃機を狩る', {
  a: [
    { n: 'Sweeper-1', w: 'none', t: 'clean', base: [2, 1, 1, 2, 2], pri: CLEAN },
    { n: 'Sweeper-2', w: 'none', t: 'clean', base: [2, 1, 1, 2, 2], pri: CLEAN },
    { n: 'Sweeper-3', w: 'none', t: 'clean', base: [2, 1, 1, 2, 2], pri: CLEAN },
    { n: 'Hunter-1', w: 'smg', t: 'hunt', pri: [S, AT, HP] },
    { n: 'Hunter-2', w: 'smg', t: 'flank', pri: [S, AT, HP] },
  ],
});
add('heavy_duo', '重装2機', '高HP・高火力のAR2機と清掃機2機。少数で撃ち合いに勝つ', {
  a: [
    { n: 'Heavy-1', w: 'ar', t: 'auto', pri: [HP, AT, HP, AT, S] },
    { n: 'Heavy-2', w: 'lmg', t: 'auto', pri: [HP, AT, HP, AT, S] },
    { n: 'Sweeper-1', w: 'none', t: 'clean', base: [2, 1, 1, 2, 2], pri: CLEAN },
    { n: 'Sweeper-2', w: 'none', t: 'clean', base: [2, 1, 1, 2, 2], pri: CLEAN },
  ],
});
add('molotov_anvil', '焼夷包囲', '炎で陣取る敵を追い出し、LMGとARが出てきた所を撃つ', {
  a: [
    { n: 'AR-M', w: 'ar', t: 'auto', s: 'molotov', pri: FIGHT },
    { n: 'LMG', w: 'lmg', t: 'defend', pri: FIGHT },
    { n: 'SMG-M', w: 'smg', t: 'flank', s: 'molotov', pri: [S, AT, HP] },
    { n: 'Sweeper', w: 'none', t: 'clean', base: [2, 1, 1, 2, 2], pri: CLEAN },
  ],
});
// 既存の強い型の性能の振り方を変えた版
add('fast_trio', '高速少数型(改)', '高速の武装清掃機3機', {
  a: [
    { n: 'Dash-1', w: 'smg', t: 'auto', pri: [S, CR, RT, AT, HP] },
    { n: 'Dash-2', w: 'smg', t: 'flank', pri: [S, CR, RT, AT, HP] },
    { n: 'Dash-3', w: 'ar', t: 'auto', pri: [S, CR, RT, AT, HP] },
  ],
});

export const CANDIDATES: Candidate[] = C;
