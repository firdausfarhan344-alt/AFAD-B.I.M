// 2D floor-plan view: renders the active level as a cut plan and hosts the
// interactive authoring tools (walls, columns, beams, floors, rooms, grids,
// doors, windows, measure, select/move/grip-edit).

import { makeBeam, makeColumn, makeGrid, makeMep, makeOpening, makeRoom, makeSlab, makeWall, nextGridLabel } from '../core/create';
import { familyById, systemColor } from '../core/families';
import {
  add, bboxOf, clampOpeningT, dist, footprint, hitTest, lineIntersection, norm, openingInterval,
  openingsOf, perp, polygonArea, polygonCentroid, round, scale, segmentDistance, snapPoints, sub, translateElement,
  wallDir, wallLength, wallPieces, type BBox,
} from '../core/geometry';
import { extentsOf } from '../core/dxfimport';
import { uid, type Store } from '../core/store';
import { nextSectionLabel, sectionsOf } from '../core/views';
import { clipOutside, contours, delaunay, padPolygon, terrainOf, type Contour } from '../core/terrain';
import type { Element, Grid, Opening, Terrain, Underlay, Vec2, Wall } from '../core/types';

type SnapKind = 'end' | 'mid' | 'center' | 'int' | 'vertex' | 'step';
interface Snap {
  p: Vec2;
  kind: SnapKind;
}

type Drag =
  | { type: 'pan'; sx: number; sy: number; cx: number; cy: number; moved: boolean }
  | { type: 'move'; sx: number; sy: number; start: Vec2; last: Vec2; ids: string[]; started: boolean }
  | { type: 'grip'; id: string; key: 'a' | 'b' | number; started: boolean }
  | { type: 'marquee'; sx: number; sy: number; ex: number; ey: number };

export interface PlanStatus {
  x: number;
  y: number;
  hint: string;
  snap?: string;
}

const UNDERLAY_CELL = 2;

const SNAP_LABEL: Record<SnapKind, string> = {
  end: 'Endpoint', mid: 'Midpoint', center: 'Center', int: 'Intersection', vertex: 'Vertex', step: '',
};

export class PlanView {
  readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private dpr = 1;
  private w = 0;
  private h = 0;
  scale = 28;
  center: Vec2 = { x: 12, y: 7.5 };
  opts = { ortho: false, objectSnap: true, snapStep: 0.05, underlay: true, sections: true, cad: true };

  private raw: Vec2 | null = null;
  private snap: Snap | null = null;
  private draft: Vec2[] = [];
  private measure: Vec2[] = [];
  private hoverId: string | null = null;
  private drag: Drag | null = null;
  private shift = false;
  private typed = '';
  private frame = 0;
  onStatus: (s: PlanStatus) => void = () => {};
  onEdit: () => void = () => {};

  constructor(canvas: HTMLCanvasElement, private store: Store) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
    new ResizeObserver(() => this.resize()).observe(canvas);
    canvas.addEventListener('pointerdown', (e) => this.onDown(e));
    canvas.addEventListener('pointermove', (e) => this.onMove(e));
    canvas.addEventListener('pointerup', (e) => this.onUp(e));
    canvas.addEventListener('dblclick', () => this.finishPolygon());
    canvas.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    canvas.addEventListener('pointerleave', () => {
      this.raw = null;
      this.snap = null;
      this.requestRender();
    });
    store.on('model', () => this.requestRender());
    store.on('selection', () => this.requestRender());
    store.on('view', () => {
      if (!['wall', 'beam', 'mep', 'grid', 'slab', 'room', 'section'].includes(this.store.tool)) this.draft = [];
      if (this.store.tool !== 'measure') this.measure = [];
      this.status();
      this.requestRender();
    });
  }

  // ---------- coordinates ----------

  toScreen(p: Vec2): Vec2 {
    return { x: this.w / 2 + (p.x - this.center.x) * this.scale, y: this.h / 2 - (p.y - this.center.y) * this.scale };
  }

  toWorld(sx: number, sy: number): Vec2 {
    return { x: this.center.x + (sx - this.w / 2) / this.scale, y: this.center.y - (sy - this.h / 2) / this.scale };
  }

  private local(e: MouseEvent): Vec2 {
    const r = this.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  resize(): void {
    const r = this.canvas.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return;
    this.dpr = window.devicePixelRatio || 1;
    this.w = r.width;
    this.h = r.height;
    this.canvas.width = Math.round(r.width * this.dpr);
    this.canvas.height = Math.round(r.height * this.dpr);
    this.render();
  }

  requestRender(): void {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.render();
    });
  }

  zoomExtents(): void {
    const pts: Vec2[] = [];
    for (const el of this.store.project.elements) {
      if (el.levelId !== this.store.activeLevelId && el.kind !== 'grid') continue;
      const fp = footprint(el, this.store.project);
      if (fp) pts.push(...fp);
    }
    if (this.opts.cad) {
      for (const u of this.visibleUnderlays()) {
        const b = extentsOf(u.paths);
        if (Number.isFinite(b.minX)) pts.push({ x: b.minX, y: b.minY }, { x: b.maxX, y: b.maxY });
      }
    }
    if (pts.length === 0 || this.w === 0) {
      this.center = { x: 0, y: 0 };
      this.scale = 30;
    } else {
      const b = bboxOf(pts);
      this.center = { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
      this.scale = Math.min((this.w - 120) / Math.max(1, b.maxX - b.minX), (this.h - 120) / Math.max(1, b.maxY - b.minY));
      this.scale = Math.max(0.02, Math.min(400, this.scale));
    }
    this.requestRender();
  }

  zoomTo(el: Element): void {
    const fp = footprint(el, this.store.project);
    if (!fp) return;
    const b = bboxOf(fp);
    this.center = { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
    this.requestRender();
  }

  /** Esc: cancel the current drawing operation, or the selection. */
  cancel(): boolean {
    if (this.typed) {
      this.typed = '';
    } else if (this.draft.length) {
      this.draft = [];
    } else if (this.measure.length) {
      this.measure = [];
    } else {
      return false;
    }
    this.requestRender();
    this.status();
    return true;
  }

  /** Keyboard input for typed lengths while drawing (e.g. "4.5" Enter). */
  handleKey(e: KeyboardEvent): boolean {
    const drawing = this.draft.length > 0 && ['wall', 'beam', 'mep', 'grid', 'slab', 'room', 'section'].includes(this.store.tool);
    if (e.key === 'Shift') {
      this.shift = true;
      this.refreshCursor();
      return false;
    }
    if (e.key === 'Enter') {
      if (drawing && this.typed) {
        this.commitTypedLength();
        return true;
      }
      if (this.store.tool === 'slab' || this.store.tool === 'room') {
        this.finishPolygon();
        return true;
      }
      return false;
    }
    if (!drawing) return false;
    if (/^[0-9.]$/.test(e.key)) {
      this.typed += e.key;
    } else if (e.key === 'Backspace' && this.typed) {
      this.typed = this.typed.slice(0, -1);
    } else {
      return false;
    }
    this.requestRender();
    this.status();
    return true;
  }

  handleKeyUp(e: KeyboardEvent): void {
    if (e.key === 'Shift') {
      this.shift = false;
      this.refreshCursor();
    }
  }

  private refreshCursor(): void {
    if (this.raw) {
      this.snap = this.computeSnap(this.raw, new Set());
      this.requestRender();
    }
  }

  private commitTypedLength(): void {
    const L = parseFloat(this.typed);
    this.typed = '';
    const last = this.draft[this.draft.length - 1];
    const target = this.snap?.p ?? this.raw;
    if (!last || !target || !(L > 0)) return;
    const d = norm(sub(target, last));
    if (d.x === 0 && d.y === 0) return;
    this.placePoint(add(last, scale(d, L)));
  }

  // ---------- snapping ----------

  private gridIntersections(): Vec2[] {
    const grids = this.store.project.elements.filter((e): e is Grid => e.kind === 'grid');
    const out: Vec2[] = [];
    for (let i = 0; i < grids.length; i++) {
      for (let j = i + 1; j < grids.length; j++) {
        const p = lineIntersection(grids[i].a, grids[i].b, grids[j].a, grids[j].b);
        if (p) out.push(p);
      }
    }
    return out;
  }

  private computeSnap(raw: Vec2, exclude: Set<string>): Snap {
    let p = raw;
    const last = this.draft[this.draft.length - 1];
    const ortho = this.opts.ortho !== this.shift;
    if (ortho && last) {
      p = Math.abs(raw.x - last.x) >= Math.abs(raw.y - last.y) ? { x: raw.x, y: last.y } : { x: last.x, y: raw.y };
    }
    if (this.opts.objectSnap) {
      const tol = 10 / this.scale;
      let best: Snap | null = null;
      let bestD = tol;
      const consider = (q: Vec2, kind: SnapKind) => {
        const d = dist(q, p);
        if (d < bestD) {
          bestD = d;
          best = { p: q, kind };
        }
      };
      for (const el of this.store.project.elements) {
        if (exclude.has(el.id)) continue;
        if (el.levelId !== this.store.activeLevelId && el.kind !== 'grid') continue;
        const pts = snapPoints(el);
        pts.forEach((q, i) => {
          const kind: SnapKind = el.kind === 'column' ? 'center' : el.kind === 'slab' || el.kind === 'room' ? 'vertex' : i === 2 ? 'mid' : 'end';
          if (el.kind === 'grid' && i < 2) return;
          consider(q, kind);
        });
      }
      for (const q of this.gridIntersections()) consider(q, 'int');
      if (this.opts.cad && tol < 3) for (const q of this.underlaySnaps(p, tol)) consider(q.p, q.kind);
      for (const q of this.draft) consider(q, 'vertex');
      if (best) {
        const b = best as Snap;
        // Keep the ortho constraint when snapping to something off-axis.
        if (ortho && last) {
          const horiz = p.y === last.y;
          return { p: horiz ? { x: b.p.x, y: last.y } : { x: last.x, y: b.p.y }, kind: b.kind };
        }
        return b;
      }
    }
    const s = this.opts.snapStep;
    if (s > 0) {
      if (ortho && last) {
        return p.y === last.y ? { p: { x: last.x + round(p.x - last.x, s), y: last.y }, kind: 'step' } : { p: { x: last.x, y: last.y + round(p.y - last.y, s) }, kind: 'step' };
      }
      return { p: { x: round(p.x, s), y: round(p.y, s) }, kind: 'step' };
    }
    return { p, kind: 'step' };
  }

  // ---------- CAD underlays ----------

  private underlayCache = new WeakMap<Underlay, { path: Path2D; cells: Map<string, { p: Vec2; kind: SnapKind }[]> }>();

  private underlayData(u: Underlay) {
    let c = this.underlayCache.get(u);
    if (c) return c;
    const path = new Path2D();
    const cells = new Map<string, { p: Vec2; kind: SnapKind }[]>();
    const add = (x: number, y: number, kind: SnapKind) => {
      const key = `${Math.floor(x / UNDERLAY_CELL)},${Math.floor(y / UNDERLAY_CELL)}`;
      let list = cells.get(key);
      if (!list) cells.set(key, (list = []));
      list.push({ p: { x, y }, kind });
    };
    for (const pa of u.paths) {
      const n = pa.pts.length / 2;
      path.moveTo(pa.pts[0], pa.pts[1]);
      for (let i = 1; i < n; i++) path.lineTo(pa.pts[i * 2], pa.pts[i * 2 + 1]);
      if (pa.closed) path.closePath();
      // endpoints of each straight segment; midpoints only for long ones (not arc facets)
      for (let i = 0; i < n; i++) add(pa.pts[i * 2], pa.pts[i * 2 + 1], 'end');
      for (let i = 0; i < n - 1 + (pa.closed ? 1 : 0); i++) {
        const j = (i + 1) % n;
        const ax = pa.pts[i * 2];
        const ay = pa.pts[i * 2 + 1];
        const bx = pa.pts[j * 2];
        const by = pa.pts[j * 2 + 1];
        if (n <= 5 || Math.hypot(bx - ax, by - ay) > 0.3) add((ax + bx) / 2, (ay + by) / 2, 'mid');
      }
    }
    c = { path, cells };
    this.underlayCache.set(u, c);
    return c;
  }

  private visibleUnderlays(): Underlay[] {
    return (this.store.project.underlays ?? []).filter((u) => u.visible && u.levelId === this.store.activeLevelId);
  }

  private underlaySnaps(p: Vec2, tol: number): { p: Vec2; kind: SnapKind }[] {
    const out: { p: Vec2; kind: SnapKind }[] = [];
    for (const u of this.visibleUnderlays()) {
      const { cells } = this.underlayData(u);
      for (let cx = Math.floor((p.x - tol) / UNDERLAY_CELL); cx <= Math.floor((p.x + tol) / UNDERLAY_CELL); cx++) {
        for (let cy = Math.floor((p.y - tol) / UNDERLAY_CELL); cy <= Math.floor((p.y + tol) / UNDERLAY_CELL); cy++) {
          const list = cells.get(`${cx},${cy}`);
          if (list) out.push(...list);
        }
      }
    }
    return out;
  }

  private contourCache = new WeakMap<Terrain, { key: string; cs: Contour[] }>();

  /** Contours and the building pad, on the lowest level only. */
  private drawTerrain(): void {
    const P = this.store.project;
    const t = terrainOf(P);
    const raw = P.terrain;
    if (!t || !raw || !t.visible) return;
    const lowest = [...P.levels].sort((a, b) => a.elevation - b.elevation)[0];
    if (lowest?.id !== this.store.activeLevelId) return;
    const key = `${t.contourInterval}|${t.padMargin}|${P.elements.length}`;
    let c = this.contourCache.get(raw);
    if (!c || c.key !== key) {
      const pad = padPolygon(P, t.padMargin);
      c = { key, cs: contours(delaunay(t.points), t.contourInterval).map((ct) => ({ ...ct, lines: pad ? clipOutside(ct.lines, pad) : ct.lines })) };
      this.contourCache.set(raw, c);
    }
    const { ctx } = this;
    ctx.save();
    for (const ct of c.cs) {
      ctx.strokeStyle = ct.major ? 'rgba(120,150,80,0.85)' : 'rgba(120,150,80,0.45)';
      ctx.lineWidth = ct.major ? 1.4 : 0.8;
      for (const line of ct.lines) {
        ctx.beginPath();
        line.forEach((p, i) => {
          const q = this.toScreen(p);
          if (i) ctx.lineTo(q.x, q.y);
          else ctx.moveTo(q.x, q.y);
        });
        ctx.stroke();
      }
      if (ct.major || this.scale > 25) {
        ctx.fillStyle = 'rgba(110,140,70,0.95)';
        ctx.font = '10px system-ui, sans-serif';
        for (const line of ct.lines) {
          const p = line[Math.floor(line.length / 2)];
          const q = this.toScreen(p);
          ctx.fillText(ct.z.toFixed(2), q.x + 2, q.y - 2);
        }
      }
    }
    const pad = padPolygon(P, t.padMargin);
    if (pad) {
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = 'rgba(181,140,70,0.9)';
      ctx.lineWidth = 1.2;
      this.pathPoly(pad);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();
  }

  private drawUnderlays(C: ReturnType<PlanView['colors']>): void {
    const list = this.visibleUnderlays();
    if (!this.opts.cad || !list.length) return;
    const { ctx } = this;
    ctx.save();
    // world → screen as a canvas transform
    ctx.setTransform(this.dpr * this.scale, 0, 0, -this.dpr * this.scale, this.dpr * (this.w / 2 - this.center.x * this.scale), this.dpr * (this.h / 2 + this.center.y * this.scale));
    ctx.strokeStyle = C.cad;
    ctx.lineWidth = 1 / this.scale;
    ctx.globalAlpha = 0.9;
    for (const u of list) ctx.stroke(this.underlayData(u).path);
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = C.cad;
    for (const u of list) {
      for (const t of u.texts) {
        const px = t.h * this.scale;
        if (px < 5) continue;
        const q = this.toScreen(t);
        ctx.save();
        ctx.translate(q.x, q.y);
        ctx.rotate((-t.rot * Math.PI) / 180);
        ctx.font = `${Math.min(px, 200).toFixed(1)}px Arial, sans-serif`;
        ctx.fillText(t.s, 0, 0);
        ctx.restore();
      }
    }
    ctx.restore();
  }

  // ---------- pointer handling ----------

  private onWheel(e: WheelEvent): void {
    e.preventDefault();
    const m = this.local(e);
    const before = this.toWorld(m.x, m.y);
    const k = Math.pow(1.0018, -e.deltaY);
    this.scale = Math.max(0.05, Math.min(600, this.scale * k));
    const after = this.toWorld(m.x, m.y);
    this.center = add(this.center, sub(before, after));
    this.requestRender();
  }

  private onDown(e: PointerEvent): void {
    this.canvas.focus();
    this.canvas.setPointerCapture(e.pointerId);
    const m = this.local(e);
    this.shift = e.shiftKey;
    if (e.button === 1 || e.button === 2) {
      this.drag = { type: 'pan', sx: m.x, sy: m.y, cx: this.center.x, cy: this.center.y, moved: false };
      return;
    }
    if (e.button !== 0) return;
    const raw = this.toWorld(m.x, m.y);
    const tool = this.store.tool;

    if (tool === 'select') {
      const grip = this.gripAt(m);
      if (grip) {
        this.drag = { type: 'grip', id: grip.id, key: grip.key, started: false };
        return;
      }
      const hit = hitTest(this.store.project, this.store.activeLevelId, raw, 4 / this.scale);
      if (hit) {
        if (e.shiftKey || e.ctrlKey || e.metaKey) {
          this.store.select([hit.id], true);
          return;
        }
        if (!this.store.selection.has(hit.id)) this.store.select([hit.id]);
        const start = this.computeSnap(raw, new Set(this.store.selection)).p;
        this.drag = { type: 'move', sx: m.x, sy: m.y, start, last: start, ids: [...this.store.selection], started: false };
      } else {
        if (!e.shiftKey) this.store.clearSelection();
        this.drag = { type: 'marquee', sx: m.x, sy: m.y, ex: m.x, ey: m.y };
      }
      return;
    }

    const p = this.computeSnap(raw, new Set()).p;
    this.placePoint(p, raw);
  }

  private onMove(e: PointerEvent): void {
    const m = this.local(e);
    this.shift = e.shiftKey;
    this.raw = this.toWorld(m.x, m.y);
    const d = this.drag;
    if (d?.type === 'pan') {
      if (Math.hypot(m.x - d.sx, m.y - d.sy) > 3) d.moved = true;
      this.center = { x: d.cx - (m.x - d.sx) / this.scale, y: d.cy + (m.y - d.sy) / this.scale };
      this.requestRender();
      return;
    }
    if (d?.type === 'marquee') {
      d.ex = m.x;
      d.ey = m.y;
      this.requestRender();
      return;
    }
    if (d?.type === 'move') {
      if (!d.started && Math.hypot(m.x - d.sx, m.y - d.sy) < 4) return;
      const exclude = new Set(d.ids);
      for (const id of d.ids) for (const op of openingsOf(this.store.project, id)) exclude.add(op.id);
      const p = this.computeSnap(this.raw, exclude);
      this.snap = p;
      if (!d.started) {
        this.store.checkpoint();
        d.started = true;
      }
      const delta = sub(p.p, d.last);
      if (delta.x !== 0 || delta.y !== 0) {
        for (const id of d.ids) {
          const el = this.store.get(id);
          // Openings follow their host wall; move them on their own only if the host isn't moving too.
          if (!el) continue;
          if ((el.kind === 'door' || el.kind === 'window') && d.ids.includes(el.hostId)) continue;
          translateElement(el, delta, this.store.project);
        }
        d.last = p.p;
        this.store.emit('model');
      }
      this.status();
      return;
    }
    if (d?.type === 'grip') {
      const el = this.store.get(d.id);
      if (!el) return;
      const p = this.computeSnap(this.raw, new Set([el.id])).p;
      this.snap = { p, kind: 'step' };
      if (!d.started) {
        this.store.checkpoint();
        d.started = true;
      }
      if ((el.kind === 'wall' || el.kind === 'beam' || el.kind === 'mep' || el.kind === 'grid') && (d.key === 'a' || d.key === 'b')) {
        el[d.key] = p;
        if (el.kind === 'wall') for (const op of openingsOf(this.store.project, el.id)) op.t = clampOpeningT(op.t, op.width, el);
      } else if ((el.kind === 'slab' || el.kind === 'room') && typeof d.key === 'number') {
        el.points[d.key] = p;
      }
      this.store.emit('model');
      this.status();
      return;
    }

    // Hover feedback
    const tool = this.store.tool;
    if (tool === 'select') {
      const hit = hitTest(this.store.project, this.store.activeLevelId, this.raw, 4 / this.scale);
      this.hoverId = hit?.id ?? null;
      this.canvas.style.cursor = this.gripAt(m) ? 'move' : hit ? 'pointer' : 'default';
      this.snap = null;
    } else if (tool === 'door' || tool === 'window') {
      this.hoverId = this.hostWallAt(this.raw)?.id ?? null;
      this.canvas.style.cursor = this.hoverId ? 'copy' : 'not-allowed';
      this.snap = null;
    } else {
      this.canvas.style.cursor = 'crosshair';
      this.snap = this.computeSnap(this.raw, new Set());
    }
    this.status();
    this.requestRender();
  }

  private onUp(e: PointerEvent): void {
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    if (d.type === 'pan' && !d.moved && e.button === 2) {
      // Right click: finish drawing, otherwise clear selection.
      if (this.store.tool === 'slab' || this.store.tool === 'room') this.finishPolygon();
      else if (!this.cancel()) {
        if (this.store.tool !== 'select') this.store.setTool('select');
        else this.store.clearSelection();
      }
      return;
    }
    if (d.type === 'marquee') {
      const crossing = d.ex < d.sx;
      const a = this.toWorld(Math.min(d.sx, d.ex), Math.max(d.sy, d.ey));
      const b = this.toWorld(Math.max(d.sx, d.ex), Math.min(d.sy, d.ey));
      if (Math.abs(d.ex - d.sx) < 4 && Math.abs(d.ey - d.sy) < 4) {
        this.requestRender();
        return;
      }
      const box: BBox = { minX: a.x, minY: a.y, maxX: b.x, maxY: b.y };
      const ids: string[] = [];
      for (const el of this.store.project.elements) {
        if (el.levelId !== this.store.activeLevelId) continue;
        const fp = footprint(el, this.store.project);
        if (!fp) continue;
        const eb = bboxOf(fp);
        const inside = eb.minX >= box.minX && eb.maxX <= box.maxX && eb.minY >= box.minY && eb.maxY <= box.maxY;
        const overlaps = eb.minX <= box.maxX && eb.maxX >= box.minX && eb.minY <= box.maxY && eb.maxY >= box.minY;
        if (crossing ? overlaps : inside) ids.push(el.id);
      }
      this.store.select(ids, e.shiftKey);
      this.requestRender();
      return;
    }
    if ((d.type === 'move' || d.type === 'grip') && d.started) {
      this.snap = null;
      this.onEdit();
    }
  }

  // ---------- tool actions ----------

  private placePoint(p: Vec2, raw: Vec2 = p): void {
    const s = this.store;
    const lvl = s.activeLevel;
    const tool = s.tool;
    const type = tool === 'select' || tool === 'measure' || tool === 'section' ? '' : s.activeType[tool];

    switch (tool) {
      case 'wall':
      case 'beam':
      case 'mep': {
        const last = this.draft[this.draft.length - 1];
        if (last && dist(last, p) > 0.01) {
          const mark = s.nextMark(tool);
          const el = tool === 'wall' ? makeWall(lvl, type, last, p, mark) : tool === 'beam' ? makeBeam(lvl, type, last, p, mark) : makeMep(lvl, type, last, p, mark);
          s.transact((pr) => pr.elements.push(el));
        }
        this.draft = [p];
        break;
      }
      case 'grid': {
        const last = this.draft[0];
        if (last && dist(last, p) > 0.1) {
          const labels = s.project.elements.filter((e): e is Grid => e.kind === 'grid').map((g) => g.label);
          const vertical = Math.abs(p.x - last.x) < Math.abs(p.y - last.y);
          const g = makeGrid(last, p, nextGridLabel(labels, vertical));
          s.transact((pr) => pr.elements.push(g));
          this.draft = [];
        } else {
          this.draft = [p];
        }
        break;
      }
      case 'section': {
        const last = this.draft[0];
        if (last && dist(last, p) > 0.5) {
          const current = sectionsOf(s.project);
          const label = nextSectionLabel(current.map((c) => c.label));
          s.transact((pr) => (pr.sections = [...current, { id: uid(), label, a: last, b: p }]));
          this.draft = [];
          this.status(`Section ${label}-${label} added — it is in Publish drawings`);
          this.requestRender();
          return;
        }
        this.draft = [p];
        break;
      }
      case 'slab':
      case 'room': {
        if (this.draft.length >= 3 && dist(this.draft[0], p) * this.scale < 10) {
          this.finishPolygon();
          return;
        }
        this.draft.push(p);
        break;
      }
      case 'column': {
        const el = makeColumn(lvl, type, p, s.nextMark('column'));
        s.transact((pr) => pr.elements.push(el));
        break;
      }
      case 'door':
      case 'window': {
        const host = this.hostWallAt(raw);
        if (!host) {
          this.status('Pick a wall to host the ' + tool);
          return;
        }
        const t = segmentDistance(raw, host.a, host.b).t;
        const el = tool === 'door' ? makeOpening('door', host, type, t, s.nextMark('door')) : makeOpening('window', host, type, t, s.nextMark('window'));
        s.transact((pr) => pr.elements.push(el));
        break;
      }
      case 'measure': {
        if (this.measure.length !== 1) this.measure = [p];
        else this.measure.push(p);
        break;
      }
    }
    this.requestRender();
    this.status();
  }

  finishPolygon(): void {
    const tool = this.store.tool;
    if (tool !== 'slab' && tool !== 'room') return;
    const pts = this.draft.filter((p, i, a) => i === 0 || dist(p, a[i - 1]) > 0.01);
    if (pts.length > 1 && dist(pts[0], pts[pts.length - 1]) < 0.01) pts.pop();
    this.draft = [];
    if (pts.length < 3 || polygonArea(pts) < 0.01) {
      this.requestRender();
      return;
    }
    const s = this.store;
    const lvl = s.activeLevel;
    if (tool === 'slab') {
      const el = makeSlab(lvl, s.activeType.slab, pts, s.nextMark('slab'));
      s.transact((p) => p.elements.push(el));
    } else {
      const n = s.project.elements.filter((e) => e.kind === 'room' && e.levelId === lvl.id).length + 1;
      const lvlNo = parseInt(lvl.name.replace(/\D/g, ''), 10) || 0;
      const el = makeRoom(lvl, pts, 'Room', `${lvlNo}${String(n).padStart(2, '0')}`);
      s.transact((p) => p.elements.push(el));
      s.select([el.id]);
    }
    this.status();
  }

  private hostWallAt(p: Vec2): Wall | null {
    let best: Wall | null = null;
    let bestD = Infinity;
    for (const el of this.store.project.elements) {
      if (el.kind !== 'wall' || el.levelId !== this.store.activeLevelId) continue;
      const d = segmentDistance(p, el.a, el.b).d;
      if (d <= el.thickness / 2 + 8 / this.scale && d < bestD) {
        bestD = d;
        best = el;
      }
    }
    return best;
  }

  private grips(): { id: string; key: 'a' | 'b' | number; p: Vec2 }[] {
    const sel = this.store.selected();
    if (sel.length !== 1) return [];
    const el = sel[0];
    if (el.kind === 'wall' || el.kind === 'beam' || el.kind === 'mep' || el.kind === 'grid') return [{ id: el.id, key: 'a', p: el.a }, { id: el.id, key: 'b', p: el.b }];
    if (el.kind === 'slab' || el.kind === 'room') return el.points.map((p, i) => ({ id: el.id, key: i, p }));
    return [];
  }

  private gripAt(m: Vec2): { id: string; key: 'a' | 'b' | number } | null {
    for (const g of this.grips()) {
      const s = this.toScreen(g.p);
      if (Math.abs(s.x - m.x) <= 6 && Math.abs(s.y - m.y) <= 6) return g;
    }
    return null;
  }

  // ---------- status ----------

  private status(msg?: string): void {
    const p = this.snap?.p ?? this.raw ?? { x: 0, y: 0 };
    const tool = this.store.tool;
    const n = this.draft.length;
    const hints: Record<string, string> = {
      select: 'Click to select · Shift+click to add · Drag to move · Drag empty space: window (→) / crossing (←) selection',
      wall: n ? 'Click next point · type a length + Enter · Shift = ortho · Esc/right-click to finish' : 'Click the start point of the wall',
      beam: n ? 'Click next point · type a length + Enter · Esc to finish' : 'Click the start point of the beam',
      mep: n ? 'Click next point of the run · type a length + Enter · Esc to finish' : 'Click the start point of the duct / pipe run (pick the type in Type selector)',
      grid: n ? 'Click the end point of the grid line' : 'Click the start point of the grid line',
      section: n ? 'Click the end point — the section looks to the left of the line you draw' : 'Click the start point of the section line',
      slab: n ? `${n} point(s) · click the first point, double-click or Enter to close the boundary` : 'Click the first corner of the floor boundary',
      room: n ? `${n} point(s) · click the first point, double-click or Enter to close the room` : 'Click the first corner of the room',
      column: 'Click to place a column (snaps to grid intersections)',
      door: 'Click on a wall to place a door',
      window: 'Click on a wall to place a window',
      measure: this.measure.length === 1 ? 'Click the second point' : 'Click two points to measure a distance',
    };
    let hint = msg ?? hints[tool] ?? '';
    if (this.typed) hint = `Length: ${this.typed} m — press Enter`;
    this.onStatus({ x: p.x, y: p.y, hint, snap: this.snap ? SNAP_LABEL[this.snap.kind] : '' });
  }

  // ---------- rendering ----------

  private colors() {
    const cs = getComputedStyle(document.documentElement);
    const g = (n: string) => cs.getPropertyValue(n).trim();
    return {
      bg: g('--plan-bg'), grid: g('--plan-grid'), gridMajor: g('--plan-grid-major'), ink: g('--plan-ink'),
      cut: g('--plan-cut'), dim: g('--plan-dim'), sel: g('--plan-select'), annot: g('--plan-annot'), accent: g('--accent'), cad: g('--plan-cad') || '#8a7fd0',
      panel: g('--panel'), text: g('--text'),
    };
  }

  render(): void {
    const { ctx } = this;
    if (this.w === 0) return;
    const C = this.colors();
    const s = this.store;
    const P = s.project;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = C.bg;
    ctx.fillRect(0, 0, this.w, this.h);
    this.drawBackgroundGrid(C);

    const lvlId = s.activeLevelId;
    const onLevel = P.elements.filter((e) => e.levelId === lvlId);

    this.drawUnderlays(C);
    this.drawTerrain();

    // Underlay: level below, faint.
    if (this.opts.underlay) {
      const below = s.levelBelow(lvlId);
      if (below) {
        ctx.save();
        ctx.globalAlpha = 0.22;
        ctx.strokeStyle = C.dim;
        ctx.lineWidth = 1;
        for (const el of P.elements) {
          if (el.levelId !== below.id || (el.kind !== 'wall' && el.kind !== 'column')) continue;
          this.pathPoly(footprint(el, P)!);
          ctx.stroke();
        }
        ctx.restore();
      }
    }

    // Floors
    for (const el of onLevel) {
      if (el.kind !== 'slab') continue;
      this.pathPoly(el.points);
      ctx.fillStyle = this.alpha(P.materials[el.material]?.color ?? '#999', 0.1);
      ctx.fill();
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = C.dim;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Rooms
    for (const el of onLevel) {
      if (el.kind !== 'room') continue;
      this.pathPoly(el.points);
      ctx.fillStyle = this.alpha(C.accent, 0.06);
      ctx.fill();
    }

    // Beams (above the cut plane: hidden lines)
    for (const el of onLevel) {
      if (el.kind !== 'beam') continue;
      const fp = footprint(el, P)!;
      ctx.setLineDash([8, 4]);
      ctx.strokeStyle = C.dim;
      ctx.lineWidth = 1;
      this.line(fp[0], fp[1]);
      this.line(fp[2], fp[3]);
      ctx.setLineDash([]);
    }

    // MEP (ducts as bands, pipes as thick lines, in system colours)
    for (const el of onLevel) {
      if (el.kind !== 'mep') continue;
      const col = systemColor(el.system);
      if (el.service === 'duct' || el.width * this.scale > 5) {
        this.pathPoly(footprint(el, P)!);
        ctx.fillStyle = this.alpha(col, 0.28);
        ctx.fill();
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.2;
        ctx.stroke();
        if (el.shape === 'round' || el.service === 'pipe') {
          ctx.setLineDash([2, 3]);
          this.line(el.a, el.b);
          ctx.setLineDash([]);
        }
      } else {
        ctx.strokeStyle = col;
        ctx.lineWidth = Math.max(2, el.width * this.scale);
        this.line(el.a, el.b);
      }
    }

    // Grids
    for (const el of P.elements) if (el.kind === 'grid') this.drawGrid(el, C);
    if (this.opts.sections || s.tool === 'section') for (const sec of sectionsOf(P)) this.drawSection(sec.a, sec.b, sec.label, C);

    // Walls (cut) with openings
    for (const el of onLevel) if (el.kind === 'wall') this.drawWall(el, C);

    // Columns (cut)
    for (const el of onLevel) {
      if (el.kind !== 'column') continue;
      if (el.shape === 'round') {
        const c = this.toScreen(el.pos);
        ctx.beginPath();
        ctx.arc(c.x, c.y, (el.width / 2) * this.scale, 0, Math.PI * 2);
      } else {
        this.pathPoly(footprint(el, P)!);
      }
      ctx.fillStyle = P.materials[el.material]?.color ?? '#888';
      ctx.fill();
      ctx.strokeStyle = C.ink;
      ctx.lineWidth = 1.4;
      ctx.stroke();
      if (el.shape === 'rect' && this.scale > 12) {
        const fp = footprint(el, P)!;
        ctx.lineWidth = 0.7;
        this.line(fp[0], fp[2]);
        this.line(fp[1], fp[3]);
      }
    }

    // Room tags
    for (const el of onLevel) if (el.kind === 'room') this.drawRoomTag(el.points, el.name, el.number, C);

    // Hover + selection highlight
    const highlight = (el: Element, color: string, width: number) => {
      if (el.kind === 'grid') {
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        this.line(el.a, el.b);
        return;
      }
      const fp = footprint(el, P);
      if (!fp) return;
      this.pathPoly(fp);
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.stroke();
      ctx.fillStyle = this.alpha(color, 0.18);
      ctx.fill();
    };
    if (this.hoverId && !s.selection.has(this.hoverId)) {
      const el = s.get(this.hoverId);
      if (el) highlight(el, this.alpha(C.sel, 0.6), 1.5);
    }
    for (const el of s.selected()) {
      if (el.levelId !== lvlId && el.kind !== 'grid') continue;
      highlight(el, C.sel, 2);
      if (el.kind === 'wall' || el.kind === 'beam' || el.kind === 'mep') this.dimension(el.a, el.b, el.kind === 'wall' ? el.thickness / 2 + 0.6 : el.width / 2 + 0.6, C);
    }
    for (const g of this.grips()) {
      const q = this.toScreen(g.p);
      ctx.fillStyle = C.bg;
      ctx.strokeStyle = C.sel;
      ctx.lineWidth = 1.5;
      ctx.fillRect(q.x - 4.5, q.y - 4.5, 9, 9);
      ctx.strokeRect(q.x - 4.5, q.y - 4.5, 9, 9);
    }

    this.drawPreview(C);

    // Measure
    if (this.measure.length) {
      const a = this.measure[0];
      const b = this.measure[1] ?? (this.store.tool === 'measure' ? this.snap?.p : undefined);
      if (b) this.dimension(a, b, 0, C, C.annot, true);
    }

    // Snap marker
    if (this.snap && this.snap.kind !== 'step') {
      const q = this.toScreen(this.snap.p);
      ctx.strokeStyle = C.annot;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      if (this.snap.kind === 'mid') {
        ctx.moveTo(q.x, q.y - 7);
        ctx.lineTo(q.x + 7, q.y + 5);
        ctx.lineTo(q.x - 7, q.y + 5);
        ctx.closePath();
      } else if (this.snap.kind === 'int') {
        ctx.moveTo(q.x - 6, q.y - 6);
        ctx.lineTo(q.x + 6, q.y + 6);
        ctx.moveTo(q.x + 6, q.y - 6);
        ctx.lineTo(q.x - 6, q.y + 6);
      } else if (this.snap.kind === 'center') {
        ctx.arc(q.x, q.y, 6, 0, Math.PI * 2);
      } else {
        ctx.rect(q.x - 6, q.y - 6, 12, 12);
      }
      ctx.stroke();
    }

    // Marquee
    if (this.drag?.type === 'marquee') {
      const d = this.drag;
      const crossing = d.ex < d.sx;
      ctx.fillStyle = this.alpha(crossing ? '#3fb67a' : C.sel, 0.1);
      ctx.strokeStyle = crossing ? '#3fb67a' : C.sel;
      ctx.setLineDash(crossing ? [5, 3] : []);
      ctx.lineWidth = 1;
      ctx.fillRect(d.sx, d.sy, d.ex - d.sx, d.ey - d.sy);
      ctx.strokeRect(d.sx, d.sy, d.ex - d.sx, d.ey - d.sy);
      ctx.setLineDash([]);
    }

    this.drawScaleBar(C);
  }

  private drawBackgroundGrid(C: ReturnType<PlanView['colors']>): void {
    const { ctx } = this;
    const a = this.toWorld(0, this.h);
    const b = this.toWorld(this.w, 0);
    // keep minor lines at least ~8 px apart at any zoom
    let step = this.scale > 40 ? 1 : this.scale > 8 ? 5 : 10;
    while (step * this.scale < 8) step *= 10;
    const major = step * 5;
    for (const [s, color] of [[step, C.grid], [major, C.gridMajor]] as const) {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = Math.floor(a.x / s) * s; x <= b.x; x += s) {
        const q = this.toScreen({ x, y: 0 });
        ctx.moveTo(Math.round(q.x) + 0.5, 0);
        ctx.lineTo(Math.round(q.x) + 0.5, this.h);
      }
      for (let y = Math.floor(a.y / s) * s; y <= b.y; y += s) {
        const q = this.toScreen({ x: 0, y });
        ctx.moveTo(0, Math.round(q.y) + 0.5);
        ctx.lineTo(this.w, Math.round(q.y) + 0.5);
      }
      ctx.stroke();
    }
  }

  private drawWall(el: Wall, C: ReturnType<PlanView['colors']>): void {
    const { ctx } = this;
    const P = this.store.project;
    const d = wallDir(el);
    const n = scale(perp(d), el.thickness / 2);
    const color = P.materials[el.material]?.color ?? '#999';
    const ops = openingsOf(P, el.id);
    for (const pc of wallPieces(el, ops)) {
      if (pc.opening) continue;
      const a = add(el.a, scale(d, pc.s0));
      const b = add(el.a, scale(d, pc.s1));
      this.pathPoly([add(a, n), add(b, n), sub(b, n), sub(a, n)]);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.strokeStyle = C.ink;
      ctx.lineWidth = 1.3;
      ctx.stroke();
    }
    if (el.material === 'glass') {
      ctx.strokeStyle = C.ink;
      ctx.lineWidth = 0.8;
      this.line(el.a, el.b);
    }
    for (const op of ops) this.drawOpening(op, el, C);
  }

  private drawOpening(op: Opening, host: Wall, C: ReturnType<PlanView['colors']>): void {
    const { ctx } = this;
    const d = wallDir(host);
    const [s0, s1] = openingInterval(op, host);
    const a = add(host.a, scale(d, s0));
    const b = add(host.a, scale(d, s1));
    const n = scale(perp(d), host.thickness / 2);
    const side = op.flip ? -1 : 1;
    ctx.strokeStyle = C.ink;
    ctx.lineWidth = 1;
    // jambs
    this.line(add(a, n), sub(a, n));
    this.line(add(b, n), sub(b, n));
    if (op.kind === 'window') {
      this.line(add(a, n), add(b, n));
      this.line(sub(a, n), sub(b, n));
      const g = scale(n, 0.15);
      ctx.strokeStyle = '#5aa9e6';
      this.line(add(a, g), add(b, g));
      this.line(sub(a, g), sub(b, g));
      return;
    }
    const fam = op.familyId;
    const nrm = scale(perp(d), side);
    const face = add(a, scale(n, side));
    const faceB = add(b, scale(n, side));
    if (fam.includes('sliding')) {
      const mid = add(host.a, scale(d, (s0 + s1) / 2));
      const k = scale(n, 0.35);
      ctx.lineWidth = 2;
      this.line(add(a, k), add(add(mid, scale(d, 0.1)), k));
      this.line(sub(add(mid, scale(d, -0.1)), k), sub(b, k));
      return;
    }
    const leaves: [Vec2, Vec2][] = fam.includes('double')
      ? [[face, add(face, scale(d, (s1 - s0) / 2))], [faceB, add(faceB, scale(d, -(s1 - s0) / 2))]]
      : [[face, faceB]];
    for (const [hinge, closed] of leaves) {
      const w = dist(hinge, closed);
      const open = add(hinge, scale(nrm, w));
      ctx.lineWidth = 1.8;
      this.line(hinge, open);
      ctx.lineWidth = 0.8;
      const h = this.toScreen(hinge);
      const angOpen = Math.atan2(-(open.y - hinge.y), open.x - hinge.x);
      const angClosed = Math.atan2(-(closed.y - hinge.y), closed.x - hinge.x);
      let delta = angClosed - angOpen;
      while (delta > Math.PI) delta -= Math.PI * 2;
      while (delta < -Math.PI) delta += Math.PI * 2;
      ctx.beginPath();
      ctx.arc(h.x, h.y, w * this.scale, angOpen, angClosed, delta < 0);
      ctx.stroke();
    }
  }

  /** Section line: dash-dot line, bubbles with the label and arrows in the view direction. */
  private drawSection(a: Vec2, b: Vec2, label: string, C: ReturnType<PlanView['colors']>, preview = false): void {
    const { ctx } = this;
    if (dist(a, b) < 0.01) return;
    const u = norm(sub(b, a));
    const v = perp(u);
    ctx.save();
    ctx.strokeStyle = preview ? C.sel : C.annot;
    ctx.fillStyle = preview ? C.sel : C.annot;
    ctx.lineWidth = 1.4;
    ctx.setLineDash([14, 4, 3, 4]);
    this.line(a, b);
    ctx.setLineDash([]);
    for (const end of [a, b]) {
      const q = this.toScreen(end);
      const r = 11;
      ctx.beginPath();
      ctx.arc(q.x, q.y, r, 0, Math.PI * 2);
      ctx.stroke();
      // arrow: triangle pointing along v (screen y is flipped)
      const tip = { x: q.x + v.x * r * 2.1, y: q.y - v.y * r * 2.1 };
      const s1 = { x: q.x + u.x * r * 0.9, y: q.y - u.y * r * 0.9 };
      const s2 = { x: q.x - u.x * r * 0.9, y: q.y + u.y * r * 0.9 };
      ctx.beginPath();
      ctx.moveTo(tip.x, tip.y);
      ctx.lineTo(s1.x, s1.y);
      ctx.lineTo(s2.x, s2.y);
      ctx.closePath();
      ctx.globalAlpha = 0.85;
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.fillStyle = C.bg;
      ctx.beginPath();
      ctx.arc(q.x, q.y, r - 1, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = preview ? C.sel : C.annot;
      ctx.font = '600 12px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, q.x, q.y + 0.5);
    }
    ctx.restore();
  }

  private drawGrid(el: Grid, C: ReturnType<PlanView['colors']>): void {
    const { ctx } = this;
    ctx.strokeStyle = C.annot;
    ctx.lineWidth = 1;
    ctx.setLineDash([16, 4, 3, 4]);
    const d = norm(sub(el.b, el.a));
    const r = 11 / this.scale;
    this.line(add(el.a, scale(d, r)), sub(el.b, scale(d, r)));
    ctx.setLineDash([]);
    for (const end of [el.a, el.b]) {
      const q = this.toScreen(end);
      ctx.beginPath();
      ctx.arc(q.x, q.y, 11, 0, Math.PI * 2);
      ctx.fillStyle = C.bg;
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = C.annot;
      ctx.font = '600 11px Inter, system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(el.label, q.x, q.y + 0.5);
    }
  }

  private drawRoomTag(points: Vec2[], name: string, number: string, C: ReturnType<PlanView['colors']>): void {
    if (this.scale < 6) return;
    const { ctx } = this;
    const c = this.toScreen(polygonCentroid(points));
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = C.ink;
    ctx.font = '600 12px Inter, system-ui, sans-serif';
    ctx.fillText(name.toUpperCase(), c.x, c.y - 8);
    ctx.font = '11px Inter, system-ui, sans-serif';
    ctx.fillStyle = C.dim;
    ctx.fillText(`${number}  ·  ${polygonArea(points).toFixed(1)} m²`, c.x, c.y + 8);
  }

  private drawPreview(C: ReturnType<PlanView['colors']>): void {
    const { ctx } = this;
    const s = this.store;
    const tool = s.tool;
    const p = this.snap?.p;
    if (!p && tool !== 'door' && tool !== 'window') return;

    if ((tool === 'wall' || tool === 'beam' || tool === 'mep' || tool === 'grid') && this.draft.length && p) {
      const a = this.draft[this.draft.length - 1];
      const fam = familyById(s.activeType[tool]);
      const width = tool === 'wall' ? Number(fam?.params.thickness ?? 0.2) : tool === 'beam' || tool === 'mep' ? Number(fam?.params.width ?? 0.3) : 0;
      ctx.strokeStyle = C.sel;
      ctx.fillStyle = this.alpha(C.sel, 0.2);
      ctx.lineWidth = 1.2;
      if (width > 0 && dist(a, p) > 0.01) {
        const d = norm(sub(p, a));
        const n = scale(perp(d), width / 2);
        this.pathPoly([add(a, n), add(p, n), sub(p, n), sub(a, n)]);
        ctx.fill();
        ctx.stroke();
      }
      ctx.setLineDash([4, 3]);
      this.line(a, p);
      ctx.setLineDash([]);
      this.dimension(a, p, width / 2 + 0.6, C, C.sel);
    }
    if (tool === 'section' && this.draft.length && p) {
      this.drawSection(this.draft[0], p, nextSectionLabel(sectionsOf(s.project).map((c) => c.label)), C, true);
    }
    if ((tool === 'slab' || tool === 'room') && this.draft.length) {
      const pts = p ? [...this.draft, p] : this.draft;
      this.pathPoly(pts);
      ctx.fillStyle = this.alpha(C.sel, 0.12);
      ctx.fill();
      ctx.strokeStyle = C.sel;
      ctx.setLineDash([5, 3]);
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.setLineDash([]);
      if (p) this.dimension(this.draft[this.draft.length - 1], p, 0.4, C, C.sel);
      for (const q of this.draft) {
        const sq = this.toScreen(q);
        ctx.fillStyle = C.sel;
        ctx.fillRect(sq.x - 3, sq.y - 3, 6, 6);
      }
    }
    if (tool === 'column' && p) {
      const fam = familyById(s.activeType.column);
      const w = Number(fam?.params.width ?? 0.4);
      const dd = Number(fam?.params.depth ?? 0.4);
      const q = this.toScreen(p);
      ctx.strokeStyle = C.sel;
      ctx.fillStyle = this.alpha(C.sel, 0.25);
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      if (fam?.params.shape === 'round') ctx.arc(q.x, q.y, (w / 2) * this.scale, 0, Math.PI * 2);
      else ctx.rect(q.x - (w / 2) * this.scale, q.y - (dd / 2) * this.scale, w * this.scale, dd * this.scale);
      ctx.fill();
      ctx.stroke();
    }
    if ((tool === 'door' || tool === 'window') && this.raw) {
      const host = this.hostWallAt(this.raw);
      if (host) {
        const fam = familyById(s.activeType[tool]);
        const width = Number(fam?.params.width ?? 0.9);
        const t = clampOpeningT(segmentDistance(this.raw, host.a, host.b).t, width, host);
        const center = add(host.a, scale(wallDir(host), t * wallLength(host)));
        const d = wallDir(host);
        const a = add(center, scale(d, -width / 2));
        const b = add(center, scale(d, width / 2));
        const n = scale(perp(d), host.thickness / 2 + 0.05);
        this.pathPoly([add(a, n), add(b, n), sub(b, n), sub(a, n)]);
        ctx.fillStyle = this.alpha(C.sel, 0.35);
        ctx.strokeStyle = C.sel;
        ctx.lineWidth = 1.5;
        ctx.fill();
        ctx.stroke();
        // distances to wall ends
        const L = wallLength(host);
        this.label(`${(t * L - width / 2).toFixed(2)}`, this.toScreen(lerpPt(host.a, a, 0.5)), C, C.sel);
        this.label(`${(L - t * L - width / 2).toFixed(2)}`, this.toScreen(lerpPt(b, host.b, 0.5)), C, C.sel);
      }
    }
  }

  private dimension(a: Vec2, b: Vec2, offset: number, C: ReturnType<PlanView['colors']>, color?: string, showAngle = false): void {
    const { ctx } = this;
    const L = dist(a, b);
    if (L < 0.01) return;
    const d = norm(sub(b, a));
    const n = scale(perp(d), offset);
    const a2 = add(a, n);
    const b2 = add(b, n);
    ctx.strokeStyle = color ?? C.dim;
    ctx.lineWidth = 1;
    this.line(a2, b2);
    if (offset) {
      this.line(a, add(a2, scale(norm(n), 0.15)));
      this.line(b, add(b2, scale(norm(n), 0.15)));
    }
    for (const q of [a2, b2]) {
      const sq = this.toScreen(q);
      ctx.beginPath();
      ctx.moveTo(sq.x - 4, sq.y + 4);
      ctx.lineTo(sq.x + 4, sq.y - 4);
      ctx.stroke();
    }
    let text = `${L.toFixed(3)} m`;
    if (showAngle) {
      const ang = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
      text += `  ∠ ${ang.toFixed(1)}°`;
    }
    this.label(text, this.toScreen(lerpPt(a2, b2, 0.5)), C, color);
  }

  private label(text: string, at: Vec2, C: ReturnType<PlanView['colors']>, color?: string): void {
    const { ctx } = this;
    ctx.font = '11px Inter, system-ui, sans-serif';
    const w = ctx.measureText(text).width + 10;
    ctx.fillStyle = C.panel;
    ctx.strokeStyle = color ?? C.dim;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(at.x - w / 2, at.y - 9, w, 18, 4);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = color ?? C.text;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, at.x, at.y + 0.5);
  }

  private drawScaleBar(C: ReturnType<PlanView['colors']>): void {
    const { ctx } = this;
    const target = 100 / this.scale;
    const nice = [0.5, 1, 2, 5, 10, 20, 50, 100].find((n) => n >= target) ?? 100;
    const px = nice * this.scale;
    const x = 16;
    const y = this.h - 18;
    ctx.strokeStyle = C.dim;
    ctx.fillStyle = C.dim;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, y - 4);
    ctx.lineTo(x, y);
    ctx.lineTo(x + px, y);
    ctx.lineTo(x + px, y - 4);
    ctx.stroke();
    ctx.font = '11px Inter, system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillText(`${nice} m`, x + px + 6, y + 2);
  }

  private pathPoly(pts: Vec2[]): void {
    const { ctx } = this;
    ctx.beginPath();
    pts.forEach((p, i) => {
      const q = this.toScreen(p);
      if (i === 0) ctx.moveTo(q.x, q.y);
      else ctx.lineTo(q.x, q.y);
    });
    ctx.closePath();
  }

  private line(a: Vec2, b: Vec2): void {
    const { ctx } = this;
    const p = this.toScreen(a);
    const q = this.toScreen(b);
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
    ctx.lineTo(q.x, q.y);
    ctx.stroke();
  }

  private alpha(color: string, a: number): string {
    if (color.startsWith('#') && color.length === 7) {
      const n = parseInt(color.slice(1), 16);
      return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
    }
    return color;
  }
}

function lerpPt(a: Vec2, b: Vec2, t: number): Vec2 {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}
