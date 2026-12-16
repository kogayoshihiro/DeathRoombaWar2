import { AI_PROFILES, createController, type TacticalAI } from '../ai';
import { getMap } from '../data/maps';
import { validateTeam, type ValidationResult } from '../shared/validation';
import { TEAMS, type AiProfileId, type MatchConfig, type TeamId, type UnitConfig } from '../shared/types';
import type { Battle } from '../simulation/battle';
import { MatchController, cpuFormation } from '../simulation/match';
import { makeSnapshot, type BattleSnapshot } from '../simulation/snapshot';
import { Emitter, type DebugProvider, type PlaybackControl, type Session, type SessionEvent, type SessionView } from './session';

export interface LocalOptions {
  kind: 'cpu' | 'watch';
  config: MatchConfig;
  seed: number;
  /** CPU/観戦時の各陣営AI */
  ai: Record<TeamId, AiProfileId>;
  /** 観戦時に使う編成(未指定なら CPU 編成をマップごとに選ぶ) */
  fixedFormations?: Partial<Record<TeamId, UnitConfig[]>>;
}

/**
 * ローカル試合(CPU戦・AI vs AI 観戦)。シミュレーションはブラウザ内で実行。
 * 一時停止・速度変更・スキップはローカルのみ提供する。
 */
export class LocalSession implements Session {
  readonly kind: 'cpu' | 'watch';
  readonly view: SessionView;
  readonly match: MatchController;
  private readonly em = new Emitter();
  private readonly opts: LocalOptions;
  private controllers: Record<TeamId, TacticalAI> | null = null;
  private battle: Battle | null = null;
  private raf = 0;
  private prepTimer = 0;
  private lastFrame = 0;
  private acc = 0;
  private disposed = false;
  private pendingCells = new Set<number>();
  private pendingExplosions: { x: number; y: number; r: number }[] = [];
  private pendingFlashes: BattleSnapshot['flashes'] = [];
  readonly playback: PlaybackControl;
  readonly debug: DebugProvider;

  constructor(opts: LocalOptions) {
    this.opts = opts;
    this.kind = opts.kind;
    this.match = new MatchController(opts.config, opts.seed);
    const human: TeamId | null = opts.kind === 'cpu' ? 'BLUE' : null;
    this.view = {
      config: this.match.config,
      myTeam: human,
      phase: 'MAP_REVEAL',
      round: 0,
      mapId: '',
      wins: { BLUE: 0, RED: 0 },
      draws: 0,
      ready: { BLUE: false, RED: false },
      prepDeadline: null,
      history: [],
      matchWinner: null,
      previousFormation: null,
      formations: {},
      teamLabels: human ? { BLUE: 'あなた', RED: `CPU (${AI_PROFILES[opts.ai.RED].label})` } : { BLUE: AI_PROFILES[opts.ai.BLUE].label, RED: AI_PROFILES[opts.ai.RED].label },
      status: '',
    };
    const self = this;
    this.playback = {
      paused: false,
      speed: 1,
      setPaused(p: boolean) {
        this.paused = p;
        self.lastFrame = performance.now();
      },
      setSpeed(s: number) {
        this.speed = s;
      },
      skipToEnd() {
        self.skipToEnd();
      },
    };
    this.debug = {
      unit: (id) => {
        const b = this.battle;
        const u = b?.unitById.get(id);
        if (!u || !this.controllers) return null;
        const d = this.controllers[u.team].debugFor(id);
        return d ? { ...d, role: d.role } : null;
      },
      danger: (t) => this.controllers?.[t].world?.dangerNorm ?? null,
      aiMs: () => (this.controllers ? this.controllers.BLUE.cpuMs + this.controllers.RED.cpuMs : 0),
    };
    queueMicrotask(() => this.nextRound());
  }

  on(l: (ev: SessionEvent) => void): () => void {
    return this.em.on(l);
  }

  private sync(): void {
    const s = this.match.state;
    const v = this.view;
    v.phase = s.round.phase;
    v.round = s.round.round;
    v.mapId = s.round.mapId;
    v.wins = { ...s.wins };
    v.draws = s.draws;
    v.ready = { ...s.round.ready };
    v.history = s.history;
    v.matchWinner = s.finished ? s.winner : null;
    v.previousFormation = v.myTeam ? (this.match.previous[v.myTeam] ?? null) : null;
    v.formations = s.round.phase === 'PREPARATION' || s.round.phase === 'MAP_REVEAL' ? {} : { ...s.round.formations };
    this.em.emit({ type: 'view' });
  }

  private nextRound(): void {
    if (this.disposed) return;
    this.match.startRound();
    this.match.beginPreparation();
    const mapId = this.match.state.round.mapId;
    for (const t of TEAMS) {
      if (t === this.view.myTeam) continue;
      const fixed = this.opts.fixedFormations?.[t];
      const units = fixed && validateTeam(fixed, this.match.config, getMap(mapId), t).ok ? fixed : cpuFormation(this.match.config, mapId, this.match.state.round.seed, t);
      this.match.submitFormation(t, units);
      this.match.setReady(t, true);
    }
    if (this.kind === 'watch') {
      this.view.prepDeadline = null;
      this.sync();
      // 観戦はマップ公開を少し見せてから開始
      this.prepTimer = window.setTimeout(() => this.startBattle(), 1500);
      return;
    }
    this.view.prepDeadline = Date.now() + this.match.config.prepTimeSec * 1000;
    this.prepTimer = window.setTimeout(() => this.startBattle(), this.match.config.prepTimeSec * 1000);
    this.sync();
  }

  async submitFormation(units: UnitConfig[]): Promise<ValidationResult> {
    const t = this.view.myTeam;
    if (!t) return { ok: false, errors: ['観戦中です'] };
    const r = this.match.submitFormation(t, units);
    if (r.ok && this.match.state.round.ready[t]) this.match.setReady(t, false);
    this.sync();
    return r;
  }

  setReady(ready: boolean): void {
    const t = this.view.myTeam;
    if (!t) return;
    this.match.setReady(t, ready);
    this.sync();
    if (this.match.bothReady()) this.startBattle();
  }

  private startBattle(): void {
    if (this.disposed || this.match.phase !== 'PREPARATION') return;
    clearTimeout(this.prepTimer);
    this.view.prepDeadline = null;
    this.match.lock();
    this.battle = this.match.createBattle();
    this.controllers = { BLUE: createController(this.opts.ai.BLUE, { debug: true }), RED: createController(this.opts.ai.RED, { debug: true }) };
    this.pendingCells.clear();
    this.acc = 0;
    this.lastFrame = performance.now();
    this.sync();
    this.em.emit({ type: 'snapshot', snap: makeSnapshot(this.battle, { full: true }) });
    this.raf = requestAnimationFrame(this.frame);
  }

  private frame = (now: number): void => {
    if (this.disposed || !this.battle) return;
    const b = this.battle;
    const dtMs = Math.min(100, now - this.lastFrame);
    this.lastFrame = now;
    if (!this.playback.paused) this.acc += dtMs * this.playback.speed;
    const tickMs = 1000 / b.tickRate;
    let n = 0;
    const t0 = performance.now();
    while (this.acc >= tickMs && !b.result) {
      this.stepOnce();
      this.acc -= tickMs;
      n++;
      // 高速再生時もフレーム落ちしないよう上限を設ける
      if (performance.now() - t0 > 12) {
        this.acc = Math.min(this.acc, tickMs);
        break;
      }
    }
    if (n > 0) this.emitSnapshot();
    if (b.result) {
      this.endRound();
      return;
    }
    this.raf = requestAnimationFrame(this.frame);
  };

  private stepOnce(): void {
    const b = this.battle!;
    b.step(this.controllers!);
    for (const i of b.changedCells) this.pendingCells.add(i);
    for (const e of b.explosions) this.pendingExplosions.push(e);
    for (const f of b.flashes) this.pendingFlashes.push(f);
    const prev = this.match.phase;
    this.match.syncBattlePhase();
    if (prev !== this.match.phase) this.sync();
  }

  private emitSnapshot(): void {
    const b = this.battle!;
    const snap: BattleSnapshot = makeSnapshot(b, { changed: [...this.pendingCells], withProgress: true });
    snap.explosions = this.pendingExplosions;
    this.pendingExplosions = [];
    snap.flashes = this.pendingFlashes;
    this.pendingFlashes = [];
    this.pendingCells.clear();
    this.em.emit({ type: 'snapshot', snap });
  }

  private skipToEnd(): void {
    const b = this.battle;
    if (!b || b.result) return;
    while (!b.result) this.stepOnce();
    this.emitSnapshot();
  }

  private endRound(): void {
    cancelAnimationFrame(this.raf);
    this.match.finishRound();
    this.sync();
  }

  fullSnapshot(): BattleSnapshot | null {
    return this.battle ? makeSnapshot(this.battle, { full: true, withProgress: true }) : null;
  }

  continueAfterResult(): void {
    if (this.match.phase !== 'ROUND_RESULT') return;
    const next = this.match.advance();
    if (next === 'NEXT_ROUND') this.nextRound();
    else this.sync();
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    clearTimeout(this.prepTimer);
  }
}
