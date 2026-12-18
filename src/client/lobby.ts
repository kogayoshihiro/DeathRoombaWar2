import { AI_PROFILES } from '../ai';
import { MAPS, MAP_IDS } from '../data/maps';
import { PRESETS } from '../data/presets';
import { DEFAULT_MATCH_CONFIG } from '../data/rules';
import { validateMatchConfig } from '../shared/validation';
import type { AiProfileId, MatchConfig, UnitConfig } from '../shared/types';
import { h, toast } from './draw';

const CFG_KEY = 'roomba-arena.config';

export interface LobbyActions {
  cpu(cfg: MatchConfig, ai: AiProfileId, seed: number): void;
  watch(cfg: MatchConfig, ai: { BLUE: AiProfileId; RED: AiProfileId }, fixed: { BLUE?: UnitConfig[]; RED?: UnitConfig[] }, seed: number): void;
  createRoom(cfg: MatchConfig, server: string, name: string): void;
  joinRoom(code: string, server: string, name: string): void;
}

function loadConfig(): MatchConfig {
  try {
    const raw = JSON.parse(localStorage.getItem(CFG_KEY) ?? 'null') as unknown;
    const v = validateMatchConfig(raw);
    if (v.config) return v.config;
  } catch {
    /* ignore */
  }
  return { ...DEFAULT_MATCH_CONFIG, mapList: [...MAP_IDS] };
}

/** ビルド時に指定したオンライン対戦サーバー(VITE_SERVER_URL)。静的ホスティング(Firebase Hosting 等)で公開する時に使う */
export const BUILD_SERVER_URL: string = ((import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_SERVER_URL ?? '').trim();

/** ローカル開発中か(同じマシンで npm run server を起動している想定) */
export function isLocalHost(): boolean {
  return !location.hostname || location.hostname === 'localhost' || location.hostname === '127.0.0.1' || /^192\.168\.|^10\./.test(location.hostname);
}

/**
 * オンライン対戦サーバーの接続先: URL の ?server= → ビルド時の VITE_SERVER_URL → 同じホストの 8787 番。
 * VITE_SERVER_URL=same-origin は「このページと同じホストの /ws」(リバースプロキシで中継する構成。deploy/ を参照)
 */
export function defaultServerUrl(): string {
  const q = new URLSearchParams(location.search).get('server');
  if (q) return q;
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  if (BUILD_SERVER_URL === 'same-origin') return `${proto}://${location.host}/ws`;
  if (BUILD_SERVER_URL) return BUILD_SERVER_URL;
  return `${proto}://${location.hostname || 'localhost'}:8787`;
}

/** ロビー: ルーム設定、CPU対戦、AI vs AI 観戦、オンライン(ルーム作成/参加) */
export function renderLobby(root: HTMLElement, actions: LobbyActions): () => void {
  const cfg = loadConfig();
  const errs = h('div', { class: 'col' });

  const num = (key: keyof MatchConfig, label: string, min: number, max: number, step = 1) =>
    [
      h('label', {}, label),
      h('input', {
        type: 'number',
        min,
        max,
        step,
        value: String(cfg[key]),
        onchange: (e: Event) => {
          (cfg as unknown as Record<string, number>)[key] = Number((e.target as HTMLInputElement).value);
          check();
        },
      }),
    ];
  const annih = h('input', { type: 'checkbox', checked: cfg.annihilationWin, onchange: (e: Event) => ((cfg.annihilationWin = (e.target as HTMLInputElement).checked), check()) });
  const sel = h(
    'select',
    { onchange: (e: Event) => ((cfg.mapSelection = (e.target as HTMLSelectElement).value as MatchConfig['mapSelection']), check()) },
    ...([
      ['randomAll', '全マップからランダム(重複を避ける)'],
      ['randomList', '指定マップからランダム'],
      ['sequence', '指定順に巡回'],
    ] as const).map(([v, l]) => h('option', { value: v, selected: cfg.mapSelection === v }, l)),
  );
  const mapChecks = MAP_IDS.map((id) =>
    h('label', { class: 'row', style: { gap: '4px' } },
      h('input', {
        type: 'checkbox',
        checked: cfg.mapList.includes(id),
        onchange: (e: Event) => {
          const on = (e.target as HTMLInputElement).checked;
          cfg.mapList = on ? [...cfg.mapList.filter((x) => x !== id), id] : cfg.mapList.filter((x) => x !== id);
          check();
        },
      }),
      MAPS[id].name,
    ),
  );

  function check(): MatchConfig | null {
    const v = validateMatchConfig(cfg);
    errs.replaceChildren(...v.errors.map((e) => h('div', { class: 'err' }, e)));
    if (v.config) localStorage.setItem(CFG_KEY, JSON.stringify(v.config));
    return v.config;
  }

  const seedIn = h('input', { type: 'number', placeholder: 'ランダム', style: { width: '110px' } });
  const seed = () => (seedIn.value ? Number(seedIn.value) >>> 0 : (Math.random() * 2 ** 32) >>> 0);
  const aiOpts = (def: AiProfileId) => Object.entries(AI_PROFILES).map(([id, p]) => h('option', { value: id, selected: id === def, title: p.description }, p.label));
  const cpuAi = h('select', {}, ...aiOpts('tactical'));
  const wBlue = h('select', {}, ...aiOpts('tactical'));
  const wRed = h('select', {}, ...aiOpts('tactical'));
  const presetOpts = () => [h('option', { value: '' }, 'マップごとにCPUが選ぶ'), ...PRESETS.map((p) => h('option', { value: p.id }, p.name))];
  const pBlue = h('select', {}, ...presetOpts());
  const pRed = h('select', {}, ...presetOpts());

  const server = h('input', { value: defaultServerUrl(), style: { width: '220px' } });
  const nameIn = h('input', { value: localStorage.getItem('roomba-arena.name') ?? 'Player', maxLength: 16, style: { width: '120px' } });
  const codeIn = h('input', { placeholder: 'ルームコード', maxLength: 6, style: { width: '110px', textTransform: 'uppercase' } });
  const saveName = () => localStorage.setItem('roomba-arena.name', nameIn.value);

  root.replaceChildren(
    h('div', { class: 'lobby' },
      h('div', { class: 'title' },
        h('h1', {}, 'ROOMBA ARENA'),
        h('div', { class: 'muted' }, '武装ロボット掃除機のオートバトル。編成と戦術を決めたら、あとは60秒間AIが清掃と戦闘を行います。床を多く掃除した陣営の勝ち。'),
      ),
      h('div', { class: 'panel col' },
        h('h3', {}, 'ルーム設定'),
        h('div', { class: 'settings-grid' },
          ...num('roundsToWin', '先取ラウンド数', 1, 10),
          ...num('maxRounds', '最大ラウンド数', 1, 30),
          ...num('prepTimeSec', '準備時間(秒)', 5, 300),
          ...num('battleTimeSec', '戦闘時間(秒)', 10, 300),
          ...num('openingTimeSec', '初期移動時間(秒)', 0, 10),
          ...num('budget', '予算(pt)', 35, 2000),
          ...num('minUnits', '機体数 下限', 1, 8),
          ...num('maxUnits', '機体数 上限', 1, 8),
          h('label', {}, '全滅勝利'), annih,
          ...num('cumulativeWeightPct', '累積占有の重み(%)', 0, 100),
          h('label', {}, 'マップ選択'), sel,
          h('label', {}, 'マップ'), h('div', { class: 'col', style: { gap: '2px' } }, ...mapChecks),
          h('label', {}, 'シード(任意)'), seedIn,
        ),
        errs,
      ),
      h('div', { class: 'col' },
        h('div', { class: 'panel col' },
          h('h3', {}, 'CPU対戦'),
          h('div', { class: 'row' }, 'CPUのAI', cpuAi),
          h('button', { class: 'primary big', onclick: () => {
            const c = check();
            if (!c) return toast('設定にエラーがあります');
            actions.cpu(c, cpuAi.value as AiProfileId, seed());
          } }, 'CPUと対戦する'),
        ),
        h('div', { class: 'panel col' },
          h('h3', {}, 'AI vs AI 観戦'),
          h('div', { class: 'row' }, h('span', { class: 'blue' }, 'BLUE'), wBlue, pBlue),
          h('div', { class: 'row' }, h('span', { class: 'red' }, 'RED'), wRed, pRed),
          h('button', { class: 'big', onclick: () => {
            const c = check();
            if (!c) return toast('設定にエラーがあります');
            const fixed: { BLUE?: UnitConfig[]; RED?: UnitConfig[] } = {};
            if (pBlue.value) fixed.BLUE = PRESETS.find((p) => p.id === pBlue.value)!.units;
            if (pRed.value) fixed.RED = PRESETS.find((p) => p.id === pRed.value)!.units;
            actions.watch(c, { BLUE: wBlue.value as AiProfileId, RED: wRed.value as AiProfileId }, fixed, seed());
          } }, '観戦する'),
          h('div', { class: 'muted', style: { fontSize: '12px' } }, '観戦では一時停止・速度変更・AI判断の表示ができます。'),
        ),
        h('div', { class: 'panel col' },
          h('h3', {}, 'オンライン対戦'),
          h('div', { class: 'row' }, 'サーバー', server),
          h('div', { class: 'row' }, '名前', nameIn),
          h('div', { class: 'row' },
            h('button', { onclick: () => {
              const c = check();
              if (!c) return toast('設定にエラーがあります');
              saveName();
              actions.createRoom(c, server.value, nameIn.value);
            } }, 'ルームを作成(ルーム設定を使用)'),
          ),
          h('div', { class: 'row' }, codeIn, h('button', { onclick: () => {
            if (!codeIn.value.trim()) return toast('ルームコードを入力してください');
            saveName();
            actions.joinRoom(codeIn.value.trim().toUpperCase(), server.value, nameIn.value);
          } }, '参加')),
          h('div', { class: 'muted', style: { fontSize: '12px' } },
            BUILD_SERVER_URL || isLocalHost()
              ? 'サーバーは npm run server で起動します(既定ポート 8787)。'
              : 'このページにはオンライン対戦サーバーが設定されていません。サーバーのURL(wss://…)を入力してください。CPU対戦・AI観戦はサーバーなしで遊べます。'),
        ),
      ),
    ),
  );
  check();
  return () => {};
}
