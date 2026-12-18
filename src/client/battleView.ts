import type Phaser from 'phaser';
import { getMap } from '../data/maps';
import { MODULES, SUPPORT_ITEMS } from '../data/equipment';
import { WEAPONS } from '../data/weapons';
import { TEAMS, type TeamId } from '../shared/types';
import { liveCumulativePoints, projectedScoreIfEndedNow } from '../simulation/scoring';
import type { BattleSnapshot } from '../simulation/snapshot';
import { createArena, type ArenaScene } from './arena';
import { h, isTouch } from './draw';
import type { Session } from './session';

const ROLE_JP: Record<string, string> = {
  cleaner: '清掃役',
  hunter: '狩り役',
  flanker: '遊撃役',
  escort: '護衛役',
  defender: '防衛役',
  assault: '突破役',
  support: '支援役',
};

const pct = (v: number) => `${(v * 100).toFixed(1)}%`;

/** 支援装備の使用目的(AIの作戦名) */
export const TAG_JP: Record<string, string> = {
  'smoke-push': '煙幕前進',
  'smoke-cover': '煙幕援護',
  'flash-breach': '閃光突入',
  'flash-defense': '閃光防御',
  'molotov-flush': '焼夷排除',
  'molotov-deny': '焼夷妨害',
  solo: '単独使用',
  reactive: '緊急使用',
  'decoy-lure': '囮誘引',
  'emp-slow': 'EMP減速',
  'emp-disable': 'EMP無力化',
  'shield-cover': '障壁展開',
};

/**
 * 戦闘画面: 上部 HUD(DOM)、中央 Phaser、右に機体一覧/デバッグ。
 * 試合中は操作不可。ローカル再生時のみ一時停止・速度変更を提供。
 */
export function renderBattle(root: HTMLElement, session: Session, onFinished: () => void): () => void {
  const view = session.view;
  const map = getMap(view.mapId);
  const cfg = view.config;
  const gameEl = h('div', { id: 'game' });
  const hud = h('div', { class: 'hud' });
  const sideEl = h('div', { class: 'battle-side' });
  const controls = h('div', { class: 'row controls', style: { padding: '4px 12px', background: 'var(--panel)', borderBottom: '1px solid var(--border)' } });
  const banner = h('div', { class: 'battle-banner', style: { display: 'none' } });
  root.replaceChildren(h('div', { class: 'battle' }, hud, controls, h('div', { class: 'battle-main' }, h('div', { class: 'game-wrap' }, gameEl, banner), sideEl)));

  // ---------------------------------------------------------------- HUD
  const teamBox = (t: TeamId) => {
    const el = {
      name: h('b', { class: t === 'BLUE' ? 'blue' : 'red' }),
      alive: h('span'),
      cum: h('span'),
      share: h('span'),
      proj: h('span', { class: 'muted' }),
    };
    const box = h(
      'div',
      { class: `team ${t === 'RED' ? 'right' : ''}` },
      h('div', { class: 'row' }, el.name, el.alive),
      h('div', {}, '累積確定 ', el.cum, ' pt'),
      h('div', {}, '現在占有 ', el.share),
      h('div', {}, el.proj),
    );
    return { box, el };
  };
  const hb = teamBox('BLUE');
  const hr = teamBox('RED');
  const clock = h('div', { class: 't' });
  const phase = h('div', { class: 'muted' });
  const bar = { b: h('div', { class: 'b' }), n: h('div', { class: 'n' }), r: h('div', { class: 'r' }) };
  const barLabel = h('div', { class: 'muted', style: { fontSize: '11px' } });
  hud.replaceChildren(
    hb.box,
    h('div', { class: 'clock col', style: { alignItems: 'center', gap: '2px' } },
      h('div', { class: 'muted' }, `R${view.round} ${map.name}  BLUE ${view.wins.BLUE} - ${view.wins.RED} RED`),
      clock,
      phase,
      h('div', { class: 'sharebar' }, bar.b, bar.n, bar.r),
      barLabel,
    ),
    hr.box,
  );

  // ---------------------------------------------------------------- 操作(ローカルのみ)
  let arena: ArenaScene | null = null;
  const toggle = (label: string, key: 'cleanRange' | 'hp' | 'names' | 'debug') => {
    const cb = h('input', { type: 'checkbox', checked: key === 'hp', onchange: (e: Event) => arena && (arena.toggles[key] = (e.target as HTMLInputElement).checked) });
    return h('label', { class: 'row', style: { gap: '3px' } }, cb, label);
  };
  const pb = session.playback;
  const pauseBtn = h('button', { onclick: () => pb && (pb.setPaused(!pb.paused), (pauseBtn.textContent = pb.paused ? '再開' : '一時停止')) }, '一時停止');
  const speedBtns = [0.5, 1, 2, 4].map((sp) =>
    h('button', { class: sp === 1 ? 'primary' : '', onclick: () => {
      pb?.setSpeed(sp);
      speedBtns.forEach((b, i) => (b.className = [0.5, 1, 2, 4][i] === sp ? 'primary' : ''));
    } }, `${sp}x`),
  );
  const dangerSel = h('select', { onchange: (e: Event) => arena && (arena.toggles.danger = ((e.target as HTMLSelectElement).value || null) as TeamId | null) },
    h('option', { value: '' }, '危険度: 非表示'), h('option', { value: 'BLUE' }, '危険度: BLUE視点'), h('option', { value: 'RED' }, '危険度: RED視点'));
  controls.replaceChildren(
    ...(pb ? [pauseBtn, ...speedBtns, h('button', { onclick: () => pb.skipToEnd() }, '結果までスキップ'), h('span', { class: 'muted' }, '|')] : [h('span', { class: 'muted' }, 'オンライン対戦: 一時停止・速度変更は不可')]),
    toggle('HP', 'hp'),
    toggle('清掃範囲', 'cleanRange'),
    toggle('名前', 'names'),
    ...(session.debug ? [toggle('AI目的地', 'debug'), dangerSel] : []),
    h('button', { onclick: () => arena?.fit() }, '全体表示'),
    h('span', { class: 'legend-gear', title: '支援装備の表示' },
      h('span', { class: 'lg smoke' }), '煙幕(視界・射線を遮断) ',
      h('span', { class: 'lg fire' }), '炎(輪郭の色の陣営の敵に継続ダメージ) ',
      h('span', { class: 'lg blind' }, '✶'), '閃光で妨害中(撃てない) ',
      h('span', { class: 'lg decoy' }), 'デコイ(囮。敵には機体に見える) ',
      h('span', { class: 'lg emp' }, 'ϟ'), 'EMP妨害中(鈍足・電子装備停止) ',
      h('span', { class: 'lg shield' }), 'シールド(外からの射撃を止める) ',
      h('span', { class: 'lg aim' }), 'SR照準中(白い弧が一周=照準完了で黄色、止まっている間だけ進む)'),
    h('span', { class: 'muted', style: { fontSize: '11px' } }, isTouch() ? 'ピンチ: 拡大縮小 / ドラッグ: 移動 / タップ: 機体選択' : 'ホイール: 拡大縮小 / ドラッグ: 移動 / クリック: 機体選択'),
  );

  // ---------------------------------------------------------------- Phaser
  let game: Phaser.Game | null = null;
  let last: BattleSnapshot | null = null;
  let selected: string | null = null;
  let finishedTimer = 0;
  let sideDirty = true;
  const feed: { time: string; text: string; team: TeamId | null }[] = [];
  const created = createArena(gameEl, map);
  game = created.game;
  void created.scene.then((s) => {
    arena = s;
    s.debug = session.debug ?? null;
    s.onSelect = (id) => {
      selected = id;
      sideDirty = true;
    };
    s.onSupportEvent = (ev) => {
      const time = `${Math.floor(ev.tick / 30 / 60)}:${String(Math.floor((ev.tick / 30) % 60)).padStart(2, '0')}`;
      const u = ev.actor ? last?.units.find((x) => x.id === ev.actor) : null;
      const text =
        ev.kind === 'flash'
          ? `閃光炸裂: ${ev.blinded ?? 0}機を妨害`
          : `${u ? u.name : ev.actor} ${ev.item === 'shield' ? MODULES.shield.name : SUPPORT_ITEMS[ev.item as 'smoke'].name}${ev.tag ? `(${TAG_JP[ev.tag] ?? ev.tag})` : ''}`;
      feed.unshift({ time, text, team: u?.team ?? null });
      if (feed.length > 6) feed.pop();
      sideDirty = true;
    };
    const full = session.fullSnapshot();
    if (full) s.push(full);
  });

  function updateHud(s: BattleSnapshot): void {
    const remain = Math.max(0, (s.totalTicks - s.tick) / 30);
    clock.textContent = `${Math.floor(remain / 60)}:${(remain % 60).toFixed(1).padStart(4, '0')}`;
    const opening = s.tick < s.openingTicks;
    phase.textContent = s.result ? '終了' : opening ? `初期移動中 残り${((s.openingTicks - s.tick) / 30).toFixed(1)}s` : '自動戦闘';
    phase.style.color = opening ? 'var(--accent)' : '';
    const N = s.score.totalCells || 1;
    const [ob, or] = s.score.ownedCells;
    bar.b.style.width = `${(ob / N) * 100}%`;
    bar.r.style.width = `${(or / N) * 100}%`;
    bar.n.style.width = `${((N - ob - or) / N) * 100}%`;
    barLabel.textContent = `BLUE ${pct(ob / N)} / 中立 ${pct((N - ob - or) / N)} / RED ${pct(or / N)}`;
    for (const [t, box] of [['BLUE', hb], ['RED', hr]] as const) {
      const i = t === 'BLUE' ? 0 : 1;
      const alive = s.units.filter((u) => u.team === t && u.alive).length;
      const total = s.units.filter((u) => u.team === t).length;
      box.el.name.textContent = `${t} ${view.teamLabels[t]}`;
      box.el.alive.textContent = `生存 ${alive}/${total}`;
      box.el.cum.textContent = liveCumulativePoints(s.score, i, cfg.cumulativeWeightPct, s.totalTicks).toFixed(1);
      box.el.share.textContent = pct(s.score.ownedCells[i] / N);
      box.el.proj.textContent = `参考値: 今の占有で終了時 ${projectedScoreIfEndedNow(s.score, i, cfg.cumulativeWeightPct, s.totalTicks).toFixed(0)}pt`;
    }
  }

  function renderSide(): void {
    const s = last;
    if (!s) return;
    const rows = (t: TeamId) =>
      s.units
        .filter((u) => u.team === t)
        .map((u) => {
          const d = session.debug?.unit(u.id);
          const f = Math.max(0, u.hp / u.maxHp);
          return h('tr', { style: { cursor: 'pointer', background: u.id === selected ? '#374151' : '' }, onclick: () => {
              selected = u.id;
              if (arena) {
                arena.selected = u.id;
                arena.focusSelected();
              }
              sideDirty = true;
            } },
            h('td', { class: t === 'BLUE' ? 'blue' : 'red' }, u.alive ? '●' : '×'),
            h('td', {}, u.name),
            h('td', { class: 'muted' }, WEAPONS[u.weapon].name),
            h('td', { class: 'muted', title: u.support !== 'none' ? `${SUPPORT_ITEMS[u.support].name} 残り${u.supportUses}回` : '' }, [u.support !== 'none' ? `${SUPPORT_ITEMS[u.support].short}×${u.supportUses}` : '', u.module !== 'none' ? `${MODULES[u.module].short}×${u.moduleUses}` : ''].filter(Boolean).join(' ')),
            h('td', { style: { width: '60px' } }, h('div', { class: 'hpbar' }, h('div', { style: { width: `${f * 100}%`, background: f > 0.5 ? '#22c55e' : f > 0.25 ? '#eab308' : '#ef4444' } }))),
            h('td', { class: 'muted' }, u.alive ? (d ? d.action : '') : '撃破'),
          );
        });
    const parts: (HTMLElement | null)[] = [];
    if (feed.length)
      parts.push(
        h('div', { class: 'gear-feed' }, h('b', {}, '支援装備'), ...feed.map((f) => h('div', { class: f.team === 'BLUE' ? 'blue' : f.team === 'RED' ? 'red' : 'muted' }, `${f.time} ${f.text}`))),
      );
    for (const t of TEAMS) parts.push(h('div', { class: t === 'BLUE' ? 'blue' : 'red' }, h('b', {}, t)), h('table', {}, ...rows(t)));
    const sel = selected ? s.units.find((u) => u.id === selected) : null;
    if (sel) {
      const d = session.debug?.unit(sel.id);
      parts.push(
        h('hr'),
        h('b', {}, `${sel.name} (${WEAPONS[sel.weapon].name})`),
        h('div', {}, `HP ${sel.hp.toFixed(0)}/${sel.maxHp.toFixed(0)} ${sel.reloading ? '装填中' : ''}${sel.deploying ? '設置中' : ''}`),
      );
      if (d) {
        parts.push(
          h('div', {}, `役割: ${ROLE_JP[d.role] ?? d.role} / 行動: ${d.action}`),
          h('div', { class: 'muted' }, `理由: ${d.reason}`),
          d.plan ? h('div', { class: 'muted' }, `チーム方針: ${d.plan}`) : null,
          h('div', { class: 'muted' }, `評価 tick ${d.evalTick}`),
          h('div', { class: 'cand' },
            '候補(効用 = 得点変動+撃破+生存+支援+地形-危険-移動-機会-切替)\n' +
              d.candidates
                .slice(0, 8)
                .map((c) => {
                  const tm = c.terms;
                  return `${c.utility.toFixed(1).padStart(7)} ${c.label}\n        sc${tm.expectedScoreSwing.toFixed(0)} el${tm.eliminationValue.toFixed(0)} sv${tm.survivalValue.toFixed(0)} sp${tm.teamSupport.toFixed(0)} tr${tm.terrainAdvantage.toFixed(0)} rk${tm.risk.toFixed(0)} mv${tm.travelCost.toFixed(0)} op${tm.opportunityCost.toFixed(0)} sw${tm.switchingCost.toFixed(0)}`;
                })
                .join('\n'),
          ),
        );
      } else if (!session.debug) parts.push(h('div', { class: 'muted' }, 'AIの判断内容はローカル対戦/観戦でのみ表示されます'));
    }
    if (session.debug) parts.push(h('div', { class: 'muted', style: { marginTop: '8px' } }, `AI処理時間 累計 ${session.debug.aiMs().toFixed(0)}ms`));
    sideEl.replaceChildren(...parts.filter((x): x is HTMLElement => !!x));
  }

  let lastSideAt = 0;
  let rafId = 0;
  const loop = () => {
    const now = performance.now();
    if (last && (sideDirty || now - lastSideAt > 300)) {
      renderSide();
      sideDirty = false;
      lastSideAt = now;
    }
    rafId = requestAnimationFrame(loop);
  };
  rafId = requestAnimationFrame(loop);

  const off = session.on((ev) => {
    if (ev.type === 'snapshot') {
      last = ev.snap;
      arena?.push(ev.snap);
      updateHud(ev.snap);
      if (ev.snap.result && !finishedTimer) {
        const r = ev.snap.result;
        banner.style.display = 'flex';
        banner.textContent = r.winner ? `${r.winner} の勝利` : '引き分け';
        finishedTimer = window.setTimeout(onFinished, 1800);
      }
    }
  });
  const full = session.fullSnapshot();
  if (full) {
    last = full;
    updateHud(full);
  }

  return () => {
    off();
    cancelAnimationFrame(rafId);
    clearTimeout(finishedTimer);
    game?.destroy(true);
    game = null;
  };
}
