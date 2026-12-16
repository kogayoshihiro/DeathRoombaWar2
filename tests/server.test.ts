import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { createControllers } from '../src/ai';
import { getMap } from '../src/data/maps';
import { clonePresetUnits } from '../src/data/presets';
import { DEFAULT_MATCH_CONFIG } from '../src/data/rules';
import { PROTOCOL_VERSION, parseClientMessage, type ClientMessage, type ServerMessage } from '../src/shared/protocol';
import type { MatchConfig, TeamConfig, TeamId } from '../src/shared/types';
import { startServer } from '../src/server/main';
import { RoomManager, type Conn } from '../src/server/room';
import { Battle } from '../src/simulation/battle';

const CFG: MatchConfig = { ...DEFAULT_MATCH_CONFIG, mapSelection: 'sequence', mapList: ['open_arena'], prepTimeSec: 30, roundsToWin: 1, maxRounds: 3 };

class FakeConn implements Conn {
  msgs: ServerMessage[] = [];
  closed = false;
  send(m: ServerMessage) {
    // 実通信と同じく JSON を経由させる
    this.msgs.push(JSON.parse(JSON.stringify(m)) as ServerMessage);
  }
  close() {
    this.closed = true;
  }
  of<T extends ServerMessage['t']>(t: T): Extract<ServerMessage, { t: T }>[] {
    return this.msgs.filter((m) => m.t === t) as Extract<ServerMessage, { t: T }>[];
  }
  lastView() {
    const v = this.of('view');
    return v[v.length - 1].view;
  }
  /** 受信スナップショットから床の所有者を再構成 */
  owners(): number[] {
    let o: number[] = [];
    for (const m of this.of('snapshot')) {
      if (m.snap.full) o = [...m.snap.cells];
      else for (let k = 0; k < m.snap.cells.length; k += 2) o[m.snap.cells[k]] = m.snap.cells[k + 1];
    }
    return o;
  }
}

function setup(opts: ConstructorParameters<typeof RoomManager>[0] = { tickMs: 0, seed: 1234 }, cfg = CFG) {
  const mgr = new RoomManager(opts);
  const blue = new FakeConn();
  const red = new FakeConn();
  const hb = mgr.connection(blue);
  const hr = mgr.connection(red);
  hb.message({ t: 'create', v: PROTOCOL_VERSION, name: 'Alice', config: cfg });
  const code = blue.of('joined')[0].code;
  hr.message({ t: 'join', v: PROTOCOL_VERSION, name: 'Bob', code });
  const room = mgr.rooms.get(code)!;
  return { mgr, blue, red, hb, hr, code, room };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('オンライン: ルームと秘匿', () => {
  it('作成者が BLUE、参加者が RED になり準備時間が始まる', () => {
    const { blue, red, room } = setup();
    expect(blue.of('joined')[0].team).toBe('BLUE');
    expect(red.of('joined')[0].team).toBe('RED');
    expect(room.phase).toBe('PREPARATION');
    expect(red.lastView().mapId).toBe('open_arena');
    room.close('test');
  });

  it('準備中は相手の編成が一切送られない(LOCKED 後に公開)', () => {
    const { blue, red, hb, hr, room } = setup();
    const units = clonePresetUnits('sr_camp').map((u, i) => ({ ...u, name: `SECRET-${i}` }));
    hb.message({ t: 'formation', reqId: 1, units });
    expect(blue.of('formationResult')[0].ok).toBe(true);
    hb.message({ t: 'ready', ready: true });
    // RED が受け取った全メッセージに BLUE の編成情報が含まれない
    const redText = JSON.stringify(red.msgs);
    expect(redText).not.toContain('SECRET-');
    expect(red.lastView().formations).toEqual({});
    expect(red.lastView().ready.BLUE).toBe(true);
    // RED が準備完了 → LOCKED → 戦闘(同期実行)
    hr.message({ t: 'formation', reqId: 1, units: clonePresetUnits('balanced') });
    hr.message({ t: 'ready', ready: true });
    expect(JSON.stringify(red.msgs)).toContain('SECRET-');
    room.close('test');
  });

  it('不正な編成・設定・メッセージを拒否する', () => {
    const { blue, hb, room } = setup();
    const over = clonePresetUnits('balanced').map((u) => ({ ...u, stats: { speed: 5, hp: 5, attack: 5, cleanRange: 5, cleanRate: 5 } }));
    hb.message({ t: 'formation', reqId: 7, units: over });
    const r = blue.of('formationResult')[0];
    expect(r.reqId).toBe(7);
    expect(r.ok).toBe(false);
    hb.message({ t: 'ready', ready: true });
    expect(blue.of('error').length).toBe(1);
    expect(room.match.state.round.ready.BLUE).toBe(false);
    // 敵スポーンへの初期移動先
    const map = getMap('open_arena');
    const bad = clonePresetUnits('balanced');
    bad[0].initialTarget = { x: map.spawns.RED.x + 10, y: map.spawns.RED.y + 10 };
    hb.message({ t: 'formation', reqId: 8, units: bad });
    expect(blue.of('formationResult')[1].ok).toBe(false);
    room.close('test');

    const mgr = new RoomManager({ tickMs: 0 });
    const c = new FakeConn();
    mgr.connection(c).message({ t: 'create', v: PROTOCOL_VERSION, name: 'x', config: { ...CFG, budget: 5, minUnits: 9 } });
    expect(c.of('error').length).toBe(1);
    expect(mgr.rooms.size).toBe(0);
    expect(parseClientMessage('{"t":"ready","ready":"yes"}')).toBeNull();
    expect(parseClientMessage('not json')).toBeNull();
    expect(parseClientMessage('x'.repeat(70000))).toBeNull();
  });
});

describe('オンライン: 同期と決定性', () => {
  it('両クライアントが同じ結果・同じ床状態を受け取り、オフライン再計算と一致する', () => {
    const { blue, red, hb, hr, room } = setup({ tickMs: 0, seed: 99 });
    const bu = clonePresetUnits('balanced');
    const ru = clonePresetUnits('heavy_few');
    hb.message({ t: 'formation', reqId: 1, units: bu });
    hr.message({ t: 'formation', reqId: 1, units: ru });
    const roundSeed = room.match.state.round.seed;
    hb.message({ t: 'ready', ready: true });
    hr.message({ t: 'ready', ready: true });
    expect(room.phase).toBe('ROUND_RESULT');
    const rb = blue.lastView().history[0];
    const rr = red.lastView().history[0];
    expect(rb).toEqual(rr);
    expect(blue.owners()).toEqual(red.owners());
    expect(blue.of('snapshot').length).toBe(red.of('snapshot').length);

    // オフラインで同じ seed・編成を再計算
    const teams: Record<TeamId, TeamConfig> = { BLUE: { team: 'BLUE', units: bu }, RED: { team: 'RED', units: ru } };
    const b = new Battle({ map: getMap('open_arena'), teams, seed: roundSeed, battleTimeSec: CFG.battleTimeSec, openingTimeSec: CFG.openingTimeSec, annihilationWin: CFG.annihilationWin, cumulativeWeightPct: CFG.cumulativeWeightPct });
    const res = b.runToEnd(createControllers());
    expect(res.endTick).toBe(rb.result.endTick);
    expect(res.winner).toBe(rb.result.winner);
    expect(res.scores.BLUE.exactKey).toBe(rb.result.scores.BLUE.exactKey);
    expect(res.scores.RED.exactKey).toBe(rb.result.scores.RED.exactKey);
    expect(blue.owners()).toEqual([...b.territory.owner]);
    room.close('test');
  });

  it('準備時間切れで未提出の陣営は既定編成、提出済みは最後の有効編成で開始する', () => {
    vi.useFakeTimers();
    const { blue, hb, room } = setup({ tickMs: 0, seed: 5 }, { ...CFG, prepTimeSec: 10 });
    const units = clonePresetUnits('swarm');
    hb.message({ t: 'formation', reqId: 1, units });
    // 後から不正な編成を送っても最後の有効編成が使われる
    hb.message({ t: 'formation', reqId: 2, units: [] });
    expect(blue.of('formationResult')[1].ok).toBe(false);
    vi.advanceTimersByTime(10_001);
    expect(room.phase).toBe('ROUND_RESULT');
    const f = room.match.state.round.formations;
    expect(f.BLUE!.units.map((u) => u.name)).toEqual(units.map((u) => u.name));
    expect(f.RED!.units.length).toBeGreaterThan(0);
    room.close('test');
  });

  it('ラウンド結果は両者の「次へ」または時間経過で次ラウンドへ、先取で試合終了', () => {
    vi.useFakeTimers();
    const { blue, hb, hr, room } = setup({ tickMs: 0, seed: 3, resultTimeoutMs: 5000 }, { ...CFG, roundsToWin: 2, maxRounds: 2 });
    hb.message({ t: 'ready', ready: true }); // 未提出では準備完了不可
    expect(room.match.state.round.ready.BLUE).toBe(false);
    hb.message({ t: 'formation', reqId: 1, units: clonePresetUnits('balanced') });
    hr.message({ t: 'formation', reqId: 1, units: clonePresetUnits('balanced') });
    hb.message({ t: 'ready', ready: true });
    hr.message({ t: 'ready', ready: true });
    expect(room.phase).toBe('ROUND_RESULT');
    hb.message({ t: 'next' });
    expect(room.phase).toBe('ROUND_RESULT');
    expect(blue.lastView().nextPressed.BLUE).toBe(true);
    hr.message({ t: 'next' });
    expect(room.phase).toBe('PREPARATION');
    expect(room.match.state.round.round).toBe(2);
    // 前回編成が引き継ぎ用に送られる
    expect(blue.lastView().previousFormation?.length).toBe(clonePresetUnits('balanced').length);
    vi.advanceTimersByTime(CFG.prepTimeSec * 1000 + 1);
    expect(room.phase).toBe('ROUND_RESULT');
    vi.advanceTimersByTime(5001);
    expect(room.phase).toBe('MATCH_RESULT');
    expect(blue.lastView().matchWinner).not.toBeNull();
    room.close('test');
  });
});

describe('オンライン: 切断と再接続', () => {
  it('戦闘中に切断しても戦闘は継続し、再接続で全量状態を受け取る', async () => {
    const { blue, red, hb, hr, room, mgr, code } = setup({ tickMs: 2, snapshotEvery: 2, seed: 77 });
    hb.message({ t: 'formation', reqId: 1, units: clonePresetUnits('balanced') });
    hr.message({ t: 'formation', reqId: 1, units: clonePresetUnits('all_cleaners') });
    hb.message({ t: 'ready', ready: true });
    hr.message({ t: 'ready', ready: true });
    expect(['OPENING', 'AUTOBATTLE']).toContain(room.phase);
    const token = blue.of('joined')[0].token;
    await new Promise((r) => setTimeout(r, 60));
    hb.close();
    const ticksAtDisconnect = (room as unknown as { battle: Battle }).battle.tick;
    expect(red.lastView().status).toContain('切断');
    await new Promise((r) => setTimeout(r, 80));
    const battle = (room as unknown as { battle: Battle | null }).battle;
    expect(battle && battle.tick > ticksAtDisconnect).toBe(true);
    // 再接続
    const blue2 = new FakeConn();
    const h2 = mgr.connection(blue2);
    h2.message({ t: 'reconnect', v: PROTOCOL_VERSION, code, token });
    expect(blue2.of('joined')[0].team).toBe('BLUE');
    const snaps = blue2.of('snapshot');
    expect(snaps[0].snap.full).toBe(true);
    expect(blue2.lastView().formations.RED).toBeDefined();
    // 終了まで待ち、再構成した床が相手と一致
    for (let i = 0; i < 400 && room.phase !== 'ROUND_RESULT'; i++) await new Promise((r) => setTimeout(r, 10));
    expect(room.phase).toBe('ROUND_RESULT');
    expect(blue2.owners()).toEqual(red.owners());
    expect(blue2.lastView().history[0]).toEqual(red.lastView().history[0]);
    // 不正トークンは拒否
    const bad = new FakeConn();
    mgr.connection(bad).message({ t: 'reconnect', v: PROTOCOL_VERSION, code, token: 'nope' });
    expect(bad.of('closed').length).toBe(1);
    void blue;
    room.close('test');
  });
});

describe('オンライン: WebSocket 実通信', () => {
  it('2クライアントが ws で接続し 1 ラウンドを完了する', async () => {
    const srv = await startServer(0, { tickMs: 0, seed: 11 });
    const open = (h: (m: ServerMessage) => void) =>
      new Promise<WebSocket>((res) => {
        const ws = new WebSocket(`ws://localhost:${srv.port}`);
        ws.on('message', (d) => h(JSON.parse(d.toString()) as ServerMessage));
        ws.on('open', () => res(ws));
      });
    const got: Record<TeamId, ServerMessage[]> = { BLUE: [], RED: [] };
    const a = await open((m) => got.BLUE.push(m));
    const send = (ws: WebSocket, m: ClientMessage) => ws.send(JSON.stringify(m));
    send(a, { t: 'create', v: PROTOCOL_VERSION, name: 'A', config: CFG });
    const waitFor = async (f: () => boolean) => {
      for (let i = 0; i < 300 && !f(); i++) await new Promise((r) => setTimeout(r, 10));
      expect(f()).toBe(true);
    };
    await waitFor(() => got.BLUE.some((m) => m.t === 'joined'));
    const code = (got.BLUE.find((m) => m.t === 'joined') as Extract<ServerMessage, { t: 'joined' }>).code;
    const b = await open((m) => got.RED.push(m));
    send(b, { t: 'join', v: PROTOCOL_VERSION, name: 'B', code });
    await waitFor(() => got.RED.some((m) => m.t === 'view'));
    for (const ws of [a, b]) {
      send(ws, { t: 'formation', reqId: 1, units: clonePresetUnits('balanced') });
      send(ws, { t: 'ready', ready: true });
    }
    const hasResult = (t: TeamId) => got[t].some((m) => m.t === 'view' && m.view.phase === 'ROUND_RESULT');
    await waitFor(() => hasResult('BLUE') && hasResult('RED'));
    a.send('garbage');
    await waitFor(() => got.BLUE.some((m) => m.t === 'error'));
    a.close();
    b.close();
    await srv.close();
  });
});
