// Drawing sheets: ISO A-series paper, automatic scale, border, title block and
// north arrow. Paper coordinates are millimetres with the origin bottom-left.

import { applyX, flatten, primsBox, type Drawing, type Prim, type Xform } from './drawing';
import type { ViewSpec } from './views';
import type { Vec2 } from './types';

export const SHEET_SIZES = {
  A0: [1189, 841],
  A1: [841, 594],
  A2: [594, 420],
  A3: [420, 297],
  A4: [297, 210],
} as const;
export type SheetSize = keyof typeof SHEET_SIZES;

export const SCALES = [20, 50, 75, 100, 125, 150, 200, 250, 500, 1000] as const;

export interface TitleInfo {
  firm: string;
  project: string;
  client: string;
  drawnBy: string;
  checkedBy: string;
  revision: string;
  date: string;
  /** Drawing number prefix, e.g. "A-". */
  prefix: string;
}

export interface Sheet {
  size: SheetSize;
  width: number;
  height: number;
  number: string;
  title: string;
  scale: number;
  /** First viewport (kept for single-view callers). */
  view: Drawing;
  /** Model metres → paper millimetres. */
  place: Xform;
  /** Every view on the sheet, all at `scale`. */
  viewports: Viewport[];
  /** Border, title block, north arrow (paper mm). */
  paper: Prim[];
}

export interface Viewport {
  view: Drawing;
  place: Xform;
}

const L = 'A-ANNO-TTLB';

function frameGeometry(size: SheetSize) {
  const [W, H] = SHEET_SIZES[size];
  const left = size === 'A4' ? 15 : 20;
  const m = size === 'A4' ? 7 : 10;
  const tbW = Math.min(180, W - left - m);
  const tbH = size === 'A4' ? 40 : 48;
  return { W, H, left, m, tbW, tbH, area: { x0: left + 6, y0: m + tbH + 6, x1: W - m - 6, y1: H - m - 6 } };
}

/** The largest standard scale at which a view fits the drawing area (and the drawing made at it). */
function bestScale(view: ViewSpec, aw: number, ah: number): { s: number; drawing: Drawing } {
  const fits = (d: Drawing, s: number) => {
    const b = primsBox(flatten(d));
    return ((b.maxX - b.minX) * 1000) / s <= aw && ((b.maxY - b.minY) * 1000) / s <= ah;
  };
  const probe = view.make(100);
  if (probe.kind === 'schedule') return { s: 100, drawing: probe };
  const b = primsBox(flatten(probe));
  const est = Math.max(((b.maxX - b.minX) * 1000) / aw, ((b.maxY - b.minY) * 1000) / ah);
  let i = SCALES.findIndex((c) => c >= est * 0.85);
  if (i < 0) i = SCALES.length - 1;
  let s: number = SCALES[i];
  let drawing = s === 100 ? probe : view.make(s);
  while (!fits(drawing, s) && i < SCALES.length - 1) {
    s = SCALES[++i];
    drawing = view.make(s);
  }
  return { s, drawing };
}

/** Shelf packing in reading order; positions are top-left offsets inside the area. */
function pack(boxes: { w: number; h: number }[], aw: number, ah: number, gap: number): { pos: Vec2[]; w: number; h: number } | null {
  const pos: Vec2[] = [];
  let x = 0, y = 0, rowH = 0, maxW = 0;
  for (const b of boxes) {
    if (b.w > aw + 1e-6) return null;
    if (x > 0 && x + b.w > aw + 1e-6) {
      y += rowH + gap;
      x = 0;
      rowH = 0;
    }
    pos.push({ x, y });
    x += b.w + gap;
    maxW = Math.max(maxW, x - gap);
    rowH = Math.max(rowH, b.h);
  }
  const h = y + rowH;
  return h <= ah + 1e-6 ? { pos, w: maxW, h } : null;
}

const GAP = 15;

function groupTitle(drawings: Drawing[]): string {
  if (drawings.length === 1) return drawings[0].title;
  const names: Record<Drawing['kind'], string> = { plan: 'Floor plans', elevation: 'Elevations', section: 'Sections', schedule: 'Schedules' };
  return [...new Set(drawings.map((d) => names[d.kind]))].join(' & ');
}

/**
 * Lays several views out on one sheet at a common scale (so CAD output stays
 * true to scale). Returns null when they do not fit together.
 * With 'auto' the scale is the coarsest of each view's own best scale.
 */
export function layoutGroup(views: ViewSpec[], size: SheetSize, info: TitleInfo, scale: number | 'auto', number: string, sheetOf: string): Sheet | null {
  const g = frameGeometry(size);
  const aw = g.area.x1 - g.area.x0;
  const ah = g.area.y1 - g.area.y0;
  let s: number;
  let drawn: { s: number; drawing: Drawing }[] | null = null;
  if (scale === 'auto') {
    drawn = views.map((v) => bestScale(v, aw, ah));
    const real = drawn.filter((d) => d.drawing.kind !== 'schedule');
    s = real.length ? Math.max(...real.map((d) => d.s)) : 100;
  } else s = scale;
  const drawings = views.map((v, i) => (drawn && drawn[i].s === s ? drawn[i].drawing : v.make(s)));
  const boxes = drawings.map((d) => {
    const b = primsBox(flatten(d));
    return { b, w: ((b.maxX - b.minX) * 1000) / s, h: ((b.maxY - b.minY) * 1000) / s };
  });
  let layout = pack(boxes, aw, ah, GAP);
  if (!layout) {
    if (views.length > 1) return null;
    layout = { pos: [{ x: 0, y: 0 }], w: boxes[0].w, h: boxes[0].h }; // a single view always gets its sheet
  }
  const f = 1000 / s;
  const ox = g.area.x0 + (aw - layout.w) / 2;
  const oy = g.area.y1 - (ah - layout.h) / 2;
  const viewports: Viewport[] = drawings.map((d, i) => {
    const { b } = boxes[i];
    const p = layout!.pos[i];
    // top-left of the box → (ox + p.x, oy - p.y)
    return { view: d, place: { offset: { x: ox + p.x - b.minX * f, y: oy - p.y - b.maxY * f }, rot: 0, sx: f, sy: f } };
  });
  if (views.length === 1) {
    // Centre a lone view exactly, as before.
    const { b } = boxes[0];
    viewports[0].place.offset = { x: (g.area.x0 + g.area.x1) / 2 - ((b.minX + b.maxX) / 2) * f, y: (g.area.y0 + g.area.y1) / 2 - ((b.minY + b.maxY) / 2) * f };
  }
  const title = groupTitle(drawings);
  const onlyTables = drawings.every((d) => d.kind === 'schedule');
  const paper = sheetFrame(size, info, { title, scale: onlyTables ? '-' : drawings.length > 1 ? `1:${s} (U.N.O.)` : `1:${s}`, number, sheetOf });
  if (drawings.some((d) => d.kind === 'plan')) paper.push(...northArrow({ x: g.area.x1 - 14, y: g.area.y1 - 16 }, 8));
  return { size, width: g.W, height: g.H, number, title, scale: s, view: viewports[0].view, place: viewports[0].place, viewports, paper };
}

/** Lays a view out on a sheet, choosing the largest standard scale that fits. */
export function layoutSheet(view: ViewSpec, size: SheetSize, info: TitleInfo, scale: number | 'auto', number: string, sheetOf: string): Sheet {
  return layoutGroup([view], size, info, scale, number, sheetOf)!;
}

/** Caches a view's drawings per scale (grouping tries many combinations). */
export function memoView(v: ViewSpec): ViewSpec {
  const cache = new Map<number, Drawing>();
  return {
    ...v,
    make: (s) => {
      let d = cache.get(s);
      if (!d) cache.set(s, (d = v.make(s)));
      return d;
    },
  };
}

/** Groups views (in order) so each sheet holds as many as fit at a common scale. Pass memoised views. */
export function groupViews(views: ViewSpec[], size: SheetSize, scale: number | 'auto'): ViewSpec[][] {
  const info: TitleInfo = { firm: '', project: '', client: '', drawnBy: '', checkedBy: '', revision: '', date: '', prefix: '' };
  const groups: ViewSpec[][] = [];
  let cur: ViewSpec[] = [];
  for (const v of views) {
    if (cur.length && layoutGroup([...cur, v], size, info, scale, '', '')) cur.push(v);
    else {
      if (cur.length) groups.push(cur);
      cur = [v];
    }
  }
  if (cur.length) groups.push(cur);
  return groups;
}

function rect(x0: number, y0: number, x1: number, y1: number, l = L): Prim {
  return { t: 'poly', l, pts: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }], closed: true };
}

export function sheetFrame(size: SheetSize, info: TitleInfo, d: { title: string; scale: string; number: string; sheetOf: string }): Prim[] {
  const g = frameGeometry(size);
  const { W, H, left, m, tbW, tbH } = g;
  const out: Prim[] = [rect(left, m, W - m, H - m)];
  // zone ticks on the border (every 50 mm)
  for (let x = left + 50; x < W - m; x += 50) out.push({ t: 'line', l: L, a: { x, y: H - m }, b: { x, y: H - m - 2 } }, { t: 'line', l: L, a: { x, y: m }, b: { x, y: m + 2 } });

  const x0 = W - m - tbW;
  const y0 = m;
  const x1 = W - m;
  const y1 = m + tbH;
  out.push(rect(x0, y0, x1, y1));
  const label = (x: number, y: number, s: string) => out.push({ t: 'text', l: L, p: { x: x + 1.5, y: y - 3 }, h: 1.6, s: s.toUpperCase() });
  const value = (x: number, y: number, s: string, h = 2.8, bold = false) => out.push({ t: 'text', l: L, p: { x: x + 1.5, y: y + 1.8 }, h, s, bold });
  const hline = (y: number, xa = x0, xb = x1) => out.push({ t: 'line', l: L, a: { x: xa, y }, b: { x: xb, y } });
  const vline = (x: number, ya: number, yb: number) => out.push({ t: 'line', l: L, a: { x, y: ya }, b: { x, y: yb } });

  const compact = size === 'A4';
  const rows = compact ? [11, 8, 8, 7, 6] : [14, 9, 9, 8, 8];
  const ys: number[] = [y1];
  for (const r of rows) ys.push(ys[ys.length - 1] - r);
  ys.slice(1, -1).forEach((y) => hline(y));

  // Row 1: logo + firm | project
  const logoW = rows[0];
  out.push(...logo({ x: x0 + logoW / 2 + 1, y: ys[0] - rows[0] / 2 }, rows[0] * 0.42));
  out.push({ t: 'text', l: L, p: { x: x0 + logoW + 3, y: ys[0] - rows[0] * 0.48 }, h: compact ? 3 : 3.6, s: info.firm || 'AFAD BIM', bold: true });
  out.push({ t: 'text', l: L, p: { x: x0 + logoW + 3, y: ys[0] - rows[0] * 0.82 }, h: 1.6, s: 'BUILDING INFORMATION MODELLING' });
  const px = x0 + tbW * 0.48;
  vline(px, ys[1], ys[0]);
  label(px, ys[0], 'Project');
  value(px, ys[1] + rows[0] * 0.15, info.project, compact ? 2.6 : 3.2, true);
  // Row 2: client
  label(x0, ys[1], 'Client');
  value(x0, ys[2], info.client || '-');
  // Row 3: drawing title
  label(x0, ys[2], 'Drawing title');
  value(x0, ys[3], d.title.toUpperCase(), compact ? 2.8 : 3.4, true);
  // Row 4: scale | date | drawn | checked | rev
  const cells4 = [['Scale', d.scale], ['Date', info.date], ['Drawn', info.drawnBy || '-'], ['Checked', info.checkedBy || '-'], ['Rev', info.revision || '-']];
  const w4 = tbW / cells4.length;
  cells4.forEach(([l, v], i) => {
    const cx = x0 + i * w4;
    if (i) vline(cx, ys[4], ys[3]);
    label(cx, ys[3], l);
    value(cx, ys[4], v, 2.4);
  });
  // Row 5: drawing number | size | sheet
  const c5 = [x0, x0 + tbW * 0.55, x0 + tbW * 0.75];
  vline(c5[1], ys[5], ys[4]);
  vline(c5[2], ys[5], ys[4]);
  label(c5[0], ys[4], 'Drawing no.');
  value(c5[0], ys[5] - 0.6, d.number, compact ? 3 : 3.6, true);
  label(c5[1], ys[4], 'Size');
  value(c5[1], ys[5], size, 2.4);
  label(c5[2], ys[4], 'Sheet');
  value(c5[2], ys[5], d.sheetOf, 2.4);
  return out;
}

/** The AFAD hexagon logo as vector strokes. */
export function logo(c: Vec2, r: number): Prim[] {
  const hex = (rad: number) => Array.from({ length: 6 }, (_, i) => {
    const a = ((90 + i * 60) * Math.PI) / 180;
    return { x: c.x + rad * Math.cos(a), y: c.y + rad * Math.sin(a) };
  });
  const outer = hex(r);
  const inner = hex(r * 0.56);
  const l = 'A-ANNO-LOGO';
  return [
    { t: 'poly', l, pts: outer, closed: true },
    { t: 'poly', l, pts: inner, closed: true },
    ...outer.map((p, i) => ({ t: 'line' as const, l, a: p, b: inner[i] })),
    { t: 'text', l, p: { x: c.x, y: c.y }, h: r * 0.62, s: 'A', align: 'c', valign: 'm', bold: true },
  ];
}

export function northArrow(c: Vec2, r: number): Prim[] {
  const l = 'A-ANNO-TEXT';
  return [
    { t: 'circle', l, c, r },
    { t: 'hatch', l, loops: [[{ x: c.x, y: c.y + r * 0.9 }, { x: c.x + r * 0.35, y: c.y - r * 0.6 }, { x: c.x, y: c.y - r * 0.3 }]], fill: 'solid', shade: 0 },
    { t: 'poly', l, pts: [{ x: c.x, y: c.y + r * 0.9 }, { x: c.x + r * 0.35, y: c.y - r * 0.6 }, { x: c.x, y: c.y - r * 0.3 }, { x: c.x - r * 0.35, y: c.y - r * 0.6 }], closed: true },
    { t: 'text', l, p: { x: c.x, y: c.y + r + 1.5 }, h: 3, s: 'N', align: 'c', bold: true },
  ];
}

/** Sheet contents in paper millimetres, ready for PDF/SVG painting. */
export function sheetPaperPrims(sheet: Sheet): { view: Prim[]; paper: Prim[] } {
  const view = sheet.viewports.flatMap((vp) => flatten(vp.view).map((p) => toPaper(p, vp.place, vp.place.sx)));
  return { view, paper: sheet.paper };
}

function toPaper(p: Prim, x: Xform, f: number): Prim {
  const T = (q: Vec2) => applyX(x, q);
  switch (p.t) {
    case 'line':
      return { ...p, a: T(p.a), b: T(p.b) };
    case 'poly':
      return { ...p, pts: p.pts.map(T) };
    case 'circle':
    case 'arc':
      return { ...p, c: T(p.c), r: p.r * f };
    case 'text':
      return { ...p, p: T(p.p), h: p.h * f };
    case 'hatch':
      return { ...p, loops: p.loops.map((l) => l.map(T)), spacing: p.spacing !== undefined ? p.spacing * f : undefined };
    default:
      return p;
  }
}
