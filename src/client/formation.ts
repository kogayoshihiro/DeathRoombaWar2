import { navFor } from '../ai/navigation';
import { getMap } from '../data/maps';
import { PRESETS } from '../data/presets';
import { TACTICS, TACTIC_IDS } from '../data/rules';
import { COST_RULES, STAT_DEFS, STAT_LEVEL_MAX, STAT_LEVEL_MIN, statValue, stepCost } from '../data/stats';
import { MODULE_IDS, MODULE_LABEL, MODULES, moduleDef, SUPPORT_IDS, SUPPORT_ITEMS, supportDef } from '../data/equipment';
import { WEAPONS, WEAPON_IDS } from '../data/weapons';
import { STAT_KEYS, otherTeam, type TeamId, type UnitConfig, type Vec2 } from '../shared/types';
import { teamCost, unitCost, validateInitialTarget, validateTeam } from '../shared/validation';
import { gameMapFor } from '../simulation/gameMap';
import { COLORS, WEAPON_GLYPH, configSummary, drawMap, drawSpawns, h, isTouch, toast } from './draw';
import type { Session } from './session';

const SAVE_KEY = 'roomba-arena.formations';
const LAST_KEY = 'roomba-arena.last';

type Saved = Record<string, UnitConfig[]>;
function loadSaved(): Saved {
  try {
    return JSON.parse(localStorage.getItem(SAVE_KEY) ?? '{}') as Saved;
  } catch {
    return {};
  }
}

const clone = (us: UnitConfig[]): UnitConfig[] => us.map((u) => ({ ...u, stats: { ...u.stats }, initialTarget: u.initialTarget ? { ...u.initialTarget } : null }));

const fmt = (v: number) => (Math.abs(v) < 10 ? v.toFixed(2).replace(/\.?0+$/, '') : Math.round(v).toString());

/**
 * 編成画面。マップを中央に表示し、機体の編集・初期移動先の指定・保存/読込を行う。
 * 戻り値はクリーンアップ関数。
 */
export function renderFormation(root: HTMLElement, session: Session): () => void {
  const view = session.view;
  const team = view.myTeam as TeamId;
  const cfg = view.config;
  const mapDef = getMap(view.mapId);
  const gm = gameMapFor(mapDef);
  const nav = navFor(gm);

  // 初期値: 前回編成 → 直近の編集 → 均衡型プリセット。初期移動先はマップごとに再検証
  let initial: UnitConfig[] | null = view.previousFormation ? clone(view.previousFormation) : null;
  if (!initial) {
    try {
      const last = JSON.parse(localStorage.getItem(LAST_KEY) ?? 'null') as UnitConfig[] | null;
      if (last && validateTeam(last.map((u) => ({ ...u, initialTarget: null })), cfg, null, team).ok) initial = last;
    } catch {
      /* ignore */
    }
  }
  let units: UnitConfig[] = clone(initial ?? PRESETS[0].units);
  for (const u of units) if (u.initialTarget && validateInitialTarget(mapDef, team, u.initialTarget)) u.initialTarget = null;
  let selected = 0;
  let errors: string[] = [];
  let submitTimer = 0;
  let ready = view.ready[team];

  // ---------------------------------------------------------------- レイアウト
  const list = h('div', { class: 'unit-list' });
  const canvas = h('canvas', { width: mapDef.width, height: mapDef.height });
  const ctx = canvas.getContext('2d')!;
  const mapInfo = h('div', { class: 'muted' });
  const side = h('div', { class: 'side' });
  // スマホ用: 画面下に固定する予算・残り時間・準備完了のバー(PC幅では非表示)
  const barTimer = h('span', { class: 'timer' });
  const barBudget = h('span', {});
  const barReady = h('button', { class: 'primary', onclick: () => void toggleReady() }, '準備完了');
  const mobileBar = h('div', { class: 'mobile-bar' }, barBudget, barTimer, barReady);
  root.replaceChildren(
    h(
      'div',
      { class: 'formation' },
      h('div', { class: 'col', style: { minHeight: '0' } }, h('h3', {}, `編成 (${team === 'BLUE' ? 'BLUE / 左側' : 'RED / 右側'})`), list),
      h(
        'div',
        { class: 'map-wrap' },
        h('h2', {}, `ラウンド ${view.round}: ${mapDef.name}`),
        mapInfo,
        canvas,
        h('div', { class: 'muted' }, isTouch() ? 'タップ: 選択中の機体の初期移動先を指定(機体アイコンをタップで選択) / 解除は機体カードの「解除」。濃い範囲は初期移動時間内に到達できる目安。' : '左クリック: 選択中の機体の初期移動先を指定 / 右クリック: 解除。濃い範囲は初期移動時間内に到達できる目安。'),
      ),
      side,
      mobileBar,
    ),
  );
  mapInfo.textContent = mapDef.description;

  // ---------------------------------------------------------------- 提出
  function scheduleSubmit(): void {
    clearTimeout(submitTimer);
    localStorage.setItem(LAST_KEY, JSON.stringify(units));
    const v = validateTeam(units, cfg, mapDef, team);
    errors = v.errors;
    if (ready) {
      ready = false;
      session.setReady(false);
    }
    renderSide();
    if (v.ok) submitTimer = window.setTimeout(() => void session.submitFormation(clone(units)), 250);
  }

  async function toggleReady(): Promise<void> {
    if (ready) {
      ready = false;
      session.setReady(false);
      renderSide();
      return;
    }
    clearTimeout(submitTimer);
    const r = await session.submitFormation(clone(units));
    errors = r.errors;
    if (!r.ok) {
      toast('編成に問題があります');
      renderSide();
      return;
    }
    ready = true;
    session.setReady(true);
    renderSide();
  }

  // ---------------------------------------------------------------- 機体リスト
  function nextId(): string {
    let i = 0;
    while (units.some((u) => u.id === `u${i}`)) i++;
    return `u${i}`;
  }

  function renderList(): void {
    list.replaceChildren(
      ...units.map((u, i) => unitCard(u, i)),
      h(
        'button',
        {
          disabled: units.length >= cfg.maxUnits,
          onclick: () => {
            units.push({ id: nextId(), name: `機体${units.length + 1}`, weapon: 'none', tactic: 'auto', stats: { speed: 1, hp: 1, attack: 1, cleanRange: 1, cleanRate: 1 }, initialTarget: null });
            selected = units.length - 1;
            changed();
          },
        },
        `+ 機体を追加 (基本 ${COST_RULES.baseUnitCost}pt, ${units.length}/${cfg.maxUnits})`,
      ),
    );
  }

  function unitCard(u: UnitConfig, i: number): HTMLElement {
    const w = WEAPONS[u.weapon];
    const statRows = STAT_KEYS.map((k) => {
      const d = STAT_DEFS[k];
      const lv = u.stats[k];
      return h(
        'div',
        { class: 'stat' },
        h('span', {}, d.label),
        h('button', { disabled: lv <= STAT_LEVEL_MIN, title: lv > STAT_LEVEL_MIN ? `-${stepCost(k, lv - 1)}pt` : '', onclick: (e: Event) => (e.stopPropagation(), (u.stats[k] = lv - 1), changed()) }, '−'),
        h('span', { style: { textAlign: 'center' } }, String(lv)),
        h('button', { disabled: lv >= STAT_LEVEL_MAX, title: lv < STAT_LEVEL_MAX ? `+${stepCost(k, lv)}pt` : '', onclick: (e: Event) => (e.stopPropagation(), (u.stats[k] = lv + 1), changed()) }, '+'),
        h('span', {}, h('span', { class: 'pips' }, '■'.repeat(lv) + '□'.repeat(STAT_LEVEL_MAX - lv)), ` ${fmt(statValue(k, lv))}${d.unit === 'x' ? 'x' : ' ' + d.unit}`),
      );
    });
    const weaponSel = h(
      'select',
      { onchange: (e: Event) => ((u.weapon = (e.target as HTMLSelectElement).value as UnitConfig['weapon']), changed()), onclick: (e: Event) => e.stopPropagation() },
      ...WEAPON_IDS.map((id) => h('option', { value: id, selected: id === u.weapon }, `${WEAPONS[id].name} (${WEAPONS[id].cost}pt)`)),
    );
    const supportSel = h(
      'select',
      { title: 'サブウェポン・支援装備(任意)', onchange: (e: Event) => ((u.support = (e.target as HTMLSelectElement).value as UnitConfig['support']), changed()), onclick: (e: Event) => e.stopPropagation() },
      ...SUPPORT_IDS.map((id) =>
        h('option', { value: id, selected: id === (u.support ?? 'none') }, id === 'none' ? 'なし' : `${SUPPORT_ITEMS[id].name} ×${SUPPORT_ITEMS[id].uses} (${SUPPORT_ITEMS[id].cost}pt)`),
      ),
    );
    const moduleSel = h(
      'select',
      { title: '特殊モジュール(任意)', onchange: (e: Event) => ((u.module = (e.target as HTMLSelectElement).value as UnitConfig['module']), changed()), onclick: (e: Event) => e.stopPropagation() },
      ...MODULE_IDS.map((id) =>
        h('option', { value: id, selected: id === (u.module ?? 'none') }, id === 'none' ? 'なし' : `${MODULE_LABEL[id]} ×${MODULES[id].uses} (${MODULES[id].cost}pt)`),
      ),
    );
    const sup = supportDef(u.support);
    const mod = moduleDef(u.module);
    const tacticSel = h(
      'select',
      { onchange: (e: Event) => ((u.tactic = (e.target as HTMLSelectElement).value as UnitConfig['tactic']), changed()), onclick: (e: Event) => e.stopPropagation() },
      ...TACTIC_IDS.map((id) => h('option', { value: id, selected: id === u.tactic }, `${w.recommendedTactics.includes(id) ? '★ ' : ''}${TACTICS[id].label}`)),
    );
    const name = h('input', {
      value: u.name,
      maxLength: 16,
      style: { width: '120px' },
      onclick: (e: Event) => e.stopPropagation(),
      onchange: (e: Event) => ((u.name = (e.target as HTMLInputElement).value.slice(0, 16)), changed()),
    });
    const target = u.initialTarget
      ? h('span', {}, `初期移動先 (${Math.round(u.initialTarget.x)}, ${Math.round(u.initialTarget.y)}) `, h('button', { onclick: (e: Event) => (e.stopPropagation(), (u.initialTarget = null), changed()) }, '解除'))
      : h('span', { class: 'muted' }, '初期移動先: 未指定(AIが決定)');
    return h(
      'div',
      { class: `unit-card${i === selected ? ' sel' : ''}`, onclick: () => ((selected = i), renderList(), drawCanvas()) },
      h(
        'div',
        { class: 'row', style: { justifyContent: 'space-between' } },
        h('span', { class: 'row' }, h('b', {}, `#${i + 1}`), name),
        h('span', { class: 'row' }, h('span', { class: 'tag' }, `${unitCost(u)}pt`),
          h('button', { title: '複製', disabled: units.length >= cfg.maxUnits, onclick: (e: Event) => (e.stopPropagation(), units.splice(i + 1, 0, { ...clone([u])[0], id: nextId(), initialTarget: null }), (selected = i + 1), changed()) }, '複製'),
          h('button', { title: '削除', disabled: units.length <= 1, onclick: (e: Event) => (e.stopPropagation(), units.splice(i, 1), (selected = Math.min(selected, units.length - 1)), changed()) }, '削除'),
        ),
      ),
      h('div', { class: 'row', style: { margin: '6px 0', flexWrap: 'wrap' } }, 'メイン', weaponSel, '戦術', tacticSel),
      h('div', { class: 'muted', style: { fontSize: '11px', marginBottom: '4px' } }, w.description, w.recommendedTactics.length ? ` 推奨: ${w.recommendedTactics.map((t) => TACTICS[t].label).join('・')}` : ''),
      h('div', { class: 'row', style: { margin: '4px 0', flexWrap: 'wrap' } }, 'サブ・支援', supportSel, 'モジュール', moduleSel),
      sup
        ? h('div', { class: 'muted', style: { fontSize: '11px', marginBottom: '4px' } }, `${sup.description}(${sup.radius ? `範囲${sup.radius}・` : ''}効果${sup.duration}s・投擲距離${sup.throwRange}・再使用${sup.cooldown}s)`)
        : null,
      mod ? h('div', { class: 'muted', style: { fontSize: '11px', marginBottom: '4px' } }, `${mod.description}(再使用${mod.cooldown}s)`) : null,
      ...statRows,
      h('div', { style: { marginTop: '4px', fontSize: '12px' } }, target),
    );
  }

  // ---------------------------------------------------------------- サイドパネル
  const timerEl = h('div', { class: 'timer' });
  function renderSide(): void {
    const cost = teamCost(units);
    const pct = Math.min(100, (cost / cfg.budget) * 100);
    const saved = loadSaved();
    const opp = otherTeam(team);
    const presetSel = h('select', {}, ...PRESETS.filter((p) => p.id !== 'phase1').map((p) => h('option', { value: p.id }, `${p.name}`)));
    const loadSel = h('select', {}, h('option', { value: '' }, '-- 保存した編成 --'), ...Object.keys(saved).map((k) => h('option', { value: k }, k)));
    const saveName = h('input', { placeholder: '保存名', style: { width: '110px' } });
    side.replaceChildren(
      h('div', { class: 'panel col' },
        h('div', { class: 'row', style: { justifyContent: 'space-between' } }, h('span', {}, '準備残り'), timerEl),
        h('div', {}, `ラウンド ${view.round} / 先取 ${cfg.roundsToWin}`),
        h('div', {}, h('span', { class: 'blue' }, `BLUE ${view.wins.BLUE}`), ' - ', h('span', { class: 'red' }, `${view.wins.RED} RED`), view.draws ? `  (引分 ${view.draws})` : ''),
        h('div', { class: 'muted' }, `相手 (${view.teamLabels[opp]}): ${view.ready[opp] ? '準備完了' : '編成中'}`),
        h('div', { class: 'muted', style: { fontSize: '11px' } }, configSummary(cfg)),
      ),
      h('div', { class: 'panel col' },
        h('div', { class: 'row', style: { justifyContent: 'space-between' } }, h('b', {}, '予算'), h('span', { class: cost > cfg.budget ? 'red' : '' }, `${cost} / ${cfg.budget} pt`)),
        h('div', { class: 'budget-bar' }, h('div', { style: { width: `${pct}%`, background: cost > cfg.budget ? 'var(--red)' : 'var(--ok)' } })),
        h('div', { class: 'muted' }, `残り ${cfg.budget - cost}pt / 機体 ${units.length}(${cfg.minUnits}〜${cfg.maxUnits})`),
        ...errors.map((e) => h('div', { class: 'err' }, e)),
      ),
      h('button', { class: `big ${ready ? '' : 'primary'}`, onclick: () => void toggleReady() }, ready ? '準備完了を解除' : '準備完了'),
      h('div', { class: 'panel col' },
        h('b', {}, 'テンプレート'),
        h('div', { class: 'row' }, presetSel, h('button', { onclick: () => {
          const p = PRESETS.find((x) => x.id === presetSel.value)!;
          units = clone(p.units);
          selected = 0;
          changed();
        } }, '適用')),
        h('div', { class: 'muted', style: { fontSize: '11px' } }, PRESETS.map((p) => (p.id === 'phase1' ? '' : `${p.name}: ${p.description}`)).filter(Boolean).join(' / ')),
      ),
      h('div', { class: 'panel col' },
        h('b', {}, '保存 / 読込(このブラウザ)'),
        h('div', { class: 'row' }, saveName, h('button', { onclick: () => {
          const n = saveName.value.trim();
          if (!n) return toast('保存名を入力してください');
          const s = loadSaved();
          s[n] = clone(units).map((u) => ({ ...u, initialTarget: null }));
          localStorage.setItem(SAVE_KEY, JSON.stringify(s));
          toast(`「${n}」を保存しました`);
          renderSide();
        } }, '保存')),
        h('div', { class: 'row' }, loadSel,
          h('button', { onclick: () => {
            const s = loadSaved()[loadSel.value];
            if (!s) return;
            units = clone(s);
            selected = 0;
            changed();
          } }, '読込'),
          h('button', { onclick: () => {
            const s = loadSaved();
            if (!loadSel.value) return;
            delete s[loadSel.value];
            localStorage.setItem(SAVE_KEY, JSON.stringify(s));
            renderSide();
          } }, '削除')),
      ),
    );
    barBudget.textContent = `予算 ${cost}/${cfg.budget}pt`;
    barBudget.className = cost > cfg.budget ? 'red' : '';
    barReady.textContent = ready ? '解除' : '準備完了';
    barReady.className = ready ? '' : 'primary';
    updateTimer();
  }

  function updateTimer(): void {
    const d = session.view.prepDeadline;
    const left = d ? Math.max(0, (d - Date.now()) / 1000) : 0;
    timerEl.textContent = d ? `${Math.ceil(left)}s` : '--';
    timerEl.style.color = d && left < 10 ? 'var(--red)' : '';
    barTimer.textContent = timerEl.textContent;
    barTimer.style.color = timerEl.style.color;
  }
  const timerInterval = window.setInterval(updateTimer, 200);

  // ---------------------------------------------------------------- マップ
  const reachCache = new Map<string, Float32Array>();
  function reachField(slot: Vec2): Float32Array {
    const k = `${slot.x},${slot.y}`;
    let f = reachCache.get(k);
    if (!f) {
      f = nav.distanceField(slot.x, slot.y);
      reachCache.set(k, f);
    }
    return f;
  }

  function slotOf(i: number): Vec2 {
    const s = gm.spawnSlots[team];
    return s[i % s.length];
  }

  function drawCanvas(): void {
    drawMap(ctx, mapDef, gm.cleanable);
    drawSpawns(ctx, mapDef, team);
    const color = team === 'BLUE' ? COLORS.blue : COLORS.red;
    const dark = team === 'BLUE' ? COLORS.blueDark : COLORS.redDark;
    // 選択機体の到達目安(初期移動時間 × 移動速度)
    const su = units[selected];
    if (su) {
      const slot = slotOf(selected);
      const field = reachField(slot);
      const reach = statValue('speed', su.stats.speed) * WEAPONS[su.weapon].moveSpeedMul * cfg.openingTimeSec;
      const s = gm.cellSize;
      ctx.fillStyle = team === 'BLUE' ? 'rgba(37,99,235,0.28)' : 'rgba(220,38,38,0.28)';
      for (let i = 0; i < field.length; i++) {
        if (field[i] <= reach && gm.cleanable[i]) {
          const c = i % gm.cols;
          const r = (i - c) / gm.cols;
          ctx.fillRect(c * s, r * s, s, s);
        }
      }
    }
    // 経路矢印
    units.forEach((u, i) => {
      if (!u.initialTarget) return;
      const slot = slotOf(i);
      const path = nav.findPath(slot.x, slot.y, u.initialTarget.x, u.initialTarget.y) ?? [u.initialTarget];
      const pts = [slot, ...path];
      ctx.save();
      ctx.strokeStyle = i === selected ? '#fbbf24' : dark;
      ctx.lineWidth = i === selected ? 3 : 2;
      ctx.setLineDash([8, 5]);
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (const p of pts.slice(1)) ctx.lineTo(p.x, p.y);
      ctx.stroke();
      ctx.setLineDash([]);
      const a = pts[pts.length - 2] ?? slot;
      const b = pts[pts.length - 1];
      const ang = Math.atan2(b.y - a.y, b.x - a.x);
      ctx.fillStyle = ctx.strokeStyle;
      ctx.beginPath();
      ctx.moveTo(b.x, b.y);
      ctx.lineTo(b.x - 12 * Math.cos(ang - 0.45), b.y - 12 * Math.sin(ang - 0.45));
      ctx.lineTo(b.x - 12 * Math.cos(ang + 0.45), b.y - 12 * Math.sin(ang + 0.45));
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    });
    // 機体(スポーン位置)
    units.forEach((u, i) => {
      const p = slotOf(i);
      ctx.beginPath();
      ctx.arc(p.x, p.y, 12, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.lineWidth = i === selected ? 3 : 2;
      ctx.strokeStyle = i === selected ? '#fbbf24' : dark;
      ctx.stroke();
      ctx.fillStyle = '#fff';
      ctx.font = 'bold 12px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(WEAPON_GLYPH[u.weapon] ?? '?', p.x, p.y);
      ctx.fillStyle = '#111';
      ctx.font = '10px sans-serif';
      ctx.fillText(String(i + 1), p.x + 14, p.y - 12);
    });
  }

  function canvasPoint(e: MouseEvent): Vec2 {
    const r = canvas.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * mapDef.width, y: ((e.clientY - r.top) / r.height) * mapDef.height };
  }

  canvas.addEventListener('click', (e) => {
    const p = canvasPoint(e);
    // 機体アイコンをクリックしたら選択
    // 当たり判定: 地図14単位か、画面上22px(スマホで地図が縮小されたとき)の大きい方
    const r = canvas.getBoundingClientRect();
    const hitR = Math.max(14, (22 * mapDef.width) / Math.max(1, r.width));
    const hit = units.findIndex((_, i) => Math.hypot(slotOf(i).x - p.x, slotOf(i).y - p.y) < hitR);
    if (hit >= 0) {
      selected = hit;
      renderList();
      drawCanvas();
      return;
    }
    const u = units[selected];
    if (!u) return;
    const err = validateInitialTarget(mapDef, team, p);
    if (err) {
      toast(`指定できません: ${err}`);
      return;
    }
    u.initialTarget = { x: Math.round(p.x), y: Math.round(p.y) };
    changed();
  });
  canvas.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const u = units[selected];
    if (u?.initialTarget) {
      u.initialTarget = null;
      changed();
    }
  });

  function changed(): void {
    renderList();
    drawCanvas();
    scheduleSubmit();
  }

  const off = session.on((ev) => {
    if (ev.type === 'view') {
      // 相手の準備状況・残り時間を更新(自分の編集内容は保持)
      ready = session.view.ready[team];
      renderSide();
    }
  });

  renderList();
  drawCanvas();
  scheduleSubmit();

  return () => {
    off();
    clearInterval(timerInterval);
    clearTimeout(submitTimer);
  };
}
