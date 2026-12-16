import { getMap } from '../data/maps';
import { DEFAULT_MATCH_CONFIG } from '../data/rules';
import type { AiProfileId, MatchConfig, UnitConfig } from '../shared/types';
import { renderBattle } from './battleView';
import { configSummary, h, toast } from './draw';
import { renderFormation } from './formation';
import { LocalSession } from './localSession';
import { renderLobby } from './lobby';
import { OnlineSession } from './onlineSession';
import { renderMatchResult, renderRoundResult } from './resultView';
import type { Session } from './session';
import './styles.css';

type Screen = 'lobby' | 'wait' | 'prep' | 'battle' | 'result' | 'match';

const app = document.getElementById('app')!;
let cleanup: () => void = () => {};
let session: Session | null = null;
let offSession: (() => void) | null = null;
let screen: Screen = 'lobby';
let screenRound = -1;
/** 戦闘画面の終了演出が終わったか */
let battleDone = false;
let lastStart: (() => void) | null = null;

function show(s: Screen, render: () => () => void): void {
  cleanup();
  screen = s;
  screenRound = session?.view.round ?? -1;
  cleanup = render();
}

function leave(): void {
  offSession?.();
  offSession = null;
  session?.dispose();
  session = null;
  history.replaceState(null, '', location.pathname + location.search.replace(/([?&])room=[^&]*/, '$1').replace(/[?&]$/, ''));
  show('lobby', () => renderLobby(app, lobbyActions));
}

function waitScreen(): () => void {
  const draw = () => {
    const v = session!.view;
    const title = v.round === 0 ? '待機中' : `ラウンド ${v.round}: ${getMap(v.mapId).name}`;
    app.replaceChildren(
      h('div', { class: 'result' },
        h('div', { class: 'banner' }, title),
        v.roomCode ? h('div', {}, 'ルームコード: ', h('b', { class: 'room-code', style: { fontSize: '24px', letterSpacing: '3px' } }, v.roomCode), h('span', { class: 'muted' }, '  (相手に伝えてください)')) : null,
        v.mapId ? h('div', { class: 'muted' }, getMap(v.mapId).description) : null,
        h('div', { class: 'muted' }, v.status),
        v.round === 0 || v.roomCode ? h('div', { class: 'panel' }, h('b', {}, 'ルーム設定(開始後は固定)'), h('div', { class: 'muted' }, configSummary(v.config))) : null,
        h('div', {}, h('button', { onclick: leave }, 'ロビーへ戻る')),
      ),
    );
  };
  draw();
  return session!.on((ev) => {
    if (ev.type === 'view' && screen === 'wait') draw();
  });
}

function onView(): void {
  const s = session;
  if (!s) return;
  const v = s.view;
  switch (v.phase) {
    case 'MAP_REVEAL':
    case 'PREPARATION':
    case 'NEXT_ROUND':
      battleDone = false;
      if (v.round > 0 && v.myTeam && v.phase === 'PREPARATION') {
        if (screen !== 'prep' || screenRound !== v.round) show('prep', () => renderFormation(app, s));
      } else if (screen !== 'wait' || screenRound !== v.round) show('wait', waitScreen);
      break;
    case 'LOCKED':
    case 'OPENING':
    case 'AUTOBATTLE':
      if (screen !== 'battle' || screenRound !== v.round) {
        battleDone = false;
        show('battle', () => renderBattle(app, s, onBattleFinished));
      }
      break;
    case 'ROUND_RESULT':
      if (screen === 'battle' && screenRound === v.round && !battleDone) return; // 終了演出の後に表示
      if (screen !== 'result' || screenRound !== v.round) showRoundResult();
      break;
    case 'MATCH_RESULT':
      if (screen !== 'match') show('match', () => renderMatchResult(app, s, leave, lastStart));
      break;
  }
}

function onBattleFinished(): void {
  battleDone = true;
  if (session?.view.phase === 'ROUND_RESULT') showRoundResult();
}

function showRoundResult(): void {
  const s = session!;
  const summary = s.view.history[s.view.history.length - 1];
  if (!summary) return;
  show('result', () => renderRoundResult(app, s, summary, () => s.continueAfterResult()));
}

function start(s: Session): void {
  offSession?.();
  session?.dispose();
  session = s;
  screen = 'lobby';
  offSession = s.on((ev) => {
    if (ev.type === 'view') onView();
    else if (ev.type === 'error') toast(ev.message, 3500);
    else if (ev.type === 'closed') {
      toast(ev.reason, 4000);
      leave();
    }
  });
  show('wait', waitScreen);
}

const lobbyActions = {
  cpu(cfg: MatchConfig, ai: AiProfileId, seed: number) {
    lastStart = () => lobbyActions.cpu(cfg, ai, (Math.random() * 2 ** 32) >>> 0);
    start(new LocalSession({ kind: 'cpu', config: cfg, seed, ai: { BLUE: 'tactical', RED: ai } }));
  },
  watch(cfg: MatchConfig, ai: { BLUE: AiProfileId; RED: AiProfileId }, fixed: { BLUE?: UnitConfig[]; RED?: UnitConfig[] }, seed: number) {
    lastStart = () => lobbyActions.watch(cfg, ai, fixed, (Math.random() * 2 ** 32) >>> 0);
    start(new LocalSession({ kind: 'watch', config: cfg, seed, ai, fixedFormations: fixed }));
  },
  createRoom(cfg: MatchConfig, server: string, name: string) {
    lastStart = null;
    start(OnlineSession.create(server, name, cfg));
  },
  joinRoom(code: string, server: string, name: string) {
    lastStart = null;
    start(OnlineSession.join(server, name, code));
  },
};

// URL に ?room=CODE があれば参加(再接続は sessionStorage のトークンで行う)
const params = new URLSearchParams(location.search);
const roomParam = params.get('room');
const resume = OnlineSession.resumeInfo();
if (resume && (!roomParam || roomParam === resume.code)) {
  start(OnlineSession.reconnect(resume.server, resume.code, resume.token));
} else if (roomParam) {
  start(OnlineSession.join(params.get('server') ?? `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.hostname}:8787`, localStorage.getItem('roomba-arena.name') ?? 'Player', roomParam.toUpperCase()));
} else {
  show('lobby', () => renderLobby(app, lobbyActions));
}
// AI vs AI の自動観戦(デモ・動作確認用): ?demo=1
if (params.get('demo') === '1' && !roomParam) {
  lobbyActions.watch({ ...DEFAULT_MATCH_CONFIG, mapList: [], mapSelection: 'randomAll', prepTimeSec: 5 }, { BLUE: 'tactical', RED: 'tactical' }, {}, Number(params.get('seed') ?? 1));
}
