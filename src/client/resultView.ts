import { getMap } from '../data/maps';
import { WEAPONS } from '../data/weapons';
import { TEAMS, type BattleEndReason, type RoundSummary, type TeamId } from '../shared/types';
import { COLORS, h } from './draw';
import type { Session } from './session';

export const REASON_JP: Record<BattleEndReason, string> = {
  annihilation: '全滅勝利',
  score: '清掃スコア判定',
  mutual_annihilation: '同時全滅(スコア判定)',
  draw: '引き分け(スコア同点)',
};

const pct = (v: number) => `${(v * 100).toFixed(1)}%`;

/** 占有率推移の折れ線(2系列: BLUE/RED)。ホバーで時刻と値を表示 */
function timelineChart(s: RoundSummary, openingSec: number, battleSec: number): HTMLElement {
  const W = 720;
  const H = 220;
  const pad = { l: 44, r: 64, t: 12, b: 28 };
  const canvas = h('canvas', { width: W * 2, height: H * 2, class: 'chart-canvas', style: { width: `${W}px`, maxWidth: '100%', height: 'auto', aspectRatio: `${W} / ${H}` } });
  const tip = h('div', { class: 'chart-tip' });
  const ctx = canvas.getContext('2d')!;
  ctx.scale(2, 2);
  const tl = s.timeline;
  const peak = Math.max(0.1, ...tl.map((p) => Math.max(p[1], p[2])));
  const stepY = peak > 0.6 ? 0.2 : 0.1;
  const maxY = Math.ceil((peak * 1.05) / stepY) * stepY;
  const x = (tick: number) => pad.l + (tick / 30 / battleSec) * (W - pad.l - pad.r);
  const y = (v: number) => H - pad.b - (v / maxY) * (H - pad.t - pad.b);
  const css = getComputedStyle(document.documentElement);
  const muted = css.getPropertyValue('--muted').trim() || '#9aa3b5';
  const grid = '#2b303b';

  function draw(hover: number | null): void {
    ctx.clearRect(0, 0, W, H);
    ctx.font = '11px sans-serif';
    ctx.fillStyle = muted;
    ctx.strokeStyle = grid;
    ctx.lineWidth = 1;
    for (let k = 0; k * stepY <= maxY + 1e-9; k++) {
      const v = k * stepY;
      ctx.beginPath();
      ctx.moveTo(pad.l, y(v));
      ctx.lineTo(W - pad.r, y(v));
      ctx.stroke();
      ctx.textAlign = 'right';
      ctx.fillText(`${Math.round(v * 100)}%`, pad.l - 6, y(v) + 4);
    }
    ctx.textAlign = 'center';
    for (let t = 0; t <= battleSec; t += battleSec <= 60 ? 10 : 30) ctx.fillText(`${t}s`, x(t * 30), H - 10);
    // 初期移動区間
    ctx.fillStyle = 'rgba(251,191,36,0.08)';
    ctx.fillRect(x(0), pad.t, x(openingSec * 30) - x(0), H - pad.t - pad.b);
    for (const [i, col] of [[1, COLORS.blue], [2, COLORS.red]] as const) {
      ctx.strokeStyle = col;
      ctx.lineWidth = 2;
      ctx.setLineDash(i === 2 ? [6, 3] : []);
      ctx.beginPath();
      tl.forEach((p, k) => (k ? ctx.lineTo(x(p[0]), y(p[i])) : ctx.moveTo(x(p[0]), y(p[i]))));
      ctx.stroke();
      ctx.setLineDash([]);
      // 終点に直接ラベル
      const lp = tl[tl.length - 1];
      if (lp) {
        ctx.fillStyle = css.getPropertyValue('--text').trim() || '#e8eaf0';
        ctx.textAlign = 'left';
        ctx.fillText(`${i === 1 ? 'BLUE' : 'RED'} ${pct(lp[i])}`, x(lp[0]) + 6, y(lp[i]) + (i === 1 ? -2 : 10));
      }
    }
    if (hover !== null) {
      const p = tl[hover];
      ctx.strokeStyle = muted;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x(p[0]), pad.t);
      ctx.lineTo(x(p[0]), H - pad.b);
      ctx.stroke();
      for (const [i, col] of [[1, COLORS.blue], [2, COLORS.red]] as const) {
        ctx.beginPath();
        ctx.arc(x(p[0]), y(p[i]), 4, 0, Math.PI * 2);
        ctx.fillStyle = col;
        ctx.fill();
        ctx.strokeStyle = '#1e222b';
        ctx.lineWidth = 2;
        ctx.stroke();
      }
    }
  }
  draw(null);
  canvas.addEventListener('pointermove', (e) => {
    const r = canvas.getBoundingClientRect();
    const mx = ((e.clientX - r.left) / r.width) * W;
    let best = 0;
    let bd = Infinity;
    tl.forEach((p, k) => {
      const d = Math.abs(x(p[0]) - mx);
      if (d < bd) {
        bd = d;
        best = k;
      }
    });
    if (!tl.length) return;
    draw(best);
    const p = tl[best];
    tip.style.display = 'block';
    const sc = r.width / W; // スマホで縮小表示されたときの倍率
    tip.style.left = `${Math.max(0, Math.min(r.width - 150, x(p[0]) * sc + 10))}px`;
    tip.style.top = `${pad.t * sc}px`;
    tip.textContent = `${(p[0] / 30).toFixed(1)}s  BLUE ${pct(p[1])}  RED ${pct(p[2])}`;
  });
  canvas.addEventListener('pointerleave', () => {
    tip.style.display = 'none';
    draw(null);
  });
  const table = h(
    'details',
    {},
    h('summary', {}, '数値で見る'),
    h('table', {}, h('tr', {}, h('th', {}, '時刻'), h('th', {}, 'BLUE'), h('th', {}, 'RED')),
      ...tl.filter((_, k) => k % 4 === 0 || k === tl.length - 1).map((p) => h('tr', {}, h('td', {}, `${(p[0] / 30).toFixed(1)}s`), h('td', {}, pct(p[1])), h('td', {}, pct(p[2]))))),
  );
  return h('div', { class: 'col' },
    h('div', { class: 'legend' }, h('span', {}, h('i', { style: { background: COLORS.blue } }), 'BLUE(実線)'), h('span', {}, h('i', { style: { background: `repeating-linear-gradient(90deg, ${COLORS.red} 0 6px, transparent 6px 9px)` } }), 'RED(破線)'), h('span', { class: 'muted' }, '薄い帯 = 初期移動')),
    h('div', { class: 'chart-wrap' }, canvas, tip),
    table,
  );
}

export function renderRoundResult(root: HTMLElement, session: Session, summary: RoundSummary, onNext: () => void): () => void {
  const v = session.view;
  const r = summary.result;
  const map = getMap(summary.mapId);
  const winnerLabel = r.winner ? `${r.winner} (${v.teamLabels[r.winner]}) の勝利` : '引き分け';
  const endSec = r.endTick / 30;
  const scoreRows = TEAMS.map((t) => {
    const s = r.scores[t];
    return h('tr', {},
      h('td', { class: t === 'BLUE' ? 'blue' : 'red' }, t),
      h('td', {}, pct(s.averageShare)),
      h('td', {}, pct(s.finalShare)),
      h('td', {}, s.cumulativePoints.toFixed(1)),
      h('td', {}, s.finalPoints.toFixed(1)),
      h('td', {}, h('b', {}, s.total.toFixed(1))),
    );
  });
  const unitRows = summary.units.map((u) =>
    h('tr', {},
      h('td', { class: u.team === 'BLUE' ? 'blue' : 'red' }, `${u.alive ? '' : '× '}${u.name}`),
      h('td', {}, WEAPONS[u.weapon].name),
      h('td', {}, String(u.damageDealt)),
      h('td', {}, String(u.damageTaken)),
      h('td', {}, String(u.healingDone)),
      h('td', {}, String(u.kills)),
      h('td', {}, String(u.cellsCaptured)),
      h('td', {}, u.cleanContribution.toFixed(1)),
      h('td', {}, `${u.survivalSec.toFixed(1)}s`),
    ),
  );
  const isLast = v.matchWinner !== null;
  let autoTimer = 0;
  let autoLeft = 8;
  const nextBtn = h('button', { class: 'primary big', onclick: () => onNext() }, isLast ? '試合結果へ' : '次のラウンドへ');
  const autoInfo = h('span', { class: 'muted' });
  if (session.kind === 'watch') {
    autoTimer = window.setInterval(() => {
      autoLeft--;
      autoInfo.textContent = `${autoLeft}秒後に自動で進みます`;
      if (autoLeft <= 0) onNext();
    }, 1000);
  }
  if (session.kind === 'online') autoInfo.textContent = '両者が「次へ」を押すか、一定時間で次へ進みます';
  root.replaceChildren(
    h('div', { class: 'result' },
      h('div', { class: 'banner' }, `ラウンド ${summary.round}: ${winnerLabel}`),
      h('div', {}, `決着: ${REASON_JP[r.reason]} / マップ: ${map.name} / ${endSec.toFixed(1)}秒`),
      r.early
        ? h('div', { class: 'panel' }, `全滅により ${endSec.toFixed(1)} 秒で早期終了しました。平均占有率は経過時間(${endSec.toFixed(1)}秒)を分母に計算しています。${r.reason === 'annihilation' ? '全滅勝利のため勝敗はスコアに関係なく決まります(スコアは参考表示)。' : ''}`)
        : null,
      h('div', {}, `現在の勝利数: BLUE ${v.wins.BLUE} - ${v.wins.RED} RED${v.draws ? ` (引分 ${v.draws})` : ''} / 先取 ${v.config.roundsToWin}`),
      h('div', { class: 'panel' },
        h('h3', {}, 'スコア内訳'),
        h('div', { class: 'muted' }, `スコア = 10000 × (${v.config.cumulativeWeightPct}% × 平均占有率 + ${100 - v.config.cumulativeWeightPct}% × 終了時占有率)。勝敗は丸め前の厳密値で比較。`),
        h('table', {}, h('tr', {}, h('th', {}, '陣営'), h('th', {}, '平均占有率'), h('th', {}, '終了時占有率'), h('th', {}, '累積点'), h('th', {}, '終了時点'), h('th', {}, '合計')), ...scoreRows),
      ),
      h('div', { class: 'panel' }, h('h3', {}, '占有率の推移'), timelineChart(summary, v.config.openingTimeSec, v.config.battleTimeSec)),
      h('div', { class: 'panel' },
        h('h3', {}, '機体別成績'),
        h('div', { class: 'muted', style: { fontSize: '12px' } }, '奪取セル・清掃寄与は所有権の変更に寄与した量を示す分析値で、チーム得点(占有面積)とは別物です。'),
        h('table', {},
          h('tr', {}, ...['機体', '装備', '与ダメージ', '被ダメージ', '回復量', '撃破', '奪取セル', '清掃寄与', '生存時間'].map((x) => h('th', {}, x))),
          ...unitRows),
      ),
      h('div', { class: 'row' }, nextBtn, autoInfo),
    ),
  );
  return () => clearInterval(autoTimer);
}

export function renderMatchResult(root: HTMLElement, session: Session, onLobby: () => void, onRematch: (() => void) | null): () => void {
  const v = session.view;
  const w = v.matchWinner;
  const label = w === 'DRAW' || !w ? '引き分け' : `${w} (${v.teamLabels[w as TeamId]}) の勝利`;
  root.replaceChildren(
    h('div', { class: 'result' },
      h('div', { class: 'banner' }, `試合終了: ${label}`),
      h('div', {}, `BLUE ${v.wins.BLUE} - ${v.wins.RED} RED${v.draws ? ` / 引分 ${v.draws}` : ''}`),
      h('div', { class: 'panel' },
        h('table', {},
          h('tr', {}, ...['R', 'マップ', '勝者', '決着', '時間', 'BLUE', 'RED'].map((x) => h('th', {}, x))),
          ...v.history.map((s) =>
            h('tr', {},
              h('td', {}, String(s.round)),
              h('td', {}, getMap(s.mapId).name),
              h('td', { class: s.result.winner === 'BLUE' ? 'blue' : s.result.winner === 'RED' ? 'red' : '' }, s.result.winner ?? '引分'),
              h('td', {}, REASON_JP[s.result.reason]),
              h('td', {}, `${(s.result.endTick / 30).toFixed(1)}s`),
              h('td', {}, s.result.scores.BLUE.total.toFixed(0)),
              h('td', {}, s.result.scores.RED.total.toFixed(0)),
            ),
          ),
        ),
      ),
      h('div', { class: 'row' }, h('button', { class: 'primary big', onclick: onLobby }, 'ロビーへ戻る'), onRematch ? h('button', { class: 'big', onclick: onRematch }, '同じ設定でもう一度') : null),
    ),
  );
  return () => {};
}
