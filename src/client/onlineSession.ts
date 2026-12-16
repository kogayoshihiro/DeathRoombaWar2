import { DEFAULT_MATCH_CONFIG } from '../data/rules';
import { PROTOCOL_VERSION, type ClientMessage, type ServerMessage, type ServerView } from '../shared/protocol';
import type { MatchConfig, TeamId, UnitConfig } from '../shared/types';
import type { ValidationResult } from '../shared/validation';
import type { BattleSnapshot } from '../simulation/snapshot';
import { Emitter, type Session, type SessionEvent, type SessionView } from './session';

const RESUME_KEY = 'roomba-arena.resume';

interface ResumeInfo {
  server: string;
  code: string;
  token: string;
}

/**
 * オンライン対戦(サーバー権威)。受信したスナップショットの床差分を保持し、
 * 戦闘画面の初期化・再接続時には全量状態を使う。
 */
export class OnlineSession implements Session {
  readonly kind = 'online' as const;
  readonly view: SessionView;
  private readonly em = new Emitter();
  private ws: WebSocket | null = null;
  private readonly server: string;
  private hello: ClientMessage;
  private token: string | null = null;
  private code: string | null = null;
  private reqId = 0;
  private pending = new Map<number, (r: ValidationResult) => void>();
  private owners: number[] | null = null;
  private latest: BattleSnapshot | null = null;
  private disposed = false;
  private retries = 0;
  private retryTimer = 0;

  static create(server: string, name: string, config: MatchConfig): OnlineSession {
    return new OnlineSession(server, { t: 'create', v: PROTOCOL_VERSION, name, config });
  }
  static join(server: string, name: string, code: string): OnlineSession {
    return new OnlineSession(server, { t: 'join', v: PROTOCOL_VERSION, name, code });
  }
  static reconnect(server: string, code: string, token: string): OnlineSession {
    const s = new OnlineSession(server, { t: 'reconnect', v: PROTOCOL_VERSION, code, token });
    s.code = code;
    s.token = token;
    return s;
  }
  static resumeInfo(): ResumeInfo | null {
    try {
      return JSON.parse(sessionStorage.getItem(RESUME_KEY) ?? 'null') as ResumeInfo | null;
    } catch {
      return null;
    }
  }

  private constructor(server: string, hello: ClientMessage) {
    this.server = server;
    this.hello = hello;
    this.view = {
      config: hello.t === 'create' ? hello.config : { ...DEFAULT_MATCH_CONFIG },
      myTeam: null,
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
      teamLabels: { BLUE: 'BLUE', RED: 'RED' },
      status: 'サーバーに接続しています…',
    };
    this.connect();
  }

  private connect(): void {
    if (this.disposed) return;
    let ws: WebSocket;
    try {
      ws = new WebSocket(this.server);
    } catch {
      this.em.emit({ type: 'closed', reason: `サーバーURLが不正です: ${this.server}` });
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      this.retries = 0;
      // 2回目以降はトークンで再接続
      const msg: ClientMessage = this.token && this.code ? { t: 'reconnect', v: PROTOCOL_VERSION, code: this.code, token: this.token } : this.hello;
      ws.send(JSON.stringify(msg));
    };
    ws.onmessage = (e) => {
      let m: ServerMessage;
      try {
        m = JSON.parse(String(e.data)) as ServerMessage;
      } catch {
        return;
      }
      this.onMessage(m);
    };
    ws.onclose = () => {
      if (this.disposed || this.ws !== ws) return;
      if (!this.token) {
        this.em.emit({ type: 'closed', reason: 'サーバーに接続できませんでした' });
        return;
      }
      // 自動再接続(指数バックオフ)
      this.retries++;
      if (this.retries > 8) {
        this.em.emit({ type: 'closed', reason: '再接続に失敗しました' });
        return;
      }
      this.view.status = `切断されました。再接続中…(${this.retries})`;
      this.em.emit({ type: 'view' });
      this.retryTimer = window.setTimeout(() => this.connect(), Math.min(8000, 500 * 2 ** (this.retries - 1)));
    };
  }

  private onMessage(m: ServerMessage): void {
    switch (m.t) {
      case 'joined':
        this.token = m.token;
        this.code = m.code;
        this.view.myTeam = m.team;
        this.view.roomCode = m.code;
        sessionStorage.setItem(RESUME_KEY, JSON.stringify({ server: this.server, code: m.code, token: m.token }));
        const url = new URL(location.href);
        url.searchParams.set('room', m.code);
        history.replaceState(null, '', url);
        break;
      case 'view':
        this.applyView(m.view);
        break;
      case 'snapshot':
        this.applySnapshot(m.snap);
        this.em.emit({ type: 'snapshot', snap: m.snap });
        break;
      case 'formationResult': {
        const cb = this.pending.get(m.reqId);
        this.pending.delete(m.reqId);
        cb?.({ ok: m.ok, errors: m.errors });
        break;
      }
      case 'error':
        this.em.emit({ type: 'error', message: m.message });
        break;
      case 'closed':
        sessionStorage.removeItem(RESUME_KEY);
        this.disposed = true;
        this.em.emit({ type: 'closed', reason: m.reason });
        break;
      default:
        break;
    }
  }

  private applyView(sv: ServerView): void {
    const v = this.view;
    const roundChanged = sv.round !== v.round;
    v.config = sv.config;
    v.phase = sv.phase;
    v.round = sv.round;
    v.mapId = sv.mapId;
    v.wins = sv.wins;
    v.draws = sv.draws;
    v.ready = sv.ready;
    v.prepDeadline = sv.prepRemainingMs === null ? null : Date.now() + sv.prepRemainingMs;
    v.history = sv.history;
    v.matchWinner = sv.matchWinner;
    v.previousFormation = sv.previousFormation;
    v.formations = sv.formations;
    const me = v.myTeam;
    for (const t of ['BLUE', 'RED'] as TeamId[]) {
      const p = sv.players[t];
      v.teamLabels[t] = p ? `${p.name}${t === me ? '(あなた)' : ''}${p.connected ? '' : ' [切断中]'}` : '---';
    }
    v.status = sv.status || (sv.phase === 'ROUND_RESULT' ? `次へ: BLUE ${sv.nextPressed.BLUE ? '済' : '未'} / RED ${sv.nextPressed.RED ? '済' : '未'}` : '');
    if (roundChanged) {
      this.owners = null;
      this.latest = null;
    }
    if (sv.phase === 'MATCH_RESULT') sessionStorage.removeItem(RESUME_KEY);
    this.em.emit({ type: 'view' });
  }

  /** 床差分を適用し、全量状態を常に再構成できるようにする */
  private applySnapshot(s: BattleSnapshot): void {
    if (s.full) this.owners = [...s.cells];
    else if (this.owners) for (let k = 0; k < s.cells.length; k += 2) this.owners[s.cells[k]] = s.cells[k + 1];
    this.latest = s;
  }

  fullSnapshot(): BattleSnapshot | null {
    if (!this.latest || !this.owners) return null;
    return { ...this.latest, cells: [...this.owners], full: true, explosions: [], flashes: [] };
  }

  on(l: (ev: SessionEvent) => void): () => void {
    return this.em.on(l);
  }

  private send(m: ClientMessage): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m));
  }

  submitFormation(units: UnitConfig[]): Promise<ValidationResult> {
    const id = ++this.reqId;
    return new Promise((resolve) => {
      if (this.ws?.readyState !== WebSocket.OPEN) return resolve({ ok: false, errors: ['サーバーに接続していません'] });
      this.pending.set(id, resolve);
      this.send({ t: 'formation', reqId: id, units });
      window.setTimeout(() => {
        if (this.pending.delete(id)) resolve({ ok: false, errors: ['サーバーから応答がありません'] });
      }, 5000);
    });
  }

  setReady(ready: boolean): void {
    this.send({ t: 'ready', ready });
  }

  continueAfterResult(): void {
    this.send({ t: 'next' });
  }

  dispose(): void {
    if (!this.disposed) this.send({ t: 'leave' });
    this.disposed = true;
    clearTimeout(this.retryTimer);
    sessionStorage.removeItem(RESUME_KEY);
    this.ws?.close();
  }
}
