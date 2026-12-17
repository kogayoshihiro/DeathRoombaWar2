import { createServer, type Server } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import { MAX_MESSAGE_BYTES, parseClientMessage, type ServerMessage } from '../shared/protocol';
import { RoomManager, type RoomOptions } from './room';

export interface StartedServer {
  port: number;
  manager: RoomManager;
  close(): Promise<void>;
}

/** WebSocket サーバーを起動する(port 0 で空きポート) */
export function startServer(port: number, roomOpts: Partial<RoomOptions> = {}, host?: string): Promise<StartedServer> {
  const manager = new RoomManager(roomOpts);
  const http: Server = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(`ROOMBA ARENA server: ${manager.rooms.size} room(s)\n`);
  });
  const wss = new WebSocketServer({ server: http, maxPayload: MAX_MESSAGE_BYTES });
  wss.on('connection', (ws: WebSocket) => {
    let alive = true;
    const conn = {
      send(msg: ServerMessage) {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
      },
      close() {
        ws.close();
      },
    };
    const h = manager.connection(conn);
    ws.on('message', (data) => {
      const msg = parseClientMessage(data.toString());
      if (!msg) {
        conn.send({ t: 'error', message: '不正なメッセージです' });
        return;
      }
      try {
        h.message(msg);
      } catch (e) {
        console.error('handler error', e);
        conn.send({ t: 'error', message: 'サーバー内部エラー' });
      }
    });
    ws.on('pong', () => (alive = true));
    const hb = setInterval(() => {
      if (!alive) return ws.terminate();
      alive = false;
      ws.ping();
    }, 15000);
    ws.on('close', () => {
      clearInterval(hb);
      h.close();
    });
  });
  return new Promise((resolve) => {
    http.listen(port, host, () => {
      const addr = http.address();
      const p = typeof addr === 'object' && addr ? addr.port : port;
      resolve({
        port: p,
        manager,
        close: () =>
          new Promise<void>((r) => {
            manager.closeAll();
            for (const c of wss.clients) c.terminate();
            wss.close();
            http.close(() => r());
          }),
      });
    });
  });
}

const isMain = process.argv[1] && /server[\\/]main\.(ts|js)$/.test(process.argv[1]);
if (isMain) {
  const port = Number(process.env.PORT ?? 8787);
  // HOST=127.0.0.1 にするとリバースプロキシ(nginx 等)経由の接続だけを受ける。未指定なら全アドレスで待ち受け
  const host = process.env.HOST || undefined;
  void startServer(port, {}, host).then((s) => console.log(`ROOMBA ARENA server listening on ws://${host ?? 'localhost'}:${s.port}`));
}
