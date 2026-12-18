import Phaser from 'phaser';
import type { MapDefinition, TeamId } from '../shared/types';
import { gameMapFor } from '../simulation/gameMap';
import type { BattleSnapshot, DeployableSnap, GrenadeSnap, ProjectileSnap, UnitSnap } from '../simulation/snapshot';
import { COLORS, WEAPON_GLYPH, drawCell, drawSpawns, drawWalls } from './draw';
import type { DebugProvider } from './session';

export interface ArenaToggles {
  cleanRange: boolean;
  hp: boolean;
  names: boolean;
  debug: boolean;
  danger: TeamId | null;
}

const hex = (c: string) => Phaser.Display.Color.HexStringToColor(c).color;
const TEAM_COL: Record<TeamId, number> = { BLUE: hex(COLORS.blue), RED: hex(COLORS.red) };
const TEAM_DARK: Record<TeamId, number> = { BLUE: hex(COLORS.blueDark), RED: hex(COLORS.redDark) };
const ITEM_COL: Record<string, number> = { smoke: 0xe5e7eb, flash: 0xfef9c3, molotov: 0xf97316, decoy: 0xc084fc, emp: 0x22d3ee };
const ITEM_TEXT_COL: Record<string, string> = { smoke: '#e5e7eb', flash: '#fef08a', molotov: '#fb923c', decoy: '#d8b4fe', emp: '#67e8f9', shield: '#a5f3fc' };
const ITEM_CALL: Record<string, string> = { smoke: 'スモーク!', flash: 'フラッシュ!', molotov: 'モロトフ!', decoy: 'デコイ!', emp: 'EMP!', shield: 'シールド!' };
const SHIELD_COL = 0x67e8f9;

/**
 * 戦闘描画(Phaser)。スナップショットを受け取り、前回との間を補間して描く。
 * 床は CanvasTexture をセル差分で更新する。
 */
export class ArenaScene extends Phaser.Scene {
  private map!: MapDefinition;
  private floor!: Phaser.Textures.CanvasTexture;
  private gFx!: Phaser.GameObjects.Graphics;
  private gUnits!: Phaser.GameObjects.Graphics;
  private gOver!: Phaser.GameObjects.Graphics;
  private gDebug!: Phaser.GameObjects.Graphics;
  private labels = new Map<string, Phaser.GameObjects.Text>();
  private names = new Map<string, Phaser.GameObjects.Text>();
  private prev: BattleSnapshot | null = null;
  private cur: BattleSnapshot | null = null;
  private curAt = 0;
  private interval = 1000 / 30;
  private owners!: Uint8Array;
  private explosions: { x: number; y: number; r: number; t: number }[] = [];
  private flashFx: { x: number; y: number; r: number; t: number; emp: boolean }[] = [];
  private decoyTexts = new Map<string, Phaser.GameObjects.Text>();
  /** 投擲時の吹き出し(観戦者向け) */
  private callouts: { id: string; text: string; color: string; t: number }[] = [];
  private calloutTexts: Phaser.GameObjects.Text[] = [];
  private gSmoke!: Phaser.GameObjects.Graphics;
  /** 新しい投擲・閃光を通知(観戦フィード用) */
  onSupportEvent: ((ev: { tick: number; kind: 'throw' | 'flash'; actor: string | null; item: string; tag: string; blinded?: number }) => void) | null = null;
  private lastPos = new Map<string, { x: number; y: number }>();
  selected: string | null = null;
  toggles: ArenaToggles = { cleanRange: false, hp: true, names: false, debug: false, danger: null };
  debug: DebugProvider | null = null;
  onSelect: ((id: string | null) => void) | null = null;
  private dragging: { x: number; y: number; sx: number; sy: number; moved: boolean } | null = null;
  private ready = false;
  private queued: BattleSnapshot[] = [];

  constructor() {
    super('arena');
  }

  init(data: { map: MapDefinition }): void {
    this.map = data.map;
  }

  create(): void {
    const m = this.map;
    const gm = gameMapFor(m);
    this.owners = new Uint8Array(gm.cols * gm.rows);
    const tex = this.textures.createCanvas('floor', m.width, m.height);
    if (!tex) throw new Error('canvas texture');
    this.floor = tex;
    this.redrawFloor();
    this.add.image(0, 0, 'floor').setOrigin(0, 0);
    this.gDebug = this.add.graphics();
    this.gFx = this.add.graphics();
    this.gUnits = this.add.graphics();
    // 煙幕は機体の上に重ねる(中の機体が見えにくくなる = 視界が遮られていることを表す)
    this.gSmoke = this.add.graphics();
    this.gOver = this.add.graphics();
    const cam = this.cameras.main;
    cam.setBounds(-200, -200, m.width + 400, m.height + 400);
    this.fit();

    this.input.mouse?.disableContextMenu();
    this.input.on('wheel', (p: Phaser.Input.Pointer, _o: unknown, _dx: number, dy: number) => {
      const before = cam.getWorldPoint(p.x, p.y);
      cam.setZoom(Phaser.Math.Clamp(cam.zoom * (dy > 0 ? 0.9 : 1.1), this.minZoom() * 0.8, 4));
      const after = cam.getWorldPoint(p.x, p.y);
      cam.scrollX += before.x - after.x;
      cam.scrollY += before.y - after.y;
    });
    // タッチ: 2本指ピンチで拡大縮小(中点を基準)
    this.input.addPointer(1);
    let pinch: { dist: number; zoom: number } | null = null;
    const pinchPair = (): [Phaser.Input.Pointer, Phaser.Input.Pointer] | null => {
      const ps = [this.input.pointer1, this.input.pointer2].filter((q) => q?.isDown);
      return ps.length === 2 ? [ps[0], ps[1]] : null;
    };
    this.input.on('pointerdown', (p: Phaser.Input.Pointer) => {
      const pair = pinchPair();
      if (pair) {
        pinch = { dist: Math.max(1, Phaser.Math.Distance.Between(pair[0].x, pair[0].y, pair[1].x, pair[1].y)), zoom: cam.zoom };
        if (this.dragging) this.dragging.moved = true; // ピンチ後の指離しで機体選択しない
        return;
      }
      this.dragging = { x: p.x, y: p.y, sx: cam.scrollX, sy: cam.scrollY, moved: false };
    });
    this.input.on('pointermove', (p: Phaser.Input.Pointer) => {
      const pair = pinchPair();
      if (pinch && pair) {
        const [a, b] = pair;
        const mx = (a.x + b.x) / 2;
        const my = (a.y + b.y) / 2;
        const before = cam.getWorldPoint(mx, my);
        const dist = Math.max(1, Phaser.Math.Distance.Between(a.x, a.y, b.x, b.y));
        cam.setZoom(Phaser.Math.Clamp((pinch.zoom * dist) / pinch.dist, this.minZoom() * 0.8, 4));
        const after = cam.getWorldPoint(mx, my);
        cam.scrollX += before.x - after.x;
        cam.scrollY += before.y - after.y;
        return;
      }
      const d = this.dragging;
      if (!d || !p.isDown) return;
      if (Math.hypot(p.x - d.x, p.y - d.y) > 5) d.moved = true;
      if (d.moved) {
        cam.scrollX = d.sx - (p.x - d.x) / cam.zoom;
        cam.scrollY = d.sy - (p.y - d.y) / cam.zoom;
      }
    });
    this.input.on('pointerup', (p: Phaser.Input.Pointer) => {
      if (pinch) {
        // 片方の指が残っていても、全部離すまでドラッグ・選択はしない
        if (!pinchPair()) pinch = null;
        this.dragging = null;
        return;
      }
      const d = this.dragging;
      this.dragging = null;
      if (d?.moved) return;
      const w = cam.getWorldPoint(p.x, p.y);
      let best: string | null = null;
      // 選択半径: ワールド22単位か、画面上の指幅(約24px)の大きい方
      let bd = Math.max(22, (p.wasTouch ? 24 : 0) / cam.zoom);
      for (const u of this.cur?.units ?? []) {
        const dd = Math.hypot(u.x - w.x, u.y - w.y);
        if (dd < bd) {
          bd = dd;
          best = u.id;
        }
      }
      this.selected = best;
      this.onSelect?.(best);
    });
    this.ready = true;
    for (const s of this.queued) this.push(s);
    this.queued = [];
    this.game.events.emit('arena-ready', this);
  }

  private minZoom(): number {
    return Math.min(this.scale.width / this.map.width, this.scale.height / this.map.height);
  }

  /** 全体表示に戻す */
  fit(): void {
    const cam = this.cameras.main;
    const z = this.minZoom() * 0.98;
    cam.setZoom(z);
    cam.centerOn(this.map.width / 2, this.map.height / 2);
  }

  private redrawFloor(): void {
    const ctx = this.floor.getContext();
    ctx.fillStyle = COLORS.wall;
    ctx.fillRect(0, 0, this.map.width, this.map.height);
    for (let i = 0; i < this.owners.length; i++) this.paintCell(i, false);
    drawWalls(ctx, this.map);
    drawSpawns(ctx, this.map);
    this.floor.refresh();
  }

  private paintCell(i: number, refreshWalls = true): void {
    const gm = gameMapFor(this.map);
    const s = gm.cellSize;
    const c = i % gm.cols;
    const r = (i - c) / gm.cols;
    const ctx = this.floor.getContext();
    drawCell(ctx, c * s, r * s, s, this.owners[i], gm.cleanable[i] === 1);
    if (refreshWalls) {
      // スポーン枠線の上書きを避けるため該当セルにだけ枠を描き直す
      for (const t of ['BLUE', 'RED'] as const) {
        const sp = this.map.spawns[t];
        if (c * s < sp.x + sp.w && c * s + s > sp.x && r * s < sp.y + sp.h && r * s + s > sp.y) {
          ctx.save();
          ctx.beginPath();
          ctx.rect(c * s, r * s, s, s);
          ctx.clip();
          drawSpawns(ctx, this.map);
          ctx.restore();
        }
      }
    }
  }

  push(s: BattleSnapshot): void {
    if (!this.ready) {
      this.queued.push(s);
      return;
    }
    if (s.full) {
      for (let i = 0; i < s.cells.length; i++) this.owners[i] = s.cells[i];
      this.redrawFloor();
      this.prev = null;
    } else if (s.cells.length) {
      for (let k = 0; k < s.cells.length; k += 2) {
        this.owners[s.cells[k]] = s.cells[k + 1];
        this.paintCell(s.cells[k]);
      }
      this.floor.refresh();
    }
    const now = performance.now();
    if (this.cur && s.tick > this.cur.tick) {
      // 実測のスナップショット間隔を平滑化(速度変更・ネットワーク揺らぎへの追従)
      this.interval = this.interval * 0.8 + Math.min(200, now - this.curAt) * 0.2;
    }
    // 新しい投擲(吹き出しと観戦フィード)
    const before = new Set(this.cur?.grenades.map((g) => g.id) ?? []);
    if (this.cur && !s.full)
      for (const g of s.grenades) {
        if (before.has(g.id)) continue;
        const owner = g.id.slice(0, g.id.indexOf('~'));
        this.callouts.push({ id: owner, text: ITEM_CALL[g.item] ?? g.item, color: ITEM_TEXT_COL[g.item] ?? '#fff', t: now });
        this.onSupportEvent?.({ tick: s.tick, kind: 'throw', actor: owner, item: g.item, tag: g.tag });
      }
    if (this.cur && !s.full && s.flashes.some((f) => !f.kind)) {
      const blindNow = s.units.filter((u) => u.blind && !this.cur!.units.find((p) => p.id === u.id)?.blind).length;
      for (const f of s.flashes) if (!f.kind) this.onSupportEvent?.({ tick: s.tick, kind: 'flash', actor: null, item: 'flash', tag: '', blinded: blindNow });
    }
    // 新しいシールド
    if (this.cur && !s.full) {
      const had = new Set(this.cur.shields.map((x) => x.id));
      for (const sh of s.shields) {
        if (had.has(sh.id)) continue;
        const owner = sh.id.slice(0, sh.id.indexOf('~'));
        this.callouts.push({ id: owner, text: ITEM_CALL.shield, color: ITEM_TEXT_COL.shield, t: now });
        this.onSupportEvent?.({ tick: s.tick, kind: 'throw', actor: owner, item: 'shield', tag: 'shield-cover' });
      }
    }
    this.prev = this.cur && !s.full ? this.cur : null;
    this.cur = s;
    this.curAt = now;
    for (const e of s.explosions) this.explosions.push({ ...e, t: now });
    for (const f of s.flashes) this.flashFx.push({ x: f.x, y: f.y, r: f.r, t: now, emp: f.kind === 'emp' });
  }

  update(): void {
    const s = this.cur;
    if (!s) return;
    const now = performance.now();
    const alpha = this.prev ? Phaser.Math.Clamp((now - this.curAt) / this.interval, 0, 1) : 1;
    const prevUnits = new Map(this.prev?.units.map((u) => [u.id, u]) ?? []);
    const lerp = (a: number, b: number) => a + (b - a) * alpha;
    const pos = new Map<string, { x: number; y: number }>();
    for (const u of s.units) {
      const p = prevUnits.get(u.id);
      pos.set(u.id, p && p.alive === u.alive ? { x: lerp(p.x, u.x), y: lerp(p.y, u.y) } : { x: u.x, y: u.y });
    }
    this.lastPos = pos;
    this.drawDebug(s, pos);
    this.drawFx(s, pos, now, alpha);
    this.drawUnits(s, pos, alpha);
    this.drawSupport(s, pos, now, alpha);
  }

  /** 支援装備: 炎(床面)・煙幕(機体の上)・投擲物・閃光・妨害中マーカー・吹き出し */
  private drawSupport(s: BattleSnapshot, pos: Map<string, { x: number; y: number }>, now: number, alpha: number): void {
    const f = this.gFx;
    const g = this.gSmoke;
    const o = this.gOver;
    g.clear();
    const t = now / 1000;
    for (const e of s.effects) {
      const fade = Math.min(1, e.life * 4);
      if (e.kind === 'fire') {
        // 炎: 橙の床面 + ゆらぐ炎 + 投げた陣営の色の破線輪郭(その陣営の敵だけが燃える)
        f.fillStyle(0xea580c, 0.32 * fade);
        f.fillCircle(e.x, e.y, e.r);
        for (let k = 0; k < 9; k++) {
          const a = k * 2.4 + Math.sin(t * 3 + k) * 0.3;
          const rr = e.r * (0.25 + 0.6 * ((k * 0.37) % 1));
          const fx = e.x + Math.cos(a) * rr;
          const fy = e.y + Math.sin(a) * rr;
          const hgt = 7 + 4 * Math.sin(t * 9 + k * 1.7);
          f.fillStyle(k % 2 ? 0xfbbf24 : 0xf97316, 0.85 * fade);
          f.fillTriangle(fx - 4, fy + 3, fx + 4, fy + 3, fx, fy - hgt);
        }
        this.dashedCircle(f, e.x, e.y, e.r, TEAM_COL[e.team], 0.9 * fade, 2);
      } else {
        // 煙幕: 重なった灰色の煙 + 残り時間の弧
        for (let k = 0; k < 7; k++) {
          const a = k * 0.9 + t * 0.15;
          const d = k === 0 ? 0 : e.r * 0.45;
          g.fillStyle(0xd4d4d8, 0.2 * fade);
          g.fillCircle(e.x + Math.cos(a) * d, e.y + Math.sin(a) * d, e.r * (k === 0 ? 0.75 : 0.55));
        }
        g.fillStyle(0x9ca3af, 0.38 * fade);
        g.fillCircle(e.x, e.y, e.r);
        g.lineStyle(2, 0xf4f4f5, 0.8 * fade);
        g.strokeCircle(e.x, e.y, e.r);
        g.lineStyle(3, TEAM_COL[e.team], 0.9);
        g.beginPath();
        g.arc(e.x, e.y, e.r + 4, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * e.life);
        g.strokePath();
      }
    }
    // 投擲物(放物線の高さを影とずらして表現)
    const prevG = new Map<string, GrenadeSnap>(this.prev?.grenades.map((x) => [x.id, x]) ?? []);
    for (const gr of s.grenades) {
      const q = prevG.get(gr.id);
      const x = q ? q.x + (gr.x - q.x) * alpha : gr.x;
      const y = q ? q.y + (gr.y - q.y) * alpha : gr.y;
      const total = Math.hypot(gr.tx - gr.sx, gr.ty - gr.sy) || 1;
      const k = Math.min(1, Math.hypot(x - gr.sx, y - gr.sy) / total);
      const hgt = 4 * 26 * k * (1 - k);
      o.lineStyle(1, 0xffffff, 0.35);
      o.lineBetween(gr.sx, gr.sy, gr.tx, gr.ty);
      o.lineStyle(1.5, ITEM_COL[gr.item], 0.9);
      o.strokeCircle(gr.tx, gr.ty, 5);
      o.fillStyle(0x000000, 0.35);
      o.fillEllipse(x, y, 8, 4);
      o.fillStyle(ITEM_COL[gr.item], 1);
      o.fillCircle(x, y - hgt, 4.5);
      o.lineStyle(1.5, TEAM_COL[gr.team], 1);
      o.strokeCircle(x, y - hgt, 4.5);
    }
    // 閃光・EMPの炸裂
    this.flashFx = this.flashFx.filter((e) => now - e.t < (e.emp ? 700 : 500));
    for (const e of this.flashFx) {
      if (e.emp) {
        // EMP: 水色の電撃の輪が広がる
        const k = (now - e.t) / 700;
        o.lineStyle(3, ITEM_COL.emp, 1 - k);
        o.strokeCircle(e.x, e.y, e.r * (0.2 + 0.8 * k));
        o.lineStyle(1.5, ITEM_COL.emp, 0.8 * (1 - k));
        o.strokeCircle(e.x, e.y, e.r);
        for (let q = 0; q < 10; q++) {
          const a = q * 0.63 + k * 2;
          const r0 = e.r * 0.3;
          const r1 = e.r * (0.3 + 0.7 * k);
          o.lineBetween(e.x + Math.cos(a) * r0, e.y + Math.sin(a) * r0, e.x + Math.cos(a + 0.15) * r1, e.y + Math.sin(a + 0.15) * r1);
        }
        continue;
      }
      const k = (now - e.t) / 500;
      o.fillStyle(0xffffff, 0.75 * (1 - k));
      o.fillCircle(e.x, e.y, e.r * (0.3 + 0.7 * k));
      o.lineStyle(3, 0xfef08a, 1 - k);
      o.strokeCircle(e.x, e.y, e.r);
    }
    // シールドの障壁: 水色の膜 + 陣営色の外周 + 耐久の弧(EMPで停止中は破線)
    for (const sh of s.shields) {
      const hpF = Math.max(0, sh.hp / sh.maxHp);
      if (sh.emp) {
        this.dashedCircle(o, sh.x, sh.y, sh.r, 0x94a3b8, 0.8, 2);
        continue;
      }
      o.fillStyle(SHIELD_COL, 0.1 + 0.08 * Math.sin(t * 4));
      o.fillCircle(sh.x, sh.y, sh.r);
      o.lineStyle(2.5, SHIELD_COL, 0.85);
      o.strokeCircle(sh.x, sh.y, sh.r);
      o.lineStyle(2, TEAM_COL[sh.team], 0.9);
      o.strokeCircle(sh.x, sh.y, sh.r + 3);
      // 六角形の模様(色以外の手がかり)
      o.lineStyle(1, SHIELD_COL, 0.35);
      for (let q = 0; q < 6; q++) {
        const a0 = (q * Math.PI) / 3;
        const a1 = ((q + 1) * Math.PI) / 3;
        o.lineBetween(sh.x + Math.cos(a0) * sh.r * 0.6, sh.y + Math.sin(a0) * sh.r * 0.6, sh.x + Math.cos(a1) * sh.r * 0.6, sh.y + Math.sin(a1) * sh.r * 0.6);
      }
      o.lineStyle(3, 0xffffff, 0.9);
      o.beginPath();
      o.arc(sh.x, sh.y, sh.r + 7, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * hpF);
      o.strokePath();
    }
    // デコイ: 観戦者には正体を示す(半透明・破線・「囮」)。見破られた後はさらに薄く
    const prevD = new Map(this.prev?.decoys.map((x) => [x.id, x]) ?? []);
    const seenD = new Set<string>();
    for (const d of s.decoys) {
      seenD.add(d.id);
      const q = prevD.get(d.id);
      const x = q ? q.x + (d.x - q.x) * alpha : d.x;
      const y = q ? q.y + (d.y - q.y) * alpha : d.y;
      const a = d.revealed ? 0.3 : 0.6;
      o.fillStyle(TEAM_COL[d.team], a);
      o.fillCircle(x, y, 12);
      this.dashedCircle(o, x, y, 12, ITEM_COL.decoy, d.revealed ? 0.5 : 1, 2);
      let txt = this.decoyTexts.get(d.id);
      if (!txt) {
        txt = this.add.text(0, 0, '', { fontFamily: 'sans-serif', fontSize: '11px', fontStyle: 'bold', color: '#f5d0fe', stroke: '#000', strokeThickness: 3 }).setOrigin(0.5).setDepth(7);
        this.decoyTexts.set(d.id, txt);
      }
      txt.setText(d.revealed ? '囮×' : '囮').setPosition(x, y).setAlpha(d.revealed ? 0.6 : 1).setVisible(true);
    }
    for (const [id, txt] of this.decoyTexts) if (!seenD.has(id)) (txt.destroy(), this.decoyTexts.delete(id));
    // EMPで停止中の設置物: 水色の×
    for (const d of s.deployables) {
      if (!d.emp) continue;
      o.lineStyle(2, ITEM_COL.emp, 0.9 + 0.1 * Math.sin(t * 10));
      o.strokeCircle(d.x, d.y, 13);
      o.lineBetween(d.x - 7, d.y - 7, d.x + 7, d.y + 7);
      o.lineBetween(d.x - 7, d.y + 7, d.x + 7, d.y - 7);
    }
    // EMPで妨害中の機体: 水色の火花
    for (const u of s.units) {
      if (!u.alive || !u.emp) continue;
      const p = pos.get(u.id)!;
      o.lineStyle(2, ITEM_COL.emp, 0.95);
      for (let k = 0; k < 4; k++) {
        const a = t * 6 + (k * Math.PI) / 2;
        const x0 = p.x + Math.cos(a) * 14;
        const y0 = p.y + Math.sin(a) * 14;
        o.lineBetween(x0, y0, x0 + Math.cos(a + 1.2) * 6, y0 + Math.sin(a + 1.2) * 6);
        o.lineBetween(x0 + Math.cos(a + 1.2) * 6, y0 + Math.sin(a + 1.2) * 6, p.x + Math.cos(a + 0.4) * 22, p.y + Math.sin(a + 0.4) * 22);
      }
    }
    // SRの照準: 目標への照準線(照準が進むほど濃く)と機体の周りの進み具合の弧。完了すると銃口が光る
    for (const u of s.units) {
      if (!u.alive || !u.aim) continue;
      const p = pos.get(u.id)!;
      const tp = u.aimTarget ? pos.get(u.aimTarget) ?? s.decoys.find((d) => d.id === u.aimTarget) : undefined;
      const done = u.aim >= 1;
      if (tp) {
        o.lineStyle(done ? 2 : 1.5, done ? 0xfde047 : TEAM_COL[u.team], 0.3 + 0.6 * u.aim);
        o.lineBetween(p.x, p.y, tp.x, tp.y);
      }
      o.lineStyle(2.5, done ? 0xfde047 : 0xffffff, 0.9);
      o.beginPath();
      o.arc(p.x, p.y, 17, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.min(1, u.aim), false);
      o.strokePath();
      if (done) {
        const a = u.facing;
        o.fillStyle(0xfef9c3, 0.6 + 0.4 * Math.sin(t * 20));
        o.fillCircle(p.x + Math.cos(a) * 14, p.y + Math.sin(a) * 14, 3.5);
      }
    }
    // 妨害中の機体: 白黄の放射線(目が眩んでいる)
    for (const u of s.units) {
      if (!u.alive || !u.blind) continue;
      const p = pos.get(u.id)!;
      const spin = t * 4;
      o.lineStyle(2, 0xfef08a, 0.95);
      for (let k = 0; k < 8; k++) {
        const a = spin + (k * Math.PI) / 4;
        o.lineBetween(p.x + Math.cos(a) * 15, p.y + Math.sin(a) * 15, p.x + Math.cos(a) * 21, p.y + Math.sin(a) * 21);
      }
    }
    // 吹き出し
    this.callouts = this.callouts.filter((c) => now - c.t < 1200);
    this.callouts.forEach((c, i) => {
      let txt = this.calloutTexts[i];
      if (!txt) {
        txt = this.add.text(0, 0, '', { fontFamily: 'sans-serif', fontSize: '12px', fontStyle: 'bold', color: '#fff', stroke: '#000', strokeThickness: 3 }).setOrigin(0.5, 1).setDepth(7);
        this.calloutTexts[i] = txt;
      }
      const p = pos.get(c.id);
      if (!p) return txt.setVisible(false);
      const k = (now - c.t) / 1200;
      txt.setText(c.text).setColor(c.color).setPosition(p.x, p.y - 22 - k * 12).setAlpha(1 - k * k).setVisible(true);
    });
    for (let i = this.callouts.length; i < this.calloutTexts.length; i++) this.calloutTexts[i].setVisible(false);
  }

  private dashedCircle(g: Phaser.GameObjects.Graphics, x: number, y: number, r: number, col: number, a: number, w: number): void {
    g.lineStyle(w, col, a);
    const n = 16;
    for (let k = 0; k < n; k++) {
      g.beginPath();
      g.arc(x, y, r, (k / n) * Math.PI * 2, ((k + 0.55) / n) * Math.PI * 2);
      g.strokePath();
    }
  }

  private drawDebug(s: BattleSnapshot, pos: Map<string, { x: number; y: number }>): void {
    const g = this.gDebug;
    g.clear();
    const gm = gameMapFor(this.map);
    const cs = gm.cellSize;
    if (this.toggles.danger && this.debug) {
      const d = this.debug.danger(this.toggles.danger);
      if (d) {
        for (let i = 0; i < d.length; i++) {
          if (d[i] <= 0.05) continue;
          const c = i % gm.cols;
          const r = (i - c) / gm.cols;
          g.fillStyle(0xff00ff, Math.min(0.55, d[i] / 6));
          g.fillRect(c * cs, r * cs, cs, cs);
        }
      }
    }
    // 挑戦中セルの進捗(挑戦陣営の色で部分塗り)
    if (s.progress) {
      for (let k = 0; k < s.progress.length; k += 3) {
        const i = s.progress[k];
        const ch = s.progress[k + 1];
        const p = s.progress[k + 2] / 16;
        if (p <= 0) continue;
        const c = i % gm.cols;
        const r = (i - c) / gm.cols;
        g.fillStyle(ch === 1 ? TEAM_COL.BLUE : TEAM_COL.RED, 0.12 + 0.3 * p);
        g.fillRect(c * cs + 1, r * cs + 1, cs - 2, cs - 2);
      }
    }
    if (this.toggles.cleanRange) {
      for (const u of s.units) {
        if (!u.alive) continue;
        const p = pos.get(u.id)!;
        g.lineStyle(1, TEAM_DARK[u.team], 0.6);
        g.strokeCircle(p.x, p.y, u.cleanRadius);
      }
    }
    const sel = this.selected ? s.units.find((u) => u.id === this.selected) : null;
    if (sel && this.debug) {
      const d = this.debug.unit(sel.id);
      if (d) {
        const p = pos.get(sel.id)!;
        if (d.path.length) {
          g.lineStyle(2, 0xfbbf24, 0.9);
          g.beginPath();
          g.moveTo(p.x, p.y);
          for (const q of d.path) g.lineTo(q.x, q.y);
          g.strokePath();
        }
        if (d.goal) {
          g.lineStyle(2, 0xfbbf24, 1);
          g.strokeCircle(d.goal.x, d.goal.y, 7);
        }
        if (d.target) {
          const tp = pos.get(d.target);
          if (tp) {
            g.lineStyle(1, 0xffffff, 0.8);
            g.lineBetween(p.x, p.y, tp.x, tp.y);
          }
        }
      }
    }
    if (this.toggles.debug && this.debug) {
      // 全機体の目的地
      for (const u of s.units) {
        if (!u.alive || u.id === this.selected) continue;
        const d = this.debug.unit(u.id);
        if (!d?.goal) continue;
        const p = pos.get(u.id)!;
        g.lineStyle(1, TEAM_DARK[u.team], 0.5);
        g.lineBetween(p.x, p.y, d.goal.x, d.goal.y);
      }
    }
  }

  private drawFx(s: BattleSnapshot, pos: Map<string, { x: number; y: number }>, now: number, alpha: number): void {
    const g = this.gFx;
    g.clear();
    const prevProj = new Map<string, ProjectileSnap>(this.prev?.projectiles.map((p) => [p.id, p]) ?? []);
    for (const p of s.projectiles) {
      const q = prevProj.get(p.id);
      const x = q ? q.x + (p.x - q.x) * alpha : p.x;
      const y = q ? q.y + (p.y - q.y) * alpha : p.y;
      const sp = Math.hypot(p.vx, p.vy) || 1;
      const len = p.weapon === 'sr' ? 22 : 9;
      g.lineStyle(p.weapon === 'sr' ? 3 : 2, p.team === 'BLUE' ? 0x1e3a8a : 0x7f1d1d, 1);
      g.lineBetween(x - (p.vx / sp) * len, y - (p.vy / sp) * len, x, y);
    }
    for (const b of s.beams) {
      const a = pos.get(b.from) ?? this.deployablePos(s, b.from);
      const t = pos.get(b.to) ?? this.deployablePos(s, b.to);
      if (!a || !t) continue;
      if (b.kind === 'laser') {
        const team = s.units.find((u) => u.id === b.from)?.team ?? 'BLUE';
        g.lineStyle(5, TEAM_COL[team], 0.35);
        g.lineBetween(a.x, a.y, t.x, t.y);
        g.lineStyle(2, 0xffffff, 0.9);
        g.lineBetween(a.x, a.y, t.x, t.y);
      } else {
        g.lineStyle(3, 0x22c55e, 0.75);
        g.lineBetween(a.x, a.y, t.x, t.y);
        g.fillStyle(0x22c55e, 0.9);
        g.fillCircle(t.x, t.y - 16, 3);
      }
    }
    for (const sl of s.slashes) {
      const a = pos.get(sl.from);
      const t = pos.get(sl.to);
      if (!a || !t) continue;
      const ang = Math.atan2(t.y - a.y, t.x - a.x);
      g.lineStyle(3, 0xffffff, 0.9);
      g.beginPath();
      g.arc(a.x, a.y, 24, ang - 0.7, ang + 0.7);
      g.strokePath();
    }
    this.explosions = this.explosions.filter((e) => now - e.t < 450);
    for (const e of this.explosions) {
      const k = (now - e.t) / 450;
      g.fillStyle(0xf97316, 0.5 * (1 - k));
      g.fillCircle(e.x, e.y, e.r * (0.5 + 0.5 * k));
      g.lineStyle(2, 0xfde047, 1 - k);
      g.strokeCircle(e.x, e.y, e.r * (0.5 + 0.5 * k));
    }
  }

  private deployablePos(s: BattleSnapshot, id: string): { x: number; y: number } | null {
    const d = s.deployables.find((x) => x.id === id);
    return d ? { x: d.x, y: d.y } : null;
  }

  private drawDeployable(g: Phaser.GameObjects.Graphics, d: DeployableSnap, x: number, y: number): void {
    const col = TEAM_COL[d.team];
    const dark = TEAM_DARK[d.team];
    if (d.kind === 'drone') {
      g.fillStyle(col, 1);
      g.fillTriangle(x, y - 8, x - 7, y + 6, x + 7, y + 6);
      g.lineStyle(1.5, 0x000000, 0.8);
      g.strokeTriangle(x, y - 8, x - 7, y + 6, x + 7, y + 6);
    } else if (d.kind === 'turret') {
      g.fillStyle(dark, 1);
      g.fillRect(x - 10, y - 10, 20, 20);
      g.lineStyle(2, col, 1);
      g.strokeRect(x - 10, y - 10, 20, 20);
      g.fillStyle(0xffffff, 1);
      g.fillCircle(x, y, 3);
    } else {
      g.fillStyle(d.armed ? col : 0x6b7280, 1);
      g.fillPoints([new Phaser.Math.Vector2(x, y - 7), new Phaser.Math.Vector2(x + 7, y), new Phaser.Math.Vector2(x, y + 7), new Phaser.Math.Vector2(x - 7, y)], true);
      g.lineStyle(1.5, 0x000000, 0.9);
      g.strokePoints([new Phaser.Math.Vector2(x, y - 7), new Phaser.Math.Vector2(x + 7, y), new Phaser.Math.Vector2(x, y + 7), new Phaser.Math.Vector2(x - 7, y)], true);
    }
    if (d.kind !== 'mine' && this.toggles.hp) {
      g.fillStyle(0x111111, 0.8);
      g.fillRect(x - 9, y - 15, 18, 3);
      g.fillStyle(0x22c55e, 1);
      g.fillRect(x - 9, y - 15, 18 * Math.max(0, d.hp / d.maxHp), 3);
    }
  }

  private drawUnits(s: BattleSnapshot, pos: Map<string, { x: number; y: number }>, alpha: number): void {
    const g = this.gUnits;
    const o = this.gOver;
    g.clear();
    o.clear();
    const prevDep = new Map<string, DeployableSnap>(this.prev?.deployables.map((d) => [d.id, d]) ?? []);
    for (const d of s.deployables) {
      const q = prevDep.get(d.id);
      this.drawDeployable(g, d, q ? q.x + (d.x - q.x) * alpha : d.x, q ? q.y + (d.y - q.y) * alpha : d.y);
    }
    const seen = new Set<string>();
    // 残骸 → 生存機の順に描画
    const sorted = [...s.units].sort((a, b) => Number(a.alive) - Number(b.alive));
    for (const u of sorted) {
      seen.add(u.id);
      const p = pos.get(u.id)!;
      this.drawUnit(g, o, u, p.x, p.y);
    }
    for (const [id, t] of this.labels) if (!seen.has(id)) t.setVisible(false);
  }

  private drawUnit(g: Phaser.GameObjects.Graphics, o: Phaser.GameObjects.Graphics, u: UnitSnap, x: number, y: number): void {
    const r = 12;
    let label = this.labels.get(u.id);
    if (!label) {
      label = this.add.text(0, 0, WEAPON_GLYPH[u.weapon] ?? '?', { fontFamily: 'sans-serif', fontSize: '12px', fontStyle: 'bold', color: '#ffffff' }).setOrigin(0.5).setDepth(5);
      this.labels.set(u.id, label);
    }
    let name = this.names.get(u.id);
    if (!name) {
      name = this.add.text(0, 0, u.name, { fontFamily: 'sans-serif', fontSize: '10px', color: '#111111', backgroundColor: '#ffffffaa' }).setOrigin(0.5, 0).setDepth(6);
      this.names.set(u.id, name);
    }
    if (!u.alive) {
      // 残骸: 灰色の円と×印
      g.fillStyle(0x52525b, 0.85);
      g.fillCircle(x, y, r * 0.9);
      g.lineStyle(2, 0x18181b, 1);
      g.lineBetween(x - 6, y - 6, x + 6, y + 6);
      g.lineBetween(x - 6, y + 6, x + 6, y - 6);
      label.setVisible(false);
      name.setVisible(false);
      return;
    }
    const col = TEAM_COL[u.team];
    const dark = TEAM_DARK[u.team];
    g.fillStyle(col, 1);
    g.fillCircle(x, y, r);
    // 陣営は色に加えて輪郭の形でも識別: BLUE=一重の太線, RED=二重線
    if (u.team === 'BLUE') {
      g.lineStyle(3, dark, 1);
      g.strokeCircle(x, y, r);
    } else {
      g.lineStyle(1.5, dark, 1);
      g.strokeCircle(x, y, r);
      g.strokeCircle(x, y, r - 3.5);
    }
    // 向き
    g.fillStyle(0xffffff, 0.95);
    g.fillCircle(x + Math.cos(u.facing) * (r - 2), y + Math.sin(u.facing) * (r - 2), 2.5);
    if (u.id === this.selected) {
      o.lineStyle(2, 0xfbbf24, 1);
      o.strokeCircle(x, y, r + 5);
    }
    if (this.toggles.hp) {
      const w = 26;
      const f = Math.max(0, u.hp / u.maxHp);
      o.fillStyle(0x111111, 0.85);
      o.fillRect(x - w / 2, y - r - 8, w, 4);
      o.fillStyle(f > 0.5 ? 0x22c55e : f > 0.25 ? 0xeab308 : 0xef4444, 1);
      o.fillRect(x - w / 2, y - r - 8, w * f, 4);
    }
    if (u.reloading || u.deploying) {
      o.lineStyle(2, u.deploying ? 0x22d3ee : 0xffffff, 0.9);
      o.beginPath();
      o.arc(x, y, r + 2.5, -Math.PI / 2, Math.PI);
      o.strokePath();
    }
    label.setPosition(x, y).setVisible(true);
    name.setPosition(x, y + r + 2).setVisible(this.toggles.names || u.id === this.selected);
  }

  /** 選択中の機体へカメラを寄せる */
  focusSelected(): void {
    const p = this.selected ? this.lastPos.get(this.selected) : null;
    if (p) this.cameras.main.pan(p.x, p.y, 250);
  }
}

export function createArena(parent: HTMLElement, map: MapDefinition): { game: Phaser.Game; scene: Promise<ArenaScene> } {
  let resolve!: (s: ArenaScene) => void;
  const scene = new Promise<ArenaScene>((r) => (resolve = r));
  const game = new Phaser.Game({
    type: Phaser.AUTO,
    parent,
    backgroundColor: '#14161c',
    scale: { mode: Phaser.Scale.RESIZE, width: parent.clientWidth || 960, height: parent.clientHeight || 640 },
    banner: false,
    audio: { noAudio: true },
    scene: [],
  });
  game.events.once('arena-ready', (s: ArenaScene) => {
    // 親要素の実寸に追従(HUD の高さ確定後や窓サイズ変更時)
    const fit = () => {
      if (parent.clientWidth > 0 && parent.clientHeight > 0) game.scale.resize(parent.clientWidth, parent.clientHeight);
      s.fit();
    };
    const ro = new ResizeObserver(fit);
    ro.observe(parent);
    game.events.once(Phaser.Core.Events.DESTROY, () => ro.disconnect());
    fit();
    resolve(s);
  });
  game.events.once(Phaser.Core.Events.READY, () => {
    game.scene.add('arena', new ArenaScene(), true, { map });
  });
  return { game, scene };
}
