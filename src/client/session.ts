import type { UnitDebug } from '../ai';
import type { ValidationResult } from '../shared/validation';
import type { MatchConfig, RoundPhase, RoundSummary, TeamConfig, TeamId, UnitConfig } from '../shared/types';
import type { BattleSnapshot } from '../simulation/snapshot';

/**
 * 画面が参照する試合状態。ローカル(CPU戦・AI観戦)とオンラインで共通。
 * オンラインでは相手の編成は LOCKED 以降にのみ届く。
 */
export interface SessionView {
  config: MatchConfig;
  /** 操作する陣営。観戦は null */
  myTeam: TeamId | null;
  phase: RoundPhase;
  round: number;
  mapId: string;
  wins: Record<TeamId, number>;
  draws: number;
  ready: Record<TeamId, boolean>;
  /** 準備時間の締切(このクライアントの Date.now() 基準)。準備中以外は null */
  prepDeadline: number | null;
  history: RoundSummary[];
  matchWinner: TeamId | 'DRAW' | null;
  /** 自陣の前回編成(次ラウンドの初期値) */
  previousFormation: UnitConfig[] | null;
  /** 確定済み編成(LOCKED 以降) */
  formations: Partial<Record<TeamId, TeamConfig>>;
  teamLabels: Record<TeamId, string>;
  /** 接続状況などの補足 */
  status: string;
  roomCode?: string;
}

export type SessionEvent =
  | { type: 'view' }
  | { type: 'snapshot'; snap: BattleSnapshot }
  | { type: 'error'; message: string }
  | { type: 'closed'; reason: string };

/** ローカル再生のみの操作(オンラインでは提供しない) */
export interface PlaybackControl {
  paused: boolean;
  speed: number;
  setPaused(p: boolean): void;
  setSpeed(s: number): void;
  /** 残りを即時に計算して結果へ */
  skipToEnd(): void;
}

/** デバッグ表示用(ローカルのみ) */
export interface DebugProvider {
  unit(unitId: string): (UnitDebug & { role: string }) | null;
  danger(team: TeamId): Float32Array | null;
  aiMs(): number;
}

export interface Session {
  readonly kind: 'cpu' | 'watch' | 'online';
  readonly view: SessionView;
  on(listener: (ev: SessionEvent) => void): () => void;
  /** 編成の仮提出(準備完了ではない)。最後の有効編成として扱われる */
  submitFormation(units: UnitConfig[]): Promise<ValidationResult>;
  setReady(ready: boolean): void;
  /** ラウンド結果画面から次へ */
  continueAfterResult(): void;
  /** 最新のスナップショット(戦闘画面の初期化用、セルは全量) */
  fullSnapshot(): BattleSnapshot | null;
  readonly playback?: PlaybackControl;
  readonly debug?: DebugProvider;
  dispose(): void;
}

export class Emitter {
  private listeners = new Set<(ev: SessionEvent) => void>();
  on(l: (ev: SessionEvent) => void): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
  emit(ev: SessionEvent): void {
    for (const l of [...this.listeners]) l(ev);
  }
}
