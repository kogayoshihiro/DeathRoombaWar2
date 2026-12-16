import type { MatchConfig, RoundPhase, RoundSummary, TeamConfig, TeamId, UnitConfig } from './types';
import type { BattleSnapshot } from '../simulation/snapshot';

/** プロトコル版(互換性確認用) */
export const PROTOCOL_VERSION = 1;
/** 受信メッセージの最大サイズ(バイト) */
export const MAX_MESSAGE_BYTES = 64 * 1024;

// ---------------------------------------------------------------- クライアント → サーバー
export type ClientMessage =
  | { t: 'create'; v: number; name: string; config: MatchConfig }
  | { t: 'join'; v: number; name: string; code: string }
  | { t: 'reconnect'; v: number; code: string; token: string }
  /** 編成の提出(準備完了とは別)。reqId で結果を対応付ける */
  | { t: 'formation'; reqId: number; units: UnitConfig[] }
  | { t: 'ready'; ready: boolean }
  /** ラウンド結果から次へ */
  | { t: 'next' }
  | { t: 'leave' }
  | { t: 'ping'; at: number };

/** サーバーが各クライアントへ送る試合状態(相手の編成は LOCKED 以降のみ含む) */
export interface ServerView {
  config: MatchConfig;
  phase: RoundPhase;
  round: number;
  mapId: string;
  wins: Record<TeamId, number>;
  draws: number;
  ready: Record<TeamId, boolean>;
  /** 準備時間の残り(ms)。準備中以外は null */
  prepRemainingMs: number | null;
  history: RoundSummary[];
  matchWinner: TeamId | 'DRAW' | null;
  previousFormation: UnitConfig[] | null;
  formations: Partial<Record<TeamId, TeamConfig>>;
  players: Record<TeamId, { name: string; connected: boolean } | null>;
  /** ラウンド結果画面で「次へ」を押した陣営 */
  nextPressed: Record<TeamId, boolean>;
  status: string;
}

// ---------------------------------------------------------------- サーバー → クライアント
export type ServerMessage =
  | { t: 'joined'; code: string; team: TeamId; token: string }
  | { t: 'view'; view: ServerView }
  | { t: 'snapshot'; snap: BattleSnapshot }
  | { t: 'formationResult'; reqId: number; ok: boolean; errors: string[] }
  | { t: 'error'; message: string }
  | { t: 'closed'; reason: string }
  | { t: 'pong'; at: number };

/** 受信データの最低限の形チェック(詳細な検証は各処理で行う) */
export function parseClientMessage(raw: string): ClientMessage | null {
  if (raw.length > MAX_MESSAGE_BYTES) return null;
  let m: unknown;
  try {
    m = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!m || typeof m !== 'object' || typeof (m as { t?: unknown }).t !== 'string') return null;
  const o = m as Record<string, unknown>;
  switch (o.t) {
    case 'create':
      return typeof o.name === 'string' && typeof o.config === 'object' ? (o as unknown as ClientMessage) : null;
    case 'join':
      return typeof o.name === 'string' && typeof o.code === 'string' ? (o as unknown as ClientMessage) : null;
    case 'reconnect':
      return typeof o.code === 'string' && typeof o.token === 'string' ? (o as unknown as ClientMessage) : null;
    case 'formation':
      return typeof o.reqId === 'number' && Array.isArray(o.units) ? (o as unknown as ClientMessage) : null;
    case 'ready':
      return typeof o.ready === 'boolean' ? (o as unknown as ClientMessage) : null;
    case 'next':
    case 'leave':
      return o as unknown as ClientMessage;
    case 'ping':
      return typeof o.at === 'number' ? (o as unknown as ClientMessage) : null;
    default:
      return null;
  }
}

export function sanitizeName(s: unknown): string {
  const n = typeof s === 'string' ? s.replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 16) : '';
  return n || 'Player';
}
