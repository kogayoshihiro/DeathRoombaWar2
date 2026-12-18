import { getMap, MAP_IDS } from '../data/maps';
import CPU_TABLE from '../data/cpu-presets.json';
import { PRESETS, type FormationPreset } from '../data/presets';
import type { BattleRules } from '../data/rules';
import { validateTeam } from '../shared/validation';
import {
  TEAMS,
  type MatchConfig,
  type MatchState,
  type RoundPhase,
  type RoundSummary,
  type TeamConfig,
  type TeamId,
  type UnitConfig,
} from '../shared/types';
import { Battle } from './battle';
import { Rng, ShuffleBag, deriveSeed } from './rng';
import { summarizeRound } from './snapshot';

/**
 * マッチ進行(描画・通信非依存の状態機械)
 *   MAP_REVEAL → PREPARATION → LOCKED → OPENING → AUTOBATTLE → ROUND_RESULT → NEXT_ROUND / MATCH_RESULT
 * 時間経過(準備時間)は呼び出し側(ローカル/サーバー)が管理し、lock() を呼ぶ。
 */
export class MatchController {
  readonly config: MatchConfig;
  readonly state: MatchState;
  readonly seed: number;
  private readonly mapBag: ShuffleBag<string> | null;
  private seqIndex = 0;
  /** 陣営ごとの最後の有効な編成(準備時間切れ時に使用) */
  private readonly lastValid: Partial<Record<TeamId, UnitConfig[]>> = {};
  /** 前ラウンドの編成(編集用に引き継ぐ) */
  readonly previous: Partial<Record<TeamId, UnitConfig[]>> = {};
  battle: Battle | null = null;
  rules: Partial<BattleRules> | undefined;

  constructor(config: MatchConfig, seed: number, rules?: Partial<BattleRules>) {
    this.config = { ...config, mapList: [...config.mapList] };
    this.seed = seed >>> 0;
    this.rules = rules;
    const rng = new Rng(deriveSeed(this.seed, 'maps'));
    const list = config.mapSelection === 'randomAll' ? MAP_IDS : config.mapList;
    this.mapBag = config.mapSelection === 'sequence' ? null : new ShuffleBag(list, rng);
    this.state = {
      config: this.config,
      round: { round: 0, phase: 'MAP_REVEAL', mapId: '', seed: 0, formations: {}, ready: { BLUE: false, RED: false }, result: null },
      wins: { BLUE: 0, RED: 0 },
      draws: 0,
      history: [],
      winner: null,
      finished: false,
    };
  }

  get phase(): RoundPhase {
    return this.state.round.phase;
  }

  private nextMapId(): string {
    if (this.mapBag) return this.mapBag.next();
    const id = this.config.mapList[this.seqIndex % this.config.mapList.length];
    this.seqIndex++;
    return id;
  }

  /** 新しいラウンドを開始しマップを公開する */
  startRound(): void {
    if (this.state.finished) throw new Error('match finished');
    const n = this.state.round.round + 1;
    this.state.round = {
      round: n,
      phase: 'MAP_REVEAL',
      mapId: this.nextMapId(),
      seed: deriveSeed(this.seed, 'round', n),
      formations: {},
      ready: { BLUE: false, RED: false },
      result: null,
    };
    this.battle = null;
  }

  beginPreparation(): void {
    this.expect('MAP_REVEAL');
    this.state.round.phase = 'PREPARATION';
  }

  /** 編成の提出(無効なら記録しない) */
  submitFormation(team: TeamId, units: UnitConfig[]): { ok: boolean; errors: string[] } {
    if (this.phase !== 'PREPARATION') return { ok: false, errors: ['準備時間ではありません'] };
    const v = validateTeam(units, this.config, getMap(this.state.round.mapId), team);
    if (!v.ok) return v;
    const copy = units.map((u) => ({ ...u, stats: { ...u.stats }, initialTarget: u.initialTarget ? { ...u.initialTarget } : null }));
    this.lastValid[team] = copy;
    this.state.round.formations[team] = { team, units: copy };
    return v;
  }

  /** 準備完了の設定。有効な編成がなければ準備完了にできない */
  setReady(team: TeamId, ready: boolean): boolean {
    if (this.phase !== 'PREPARATION') return false;
    if (ready && !this.state.round.formations[team]) return false;
    this.state.round.ready[team] = ready;
    return true;
  }

  bothReady(): boolean {
    return this.state.round.ready.BLUE && this.state.round.ready.RED;
  }

  /** 編成確定(両者準備完了、または準備時間終了時)。未提出の陣営は最後の有効編成 → 前回編成 → 既定編成 */
  lock(): Record<TeamId, TeamConfig> {
    this.expect('PREPARATION');
    const map = getMap(this.state.round.mapId);
    for (const t of TEAMS) {
      if (this.state.round.formations[t]) continue;
      const candidates = [this.lastValid[t], this.previous[t]].filter(Boolean) as UnitConfig[][];
      let chosen: UnitConfig[] | null = null;
      for (const c of candidates) {
        // マップが変わると初期移動先が無効になり得るので除去して再検証
        const stripped = c.map((u) => ({ ...u, initialTarget: u.initialTarget && validateTeam([u], { ...this.config, minUnits: 1 }, map, t).ok ? u.initialTarget : null }));
        if (validateTeam(stripped, this.config, map, t).ok) {
          chosen = stripped;
          break;
        }
      }
      this.state.round.formations[t] = { team: t, units: chosen ?? defaultFormation(this.config) };
    }
    this.state.round.phase = 'LOCKED';
    return this.state.round.formations as Record<TeamId, TeamConfig>;
  }

  /** 戦闘を生成(OPENING/AUTOBATTLE は戦闘内の段階) */
  createBattle(): Battle {
    this.expect('LOCKED');
    const f = this.state.round.formations as Record<TeamId, TeamConfig>;
    this.battle = new Battle({
      map: getMap(this.state.round.mapId),
      teams: f,
      seed: this.state.round.seed,
      battleTimeSec: this.config.battleTimeSec,
      openingTimeSec: this.config.openingTimeSec,
      annihilationWin: this.config.annihilationWin,
      cumulativeWeightPct: this.config.cumulativeWeightPct,
      rules: this.rules,
    });
    this.state.round.phase = 'OPENING';
    return this.battle;
  }

  /** 戦闘の段階を状態に反映 */
  syncBattlePhase(): void {
    if (!this.battle) return;
    if (this.battle.result) return;
    this.state.round.phase = this.battle.tick < this.battle.openingTicks ? 'OPENING' : 'AUTOBATTLE';
  }

  /** ラウンド終了処理 */
  finishRound(summary?: RoundSummary): RoundSummary {
    if (this.phase !== 'OPENING' && this.phase !== 'AUTOBATTLE') throw new Error(`invalid phase ${this.phase}`);
    const s = summary ?? summarizeRound(this.battle!, this.state.round.round);
    this.state.round.result = s;
    this.state.history.push(s);
    const w = s.result.winner;
    if (w) this.state.wins[w]++;
    else this.state.draws++;
    for (const t of TEAMS) this.previous[t] = this.state.round.formations[t]!.units.map((u) => ({ ...u, stats: { ...u.stats } }));
    this.state.round.phase = 'ROUND_RESULT';
    this.checkMatchEnd();
    return s;
  }

  private checkMatchEnd(): void {
    const { wins } = this.state;
    const cfg = this.config;
    if (wins.BLUE >= cfg.roundsToWin || wins.RED >= cfg.roundsToWin) {
      this.state.winner = wins.BLUE >= cfg.roundsToWin ? 'BLUE' : 'RED';
      this.state.finished = true;
    } else if (this.state.round.round >= cfg.maxRounds) {
      this.state.winner = wins.BLUE > wins.RED ? 'BLUE' : wins.RED > wins.BLUE ? 'RED' : 'DRAW';
      this.state.finished = true;
    }
  }

  /** 結果表示後の遷移 */
  advance(): 'NEXT_ROUND' | 'MATCH_RESULT' {
    this.expect('ROUND_RESULT');
    if (this.state.finished) {
      this.state.round.phase = 'MATCH_RESULT';
      return 'MATCH_RESULT';
    }
    this.state.round.phase = 'NEXT_ROUND';
    return 'NEXT_ROUND';
  }

  private expect(p: RoundPhase): void {
    if (this.phase !== p) throw new Error(`expected phase ${p}, got ${this.phase}`);
  }
}

/** 予算・機体数の制約を満たす既定編成 */
export function defaultFormation(cfg: MatchConfig): UnitConfig[] {
  for (const id of ['strike_team', 'balanced', 'phase1', 'all_cleaners']) {
    const p = PRESETS.find((x) => x.id === id)!;
    const units = p.units.map((u) => ({ ...u, stats: { ...u.stats }, initialTarget: null }));
    if (validateTeam(units, cfg, null, 'BLUE').ok) return units;
  }
  const n = Math.max(cfg.minUnits, Math.min(cfg.maxUnits, Math.floor(cfg.budget / 35)));
  return Array.from({ length: Math.max(1, Math.min(n, cfg.maxUnits)) }, (_, i) => ({
    id: `u${i}`,
    name: `Unit-${i + 1}`,
    weapon: 'none' as const,
    tactic: 'clean' as const,
    stats: { speed: 1, hp: 1, attack: 1, cleanRange: 1, cleanRate: 1 },
    initialTarget: null,
  }));
}

/** CPU用の編成選択(マップに応じて有効なプリセットから seed で選ぶ) */
/**
 * CPUの編成: マップごとの計測表(src/data/cpu-presets.json、scripts/cpu-table.ts で生成)の上位5つから、
 * 強いものほど選ばれやすく抽選する(毎回同じ編成にならないように)。表にない場合は推奨・支援装備の編成から等確率。
 * 比較・検証用のプリセット(弱いものを含む)は選ばない。
 */
export function cpuFormation(cfg: MatchConfig, mapId: string, seed: number, team: TeamId): UnitConfig[] {
  const map = getMap(mapId);
  const ok = (p: FormationPreset) => p.category !== 'test' && validateTeam(p.units, cfg, map, team).ok;
  const table = (CPU_TABLE as unknown as { maps: Record<string, [string, number][]> }).maps[mapId] ?? [];
  let pool = table
    .map(([id, w]) => ({ p: PRESETS.find((x) => x.id === id), w }))
    .filter((x): x is { p: FormationPreset; w: number } => !!x.p && ok(x.p))
    .slice(0, 5)
    .map((x) => ({ p: x.p, w: Math.max(0.02, x.w - 0.3) ** 2 }));
  if (pool.length === 0) pool = PRESETS.filter(ok).map((p) => ({ p, w: 1 }));
  if (pool.length === 0) return defaultFormation(cfg);
  const rng = new Rng(deriveSeed(seed, 'cpu', mapId, team));
  let r = rng.next() * pool.reduce((s, x) => s + x.w, 0);
  let pick = pool[pool.length - 1].p;
  for (const x of pool) {
    r -= x.w;
    if (r <= 0) {
      pick = x.p;
      break;
    }
  }
  return pick.units.map((u) => ({ ...u, stats: { ...u.stats }, initialTarget: null }));
}
