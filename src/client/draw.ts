import { PRESETS, PRESET_CATEGORY_LABEL, type PresetCategory } from '../data/presets';
import type { MapDefinition } from '../shared/types';

export const COLORS = {
  floor: '#cfcac0',
  floorGrid: '#c3beb3',
  wall: '#3a3f4b',
  wallEdge: '#596071',
  blue: '#3b82f6',
  blueDark: '#1d4ed8',
  blueFloor: '#8db4f7',
  red: '#ef4444',
  redDark: '#b91c1c',
  redFloor: '#f2a3a3',
};

/**
 * 床セルの描画(色だけでなく模様で識別: BLUE=斜線, RED=水玉)。
 * owner: 0 中立 / 1 BLUE / 2 RED
 */
export function drawCell(ctx: CanvasRenderingContext2D, x: number, y: number, s: number, owner: number, cleanable: boolean): void {
  if (!cleanable) return;
  if (owner === 0) {
    ctx.fillStyle = COLORS.floor;
    ctx.fillRect(x, y, s, s);
    ctx.strokeStyle = COLORS.floorGrid;
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y + 0.5, s - 1, s - 1);
    return;
  }
  if (owner === 1) {
    ctx.fillStyle = COLORS.blueFloor;
    ctx.fillRect(x, y, s, s);
    ctx.strokeStyle = 'rgba(29,78,216,0.55)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    // 斜線(／)
    ctx.moveTo(x, y + s * 0.5);
    ctx.lineTo(x + s * 0.5, y);
    ctx.moveTo(x, y + s);
    ctx.lineTo(x + s, y);
    ctx.moveTo(x + s * 0.5, y + s);
    ctx.lineTo(x + s, y + s * 0.5);
    ctx.stroke();
  } else {
    ctx.fillStyle = COLORS.redFloor;
    ctx.fillRect(x, y, s, s);
    ctx.fillStyle = 'rgba(185,28,28,0.65)';
    // 水玉(●)
    for (const [dx, dy] of [
      [0.25, 0.25],
      [0.75, 0.75],
    ])
      ctx.fillRect(x + s * dx - 2, y + s * dy - 2, 4, 4);
  }
}

export function drawWalls(ctx: CanvasRenderingContext2D, map: MapDefinition): void {
  for (const w of map.walls) {
    ctx.fillStyle = COLORS.wall;
    ctx.fillRect(w.x, w.y, w.w, w.h);
    ctx.strokeStyle = COLORS.wallEdge;
    ctx.lineWidth = 2;
    ctx.strokeRect(w.x + 1, w.y + 1, w.w - 2, w.h - 2);
  }
}

/** マップ全体(床・壁・スポーン)を描く */
export function drawMap(ctx: CanvasRenderingContext2D, map: MapDefinition, cleanable: Uint8Array, owners?: ArrayLike<number>): void {
  const s = map.cellSize;
  const cols = Math.round(map.width / s);
  ctx.fillStyle = COLORS.wall;
  ctx.fillRect(0, 0, map.width, map.height);
  for (let i = 0; i < cleanable.length; i++) {
    const c = i % cols;
    const r = (i - c) / cols;
    drawCell(ctx, c * s, r * s, s, owners ? owners[i] : 0, cleanable[i] === 1);
  }
  drawWalls(ctx, map);
}

export function drawSpawns(ctx: CanvasRenderingContext2D, map: MapDefinition, highlight?: 'BLUE' | 'RED'): void {
  for (const t of ['BLUE', 'RED'] as const) {
    const r = map.spawns[t];
    ctx.save();
    ctx.strokeStyle = t === 'BLUE' ? COLORS.blue : COLORS.red;
    ctx.setLineDash([6, 4]);
    ctx.lineWidth = highlight === t ? 3 : 1.5;
    ctx.strokeRect(r.x + 1, r.y + 1, r.w - 2, r.h - 2);
    if (highlight && highlight !== t) {
      // 敵スポーン(指定不可)を斜線で表示
      ctx.setLineDash([]);
      ctx.strokeStyle = 'rgba(0,0,0,0.25)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.rect(r.x, r.y, r.w, r.h);
      ctx.clip();
      ctx.beginPath();
      for (let k = -r.h; k < r.w; k += 10) {
        ctx.moveTo(r.x + k, r.y);
        ctx.lineTo(r.x + k + r.h, r.y + r.h);
      }
      ctx.stroke();
    }
    ctx.restore();
  }
}

export const WEAPON_GLYPH: Record<string, string> = {
  none: '○',
  blade: 'B',
  smg: 'S',
  ar: 'A',
  sr: 'R',
  sg: 'G',
  lmg: 'L',
  laser: 'Z',
  drone: 'D',
  heal: '+',
  turret: 'T',
  mine: 'M',
};

export function toast(msg: string, ms = 2200): void {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.style.display = 'block';
  clearTimeout((el as unknown as { _t?: number })._t);
  (el as unknown as { _t?: number })._t = window.setTimeout(() => (el.style.display = 'none'), ms);
}

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, unknown> = {}, ...children: (Node | string | null | undefined)[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'class') el.className = String(v);
    else if (k in el && typeof v !== 'string') (el as unknown as Record<string, unknown>)[k] = v;
    else el.setAttribute(k, String(v));
  }
  for (const c of children) if (c !== null && c !== undefined) el.append(c);
  return el;
}

/** ルーム設定の要約(参加者が設定を確認できるように) */
export function configSummary(c: import('../shared/types').MatchConfig): string {
  const maps = c.mapSelection === 'randomAll' ? '全マップからランダム' : `${c.mapSelection === 'sequence' ? '指定順' : 'リストからランダム'}: ${c.mapList.join(', ')}`;
  return `先取${c.roundsToWin}(最大${c.maxRounds}R) / 準備${c.prepTimeSec}s / 戦闘${c.battleTimeSec}s / 初期移動${c.openingTimeSec}s / 予算${c.budget}pt / ${c.minUnits}〜${c.maxUnits}機 / 全滅勝利${c.annihilationWin ? 'ON' : 'OFF'} / 累積${c.cumulativeWeightPct}%・終了時${100 - c.cumulativeWeightPct}% / ${maps}`;
}

/** 編成テンプレートの選択肢(分類ごとにまとめる) */
export function presetOptions(selected?: string): HTMLOptGroupElement[] {
  const cats: PresetCategory[] = ['recommended', 'gear', 'test'];
  return cats.map((c) =>
    h('optgroup', { label: PRESET_CATEGORY_LABEL[c] }, ...PRESETS.filter((p) => p.category === c && p.id !== 'phase1').map((p) => h('option', { value: p.id, selected: p.id === selected, title: p.description }, p.name))),
  );
}

/** 主な入力がタッチ(スマホ・タブレット)か。操作説明の文言切替に使う */
export function isTouch(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)').matches;
}
