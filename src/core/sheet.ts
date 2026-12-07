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
  view: Drawing;
  /** Model metres → paper millimetres. */
  place: Xform;
  /** Border, title block, north arrow (paper mm). */
  paper: Prim[];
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

/** Lays a view out on a sheet, choosing the largest standard scale that fits. */
export function layoutSheet(view: ViewSpec, size: SheetSize, info: TitleInfo, scale: number | 'auto', number: string, sheetOf: string): Sheet {
  const g = frameGeometry(size);
  const aw = g.area.x1 - g.area.x0;
  const ah = g.area.y1 - g.area.y0;
  const fits = (d: Drawing, s: number) => {
    const b = primsBox(flatten(d));
    return ((b.maxX - b.minX) * 1000) / s <= aw && ((b.maxY - b.minY) * 1000) / s <= ah;
  };
  let drawing: Drawing;
  let s: number;
  if (scale === 'auto') {
    const probe = view.make(100);
    const b = primsBox(flatten(probe));
    const est = Math.max(((b.maxX - b.minX) * 1000) / aw, ((b.maxY - b.minY) * 1000) / ah) * 100 / 100;
    let i = SCALES.findIndex((c) => c >= est * 0.85);
    if (i < 0) i = SCALES.length - 1;
    s = SCALES[i];
    drawing = s === 100 ? probe : view.make(s);
    while (!fits(drawing, s) && i < SCALES.length - 1) {
      s = SCALES[++i];
      drawing = view.make(s);
    }
  } else {
    s = scale;
    drawing = view.make(s);
  }
  const b = primsBox(flatten(drawing));
  const f = 1000 / s;
  const cx = (b.minX + b.maxX) / 2;
  const cy = (b.minY + b.maxY) / 2;
  const ax = (g.area.x0 + g.area.x1) / 2;
  const ay = (g.area.y0 + g.area.y1) / 2;
  const place: Xform = { offset: { x: ax - cx * f, y: ay - cy * f }, rot: 0, sx: f, sy: f };
  const paper = sheetFrame(size, info, { title: drawing.title, scale: `1:${s}`, number, sheetOf });
  if (drawing.kind === 'plan') paper.push(...northArrow({ x: g.area.x1 - 14, y: g.area.y1 - 16 }, 8));
  return { size, width: g.W, height: g.H, number, title: drawing.title, scale: s, view: drawing, place, paper };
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
  const f = sheet.place.sx;
  const view = flatten(sheet.view).map((p) => toPaper(p, sheet.place, f));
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
