import { PERCEPTION } from '../data/equipment';
import type { DeployableKind, DeployableState, TeamId, UnitState } from '../shared/types';
import type { Battle } from '../simulation/battle';

// =====================================================================================
// 陣営の知覚(AIが認識できる情報)。シミュレーションの真の状態とは分けて持つ。
//  - 視界: 視界距離・壁・煙幕・光学センサー妨害で決まる(Battle.unitCanSee)
//  - 最終確認位置: 見えなくなった敵は最後に見た位置・HPを保持し、一定時間で忘れる
//  - 情報共有: 既定では味方の誰かが見た敵は陣営全体が知る。shareInfo=false なら各機体は自分で見た敵だけを知る
//  - 確認済みの空振り: 最終確認位置が見える場所にいるのに敵がいなければ、その情報を捨てる
// 公開情報として扱うもの: 敵の装備(編成は戦闘開始時に公開される)、撃破の発生(HUDに表示)、煙幕・炎の位置。
// =====================================================================================

export interface Contact {
  /** 認識上の機体ID(デコイ導入時は本物と異なる場合がある) */
  id: string;
  /** 見え方の元になった機体 */
  unitId: string;
  /** AIの計算に使う写し(位置・速度・HPは最終確認時点) */
  ghost: UnitState;
  lastSeenTick: number;
  /** 今tick、味方の誰かに見えているか */
  visible: boolean;
  /** 今tick、この敵が見えている味方 */
  seenBy: Set<string>;
  /** 各味方が最後に見たtick(共有なしの比較用) */
  seenByTick: Map<string, number>;
  /** 実はデコイ(AIはこの値を参照しない。分析・テスト用) */
  decoy?: boolean;
}

export interface KnownDeployable {
  id: string;
  kind: DeployableKind;
  team: TeamId;
  ownerId: string;
  x: number;
  y: number;
  attackMul: number;
  hpMilli: number;
  lastSeenTick: number;
  visible: boolean;
}

export class TeamPerception {
  readonly team: TeamId;
  readonly shareInfo: boolean;
  readonly contacts = new Map<string, Contact>();
  readonly deployables = new Map<string, KnownDeployable>();
  /** 味方機体ごとに、今tick見えている敵 */
  readonly visibleTo = new Map<string, Set<string>>();
  tick = -1;

  /** 比較用: 全ての敵の位置を常に知る */
  readonly omniscient: boolean;

  constructor(team: TeamId, shareInfo = PERCEPTION.shareInfo, omniscient = false) {
    this.team = team;
    this.shareInfo = shareInfo;
    this.omniscient = omniscient;
  }

  update(b: Battle): void {
    if (this.tick === b.tick) return;
    this.tick = b.tick;
    const forget = Math.round(PERCEPTION.forgetSec * b.tickRate);
    const allies = b.units.filter((u) => u.alive && u.team === this.team);
    for (const c of this.contacts.values()) {
      c.visible = false;
      c.seenBy.clear();
    }
    this.visibleTo.clear();
    for (const a of allies) this.visibleTo.set(a.id, new Set());

    for (const e of b.units) {
      if (e.team === this.team) continue;
      if (!e.alive) {
        // 撃破は公開情報
        this.contacts.delete(e.id);
        continue;
      }
      for (const a of allies) {
        if (!b.unitCanSee(a, e.x, e.y)) continue;
        this.visibleTo.get(a.id)!.add(e.id);
        let c = this.contacts.get(e.id);
        if (!c) {
          c = { id: e.id, unitId: e.id, ghost: { ...e }, lastSeenTick: b.tick, visible: true, seenBy: new Set(), seenByTick: new Map() };
          this.contacts.set(e.id, c);
        }
        c.visible = true;
        c.seenBy.add(a.id);
        c.seenByTick.set(a.id, b.tick);
      }
      if (this.omniscient && !this.contacts.has(e.id))
        this.contacts.set(e.id, { id: e.id, unitId: e.id, ghost: { ...e }, lastSeenTick: b.tick, visible: true, seenBy: new Set(), seenByTick: new Map() });
      const c = this.contacts.get(e.id);
      if (c && this.omniscient) c.visible = true;
      if (c?.visible) {
        Object.assign(c.ghost, e);
        c.lastSeenTick = b.tick;
      }
    }

    // デコイ: 正体が分かるまで、投擲者と同じ外見の機体として認識される(全知の比較AIは騙されない)
    const decoyAlive = new Set<string>();
    if (!this.omniscient) {
      for (const d of b.decoys) {
        if (d.team === this.team || !d.alive || d.revealed) continue;
        decoyAlive.add(d.id);
        const owner = b.unitById.get(d.ownerId)!;
        for (const a of allies) {
          if (!b.unitCanSee(a, d.x, d.y)) continue;
          this.visibleTo.get(a.id)!.add(d.id);
          let c = this.contacts.get(d.id);
          if (!c) {
            c = { id: d.id, unitId: d.ownerId, ghost: { ...owner }, lastSeenTick: b.tick, visible: true, seenBy: new Set(), seenByTick: new Map(), decoy: true };
            this.contacts.set(d.id, c);
          }
          c.visible = true;
          c.seenBy.add(a.id);
          c.seenByTick.set(a.id, b.tick);
        }
        const c = this.contacts.get(d.id);
        if (c?.visible) {
          // 見た目は投擲者そのもの(HP・装備・武器の状態)。位置と動きだけデコイ
          Object.assign(c.ghost, owner, { id: d.id, x: d.x, y: d.y, vx: d.vx, vy: d.vy, facing: d.facing, alive: true, hpMilli: Math.max(owner.hpMilli, 1) });
          c.lastSeenTick = b.tick;
        }
      }
    }
    for (const [id, c] of this.contacts) if (c.decoy && !decoyAlive.has(id)) this.contacts.delete(id);

    for (const [id, c] of this.contacts) {
      if (c.visible) continue;
      c.ghost.vx = 0;
      c.ghost.vy = 0;
      if (b.tick - c.lastSeenTick > forget) {
        this.contacts.delete(id);
        continue;
      }
      // 最終確認位置を味方が近くで見通せているのに敵がいない → 情報を捨てる
      for (const a of allies) {
        const d = Math.hypot(a.x - c.ghost.x, a.y - c.ghost.y);
        if (d < 200 && b.tick - c.lastSeenTick > 15 && b.unitCanSee(a, c.ghost.x, c.ghost.y)) {
          this.contacts.delete(id);
          break;
        }
      }
    }

    // 敵の設置物(地雷は近距離でしか見つからない)
    for (const k of this.deployables.values()) k.visible = false;
    const alive = new Set<string>();
    for (const d of b.deployables) {
      if (d.team === this.team || !d.alive) continue;
      alive.add(d.id);
      if (!this.canSpot(b, allies, d)) continue;
      const k = this.deployables.get(d.id);
      const rec: KnownDeployable = { id: d.id, kind: d.kind, team: d.team, ownerId: d.ownerId, x: d.x, y: d.y, attackMul: d.attackMul, hpMilli: d.hpMilli, lastSeenTick: b.tick, visible: true };
      if (k) Object.assign(k, rec);
      else this.deployables.set(d.id, rec);
    }
    for (const [id, k] of this.deployables) {
      if (k.visible) continue;
      // 見えるはずの場所にない(破壊・寿命切れ)なら忘れる。子機は動くので見失ったら忘れる
      const gone = !alive.has(id) && allies.some((a) => Math.hypot(a.x - k.x, a.y - k.y) < 220 && b.unitCanSee(a, k.x, k.y));
      if (gone || k.kind === 'drone' || b.tick - k.lastSeenTick > forget * 4) this.deployables.delete(id);
    }
  }

  private canSpot(b: Battle, allies: UnitState[], d: DeployableState): boolean {
    for (const a of allies) {
      if (d.kind === 'mine' && Math.hypot(a.x - d.x, a.y - d.y) > PERCEPTION.mineSpotRange) continue;
      if (b.unitCanSee(a, d.x, d.y)) return true;
    }
    return false;
  }

  /** 陣営(または機体)が知っている敵 */
  enemies(forUnit?: string): UnitState[] {
    const out: UnitState[] = [];
    for (const c of this.contacts.values()) {
      if (!this.shareInfo && forUnit && !c.seenByTick.has(forUnit)) continue;
      out.push(c.ghost);
    }
    return out;
  }

  contact(id: string): Contact | undefined {
    return this.contacts.get(id);
  }

  ghost(id: string): UnitState | null {
    return this.contacts.get(id)?.ghost ?? null;
  }

  /** 機体 u が今見えている敵か */
  sees(unitId: string, enemyId: string): boolean {
    return this.visibleTo.get(unitId)?.has(enemyId) ?? false;
  }

  /** 最終確認からの経過秒 */
  ageSec(id: string, b: Battle): number {
    const c = this.contacts.get(id);
    return c ? (b.tick - c.lastSeenTick) / b.tickRate : Infinity;
  }
}
