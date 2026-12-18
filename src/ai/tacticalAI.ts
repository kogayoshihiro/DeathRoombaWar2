import { WEAPONS } from '../data/weapons';
import {
  ownerOf,
  type AiProfileId,
  type DeployableKind,
  type TacticId,
  type TeamId,
  type UnitCommand,
  type UnitState,
  type Vec2,
} from '../shared/types';
import type { Battle, TeamController } from '../simulation/battle';
import { Rng } from '../simulation/rng';
import { SupportPlanner } from './supportOps';
import { TeamWorld, type Region, type UnitMetrics } from './worldModel';

// =====================================================================================
// 多層AI
//  1. チーム戦術AI(0.5秒ごと): 得点推移・脅威を推定し役割・清掃区域・集中目標を配分
//  2. 個体Utility AI(0.2秒ごと): 候補行動を生成し、共通尺度(期待得点pt)で効用を比較
//  3. 行動実行層(毎tick): 移動・攻撃・回避・回復・設置・装填
//  4. ナビゲーション: A*、経路平滑化、詰まり検出、危険度コスト
// =====================================================================================

export type Role = 'cleaner' | 'hunter' | 'flanker' | 'escort' | 'defender' | 'assault' | 'support';
export type ActionType = 'initial' | 'clean' | 'attack' | 'retreat' | 'escort' | 'defend' | 'heal' | 'deploy';

export interface Action {
  type: ActionType;
  targetId?: string;
  region?: number;
  point?: Vec2;
  kind?: DeployableKind;
}

export interface UtilityTerms {
  expectedScoreSwing: number;
  eliminationValue: number;
  survivalValue: number;
  teamSupport: number;
  terrainAdvantage: number;
  risk: number;
  travelCost: number;
  opportunityCost: number;
  switchingCost: number;
}

export interface Candidate {
  action: Action;
  label: string;
  utility: number;
  terms: UtilityTerms;
  reason: string;
}

export interface UnitDebug {
  role: Role;
  action: string;
  reason: string;
  target: string | null;
  goal: Vec2 | null;
  path: Vec2[];
  candidates: Candidate[];
  evalTick: number;
  /** チームの部隊方針(新版のみ) */
  plan?: string;
}

export interface AiOptions {
  profile: AiProfileId;
  /** 許可する行動 */
  actions: Set<ActionType>;
  /** 清掃・防衛対象にできる領域 */
  regionFilter?: (r: Region, world: TeamWorld) => boolean;
  /** 攻撃対象の制限 */
  attackFilter?: (e: UnitState, world: TeamWorld) => boolean;
  /** 最寄り優先の単純AI(比較用) */
  naive?: boolean;
  /** リスク項の全体倍率(調整用) */
  riskScale?: number;
  /** 行動種別ごとの効用への加算(比較用AIの性格付け) */
  actionBias?: Partial<Record<ActionType, number>>;
  /** デバッグ情報を記録するか */
  debug?: boolean;
  /** 支援装備を使うか */
  useSupport?: boolean;
  /** 支援装備をチーム作戦として連携して使うか(false: 各機が単独で使う) */
  teamOps?: boolean;
  /** 味方と索敵情報を共有するか(未指定は設定ファイルの値) */
  shareInfo?: boolean;
  /** 比較用: 知覚の制限なし(敵の位置を常に知る) */
  omniscient?: boolean;
  /** 比較用: 集結・遮蔽・戦略層を使わない旧版の挙動 */
  legacy?: boolean;
}

interface Memory {
  action: Action | null;
  label: string;
  utility: number;
  lastEval: number;
  lastHp: number;
  path: Vec2[];
  pathGoal: Vec2 | null;
  pathTick: number;
  stuckX: number;
  stuckY: number;
  stuckTick: number;
  stuckCount: number;
  unstickTicks: number;
  unstickDir: Vec2;
  cleanPoint: Vec2 | null;
  cleanPointTick: number;
  initialDone: boolean;
  forceEval: boolean;
  strafeSide: number;
  debug: UnitDebug | null;
  /** 遮蔽位置の計算結果(数tick使い回す) */
  cover?: { tick: number; p: Vec2 | null; hide: boolean; target: string };
}

const TACTIC_WEIGHTS: Record<TacticId, Partial<Record<ActionType | 'risk' | 'flankBonus', number>>> = {
  auto: {},
  clean: { clean: 1.45, attack: 0.55, risk: 1.4, escort: 0.5, defend: 0.7 },
  hunt: { attack: 1.4, clean: 0.75 },
  flank: { attack: 1.15, flankBonus: 1.6, clean: 0.95, risk: 1.05 },
  defend: { defend: 1.6, clean: 0.85, attack: 0.95, deploy: 1.3 },
  escort: { escort: 1.8, clean: 0.85 },
  kite: { attack: 1.15, risk: 1.25 },
  support: { heal: 1.5, deploy: 1.5, escort: 1.3 },
  assault: { attack: 1.3, risk: 0.85 },
};

const ROLE_BONUS: Record<Role, Partial<Record<ActionType, number>>> = {
  cleaner: { clean: 1.25 },
  hunter: { attack: 1.2 },
  flanker: { attack: 1.15, clean: 1.05 },
  escort: { escort: 1.35 },
  defender: { defend: 1.3, deploy: 1.2 },
  assault: { attack: 1.25 },
  support: { heal: 1.3, deploy: 1.2, escort: 1.1 },
};

export const DEFAULT_RISK_SCALE = 1;
const TEAM_PERIOD = 15; // 0.5秒(30Hz)
const UNIT_PERIOD = 6; // 0.2秒
const HORIZON = 8; // 評価の時間幅(秒)
const WIN_VALUE = 2500; // 勝敗確定の価値(pt換算)
/** 照準を待たずに腰だめで撃つ距離(照準のある武器) */
const AIM_HIP_RANGE = 90;

const dist = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y);
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const zeroTerms = (): UtilityTerms => ({
  expectedScoreSwing: 0,
  eliminationValue: 0,
  survivalValue: 0,
  teamSupport: 0,
  terrainAdvantage: 0,
  risk: 0,
  travelCost: 0,
  opportunityCost: 0,
  switchingCost: 0,
});
const sumTerms = (t: UtilityTerms) =>
  t.expectedScoreSwing + t.eliminationValue + t.survivalValue + t.teamSupport + t.terrainAdvantage - t.risk - t.travelCost - t.opportunityCost - t.switchingCost;

export class TacticalAI implements TeamController {
  readonly opts: AiOptions;
  world: TeamWorld | null = null;
  readonly memory = new Map<string, Memory>();
  readonly roles = new Map<string, Role>();
  readonly regionAssign = new Map<string, number>();
  readonly escortOf = new Map<string, string>();
  focusTarget: string | null = null;
  /** 部隊の方針(旧版では使わない): attack=集中目標へ部隊で攻める / hold=不利なので仕掛けず守る / free=敵武装機が見えない */
  posture: 'attack' | 'hold' | 'free' = 'free';
  /** 部隊で攻める目標と参加機、参加機の目標までの経路距離の中央値(到着を揃える) */
  squadTarget: string | null = null;
  readonly squad = new Set<string>();
  squadMedian = 0;
  /** 部隊で攻めた場合の戦力比 */
  squadRatio = 0;
  /** AI処理時間の累計(ms) */
  cpuMs = 0;
  private rng: Rng | null = null;
  battle!: Battle;
  team!: TeamId;
  readonly support: SupportPlanner;

  constructor(opts: Partial<AiOptions> & { profile?: AiProfileId } = {}) {
    this.opts = {
      profile: opts.profile ?? 'tactical',
      actions: opts.actions ?? new Set<ActionType>(['initial', 'clean', 'attack', 'retreat', 'escort', 'defend', 'heal', 'deploy']),
      regionFilter: opts.regionFilter,
      attackFilter: opts.attackFilter,
      naive: opts.naive,
      actionBias: opts.actionBias,
      riskScale: opts.riskScale ?? DEFAULT_RISK_SCALE,
      debug: opts.debug ?? true,
      useSupport: opts.useSupport ?? true,
      teamOps: opts.teamOps ?? true,
      shareInfo: opts.shareInfo,
      omniscient: opts.omniscient,
      legacy: opts.legacy,
    };
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const self = this;
    this.support = new SupportPlanner(
      {
        get battle() {
          return self.battle;
        },
        get world() {
          return self.world;
        },
        get team() {
          return self.team;
        },
        actionOf: (id) => self.memory.get(id)?.action ?? null,
        forceEval: (id) => {
          const m = self.memory.get(id);
          if (m) m.forceEval = true;
        },
      },
      this.opts.teamOps!,
    );
  }

  decide(battle: Battle, team: TeamId): Map<string, UnitCommand> {
    const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
    this.battle = battle;
    this.team = team;
    if (!this.world || this.world.map !== battle.map) {
      this.world = new TeamWorld(battle, team, this.opts.shareInfo, this.opts.omniscient);
      this.rng = new Rng(battle.aiSeed(team));
      this.memory.clear();
      this.support.reset();
    }
    const out = new Map<string, UnitCommand>();
    this.world.perception.update(battle);
    if (battle.tick % TEAM_PERIOD === 0 || this.world.fields.size === 0) this.teamUpdate();
    if (this.opts.useSupport) this.support.tick();
    for (const u of battle.units) {
      if (u.team !== team || !u.alive) continue;
      const mem = this.mem(u);
      const hpDrop = mem.lastHp - battle.hp(u) > battle.maxHp(u) * 0.2;
      const openingEnd = battle.tick === battle.openingTicks;
      if (mem.forceEval || hpDrop || openingEnd || !mem.action || (battle.tick + u.index) % UNIT_PERIOD === 0 || !this.actionValid(u, mem.action)) {
        this.evaluate(u, mem);
      }
      out.set(u.id, this.execute(u, mem));
    }
    if (t0) this.cpuMs += performance.now() - t0;
    return out;
  }

  private mem(u: UnitState): Memory {
    let m = this.memory.get(u.id);
    if (!m) {
      m = {
        action: null,
        label: '',
        utility: 0,
        lastEval: -1,
        lastHp: this.battle.hp(u),
        path: [],
        pathGoal: null,
        pathTick: -999,
        stuckX: u.x,
        stuckY: u.y,
        stuckTick: this.battle.tick,
        stuckCount: 0,
        unstickTicks: 0,
        unstickDir: { x: 0, y: 0 },
        cleanPoint: null,
        cleanPointTick: -999,
        initialDone: !u.initialTarget,
        forceEval: false,
        strafeSide: 0,
        debug: null,
      };
      this.memory.set(u.id, m);
    }
    return m;
  }

  // ===================================================================== 1. チーム戦術AI

  private teamUpdate(): void {
    const b = this.battle;
    const w = this.world!;
    w.update(b);
    const mine = b.units.filter((u) => u.alive && u.team === this.team);
    const enemies = w.enemies;
    const opening = b.elapsedSec < 8;
    const late = b.remainingSec < 15;
    const behind = w.pWin < 0.42;
    const ahead = w.pWin > 0.6;

    // --- 役割配分
    this.roles.clear();
    const autos: { u: UnitState; ratio: number }[] = [];
    const unarmedAllies = mine.filter((u) => !w.metrics.get(u.id)!.armed);
    const enemyArmed = enemies.filter((e) => w.metrics.get(e.id)!.armed);
    for (const u of mine) {
      const m = w.metrics.get(u.id)!;
      const k = WEAPONS[u.weapon].kind;
      let role: Role | null = null;
      if (k === 'none') role = 'cleaner';
      else if (k === 'heal' || k === 'drone') role = 'support';
      else if (k === 'turret' || k === 'mine') role = u.tactic === 'flank' ? 'flanker' : 'defender';
      else
        switch (u.tactic) {
          case 'clean':
            role = 'cleaner';
            break;
          case 'hunt':
          case 'kite':
            role = 'hunter';
            break;
          case 'flank':
            role = 'flanker';
            break;
          case 'defend':
            role = 'defender';
            break;
          case 'escort':
            role = 'escort';
            break;
          case 'support':
            role = 'support';
            break;
          case 'assault':
            role = 'assault';
            break;
          default:
            autos.push({ u, ratio: (m.dps * m.hp) / Math.max(1, m.captureRate * 400) });
        }
      if (role) this.roles.set(u.id, role);
    }
    autos.sort((a, b2) => b2.ratio - a.ratio || a.u.index - b2.u.index);
    let fighterFrac = opening ? 0.35 : behind ? 0.65 : ahead ? 0.4 : 0.5;
    if (enemyArmed.length === 0) fighterFrac = 0.25;
    const nFighters = Math.round(autos.length * fighterFrac + (enemyArmed.length > 0 ? 0.25 : 0));
    let escortsNeeded = unarmedAllies.length > 0 && enemyArmed.length > 0 ? 1 : 0;
    autos.forEach((a, i) => {
      let role: Role = 'cleaner';
      if (i < nFighters) {
        if (escortsNeeded > 0 && !behind) {
          role = 'escort';
          escortsNeeded--;
        } else if (ahead && late) role = 'defender';
        else if (behind) role = i % 2 === 0 ? 'assault' : 'flanker';
        else role = 'hunter';
      }
      this.roles.set(a.u.id, role);
    });

    // --- 護衛対象(最も価値の高い非武装・清掃役の味方)
    this.escortOf.clear();
    const protectees = mine
      .filter((u) => this.roles.get(u.id) === 'cleaner' || !w.metrics.get(u.id)!.armed)
      .sort((a, b2) => w.metrics.get(b2.id)!.value - w.metrics.get(a.id)!.value || a.index - b2.index);
    const escorts = mine.filter((u) => this.roles.get(u.id) === 'escort' || (this.roles.get(u.id) === 'support' && WEAPONS[u.weapon].kind === 'heal'));
    escorts.forEach((e, i) => {
      if (protectees.length === 0) return;
      // 最寄りの護衛対象を割当(重複は少なめに)
      let best: UnitState | null = null;
      let bestS = Infinity;
      protectees.forEach((p, j) => {
        if (p.id === e.id) return;
        const s = dist(e, p) + j * 40 + (i > 0 && this.escortOfValues().includes(p.id) ? 150 : 0);
        if (s < bestS) {
          bestS = s;
          best = p;
        }
      });
      if (best) this.escortOf.set(e.id, (best as UnitState).id);
    });

    // --- 集中攻撃目標(撃破期待価値/撃破時間が最大の敵)
    this.focusTarget = null;
    let bestFocus = 0;
    const ourDps = mine.reduce((s, u) => s + w.metrics.get(u.id)!.dps, 0);
    for (const e of enemies) {
      const em = w.metrics.get(e.id)!;
      const near = mine.filter((u) => w.metrics.get(u.id)!.armed && w.pathDist(u.id, e.x, e.y) < 420);
      if (near.length === 0) continue;
      const ttk = em.hp / Math.max(1, ourDps * 0.6);
      // 味方への脅威(近くの味方を撃破し得る敵ほど優先)
      let threat = 0;
      for (const a of mine) {
        if (this.memory.get(a.id)?.action?.type === 'attack' && !this.onOurSide(e)) continue;
        if (dist(a, e) > em.range + em.speed * 2) continue;
        threat += clamp(Math.pow((em.dps * HORIZON * 0.5) / Math.max(1, w.metrics.get(a.id)!.hp), 1.3), 0, 1) * w.metrics.get(a.id)!.value;
      }
      const meanD = near.reduce((s2, u) => s2 + w.pathDist(u.id, e.x, e.y), 0) / near.length;
      let v = (em.value + threat + (b.setup.annihilationWin && enemies.length === 1 ? WIN_VALUE * (1 - w.pWin) : 0)) / (1 + ttk);
      v *= (1 + 0.3 * near.length) / (1 + meanD / 300);
      if (v > bestFocus) {
        bestFocus = v;
        this.focusTarget = e.id;
      }
    }

    // --- 部隊の方針(集結して攻めるか、仕掛けずに守るか)
    if (!this.opts.legacy) this.planArmy(mine, enemies);

    // --- 清掃区域の分担(重複予約の抑制)
    this.regionAssign.clear();
    const remaining = new Map<number, number>();
    for (const r of w.regions) remaining.set(r.idx, r.neutral + r.enemy + r.threatened * 0.5);
    const cleaners = mine
      .slice()
      .sort((a, b2) => w.metrics.get(b2.id)!.captureRate - w.metrics.get(a.id)!.captureRate || a.index - b2.index);
    for (const u of cleaners) {
      const m = w.metrics.get(u.id)!;
      let best = -1;
      let bestV = 0;
      for (const r of w.regions) {
        if (this.opts.regionFilter && !this.opts.regionFilter(r, w)) continue;
        const avail = remaining.get(r.idx)!;
        if (avail <= 0.5) continue;
        const d = w.pathDist(u.id, r.center.x, r.center.y);
        if (!Number.isFinite(d)) continue;
        const travel = d / m.speed;
        if (travel > w.remaining) continue;
        const enemyFrac = (r.enemy + 1e-6) / (r.neutral + r.enemy + 1e-6);
        const v = (Math.min(avail, m.captureRate * HORIZON) * (1 + enemyFrac) * r.holdP) / (1 + travel / 4) - r.danger * 0.02 * (m.armed ? 0.3 : 1);
        if (v > bestV) {
          bestV = v;
          best = r.idx;
        }
      }
      if (best >= 0) {
        this.regionAssign.set(u.id, best);
        remaining.set(best, remaining.get(best)! - m.captureRate * HORIZON * 0.8);
      }
    }

    // --- 支援装備の作戦
    if (this.opts.useSupport) this.support.plan();
  }

  /**
   * 部隊の方針。武装した攻撃役(ハンター・突撃・遊撃)を1つの部隊として扱い、
   * 部隊全体で攻めた場合の戦力比が十分な敵がいれば、その敵を部隊の目標にして到着を揃えて攻める。
   * どの敵にも部隊で勝てない時は仕掛けず、自陣・味方清掃機の近くで迎え撃つ(防御側の利を取る)。
   */
  private planArmy(mine: UnitState[], enemies: UnitState[]): void {
    const w = this.world!;
    const b = this.battle;
    this.squad.clear();
    this.squadTarget = null;
    this.squadMedian = 0;
    this.squadRatio = 0;
    const army = mine.filter((u) => {
      const m = w.metrics.get(u.id)!;
      const r = this.roles.get(u.id);
      // 照準のある武器(SR)は部隊と一緒に前進せず、後方から援護する
      return m.dps > 0 && WEAPONS[u.weapon].kind !== 'drone' && WEAPONS[u.weapon].aimTime <= 0 && (r === 'hunter' || r === 'assault' || r === 'flanker' || r === 'escort' || r === 'defender');
    });
    const armedEnemies = enemies.filter((e) => (w.metrics.get(e.id)?.dps ?? 0) > 0);
    if (army.length === 0 || enemies.length === 0) {
      this.posture = armedEnemies.length ? 'hold' : 'free';
      return;
    }
    const strength = (id: string) => {
      const m = w.metrics.get(id)!;
      return m.dps * m.hp;
    };
    let best: { e: UnitState; ratio: number; v: number; members: { u: UnitState; d: number }[] } | null = null;
    for (const e of enemies) {
      const em = w.metrics.get(e.id)!;
      const members: { u: UnitState; d: number }[] = [];
      let ours = 0;
      for (const a of army) {
        const d = w.pathDist(a.id, e.x, e.y);
        if (!Number.isFinite(d) || d > 460 || d / Math.max(1, w.metrics.get(a.id)!.speed) > w.remaining) continue;
        members.push({ u: a, d });
        ours += strength(a.id);
      }
      // 近くにいる護衛・防衛役も交戦に加わる
      for (const a of mine) {
        if (army.includes(a) || !w.metrics.get(a.id)!.armed) continue;
        if (dist(a, e) < 200) ours += strength(a.id) * 0.6;
      }
      if (members.length === 0) continue;
      let theirs = 0;
      for (const o of armedEnemies) {
        const om = w.metrics.get(o.id)!;
        if (dist(o, e) <= 230 + om.range * 0.4) theirs += om.dps * om.hp;
      }
      for (const dp of w.perception.deployables.values()) {
        if (dp.kind !== 'turret') continue;
        const ow = WEAPONS[b.unitById.get(dp.ownerId)!.weapon];
        if (dist(dp, e) <= ow.deployRange) theirs += (ow.deployDamage / ow.deployFireInterval) * dp.attackMul * 0.6 * (dp.hpMilli / 1000);
      }
      const ratio = ours / (ours + theirs + 1e-6);
      // 価値: 撃破価値(清掃機は将来の清掃を止める)÷ 撃破までの時間、近いほど高い
      const ourDps = members.reduce((s, m) => s + w.metrics.get(m.u.id)!.dps, 0);
      const ttk = em.hp / Math.max(1, ourDps * 0.7);
      const meanD = members.reduce((s, m) => s + m.d, 0) / members.length;
      const v = (em.value * (1 + (em.armed ? 0 : 0.3))) / (1 + ttk) / (1 + meanD / 350);
      // 必要な戦力比は得点状況で変える: 清掃で勝っているなら有利な時だけ攻め、負けているなら不利でも揃って攻める
      // (待っていても相手が来ない編成、例えばSR待ちに対して待ち続けると清掃で負ける)
      const need = w.pWin > 0.55 ? 0.56 : w.pWin > 0.45 ? 0.5 : 0.38;
      if (ratio < need) continue;
      if (!best || v > best.v) best = { e, ratio, v, members };
    }
    if (!best) {
      this.posture = armedEnemies.length ? 'hold' : 'free';
      return;
    }
    this.posture = 'attack';
    this.squadTarget = best.e.id;
    this.squadRatio = best.ratio;
    for (const m of best.members) this.squad.add(m.u.id);
    const ds = best.members.map((m) => m.d).sort((x, y) => x - y);
    this.squadMedian = ds[Math.floor((ds.length - 1) / 2)];
  }

  /** デバッグ表示用の部隊方針 */
  planLabel(unitId: string): string | undefined {
    if (this.opts.legacy) return undefined;
    const lead = this.world ? `清掃の勝率見込み ${(this.world.pWin * 100).toFixed(0)}%` : '';
    if (this.posture === 'attack' && this.squadTarget)
      return `集結攻撃 → ${this.squadTarget}(部隊の戦力比 ${this.squadRatio.toFixed(2)}、${this.squad.size}機${this.squad.has(unitId) ? '・自機参加' : ''})/ ${lead}`;
    if (this.posture === 'hold') return `迎撃待機(部隊で勝てる敵がいない。自陣・清掃機に迫る敵だけを相手にする)/ ${lead}`;
    return `敵の武装機が見えない(清掃を優先)/ ${lead}`;
  }

  private escortOfValues(): string[] {
    return [...this.escortOf.values()];
  }

  // ===================================================================== 2. 個体Utility AI

  private actionValid(u: UnitState, a: Action): boolean {
    const b = this.battle;
    if (a.targetId) {
      if (a.type === 'attack') {
        // 敵は知覚上の情報(見失って忘れたら無効)
        if (!this.world!.perception.ghost(a.targetId)) return false;
      } else {
        const t = b.unitById.get(a.targetId);
        if (t && !t.alive) return false;
        if (!t && a.type !== 'deploy') return false;
      }
    }
    if (a.type === 'initial') return !this.mem(u).initialDone && b.tick < b.openingTicks;
    if (a.type === 'clean' && a.region !== undefined) {
      const r = this.world!.regions[a.region];
      if (r.neutral + r.enemy + r.threatened === 0) return false;
    }
    return true;
  }

  private evaluate(u: UnitState, mem: Memory): void {
    const b = this.battle;
    const w = this.world!;
    mem.forceEval = false;
    mem.lastEval = b.tick;
    mem.lastHp = b.hp(u);
    const me = w.metrics.get(u.id) ?? w.unitMetrics(b, u);
    const role = this.roles.get(u.id) ?? 'cleaner';
    const cands: Candidate[] = [];
    const A = this.opts.actions;
    const tw = TACTIC_WEIGHTS[u.tactic];
    const rw = ROLE_BONUS[role];
    const mult = (t: ActionType) => (tw[t] ?? 1) * (rw[t] ?? 1);
    const riskW = (tw.risk ?? 1) * (this.opts.riskScale ?? 1);
    const H = Math.min(HORIZON, Math.max(0.5, w.remaining));
    const myDanger = w.dangerAt(u.x, u.y);
    const enemies = w.perception.enemies(u.id);
    const allies = b.units.filter((a) => a.alive && a.team === this.team);
    const annihilation = b.setup.annihilationWin;

    // 自機の生存価値(最後の1機なら敗北回避の価値を加算)
    let survival = me.value;
    if (annihilation && allies.length === 1) survival += WIN_VALUE * w.pWin;
    const pDeath = (incomingDps: number, exposure: number) => {
      const dmg = incomingDps * exposure * 0.55;
      return clamp(Math.pow(dmg / Math.max(1, me.hp), 1.6), 0, 1);
    };
    const myCleanRateValue = me.captureRate * w.cellValue * 0.6;

    // --- 初期移動(冒頭3秒、致命的な危険時以外は優先)
    if (A.has('initial') && !mem.initialDone && u.initialTarget && b.tick < b.openingTicks) {
      const terms = zeroTerms();
      terms.expectedScoreSwing = 1e6;
      const pd = pDeath(myDanger, 1.5);
      if (pd > 0.7) terms.risk = 2e6; // 致命的な危険では通常AIの回避を許可
      cands.push({ action: { type: 'initial', point: u.initialTarget }, label: '初期移動', utility: sumTerms(terms), terms, reason: '冒頭の初期移動指示' });
    }

    // --- 清掃
    if (A.has('clean')) {
      const assigned = this.regionAssign.get(u.id);
      const scored = w.regions
        .filter((r) => r.neutral + r.enemy + r.threatened > 0 && (!this.opts.regionFilter || this.opts.regionFilter(r, w)))
        .map((r) => ({ r, d: w.pathDist(u.id, r.center.x, r.center.y) }))
        .filter((x) => Number.isFinite(x.d));
      // 粗い前選別: 近さ・価値
      scored.sort((a, c) => a.d / me.speed - (a.r.neutral + 2 * a.r.enemy) * 0.05 - (c.d / me.speed - (c.r.neutral + 2 * c.r.enemy) * 0.05));
      const pool = scored.slice(0, 6);
      if (assigned !== undefined && !pool.some((x) => x.r.idx === assigned)) {
        const r = w.regions[assigned];
        pool.push({ r, d: w.pathDist(u.id, r.center.x, r.center.y) });
      }
      for (const { r, d } of pool) {
        const travel = d / me.speed;
        if (travel > w.remaining) continue; // 間に合わない目標は除外
        const terms = zeroTerms();
        const reserved = this.reservedBy(r.idx, u.id);
        const avail = Math.max(0, r.neutral + r.enemy + r.threatened * 0.6 - reserved);
        const cleanTime = Math.max(0, H - travel);
        const captured = Math.min(avail, me.captureRate * cleanTime) + Math.min(2, me.captureRate * Math.min(travel, H)) * 0.3;
        const enemyFrac = (r.enemy + r.threatened * 0.5) / Math.max(1, r.neutral + r.enemy + r.threatened);
        // 敵床の奪取は相手の得点も減らす(×2)
        terms.expectedScoreSwing = captured * w.cellValue * (1 + enemyFrac) * r.holdP * mult('clean');
        if (tw.flankBonus && r.enemy > 0 && r.enemyArrival < 0.6) terms.expectedScoreSwing *= tw.flankBonus;
        const exposure = cleanTime * 0.6 + travel * 0.3;
        terms.risk = pDeath(r.danger, exposure) * survival * riskW;
        terms.travelCost = travel * myCleanRateValue * 0.25;
        if (assigned === r.idx) terms.teamSupport = terms.expectedScoreSwing * 0.15;
        else if (reserved > 0) terms.opportunityCost = Math.min(terms.expectedScoreSwing * 0.3, reserved * w.cellValue * 0.3);
        cands.push({
          action: { type: 'clean', region: r.idx },
          label: `清掃 R${r.idx}`,
          utility: sumTerms(terms),
          terms,
          reason: `未占有${r.neutral}/敵床${r.enemy}・保持率${r.holdP.toFixed(2)}・移動${travel.toFixed(1)}s`,
        });
      }
    }

    // --- 攻撃
    if (A.has('attack') && me.armed && WEAPONS[u.weapon].kind !== 'mine') {
      for (const e of enemies) {
        if (this.opts.attackFilter && !this.opts.attackFilter(e, w)) continue;
        const em = w.metrics.get(e.id) ?? w.unitMetrics(b, e);
        const pd = w.pathDist(u.id, e.x, e.y);
        if (!Number.isFinite(pd)) continue; // 到達不能
        const myRange = WEAPONS[u.weapon].kind === 'drone' ? 200 : me.range;
        const engageDist = Math.max(0, pd - myRange * 0.85);
        const tEngage = engageDist / me.speed;
        if (tEngage > w.remaining) continue;
        // 他の味方の火力(過剰火力回避)
        let alliedDps = 0;
        for (const a of allies) {
          if (a.id === u.id) continue;
          const am = this.memory.get(a.id);
          if (am?.action?.type === 'attack' && am.action.targetId === e.id) alliedDps += w.metrics.get(a.id)?.dps ?? 0;
        }
        const totalDps = me.dps + alliedDps * 0.8;
        const ttk = em.hp / Math.max(0.1, totalDps);
        const fleeing = em.speed > me.speed * 1.1 && !em.armed ? 0.6 : 1;
        // 交戦地点の戦力比(ランチェスター的に dps×HP で比較)
        const ratio = this.forceRatio(u, e, allies, enemies, e.id);
        // 遠方の目標は移動・逃走で状況が変わるため割り引く
        const chase = 1 / (1 + tEngage / (em.armed ? 3 : 1.8));
        const pKill = clamp((H - tEngage) / Math.max(0.2, ttk), 0, 1) * fleeing * chase * clamp((ratio - 0.22) / 0.5, 0.05, 1);
        const terms = zeroTerms();
        // 敵が味方に与える脅威(撃破で防げる味方の損失)
        let threat = 0;
        for (const a of allies) {
          const am = w.metrics.get(a.id);
          if (!am || em.dps <= 0 || a.id === u.id) continue;
          // 自ら交戦中の味方は「守る対象」に数えない(攻撃したから脅威に晒される循環を避ける)
          // ただし自陣側へ攻め込んできた敵に対しては交戦中の味方も守る(相互支援)
          const at = this.memory.get(a.id)?.action?.type;
          const engaged = at === 'attack' || at === 'retreat';
          if (engaged && !this.onOurSide(e)) continue;
          const reach = em.range + em.speed * 2;
          if (dist(a, e) > reach) continue;
          threat += clamp(Math.pow((em.dps * H * 0.5) / Math.max(1, am.hp), 1.3), 0, 1) * am.value * (engaged ? 0.6 : 1);
        }
        let elim = em.value + threat;
        const enemyAlive = enemies.length;
        if (annihilation && enemyAlive === 1) elim += WIN_VALUE * (1 - w.pWin) + 300;
        else if (annihilation && enemyAlive === 2) elim += 0.15 * WIN_VALUE * (1 - w.pWin);
        terms.eliminationValue = pKill * elim + (1 - pKill) * 0.25 * em.value * Math.min(1, (me.dps * Math.max(0, H - tEngage)) / Math.max(1, em.hp));
        // 敵の清掃を止める価値(清掃中の敵機)
        terms.expectedScoreSwing = Math.min(H, Math.max(0, H - tEngage)) * em.captureRate * w.cellValue * 0.35;
        if (alliedDps > 0 && em.hp / Math.max(0.1, alliedDps) < 1.2) terms.eliminationValue *= 0.35; // 過剰火力
        // 集中攻撃: チームの集中目標へ合流する価値。非集中目標を個別に狙うのは割り引く
        if (this.focusTarget === e.id) terms.teamSupport = terms.eliminationValue * (role === 'assault' ? 0.8 : role === 'cleaner' ? 0.2 : 0.6);
        else if (this.focusTarget && em.armed && role !== 'cleaner') terms.opportunityCost += terms.eliminationValue * 0.15;
        if (!this.opts.legacy) {
          // 部隊の目標: 参加機は揃って攻める
          if (this.posture === 'attack' && e.id === this.squadTarget && this.squad.has(u.id)) terms.teamSupport += terms.eliminationValue * 0.5;
          // 部隊で勝てない状況では、自陣や味方に迫っていない武装敵へ自分から仕掛けない(各個撃破を避ける)
          // (射程で大きく勝る機体は相手の射程外から撃てるので対象外)
          // 清掃で負けている時は待っても状況が良くならないので、この抑制はしない
          else if (em.armed && ratio < 0.55 && w.pWin >= 0.5 && me.range <= em.range + 60 && !this.threatensUs(e, em)) {
            const k = this.posture === 'hold' ? 0.35 : 0.6;
            terms.eliminationValue *= k;
            terms.expectedScoreSwing *= k;
          }
        }
        if (tw.flankBonus && !em.armed) terms.eliminationValue *= tw.flankBonus;
        // 敵の孤立度(地形・位置の優位)
        const support = enemies.filter((o) => o.id !== e.id && dist(o, e) < 140).length;
        terms.terrainAdvantage = support === 0 ? terms.eliminationValue * 0.12 : -terms.eliminationValue * 0.05 * support;
        // リスク: 交戦地点の敵火力
        let incoming = 0;
        for (const o of enemies) {
          const om = w.metrics.get(o.id) ?? w.unitMetrics(b, o);
          if (om.dps <= 0) continue;
          const dd = dist(o, e) + (o.id === e.id ? myRange * 0.85 : 0);
          if (dd > om.range + 60 && WEAPONS[o.weapon].kind !== 'melee') continue;
          let f = 1;
          if (o.id === e.id && myRange > om.range + 40 && me.speed >= om.speed * 0.85) f = 0.35; // 射程優位でカイト可能
          if (WEAPONS[o.weapon].kind === 'melee' && WEAPONS[u.weapon].kind !== 'melee') f *= me.speed >= om.speed ? 0.45 : 0.85;
          incoming += om.dps * f;
        }
        // 装填中は危険
        if (u.weaponState.reloadTimer > 0) incoming *= 1.4;
        const exposure = Math.min(H, tEngage * 0.5 + Math.min(ttk, H));
        const pdForce = clamp(1.4 * Math.pow(1 - ratio, 1.5), 0, 1) * (em.armed || ratio < 0.95 ? 1 : 0);
        terms.risk = Math.max(pDeath(incoming, exposure), pdForce) * survival * riskW;
        terms.travelCost = tEngage * myCleanRateValue * 0.3;
        terms.opportunityCost = Math.min(H, exposure) * myCleanRateValue * 0.35;
        // 支援装備の作戦(閃光で妨害中の敵・煙幕前進の目標など)
        if (this.opts.useSupport) {
          const mod = this.support.attackMod(u, e);
          terms.risk *= mod.riskMul;
          terms.teamSupport += mod.bonus;
        }
        // 敵の障壁の中にいる敵は、外からの射撃が届かない(障壁を削るだけになる)
        if (this.shieldedFrom(u, e)) terms.eliminationValue *= 0.4;
        // 見失った敵(最終確認位置へ向かう)は割り引く
        const age = w.perception.ageSec(e.id, b);
        if (age > 0.5) terms.eliminationValue *= clamp(1 - age / 10, 0.3, 1);
        for (const k of ['eliminationValue', 'expectedScoreSwing', 'teamSupport', 'terrainAdvantage'] as const) terms[k] *= mult('attack');
        cands.push({
          action: { type: 'attack', targetId: e.id },
          label: `攻撃 ${e.id}`,
          utility: sumTerms(terms),
          terms,
          reason: `撃破確率${pKill.toFixed(2)}・TTK${ttk.toFixed(1)}s・被弾dps${incoming.toFixed(0)}・戦力比${ratio.toFixed(2)}`,
        });
      }
    }

    // --- 回避・退避
    const reloading = u.weaponState.reloadTimer > 0;
    if (A.has('retreat') && (myDanger > 1 || reloading)) {
      const pt = this.findSafePoint(u);
      if (pt) {
        const terms = zeroTerms();
        let stay = pDeath(myDanger * (reloading ? 1.3 : 1), H * 0.6);
        // 局所的に劣勢なら味方へ合流(戦力比が低いほど留まる危険が大きい)
        const here = this.forceRatio(u, u, allies, enemies);
        if (me.armed && here < 0.4) stay = Math.max(stay, clamp(1.4 * Math.pow(1 - here, 1.5) - 0.3, 0, 1));
        const after = pDeath(w.dangerAt(pt.x, pt.y), H * 0.6) + pDeath(myDanger, dist(u, pt) / me.speed) * 0.5;
        terms.survivalValue = Math.max(0, stay - after) * survival * riskW * (me.armed ? 1 : 1.3);
        // 回復待ちだけで敗北しないよう、劣勢・終盤は退避の価値を下げる
        if (w.pWin < 0.35 && w.remaining < 20) terms.survivalValue *= 0.5;
        terms.opportunityCost = H * myCleanRateValue * 0.3;
        cands.push({ action: { type: 'retreat', point: pt }, label: '退避', utility: sumTerms(terms), terms, reason: `危険度${myDanger.toFixed(0)}${reloading ? '・装填中' : ''}` });
      }
    }

    // --- 護衛
    if (A.has('escort') && me.armed) {
      const protectee = this.escortOf.get(u.id);
      const pool = allies.filter((a) => a.id !== u.id && (a.id === protectee || !(w.metrics.get(a.id)?.armed ?? true)));
      for (const a of pool.slice(0, 3)) {
        const am = w.metrics.get(a.id)!;
        const threat = w.dangerAt(a.x, a.y);
        const pd = w.pathDist(u.id, a.x, a.y);
        if (!Number.isFinite(pd)) continue;
        const travel = Math.max(0, pd - 50) / me.speed;
        const terms = zeroTerms();
        const allyRisk = clamp(Math.pow((threat * H * 0.55) / Math.max(1, am.hp), 1.3), 0, 1);
        const protection = clamp(me.dps / (threat + 10), 0.2, 1);
        terms.teamSupport = (allyRisk * am.value * protection * 0.9 + am.value * 0.08 + myCleanRateValue * H * 0.25) * mult('escort');
        if (a.id === protectee) terms.teamSupport *= 1.2;
        terms.risk = pDeath(threat * 0.6, H * 0.5) * survival * riskW;
        terms.travelCost = travel * myCleanRateValue * 0.3;
        cands.push({ action: { type: 'escort', targetId: a.id }, label: `護衛 ${a.id}`, utility: sumTerms(terms), terms, reason: `護衛対象の脅威${threat.toFixed(0)}` });
      }
    }

    // --- エリア防衛
    if (A.has('defend') && me.armed) {
      const owned = w.regions
        .filter((r) => r.own > 4 && (!this.opts.regionFilter || this.opts.regionFilter(r, w)))
        .sort((a, c) => c.own * (c.enemyArrival + 0.1) - a.own * (a.enemyArrival + 0.1))
        .slice(0, 3);
      for (const r of owned) {
        const d = w.pathDist(u.id, r.center.x, r.center.y);
        if (!Number.isFinite(d)) continue;
        const travel = d / me.speed;
        if (travel > w.remaining) continue;
        const terms = zeroTerms();
        // 敵の侵入で失われ得るセル(所有+挑戦中)× 阻止確率
        const atRisk = Math.min(r.own, (r.enemyArrival * 0.7 + r.threatened / Math.max(1, r.own)) * r.own);
        const stopP = clamp(me.dps / 30, 0.2, 0.9);
        terms.expectedScoreSwing = atRisk * w.cellValue * 2 * stopP * 0.5 * mult('defend') + myCleanRateValue * H * 0.15;
        terms.risk = pDeath(r.danger * 0.8, H * 0.5) * survival * riskW;
        terms.travelCost = travel * myCleanRateValue * 0.3;
        cands.push({ action: { type: 'defend', region: r.idx }, label: `防衛 R${r.idx}`, utility: sumTerms(terms), terms, reason: `所有${r.own}・敵到達見込${r.enemyArrival.toFixed(2)}` });
      }
    }

    // --- 回復
    if (A.has('heal') && WEAPONS[u.weapon].kind === 'heal') {
      for (const a of allies) {
        if (a.id === u.id) continue;
        const missing = b.maxHp(a) - b.hp(a);
        if (missing < 4) continue;
        const pd = w.pathDist(u.id, a.x, a.y);
        if (!Number.isFinite(pd)) continue;
        const am = w.metrics.get(a.id)!;
        const travel = Math.max(0, pd - 90) / me.speed;
        const terms = zeroTerms();
        const healAmt = Math.min(missing, WEAPONS.heal.damage * (0.5 + 0.5 * u.attackMul) * Math.max(0, H - travel));
        const threatA = w.dangerAt(a.x, a.y);
        const urgency = 1 + threatA / 30 + (1 - b.hp(a) / b.maxHp(a));
        terms.teamSupport = (healAmt / Math.max(1, am.maxHp)) * am.value * urgency * mult('heal');
        if (annihilation && allies.length <= 2) terms.teamSupport *= 1.3;
        terms.risk = pDeath(threatA * 0.5, H * 0.5) * survival * riskW;
        terms.travelCost = travel * myCleanRateValue * 0.3;
        cands.push({ action: { type: 'heal', targetId: a.id }, label: `回復 ${a.id}`, utility: sumTerms(terms), terms, reason: `不足HP${missing.toFixed(0)}・脅威${threatA.toFixed(0)}` });
      }
    }

    // --- 設置(タレット・地雷・子機)
    const wk = WEAPONS[u.weapon];
    if (A.has('deploy') && (wk.kind === 'turret' || wk.kind === 'mine') && u.weaponState.abilityCooldown <= 0.5) {
      const active = b.activeDeployables(u.id, wk.kind);
      if (active < wk.maxActive) {
        for (const p of this.deploySpots(u, wk.kind)) {
          const d = w.pathDist(u.id, p.point.x, p.point.y);
          if (!Number.isFinite(d)) continue;
          const travel = d / me.speed;
          if (travel > Math.min(w.remaining, 10)) continue;
          const terms = zeroTerms();
          const life = Math.min(wk.lifetime, w.remaining - travel);
          const base = wk.kind === 'turret' ? (wk.deployDamage / wk.deployFireInterval) * u.attackMul * 0.15 * life * 0.5 : wk.deployDamage * u.attackMul * 1.2;
          terms.expectedScoreSwing = base * p.traffic * mult('deploy') * (active >= wk.maxActive ? 0.5 : 1);
          terms.risk = pDeath(w.dangerAt(p.point.x, p.point.y), travel * 0.5 + wk.deployTime) * survival * riskW;
          terms.travelCost = travel * myCleanRateValue * 0.3;
          cands.push({ action: { type: 'deploy', point: p.point, kind: wk.kind }, label: `設置 ${wk.name}`, utility: sumTerms(terms), terms, reason: p.reason });
        }
      }
    }

    // --- 単純比較AI(最寄り優先): 効用を距離のみで置き換える
    if (this.opts.naive) {
      for (const c of cands) {
        if (c.action.type === 'initial') continue;
        const p = c.action.targetId ? (w.perception.ghost(c.action.targetId) ?? b.unitById.get(c.action.targetId)!) : c.action.region !== undefined ? w.regions[c.action.region].center : c.action.point;
        const d = p ? w.pathDist(u.id, p.x, p.y) : 0;
        c.utility = (c.action.type === 'attack' ? 10000 : 5000) - d;
      }
    }

    if (this.opts.actionBias) for (const c of cands) c.utility += this.opts.actionBias[c.action.type] ?? 0;
    // 同点付近の判断を seed で揺らす(完全対称な状況で特定陣営に偏らないため)。陣営ごとの独立乱数
    for (const c of cands) if (c.action.type !== 'initial') c.utility += (this.rng!.next() - 0.5) * (Math.abs(c.utility) * 0.06 + 2);
    if (cands.length === 0) {
      mem.action = null;
      mem.label = '待機';
      return;
    }
    // ヒステリシス(目標切替コスト)
    for (const c of cands) {
      if (!mem.action || this.sameAction(c.action, mem.action)) continue;
      c.terms.switchingCost = 4 + Math.max(0, mem.utility) * 0.12;
      c.utility -= c.terms.switchingCost;
    }
    cands.sort((a, c) => c.utility - a.utility || (a.label < c.label ? -1 : 1));
    const best = cands[0];
    if (!mem.action || !this.sameAction(best.action, mem.action)) {
      mem.path = [];
      mem.pathGoal = null;
      mem.cleanPoint = null;
    }
    mem.action = best.action;
    mem.label = best.label;
    mem.utility = best.utility;
    if (this.opts.debug) {
      mem.debug = {
        role,
        action: best.label,
        reason: best.reason,
        target: best.action.targetId ?? null,
        goal: null,
        path: [],
        candidates: cands.slice(0, 6),
        evalTick: b.tick,
        plan: this.planLabel(u.id),
      };
    }
  }

  /** 敵が自陣側にいる、または武装していない味方(清掃機など)を射程に捉えつつあるか */
  private threatensUs(e: UnitState, em: UnitMetrics): boolean {
    if (this.onOurSide(e)) return true;
    for (const a of this.battle.units) {
      if (!a.alive || a.team !== this.team) continue;
      const am = this.world!.metrics.get(a.id);
      if (am && !am.armed && dist(a, e) < em.range + 80) return true;
    }
    return false;
  }

  /** 自陣スポーン側(マップ中央より自陣寄り)にいるか */
  private onOurSide(p: Vec2): boolean {
    const sp = this.battle.setup.map.spawns;
    const o = sp[this.team];
    const t = sp[this.team === 'BLUE' ? 'RED' : 'BLUE'];
    return dist(p, { x: o.x + o.w / 2, y: o.y + o.h / 2 }) < dist(p, { x: t.x + t.w / 2, y: t.y + t.h / 2 });
  }

  /** 目標付近の戦力比 ours/(ours+theirs)。味方は交戦に参加できる距離のもの、敵は目標周辺のもの */
  forceRatio(u: UnitState, target: Vec2, allies: UnitState[], enemies: UnitState[], targetId?: string): number {
    const w = this.world!;
    const b = this.battle;
    const R = 230;
    let ours = 0;
    for (const a of allies) {
      const am = w.metrics.get(a.id);
      if (!am || am.dps <= 0) continue;
      const mem = this.memory.get(a.id);
      const d = dist(a, target);
      // 集中目標には周辺の武装機が合流する前提
      const focusUnit = this.focusTarget ? w.perception.ghost(this.focusTarget) : null;
      const focus = target === focusUnit && d < 380;
      const at = mem?.action?.type === 'attack' && mem.action.targetId ? w.perception.ghost(mem.action.targetId) : null;
      // 旧版: 集中目標の周辺の武装機は合流する前提で数える(実際には来ないことがあり、単独で突っ込む原因になっていた)。
      // 新版: 部隊の目標なら部隊の参加機、それ以外は実際に同じ場所を攻めている機体だけを数える
      const squadJoin = !this.opts.legacy && targetId !== undefined && targetId === this.squadTarget && this.squad.has(a.id);
      const committed = (this.opts.legacy ? focus : squadJoin) || a.id === u.id || (at !== null && dist(at, target) < R);
      if (!committed && d > R + am.range * 0.5) continue;
      ours += am.dps * am.hp * (committed ? 1 : 0.35);
    }
    let theirs = 0;
    const me = w.metrics.get(u.id);
    for (const e of enemies) {
      const em = w.metrics.get(e.id);
      if (!em || em.dps <= 0) continue;
      const d = dist(e, target);
      if (d > R + em.range * 0.4) continue;
      // 射程・速度で上回る相手はカイトで被弾を大きく減らせる
      const kite = me && me.dps > 0 && me.range > em.range + 40 && me.speed >= em.speed * 1.05 ? 0.25 : 1;
      theirs += em.dps * em.hp * kite;
    }
    for (const d of w.perception.deployables.values()) {
      if (d.kind !== 'turret') continue;
      const ow = WEAPONS[b.unitById.get(d.ownerId)!.weapon];
      if (dist(d, target) > ow.deployRange) continue;
      theirs += (ow.deployDamage / ow.deployFireInterval) * d.attackMul * 0.6 * (d.hpMilli / 1000);
    }
    return ours / (ours + theirs + 1e-6);
  }

  private sameAction(a: Action, b: Action): boolean {
    return a.type === b.type && a.targetId === b.targetId && a.region === b.region && a.kind === b.kind;
  }

  private reservedBy(region: number, exceptId: string): number {
    let s = 0;
    for (const [id, m] of this.memory) {
      if (id === exceptId || !m.action) continue;
      const u = this.battle.unitById.get(id);
      if (!u || !u.alive) continue;
      if (m.action.type === 'clean' && m.action.region === region) s += (this.world!.metrics.get(id)?.captureRate ?? 1) * HORIZON * 0.8;
    }
    return s;
  }

  /** 安全な退避先(危険度・味方・回復機・自陣床を考慮) */
  private findSafePoint(u: UnitState): Vec2 | null {
    const w = this.world!;
    const b = this.battle;
    const healer = b.units.find((a) => a.alive && a.team === this.team && a.id !== u.id && a.weapon === 'heal');
    let best: Vec2 | null = null;
    let bestS = Infinity;
    for (let k = 0; k < 12; k++) {
      const ang = (k / 12) * Math.PI * 2;
      for (const rad of [70, 140, 220]) {
        const x = u.x + Math.cos(ang) * rad;
        const y = u.y + Math.sin(ang) * rad;
        if (x < 16 || y < 16 || x > w.map.width - 16 || y > w.map.height - 16) continue;
        const ni = w.nav.nearestWalkable(x, y, 2);
        if (ni < 0) continue;
        const p = w.map.cellCenter(ni);
        const d = w.pathDist(u.id, p.x, p.y);
        if (!Number.isFinite(d) || d > rad * 1.8) continue;
        let s = w.danger[ni] * 3 + d * 0.05;
        if (healer) s += dist(p, healer) * 0.04;
        // 武装した味方の近くへ(合流)
        let nearest = Infinity;
        for (const a of b.units) if (a.alive && a.team === this.team && a.id !== u.id && w.metrics.get(a.id)?.armed) nearest = Math.min(nearest, dist(p, a));
        if (Number.isFinite(nearest)) s += Math.max(0, nearest - 60) * 0.03;
        if (b.territory.owner[ni] === ownerOf(this.team)) s -= 4;
        if (s < bestS) {
          bestS = s;
          best = p;
        }
      }
    }
    return best;
  }

  /** 設置候補地点(敵の予測経路・侵入経路・高価値な清掃領域) */
  private deploySpots(u: UnitState, kind: 'turret' | 'mine'): { point: Vec2; traffic: number; reason: string }[] {
    const w = this.world!;
    const b = this.battle;
    const out: { point: Vec2; traffic: number; reason: string }[] = [];
    const enemies = w.enemies;
    const myDeps = b.deployables.filter((d) => d.team === this.team && d.kind === kind);
    const spaced = (p: Vec2) => myDeps.every((d) => dist(d, p) > (kind === 'mine' ? 70 : 160));
    const push = (p: Vec2, reason: string) => {
      const ni = w.nav.nearestWalkable(p.x, p.y, 3);
      if (ni < 0) return;
      const q = w.map.cellCenter(ni);
      if (!spaced(q)) return;
      let traffic = 0;
      for (const e of enemies) {
        const dd = dist(e, q);
        traffic += Math.exp(-dd / (kind === 'mine' ? 120 : 220)) * (w.metrics.get(e.id)?.captureRate ?? 1) ** 0.3;
      }
      const reg = w.regionAt(q.x, q.y);
      if (reg) traffic += (reg.own / Math.max(1, reg.total)) * 0.4 * (reg.enemyArrival + 0.2);
      out.push({ point: q, traffic, reason });
    };
    // 敵の予測位置(1.5秒後)
    for (const e of enemies) {
      const v = Math.hypot(e.vx, e.vy);
      if (v > 10) push({ x: e.x + e.vx * 1.6, y: e.y + e.vy * 1.6 }, `敵${e.id}の予測経路`);
    }
    // 自陣高価値領域への侵入経路(領域中心と最寄り敵の中間)
    const ownRegions = w.regions.filter((r) => r.own > 5).sort((a, c) => c.own - a.own).slice(0, 2);
    for (const r of ownRegions) {
      let ne: UnitState | null = null;
      let nd = Infinity;
      for (const e of enemies) {
        const d = dist(e, r.center);
        if (d < nd) {
          nd = d;
          ne = e;
        }
      }
      if (ne) push({ x: r.center.x * 0.65 + ne.x * 0.35, y: r.center.y * 0.65 + ne.y * 0.35 }, `領域R${r.idx}への侵入経路`);
      else push(r.center, `領域R${r.idx}の防衛`);
    }
    if (kind === 'turret') push({ x: u.x, y: u.y }, '現在地');
    return out.sort((a, c) => c.traffic - a.traffic).slice(0, 3);
  }

  // ===================================================================== 3. 行動実行層

  private execute(u: UnitState, mem: Memory): UnitCommand {
    const b = this.battle;
    const w = this.world!;
    const cmd: UnitCommand = { moveX: 0, moveY: 0, targetId: null, ability: null };
    const wd = WEAPONS[u.weapon];
    const me = w.metrics.get(u.id) ?? w.unitMetrics(b, u);
    const a = mem.action;
    let goal: Vec2 | null = null;
    let speedF = 1;
    let dangerW = me.armed ? 0.6 : 2.0;
    if (wd.kind === 'drone') dangerW = 2.5; // 子機運用機は安全な経路
    let attackTarget: string | null = null;
    let direct: Vec2 | null = null; // 経路探索を使わない直接移動ベクトル

    if (a) {
      switch (a.type) {
        case 'initial': {
          goal = a.point!;
          dangerW = 0;
          if (dist(u, goal) < 14 || b.tick >= b.openingTicks) {
            mem.initialDone = true;
            mem.forceEval = true;
          }
          break;
        }
        case 'clean': {
          const r = w.regions[a.region!];
          const p = this.cleanPoint(u, mem, r);
          if (p) {
            goal = p;
            speedF = this.cleanSpeedFactor(u, me);
          } else mem.forceEval = true;
          break;
        }
        case 'attack': {
          const e = w.perception.ghost(a.targetId!);
          if (!e) {
            mem.forceEval = true;
            break;
          }
          attackTarget = e.id;
          const res = this.combatMove(u, e, me, mem);
          goal = res.goal;
          direct = res.direct;
          speedF = res.speedF;
          // 部隊の目標へは到着を揃える: 先行しすぎた機体は、撃たれていなければ速度を落として味方を待つ
          if (!this.opts.legacy && e.id === this.squadTarget && this.squad.has(u.id) && this.squad.size > 1) {
            const pd = w.pathDist(u.id, e.x, e.y);
            if (pd > me.range + 40 && pd < this.squadMedian - 90 && w.dangerAt(u.x, u.y) < 5) speedF = Math.min(speedF, 0.3);
          }
          break;
        }
        case 'retreat':
          goal = a.point!;
          dangerW = 3;
          if (dist(u, goal) < 16) mem.forceEval = true;
          break;
        case 'escort': {
          const ally = b.unitById.get(a.targetId!)!;
          const threat = this.nearestEnemy(ally, 320);
          if (threat) {
            const ang = Math.atan2(threat.y - ally.y, threat.x - ally.x);
            goal = { x: ally.x + Math.cos(ang) * 42, y: ally.y + Math.sin(ang) * 42 };
            if (dist(threat, ally) < me.range + 40) attackTarget = threat.id;
          } else {
            const vl = Math.hypot(ally.vx, ally.vy);
            goal = vl > 5 ? { x: ally.x - (ally.vx / vl) * 36, y: ally.y - (ally.vy / vl) * 36 } : this.cleanPoint(u, mem, w.regionAt(ally.x, ally.y)) ?? { x: ally.x + 30, y: ally.y };
            if (dist(u, ally) < 70) speedF = this.cleanSpeedFactor(u, me);
          }
          break;
        }
        case 'defend': {
          const r = w.regions[a.region!];
          const threat = this.nearestEnemy(r.center, 300);
          if (threat) {
            const t = Math.min(0.45, 90 / Math.max(1, dist(threat, r.center)));
            goal = { x: r.center.x + (threat.x - r.center.x) * t, y: r.center.y + (threat.y - r.center.y) * t };
            if (dist(u, threat) < me.range + 30) attackTarget = threat.id;
          } else {
            goal = this.cleanPoint(u, mem, r) ?? r.center;
            speedF = this.cleanSpeedFactor(u, me);
          }
          break;
        }
        case 'heal': {
          const ally = b.unitById.get(a.targetId!)!;
          const threat = this.nearestEnemy(ally, 300);
          const ang = threat ? Math.atan2(ally.y - threat.y, ally.x - threat.x) : Math.atan2(u.y - ally.y, u.x - ally.x);
          goal = { x: ally.x + Math.cos(ang) * 60, y: ally.y + Math.sin(ang) * 60 };
          // 射線が通らない位置なら味方へ向かう
          if (!w.map.isStandable(goal.x, goal.y) || !b.canSee(goal.x, goal.y, ally.x, ally.y) || (!b.canSee(u.x, u.y, ally.x, ally.y) && dist(u, ally) < 140))
            goal = { x: ally.x, y: ally.y };
          cmd.targetId = ally.id;
          if (b.hp(ally) >= b.maxHp(ally) - 1) mem.forceEval = true;
          break;
        }
        case 'deploy': {
          goal = a.point!;
          if (dist(u, goal) < 16) {
            cmd.ability = { type: 'deploy', kind: a.kind! };
            mem.forceEval = true;
            mem.action = null;
            goal = null;
          }
          break;
        }
      }
    }

    // 支援装備の作戦による移動の上書き(投擲位置へ・突入待機・煙の中を通る接近)
    let overridden = false;
    if (this.opts.useSupport) {
      const ov = this.support.moveOverride(u);
      if (ov) {
        overridden = true;
        goal = ov.goal;
        direct = null;
        speedF = ov.speedF;
        if (ov.attackTarget) attackTarget = ov.attackTarget;
      }
    }

    // 移動
    let mv: Vec2 = { x: 0, y: 0 };
    if (direct) mv = direct;
    else if (goal) mv = this.follow(u, mem, goal, dangerW);
    // 反射行動: 射程で劣る武装敵の接近にはカイト、非武装機は武装敵から離れる(初期移動・攻撃中は除く)
    if (a?.type !== 'initial' && a?.type !== 'attack') {
      for (const e of w.perception.enemies(u.id)) {
        if (!w.perception.contact(e.id)?.visible) continue;
        const em = w.metrics.get(e.id);
        if (!em || !em.armed) continue;
        const d = dist(u, e);
        const shorter = em.range + 40 < me.range || (WEAPONS[e.weapon].kind === 'melee' && wd.kind !== 'melee');
        const trigger = me.armed ? shorter && me.speed >= em.speed * 0.9 && d < em.range + 70 : d < em.range + 30 && WEAPONS[e.weapon].kind === 'melee';
        if (trigger && b.canSee(u.x, u.y, e.x, e.y)) {
          const k = this.kiteDirection(u, e);
          if (k) {
            mv = k;
            speedF = 1;
            if (me.armed && !attackTarget) attackTarget = e.id;
          }
          break;
        }
      }
    }
    // 照準のある武器(SR): 目標が自機を撃てない距離にいれば止まって照準する。
    // 撃たれる距離では、照準が半分以上進んでいて撃てる時だけ止まり、それ以外は通常の移動(カイト等)
    let fireT: string | null = null;
    let holdFire = false;
    if (wd.kind !== 'heal' && wd.kind !== 'none' && wd.kind !== 'mine' && wd.kind !== 'turret') fireT = this.pickFireTarget(u, me, attackTarget);
    if (wd.aimTime > 0 && fireT) {
      const r = this.aimDecision(u, fireT, a?.type ?? null, overridden);
      if (r.stop) {
        mv = { x: 0, y: 0 };
        speedF = 0;
      }
      holdFire = r.holdFire;
    }
    // 局所回避(味方との分離)
    for (const o of b.units) {
      if (!o.alive || o.id === u.id) continue;
      const d = dist(u, o);
      if (d < 30 && d > 0.01) {
        const f = ((30 - d) / 30) * (o.team === u.team ? 0.6 : 0.3);
        mv.x += ((u.x - o.x) / d) * f;
        mv.y += ((u.y - o.y) / d) * f;
      }
    }
    // 詰まり検出 → 再経路探索/横移動
    if (b.tick - mem.stuckTick >= 15) {
      const moved = Math.hypot(u.x - mem.stuckX, u.y - mem.stuckY);
      const wanted = Math.hypot(mv.x, mv.y) > 0.3 && speedF > 0.3;
      if (wanted && moved < 5) {
        mem.stuckCount++;
        mem.path = [];
        mem.pathGoal = null;
        if (mem.stuckCount >= 2) {
          const ang = this.rng!.next() * Math.PI * 2;
          mem.unstickDir = { x: Math.cos(ang), y: Math.sin(ang) };
          mem.unstickTicks = 10;
        }
        if (mem.stuckCount >= 4) {
          mem.forceEval = true;
          mem.stuckCount = 0;
        }
      } else mem.stuckCount = 0;
      mem.stuckX = u.x;
      mem.stuckY = u.y;
      mem.stuckTick = b.tick;
    }
    if (mem.unstickTicks > 0) {
      mem.unstickTicks--;
      mv = { x: mem.unstickDir.x, y: mem.unstickDir.y };
    }
    const ml = Math.hypot(mv.x, mv.y);
    if (ml > 1e-6) {
      const s = Math.min(1, ml) * speedF;
      cmd.moveX = (mv.x / ml) * s;
      cmd.moveY = (mv.y / ml) * s;
    }

    // 攻撃対象(移動中も攻撃可能。照準のある武器は照準完了まで撃たないことがある)
    if (fireT) cmd.targetId = fireT;
    if (holdFire) cmd.holdFire = true;
    if (wd.kind === 'heal' && !cmd.targetId) cmd.targetId = this.pickHealTarget(u);
    // 子機は敵が近いときに随時展開
    if (wd.kind === 'drone' && u.weaponState.abilityCooldown <= 0 && b.activeDeployables(u.id, 'drone') < wd.maxActive && this.nearestEnemy(u, 340)) {
      cmd.ability = { type: 'deploy', kind: 'drone' };
    }
    // 戦術的装填
    if (!cmd.ability && (wd.kind === 'gun' || wd.kind === 'beam' || wd.kind === 'heal') && u.weaponState.reloadTimer <= 0) {
      const ws = u.weaponState;
      const threat = this.nearestEnemy(u, (me.range || 100) * 1.3);
      if (ws.ammo < wd.magazine * (wd.kind === 'gun' ? 0.4 : 0.5) && !threat && (wd.kind !== 'heal' || !cmd.targetId)) cmd.ability = { type: 'reload' };
    }
    // 支援装備の投擲(作戦の投擲役、または単独使用)
    if (this.opts.useSupport && !cmd.ability && u.support !== 'none') {
      const t = this.support.throwCommand(u);
      if (t) cmd.ability = t;
    }
    // 特殊モジュール(シールド)
    if (this.opts.useSupport && !cmd.ability && u.module === 'shield') {
      const t = this.support.shieldCommand(u);
      if (t) cmd.ability = t;
    }
    if (mem.debug) {
      const op = this.opts.useSupport ? this.support.opLabel(u.id) : null;
      if (op) mem.debug.action = `${mem.label} / ${op}`;
      mem.debug.goal = goal;
      mem.debug.path = mem.path.slice();
      mem.debug.target = cmd.targetId;
    }
    return cmd;
  }

  /** 経路追従 */
  private follow(u: UnitState, mem: Memory, goal: Vec2, dangerW: number): Vec2 {
    const b = this.battle;
    const w = this.world!;
    const needPath = !mem.pathGoal || dist(mem.pathGoal, goal) > 24 || b.tick - mem.pathTick > 45 || mem.path.length === 0;
    if (needPath) {
      if (w.map.sweepClear(u.x, u.y, goal.x, goal.y, u.radius - 1) && w.dangerAt(goal.x, goal.y) * dangerW < 20) {
        mem.path = [goal];
      } else {
        const p = w.nav.findPath(u.x, u.y, goal.x, goal.y, w.dangerNorm, dangerW);
        mem.path = p ?? [];
        if (!p) mem.forceEval = true; // 到達不能 → 再評価
      }
      mem.pathGoal = goal;
      mem.pathTick = b.tick;
    }
    while (mem.path.length > 1 && dist(u, mem.path[0]) < 12) mem.path.shift();
    if (mem.path.length > 1 && w.map.sweepClear(u.x, u.y, mem.path[1].x, mem.path[1].y, u.radius - 1)) mem.path.shift();
    const wp = mem.path[0];
    if (!wp) return { x: 0, y: 0 };
    const dx = wp.x - u.x;
    const dy = wp.y - u.y;
    const d = Math.hypot(dx, dy);
    if (d < 3) return { x: 0, y: 0 };
    const arrive = mem.path.length === 1 ? Math.min(1, d / 24) : 1;
    return { x: (dx / d) * arrive, y: (dy / d) * arrive };
  }

  /** 清掃中の速度係数(未占有セル上では最適清掃速度まで減速) */
  private cleanSpeedFactor(u: UnitState, me: UnitMetrics): number {
    const b = this.battle;
    const m = b.map;
    const own = ownerOf(this.team);
    const R = u.cleanRadius;
    let non = 0;
    let tot = 0;
    const cs = m.cellSize;
    for (let r = Math.floor((u.y - R) / cs); r <= Math.floor((u.y + R) / cs); r++)
      for (let c = Math.floor((u.x - R) / cs); c <= Math.floor((u.x + R) / cs); c++) {
        if (c < 0 || r < 0 || c >= m.cols || r >= m.rows) continue;
        const i = r * m.cols + c;
        if (!m.cleanable[i]) continue;
        const p = m.cellCenter(i);
        if (Math.hypot(p.x - u.x, p.y - u.y) > R) continue;
        tot++;
        if (b.territory.owner[i] !== own || b.territory.challenger[i] !== 0) non++;
      }
    if (tot === 0 || non / tot < 0.25) return 1;
    const vOpt = Math.SQRT2 * Math.min(u.cleanRate, 6) * R * 0.9;
    return clamp(vOpt / me.speed, 0.22, 1);
  }

  /** 領域内(と周辺)で清掃効率が最も高い地点 */
  private cleanPoint(u: UnitState, mem: Memory, r: Region | null): Vec2 | null {
    const b = this.battle;
    const w = this.world!;
    if (!r) return null;
    if (mem.cleanPoint && b.tick - mem.cleanPointTick < 12) {
      const ci = w.map.cellIndexAt(mem.cleanPoint.x, mem.cleanPoint.y);
      if (b.territory.owner[ci] !== w.ownOwner || b.territory.challenger[ci] !== 0) return mem.cleanPoint;
    }
    const own = w.ownOwner;
    const m = w.map;
    const R = u.cleanRadius;
    const cs = m.cellSize;
    const cand = new Set<number>(r.cells);
    const near = 72;
    for (let rr = Math.floor((u.y - near) / cs); rr <= Math.floor((u.y + near) / cs); rr++)
      for (let cc = Math.floor((u.x - near) / cs); cc <= Math.floor((u.x + near) / cs); cc++)
        if (cc >= 0 && rr >= 0 && cc < m.cols && rr < m.rows && m.cleanable[rr * m.cols + cc]) cand.add(rr * m.cols + cc);
    const hv = Math.hypot(u.vx, u.vy);
    let best: Vec2 | null = null;
    let bestS = 0;
    const t = b.territory;
    for (const i of cand) {
      if (t.owner[i] === own && t.challenger[i] === 0) continue;
      const p = m.cellCenter(i);
      if (!w.nav.walkable[i]) continue;
      let gain = 0;
      for (let rr = Math.floor((p.y - R) / cs); rr <= Math.floor((p.y + R) / cs); rr++)
        for (let cc = Math.floor((p.x - R) / cs); cc <= Math.floor((p.x + R) / cs); cc++) {
          if (cc < 0 || rr < 0 || cc >= m.cols || rr >= m.rows) continue;
          const j = rr * m.cols + cc;
          if (!m.cleanable[j]) continue;
          const q = m.cellCenter(j);
          if (Math.hypot(q.x - p.x, q.y - p.y) > R) continue;
          if (t.owner[j] === own) {
            if (t.challenger[j] !== 0) gain += 0.8;
          } else gain += t.owner[j] === 0 ? 1 : 1.6;
        }
      const d = Math.hypot(p.x - u.x, p.y - u.y);
      let s = gain / (1 + d / 50);
      if (hv > 10) s *= 1 + 0.25 * (((p.x - u.x) * u.vx + (p.y - u.y) * u.vy) / (hv * Math.max(1, d)));
      s /= 1 + w.danger[i] * 0.03 * (WEAPONS[u.weapon].kind === 'none' ? 2 : 0.5);
      if (s > bestS) {
        bestS = s;
        best = p;
      }
    }
    mem.cleanPoint = best;
    mem.cleanPointTick = b.tick;
    return best;
  }

  /** 武器別の交戦位置取り(適正距離・カイト・射線確保) */
  private combatMove(u: UnitState, e: UnitState, me: UnitMetrics, mem: Memory): { goal: Vec2 | null; direct: Vec2 | null; speedF: number } {
    const b = this.battle;
    const w = this.world!;
    const wd = WEAPONS[u.weapon];
    const d = dist(u, e);
    const los = b.canSee(u.x, u.y, e.x, e.y);
    if (wd.kind === 'melee') return { goal: { x: e.x, y: e.y }, direct: los && d < 90 ? { x: (e.x - u.x) / d, y: (e.y - u.y) / d } : null, speedF: 1 };
    const pref = wd.kind === 'drone' ? 200 : me.preferredRange;
    const em = w.metrics.get(e.id) ?? w.unitMetrics(b, e);
    // 煙幕の中の見えない敵: 射撃武器で煙に入ると至近距離の撃ち合いになり、射程の利を捨てる。
    // 自分が煙の外にいて射程が敵以上なら、煙の縁を見張って出てくるのを待つ
    if (!los && !b.inSmoke(u.x, u.y) && b.inSmoke(e.x, e.y, 12) && me.range >= em.range - 10 && d < me.range + 60) {
      return { goal: null, direct: { x: 0, y: 0 }, speedF: 1 };
    }
    if (!los || d > pref + 30) return { goal: { x: e.x, y: e.y }, direct: null, speedF: 1 };
    const enemyShorter = em.range + 20 < me.range || WEAPONS[e.weapon].kind === 'melee';
    const reloading = u.weaponState.reloadTimer > 0;
    // 照準のある武器(SR)は動くと照準が解け、射線を切ると撃ち直しに前へ出てしまうので、従来どおりの距離取りにする
    const hideNow = reloading && d < em.range + 60;
    if (!this.opts.legacy && wd.aimTime <= 0) {
      // 遮蔽を使う位置取り: 装填中は射線を切れる場所へ、射撃中は目標を撃てたまま他の敵から見えにくい場所へ
      const spot = this.coverSpot(u, e, me, mem, hideNow);
      if (spot) return { goal: null, direct: { x: spot.x - u.x, y: spot.y - u.y }, speedF: 1 };
    }
    if ((d < pref - 35 && enemyShorter) || (reloading && d < em.range + 40)) {
      const best = this.kiteDirection(u, e);
      if (best) return { goal: null, direct: best, speedF: 1 };
      const sp = this.findSafePoint(u);
      return { goal: sp, direct: null, speedF: 1 };
    }
    // 射程内: 清掃しながら横移動
    const cp = mem.cleanPoint && dist(mem.cleanPoint, e) < me.range * 0.95 ? mem.cleanPoint : null;
    if (cp) return { goal: cp, direct: null, speedF: this.cleanSpeedFactor(u, me) };
    if (!mem.strafeSide || b.tick % 60 === 0) mem.strafeSide = this.rng!.next() < 0.5 ? 1 : -1;
    const side = mem.strafeSide;
    const px = (-(e.y - u.y) / d) * side;
    const py = ((e.x - u.x) / d) * side;
    const test = { x: u.x + px * 30, y: u.y + py * 30 };
    if (w.map.isStandable(test.x, test.y)) return { goal: null, direct: { x: px * 0.5, y: py * 0.5 }, speedF: 1 };
    return { goal: null, direct: { x: 0, y: 0 }, speedF: 1 };
  }

  /**
   * 照準のある武器の判断。stop: 止まって照準する / holdFire: 照準完了まで撃たない。
   * - 照準を終えるまでに自機を撃てる敵(射程+15+接近量、射線あり)がいなければ止まって照準する
   * - 撃たれる距離では、照準が半分以上進んでいる時だけ止まって撃ち切る
   * - 至近距離(hipRange以内)は照準を待たず腰だめで撃つ
   */
  private aimDecision(u: UnitState, targetId: string, actionType: string | null, overridden: boolean): { stop: boolean; holdFire: boolean } {
    const b = this.battle;
    const w = this.world!;
    const t = w.perception.ghost(targetId);
    if (!t) return { stop: false, holdFire: false };
    const d = dist(u, t);
    const ws = u.weaponState;
    const hipRange = AIM_HIP_RANGE;
    const holdFire = ws.aim < 1 && d > hipRange;
    if (actionType === 'initial' || actionType === 'retreat' || overridden || ws.reloadTimer > 0 || ws.ammo <= 0) return { stop: false, holdFire };
    if (!b.unitCanSee(u, t.x, t.y)) return { stop: false, holdFire };
    // 照準を終えて撃てるまで(照準の残りと次弾までの待ちの長い方)に、敵がこちらを射程に収められるなら「撃たれる距離」とみなす
    const aimLeft = Math.max((1 - ws.aim) * WEAPONS[u.weapon].aimTime, ws.cooldown) + 0.4;
    let exposed = false;
    for (const e of w.perception.enemies(u.id)) {
      if (!w.perception.contact(e.id)?.visible) continue;
      const em = w.metrics.get(e.id);
      if (!em || !em.armed) continue;
      if (dist(u, e) <= em.range + 15 + em.speed * aimLeft && b.canSee(e.x, e.y, u.x, u.y)) {
        exposed = true;
        break;
      }
    }
    if (!exposed) return { stop: true, holdFire };
    if (ws.aim >= 0.5 && ws.cooldown <= 0.15) return { stop: true, holdFire };
    return { stop: false, holdFire };
  }

  /**
   * 遮蔽を使う位置(新版)。周囲の点を調べ、見えている武装敵からの被弾見込み(射線が通る敵の dps)が小さい点を選ぶ。
   * hide=false: 目標 e を射程内・射線ありで撃てる点に限る(他の敵からの射線を切る、角から1機ずつ相手にする)。
   * hide=true(装填中): 目標も含めて射線を切れる点。今いる場所より十分よくなる時だけ移動する(なければ null)。
   */
  private coverSpot(u: UnitState, e: UnitState, me: UnitMetrics, mem: Memory, hide: boolean): Vec2 | null {
    const b = this.battle;
    const w = this.world!;
    if (mem.cover && b.tick - mem.cover.tick < 6 && mem.cover.hide === hide && mem.cover.target === e.id) return mem.cover.p && dist(u, mem.cover.p) > 4 ? mem.cover.p : null;
    const threats: { o: UnitState; dps: number; reach: number }[] = [];
    for (const o of w.perception.enemies(u.id)) {
      const om = w.metrics.get(o.id);
      if (!om || om.dps <= 0) continue;
      const melee = WEAPONS[o.weapon].kind === 'melee';
      // 射程で勝る相手(目標)からの被弾はカイトで減らせる
      const f = o.id === e.id && !hide && (om.range + 20 < me.range || melee) ? 0.3 : 1;
      threats.push({ o, dps: om.dps * f, reach: om.range + 20 });
    }
    const pref = me.preferredRange;
    const exposureAt = (x: number, y: number) => {
      let s = 0;
      for (const t of threats) {
        const dd = Math.hypot(t.o.x - x, t.o.y - y);
        if (dd > t.reach + 50) continue;
        if (!b.canSee(t.o.x, t.o.y, x, y)) continue;
        s += t.dps * (dd <= t.reach ? 1 : 0.4);
      }
      return s;
    };
    const here = exposureAt(u.x, u.y);
    let best: Vec2 | null = null;
    let bestS = -Infinity;
    const score = (p: Vec2, rad: number) => {
      const dE = dist(p, e);
      if (!hide && (dE > me.range * 0.95 || !b.canSee(p.x, p.y, e.x, e.y))) return -Infinity;
      return -exposureAt(p.x, p.y) - (hide ? 0 : Math.abs(dE - pref) * 0.06) - rad * 0.04;
    };
    const s0 = score(u, 0);
    for (let k = 0; k < 12; k++) {
      const ang = (k / 12) * Math.PI * 2;
      for (const rad of hide ? [30, 60, 90] : [24, 48]) {
        const p = { x: u.x + Math.cos(ang) * rad, y: u.y + Math.sin(ang) * rad };
        if (!w.map.isStandable(p.x, p.y) || !w.map.sweepClear(u.x, u.y, p.x, p.y, u.radius - 1)) continue;
        const s = score(p, rad);
        if (s > bestS) {
          bestS = s;
          best = p;
        }
      }
    }
    // 十分な改善(被弾見込みが目に見えて減る)がある時だけ動く
    const need = hide ? Math.max(6, here * 0.4) : Math.max(8, here * 0.3);
    const p = best && bestS > s0 + need ? best : null;
    mem.cover = { tick: b.tick, p, hide, target: e.id };
    return p;
  }

  /** 後退(カイト)方向: 敵から離れる方向のうち、開けていて追い詰められにくい方向 */
  private kiteDirection(u: UnitState, e: Vec2): Vec2 | null {
    const w = this.world!;
    const d = dist(u, e);
    {
      const ax = (u.x - e.x) / Math.max(1, d);
      const ay = (u.y - e.y) / Math.max(1, d);
      let best: Vec2 | null = null;
      let bestS = -Infinity;
      for (let k = -3; k <= 3; k++) {
        const ang = Math.atan2(ay, ax) + (k * Math.PI) / 7;
        const dx = Math.cos(ang);
        const dy = Math.sin(ang);
        const p = { x: u.x + dx * 70, y: u.y + dy * 70 };
        if (!w.map.isStandable(p.x, p.y) || !w.map.sweepClear(u.x, u.y, p.x, p.y, u.radius - 1)) continue;
        const far = { x: u.x + dx * 160, y: u.y + dy * 160 };
        const room = Math.min(90, w.map.distanceToSolid(p.x, p.y, 96)) / 90 + (w.map.isStandable(far.x, far.y) ? 0.6 : 0);
        const sc = dx * ax + dy * ay + room * 0.9 - w.dangerAt(p.x, p.y) * 0.01;
        if (sc > bestS) {
          bestS = sc;
          best = { x: dx, y: dy };
        }
      }
      return best;
    }
  }

  private nearestEnemy(p: Vec2, maxD: number): UnitState | null {
    let best: UnitState | null = null;
    let bd = maxD;
    for (const e of this.world!.perception.enemies()) {
      const d = dist(e, p);
      if (d < bd || (d === bd && best && e.id < best.id)) {
        bd = d;
        best = e;
      }
    }
    return best;
  }

  /** e が敵の障壁に守られていて、u の射撃(弾・ビーム)が届かないか */
  private shieldedFrom(u: UnitState, e: { x: number; y: number }): boolean {
    const k = WEAPONS[u.weapon].kind;
    if (k !== 'gun' && k !== 'beam') return false;
    for (const sh of this.battle.shields) {
      if (sh.team === u.team || !sh.alive || sh.empTicks > 0) continue;
      const r2 = sh.radius * sh.radius;
      if ((e.x - sh.x) ** 2 + (e.y - sh.y) ** 2 < r2 && (u.x - sh.x) ** 2 + (u.y - sh.y) ** 2 > r2) return true;
    }
    return false;
  }

  private pickFireTarget(u: UnitState, me: UnitMetrics, preferred: string | null): string | null {
    const b = this.battle;
    const w = this.world!;
    const wd = WEAPONS[u.weapon];
    if (wd.kind === 'drone') return null;
    const range = me.range;
    let best: string | null = null;
    let bestS = -Infinity;
    // 射撃できるのは自機に今見えている敵だけ
    for (const id of w.perception.visibleTo.get(u.id) ?? []) {
      const e = w.perception.ghost(id);
      if (!e) continue;
      const d = dist(u, e);
      if (d > range + e.radius) continue;
      const em = w.metrics.get(e.id);
      let s = (1 - b.hp(e) / b.maxHp(e)) * 40 + (em ? em.value / 10 : 0) - d * 0.05;
      if (e.id === preferred) s += 1000;
      if (e.id === this.focusTarget) s += 30;
      if (this.shieldedFrom(u, e)) s -= 1100;
      if (s > bestS) {
        bestS = s;
        best = e.id;
      }
    }
    if (best) return best;
    for (const d of w.perception.deployables.values()) {
      if (!d.visible || d.kind === 'mine') continue;
      const dd = dist(u, d);
      if (dd > range) continue;
      if (!b.unitCanSee(u, d.x, d.y)) continue;
      const s = -dd;
      if (s > bestS) {
        bestS = s;
        best = d.id;
      }
    }
    return best;
  }

  private pickHealTarget(u: UnitState): string | null {
    const b = this.battle;
    let best: string | null = null;
    let bestS = 0;
    for (const a of b.units) {
      if (!a.alive || a.team !== this.team || a.id === u.id) continue;
      if (dist(u, a) > WEAPONS.heal.range) continue;
      const missing = 1 - b.hp(a) / b.maxHp(a);
      if (missing <= 0.01) continue;
      if (!b.unitCanSee(u, a.x, a.y)) continue;
      const s = missing + this.world!.dangerAt(a.x, a.y) / 100;
      if (s > bestS) {
        bestS = s;
        best = a.id;
      }
    }
    return best;
  }

  /** デバッグ表示用 */
  debugFor(unitId: string): UnitDebug | null {
    return this.memory.get(unitId)?.debug ?? null;
  }
}
