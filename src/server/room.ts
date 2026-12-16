import { randomBytes } from 'node:crypto';
import { createController, type TacticalAI } from '../ai';
import { type ClientMessage, type ServerMessage, type ServerView, PROTOCOL_VERSION, sanitizeName } from '../shared/protocol';
import { TEAMS, otherTeam, type MatchConfig, type TeamId, type UnitConfig } from '../shared/types';
import { validateMatchConfig } from '../shared/validation';
import type { Battle } from '../simulation/battle';
import { MatchController } from '../simulation/match';
import { makeSnapshot, type BattleSnapshot } from '../simulation/snapshot';

/** 送信先の抽象(ws 以外にテスト用の疑似接続も使える) */
export interface Conn {
  send(msg: ServerMessage): void;
  close(): void;
}

export interface RoomOptions {
  /** 1tick の実時間(ms)。既定 1000/30。テストでは 0 にすると同期的に最後まで進める */
  tickMs: number;
  /** スナップショット送信間隔(tick) */
  snapshotEvery: number;
  /** ラウンド結果画面の自動遷移(ms) */
  resultTimeoutMs: number;
  /** 両者切断後にルームを破棄するまで(ms) */
  abandonMs: number;
  /** 乱数シード(未指定は暗号乱数) */
  seed?: number;
}

export const DEFAULT_ROOM_OPTIONS: RoomOptions = {
  tickMs: 1000 / 30,
  snapshotEvery: 2,
  resultTimeoutMs: 20000,
  abandonMs: 120000,
};

interface Player {
  team: TeamId;
  name: string;
  token: string;
  conn: Conn | null;
  nextPressed: boolean;
}

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function newCode(rand: () => number = Math.random): string {
  let s = '';
  for (let i = 0; i < 5; i++) s += CODE_CHARS[Math.floor(rand() * CODE_CHARS.length)];
  return s;
}

/**
 * サーバー権威のルーム。編成は LOCKED まで相手に送らない。
 * 戦闘はサーバーで 30Hz 実行し、スナップショット(床は差分)を配信する。
 * 切断しても戦闘は継続し、トークンで再接続すると全量状態を再送する。
 */
export class Room {
  readonly code: string;
  readonly config: MatchConfig;
  readonly match: MatchController;
  readonly opts: RoomOptions;
  readonly players: Record<TeamId, Player | null> = { BLUE: null, RED: null };
  private battle: Battle | null = null;
  private controllers: Record<TeamId, TacticalAI> | null = null;
  private prepDeadline = 0;
  private prepTimer: ReturnType<typeof setTimeout> | null = null;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private resultTimer: ReturnType<typeof setTimeout> | null = null;
  private abandonTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingCells = new Set<number>();
  private pendingExplosions: { x: number; y: number; r: number }[] = [];
  private pendingFlashes: BattleSnapshot['flashes'] = [];
  private tickStart = 0;
  private ticksRun = 0;
  closed = false;
  onClose: (() => void) | null = null;

  constructor(code: string, config: MatchConfig, opts: Partial<RoomOptions> = {}) {
    this.code = code;
    this.config = config;
    this.opts = { ...DEFAULT_ROOM_OPTIONS, ...opts };
    const seed = this.opts.seed ?? randomBytes(4).readUInt32LE(0);
    this.match = new MatchController(config, seed);
  }

  get phase() {
    return this.match.phase;
  }

  /** 新規参加。空いている陣営に割り当てる(作成者が BLUE) */
  addPlayer(name: string, conn: Conn): Player | null {
    const team = !this.players.BLUE ? 'BLUE' : !this.players.RED ? 'RED' : null;
    if (!team) return null;
    const p: Player = { team, name: sanitizeName(name), token: randomBytes(16).toString('hex'), conn, nextPressed: false };
    this.players[team] = p;
    conn.send({ t: 'joined', code: this.code, team, token: p.token });
    this.clearAbandon();
    if (this.players.BLUE && this.players.RED && this.match.state.round.round === 0) this.startRound();
    else this.broadcastView();
    return p;
  }

  /** 再接続。現在の状態を全量で送る */
  reconnect(token: string, conn: Conn): Player | null {
    const p = TEAMS.map((t) => this.players[t]).find((x) => x && x.token === token) ?? null;
    if (!p) return null;
    p.conn?.close();
    p.conn = conn;
    conn.send({ t: 'joined', code: this.code, team: p.team, token: p.token });
    this.clearAbandon();
    this.broadcastView();
    if (this.battle) conn.send({ t: 'snapshot', snap: makeSnapshot(this.battle, { full: true, withProgress: true }) });
    return p;
  }

  disconnect(p: Player, conn: Conn): void {
    if (p.conn !== conn) return;
    p.conn = null;
    this.broadcastView();
    if (TEAMS.every((t) => !this.players[t]?.conn)) {
      this.abandonTimer = setTimeout(() => this.close('全員が切断したためルームを閉じました'), this.opts.abandonMs);
    }
  }

  private clearAbandon(): void {
    if (this.abandonTimer) clearTimeout(this.abandonTimer);
    this.abandonTimer = null;
  }

  handle(p: Player, msg: ClientMessage): void {
    switch (msg.t) {
      case 'formation': {
        const r = this.match.submitFormation(p.team, msg.units as UnitConfig[]);
        p.conn?.send({ t: 'formationResult', reqId: msg.reqId, ok: r.ok, errors: r.errors });
        // 編成を変えたら準備完了は解除
        if (r.ok && this.match.state.round.ready[p.team]) {
          this.match.setReady(p.team, false);
          this.broadcastView();
        }
        break;
      }
      case 'ready': {
        if (!this.match.setReady(p.team, msg.ready)) {
          p.conn?.send({ t: 'error', message: msg.ready ? '有効な編成を提出してから準備完了にしてください' : '準備時間ではありません' });
          return;
        }
        this.broadcastView();
        if (this.match.bothReady()) this.lockAndFight();
        break;
      }
      case 'next': {
        if (this.match.phase !== 'ROUND_RESULT') return;
        p.nextPressed = true;
        this.broadcastView();
        if (TEAMS.every((t) => this.players[t]?.nextPressed || !this.players[t]?.conn)) this.advance();
        break;
      }
      case 'leave':
        p.conn?.close();
        break;
      case 'ping':
        p.conn?.send({ t: 'pong', at: msg.at });
        break;
      default:
        break;
    }
  }

  // ---------------------------------------------------------------- 進行
  private startRound(): void {
    this.match.startRound();
    this.match.beginPreparation();
    for (const t of TEAMS) if (this.players[t]) this.players[t]!.nextPressed = false;
    this.prepDeadline = Date.now() + this.config.prepTimeSec * 1000;
    this.prepTimer = setTimeout(() => this.lockAndFight(), this.config.prepTimeSec * 1000);
    this.broadcastView();
  }

  private lockAndFight(): void {
    if (this.match.phase !== 'PREPARATION') return;
    if (this.prepTimer) clearTimeout(this.prepTimer);
    this.prepTimer = null;
    this.match.lock();
    this.battle = this.match.createBattle();
    this.controllers = { BLUE: createController('tactical', { debug: false }), RED: createController('tactical', { debug: false }) };
    this.pendingCells.clear();
    this.broadcastView();
    this.broadcast({ t: 'snapshot', snap: makeSnapshot(this.battle, { full: true, withProgress: true }) });
    if (this.opts.tickMs <= 0) {
      while (this.battle && !this.battle.result) this.tick();
      return;
    }
    this.tickStart = Date.now();
    this.ticksRun = 0;
    // 実時間に追従(タイマーの遅れは複数tick進めて補う)
    this.tickTimer = setInterval(() => {
      const due = Math.floor((Date.now() - this.tickStart) / this.opts.tickMs);
      let n = 0;
      while (this.ticksRun < due && this.battle && !this.battle.result && n < 10) {
        this.tick();
        this.ticksRun++;
        n++;
      }
    }, Math.max(1, Math.floor(this.opts.tickMs)));
  }

  private tick(): void {
    const b = this.battle!;
    b.step(this.controllers!);
    for (const i of b.changedCells) this.pendingCells.add(i);
    for (const e of b.explosions) this.pendingExplosions.push(e);
    for (const f of b.flashes) this.pendingFlashes.push(f);
    const prev = this.match.phase;
    this.match.syncBattlePhase();
    if (prev !== this.match.phase) this.broadcastView();
    if (b.result || b.tick % this.opts.snapshotEvery === 0) {
      const snap = makeSnapshot(b, { changed: [...this.pendingCells], withProgress: true });
      snap.explosions = this.pendingExplosions;
      this.pendingExplosions = [];
      snap.flashes = this.pendingFlashes;
      this.pendingFlashes = [];
      this.pendingCells.clear();
      this.broadcast({ t: 'snapshot', snap });
    }
    if (b.result) this.endRound();
  }

  private endRound(): void {
    if (this.tickTimer) clearInterval(this.tickTimer);
    this.tickTimer = null;
    this.match.finishRound();
    this.battle = null;
    for (const t of TEAMS) if (this.players[t]) this.players[t]!.nextPressed = false;
    this.broadcastView();
    this.resultTimer = setTimeout(() => this.advance(), this.opts.resultTimeoutMs);
  }

  private advance(): void {
    if (this.match.phase !== 'ROUND_RESULT') return;
    if (this.resultTimer) clearTimeout(this.resultTimer);
    this.resultTimer = null;
    const next = this.match.advance();
    if (next === 'NEXT_ROUND') this.startRound();
    else this.broadcastView();
  }

  // ---------------------------------------------------------------- 送信
  viewFor(team: TeamId): ServerView {
    const s = this.match.state;
    const phase = s.round.phase;
    const revealed = !(phase === 'MAP_REVEAL' || phase === 'PREPARATION');
    const both = this.players.BLUE && this.players.RED;
    let status = '';
    if (!both) status = `相手の参加を待っています(ルームコード ${this.code})`;
    else if (!this.players[otherTeam(team)]?.conn) status = '相手が切断中です(戦闘・準備時間は継続します)';
    return {
      config: this.config,
      phase,
      round: s.round.round,
      mapId: s.round.mapId,
      wins: { ...s.wins },
      draws: s.draws,
      ready: { ...s.round.ready },
      prepRemainingMs: phase === 'PREPARATION' ? Math.max(0, this.prepDeadline - Date.now()) : null,
      history: s.history,
      matchWinner: s.finished ? s.winner : null,
      previousFormation: this.match.previous[team] ?? null,
      // 秘匿: 準備中は相手の編成を含めない(自分の分も送らない)
      formations: revealed ? { ...s.round.formations } : {},
      players: {
        BLUE: this.players.BLUE ? { name: this.players.BLUE.name, connected: !!this.players.BLUE.conn } : null,
        RED: this.players.RED ? { name: this.players.RED.name, connected: !!this.players.RED.conn } : null,
      },
      nextPressed: { BLUE: !!this.players.BLUE?.nextPressed, RED: !!this.players.RED?.nextPressed },
      status,
    };
  }

  private broadcastView(): void {
    for (const t of TEAMS) this.players[t]?.conn?.send({ t: 'view', view: this.viewFor(t) });
  }

  private broadcast(msg: ServerMessage): void {
    for (const t of TEAMS) this.players[t]?.conn?.send(msg);
  }

  close(reason: string): void {
    if (this.closed) return;
    this.closed = true;
    for (const t of [this.prepTimer, this.resultTimer, this.abandonTimer]) if (t) clearTimeout(t);
    if (this.tickTimer) clearInterval(this.tickTimer);
    for (const t of TEAMS) {
      const c = this.players[t]?.conn;
      if (c) {
        c.send({ t: 'closed', reason });
        c.close();
      }
    }
    this.onClose?.();
  }
}

/** ルーム管理と接続ごとのメッセージ振り分け */
export class RoomManager {
  readonly rooms = new Map<string, Room>();
  readonly opts: Partial<RoomOptions>;
  constructor(opts: Partial<RoomOptions> = {}) {
    this.opts = opts;
  }

  /** 接続ごとのハンドラを作る */
  connection(conn: Conn): { message(msg: ClientMessage): void; close(): void } {
    let room: Room | null = null;
    let player: Player | null = null;
    const fail = (message: string) => conn.send({ t: 'error', message });
    return {
      message: (msg) => {
        if (!room || !player) {
          if ((msg.t === 'create' || msg.t === 'join' || msg.t === 'reconnect') && msg.v !== PROTOCOL_VERSION) return fail('クライアントのバージョンが異なります。再読み込みしてください');
          if (msg.t === 'create') {
            const v = validateMatchConfig(msg.config);
            if (!v.config) return fail(`ルーム設定が不正です: ${v.errors.join(' / ')}`);
            let code = newCode();
            while (this.rooms.has(code)) code = newCode();
            room = new Room(code, v.config, this.opts);
            const r = room;
            r.onClose = () => this.rooms.delete(r.code);
            this.rooms.set(code, room);
            player = room.addPlayer(msg.name, conn);
          } else if (msg.t === 'join') {
            const r = this.rooms.get(msg.code.toUpperCase());
            if (!r) return fail('ルームが見つかりません');
            const p = r.addPlayer(msg.name, conn);
            if (!p) return fail('ルームが満員です');
            room = r;
            player = p;
          } else if (msg.t === 'reconnect') {
            const r = this.rooms.get(msg.code.toUpperCase());
            const p = r?.reconnect(msg.token, conn) ?? null;
            if (!r || !p) {
              conn.send({ t: 'closed', reason: '再接続できませんでした(ルームが終了した可能性があります)' });
              return;
            }
            room = r;
            player = p;
          } else if (msg.t === 'ping') conn.send({ t: 'pong', at: msg.at });
          else fail('ルームに参加していません');
          return;
        }
        room.handle(player, msg);
      },
      close: () => {
        if (room && player) room.disconnect(player, conn);
      },
    };
  }

  closeAll(): void {
    for (const r of [...this.rooms.values()]) r.close('サーバーを停止しました');
  }
}
