import Phaser from 'phaser';
import type { MapDefinition, TeamId } from '../shared/types';
import { gameMapFor } from '../simulation/gameMap';
import type { BattleSnapshot, DeployableSnap, ProjectileSnap, UnitSnap } from '../simulation/snapshot';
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
    this.input.on('pointerdown', (p: Phaser.Input.Pointer) => {
      this.dragging = { x: p.x, y: p.y, sx: cam.scrollX, sy: cam.scrollY, moved: false };
    });
    this.input.on('pointermove', (p: Phaser.Input.Pointer) => {
      const d = this.dragging;
      if (!d || !p.isDown) return;
      if (Math.hypot(p.x - d.x, p.y - d.y) > 5) d.moved = true;
      if (d.moved) {
        cam.scrollX = d.sx - (p.x - d.x) / cam.zoom;
        cam.scrollY = d.sy - (p.y - d.y) / cam.zoom;
      }
    });
    this.input.on('pointerup', (p: Phaser.Input.Pointer) => {
      const d = this.dragging;
      this.dragging = null;
      if (d?.moved) return;
      const w = cam.getWorldPoint(p.x, p.y);
      let best: string | null = null;
      let bd = 22;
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
    this.prev = this.cur && !s.full ? this.cur : null;
    this.cur = s;
    this.curAt = now;
    for (const e of s.explosions) this.explosions.push({ ...e, t: now });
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
