// 2D drawing model shared by every drawing output (DXF, PDF, SVG preview).
// Coordinates are model metres; annotation sizes are derived from the print
// scale so text and symbols come out at standard paper sizes.

import type { Vec2 } from './types';

export type Linetype = 'Continuous' | 'DASHED' | 'CENTER' | 'HIDDEN' | 'PHANTOM';

export interface LayerDef {
  name: string;
  /** AutoCAD Color Index. */
  aci: number;
  linetype: Linetype;
  /** Lineweight in 1/100 mm (DXF code 370), e.g. 50 = 0.50 mm. */
  lw: number;
  description: string;
}

/** AIA/NCS-style layer standard with colours, linetypes and pen weights. */
export const LAYERS: Record<string, LayerDef> = Object.fromEntries(
  (
    [
      ['A-WALL', 7, 'Continuous', 50, 'Walls, cut'],
      ['A-WALL-PATT', 8, 'Continuous', 9, 'Wall hatch'],
      ['A-DOOR', 4, 'Continuous', 25, 'Doors and swings'],
      ['A-GLAZ', 5, 'Continuous', 18, 'Windows and glazing'],
      ['A-AREA-IDEN', 7, 'Continuous', 18, 'Room tags'],
      ['A-FLOR-OTLN', 8, 'DASHED', 18, 'Floor slab edges'],
      ['A-ELEV', 7, 'Continuous', 25, 'Elevation / beyond lines'],
      ['A-ELEV-OTLN', 7, 'Continuous', 50, 'Elevation outlines'],
      ['A-ELEV-GRND', 7, 'Continuous', 70, 'Ground line'],
      ['A-SECT-CUT', 7, 'Continuous', 50, 'Section cut lines'],
      ['A-SECT-PATT', 8, 'Continuous', 9, 'Section hatch'],
      ['S-COLS', 1, 'Continuous', 50, 'Structural columns'],
      ['S-COLS-PATT', 8, 'Continuous', 9, 'Column hatch'],
      ['S-BEAM', 3, 'HIDDEN', 25, 'Beams (above cut)'],
      ['S-GRID', 2, 'CENTER', 18, 'Grid lines'],
      ['S-GRID-IDEN', 2, 'Continuous', 25, 'Grid bubbles'],
      ['A-ANNO-DIMS', 6, 'Continuous', 18, 'Dimensions'],
      ['A-ANNO-LEVL', 6, 'Continuous', 18, 'Level datums'],
      ['A-ANNO-SYMB', 6, 'PHANTOM', 35, 'Section marks'],
      ['A-ANNO-TEXT', 7, 'Continuous', 25, 'View titles'],
      ['A-ANNO-TTLB', 7, 'Continuous', 35, 'Sheet border and title block'],
      ['A-ANNO-LOGO', 5, 'Continuous', 35, 'Firm logo'],
      ['A-DOOR-IDEN', 2, 'Continuous', 18, 'Door tags'],
      ['A-GLAZ-IDEN', 2, 'Continuous', 18, 'Window tags'],
      ['A-ANNO-XREF', 8, 'Continuous', 13, 'Imported CAD underlay'],
      ['M-HVAC-DUCT', 4, 'Continuous', 25, 'Ductwork'],
      ['P-PIPE', 6, 'Continuous', 35, 'Piping'],
      ['M-ANNO-TEXT', 4, 'Continuous', 18, 'MEP labels'],
      ['A-ANNO-SCHD', 7, 'Continuous', 18, 'Schedules on sheets'],
      ['C-TOPO-MAJR', 3, 'Continuous', 25, 'Major contours'],
      ['C-TOPO-MINR', 3, 'Continuous', 13, 'Minor contours'],
      ['C-TOPO-TEXT', 3, 'Continuous', 13, 'Contour labels'],
      ['C-PAD', 30, 'DASHED', 25, 'Building pad'],
    ] as const
  ).map(([name, aci, linetype, lw, description]) => [name, { name, aci, linetype, lw, description }]),
);

/** Dash patterns in paper millimetres (positive = dash, negative = gap). */
export const LINETYPES: Record<Exclude<Linetype, 'Continuous'>, { desc: string; pattern: number[] }> = {
  DASHED: { desc: '__ __ __ __', pattern: [3, -1.5] },
  HIDDEN: { desc: '_ _ _ _ _ _', pattern: [1.5, -0.75] },
  CENTER: { desc: '____ _ ____ _', pattern: [8, -1.5, 1.5, -1.5] },
  PHANTOM: { desc: '_____ _ _ _____', pattern: [8, -1.5, 1.5, -1.5, 1.5, -1.5] },
};

export type HatchFill = 'solid' | 'ansi31';

export type Prim =
  | { t: 'line'; l: string; a: Vec2; b: Vec2 }
  | { t: 'poly'; l: string; pts: Vec2[]; closed?: boolean }
  /** Angles in degrees, counter-clockwise from +x. */
  | { t: 'arc'; l: string; c: Vec2; r: number; a0: number; a1: number }
  | { t: 'circle'; l: string; c: Vec2; r: number }
  | { t: 'text'; l: string; p: Vec2; h: number; s: string; align?: 'l' | 'c' | 'r'; valign?: 'b' | 'm'; rot?: number; bold?: boolean }
  /** spacing = hatch line spacing (model units) for ansi31; shade = grey 0..1 for solid. */
  | { t: 'hatch'; l: string; loops: Vec2[][]; fill: HatchFill; spacing?: number; shade?: number }
  | { t: 'insert'; l: string; block: string; p: Vec2; rot: number; sx: number; sy: number }
  /** Aligned dimension between a and b, drawn at the a-b line (already offset). */
  | { t: 'dim'; l: string; a: Vec2; b: Vec2; textH: number; tick: number; text?: string };

export interface Drawing {
  id: string;
  title: string;
  kind: 'plan' | 'elevation' | 'section' | 'schedule';
  /** Print scale denominator (100 = 1:100). */
  scale: number;
  prims: Prim[];
  blocks: Record<string, Prim[]>;
}

// ---------- helpers ----------

export const fmtLen = (m: number): string => String(Math.round(m * 1000));
export const fmtLevel = (m: number): string => `${m >= 0 ? '+' : '-'}${Math.abs(m).toFixed(3)}`;

/** Geometry of a dimension: dimension line, oblique ticks and text. */
export function explodeDim(d: Extract<Prim, { t: 'dim' }>): Prim[] {
  const dx = d.b.x - d.a.x;
  const dy = d.b.y - d.a.y;
  const L = Math.hypot(dx, dy);
  if (L < 1e-9) return [];
  const u = { x: dx / L, y: dy / L };
  let ang = (Math.atan2(u.y, u.x) * 180) / Math.PI;
  // keep text readable (bottom or right side up)
  let n = { x: -u.y, y: u.x };
  if (ang > 90.01 || ang <= -89.99) {
    ang += 180;
    n = { x: u.y, y: -u.x };
  }
  const ext = d.tick * 1.2;
  const tick = (p: Vec2) => {
    const k = d.tick * 0.7;
    const t = { x: (u.x + n.x) * k, y: (u.y + n.y) * k };
    return { t: 'line' as const, l: d.l, a: { x: p.x - t.x, y: p.y - t.y }, b: { x: p.x + t.x, y: p.y + t.y } };
  };
  const mid = { x: (d.a.x + d.b.x) / 2 + n.x * d.textH * 0.4, y: (d.a.y + d.b.y) / 2 + n.y * d.textH * 0.4 };
  return [
    { t: 'line', l: d.l, a: { x: d.a.x - u.x * ext, y: d.a.y - u.y * ext }, b: { x: d.b.x + u.x * ext, y: d.b.y + u.y * ext } },
    tick(d.a),
    tick(d.b),
    { t: 'line', l: d.l, a: { x: d.a.x - n.x * ext, y: d.a.y - n.y * ext }, b: { x: d.a.x + n.x * ext, y: d.a.y + n.y * ext } },
    { t: 'line', l: d.l, a: { x: d.b.x - n.x * ext, y: d.b.y - n.y * ext }, b: { x: d.b.x + n.x * ext, y: d.b.y + n.y * ext } },
    { t: 'text', l: d.l, p: mid, h: d.textH, s: d.text ?? fmtLen(L), align: 'c', valign: 'b', rot: ang },
  ];
}

export interface Xform {
  /** model → target: p' = R(rot)·(S·p) + offset */
  offset: Vec2;
  rot: number; // degrees
  sx: number;
  sy: number;
}

export const IDENTITY: Xform = { offset: { x: 0, y: 0 }, rot: 0, sx: 1, sy: 1 };

export function applyX(x: Xform, p: Vec2): Vec2 {
  const r = (x.rot * Math.PI) / 180;
  const px = p.x * x.sx;
  const py = p.y * x.sy;
  return { x: px * Math.cos(r) - py * Math.sin(r) + x.offset.x, y: px * Math.sin(r) + py * Math.cos(r) + x.offset.y };
}

/** Flattens inserts and dimensions into plain primitives (for PDF/SVG). */
export function flatten(d: Drawing): Prim[] {
  const out: Prim[] = [];
  const visit = (prims: Prim[], x: Xform | null) => {
    for (const p of prims) {
      if (p.t === 'insert') {
        const inner: Xform = { offset: p.p, rot: p.rot, sx: p.sx, sy: p.sy };
        const blk = d.blocks[p.block] ?? [];
        visit(blk.map((q) => transformPrim(q, inner)), x);
      } else if (p.t === 'dim') {
        visit(explodeDim(p), x);
      } else {
        out.push(x ? transformPrim(p, x) : p);
      }
    }
  };
  visit(d.prims, null);
  return out;
}

/** Transforms a primitive; arcs and circles are turned into polylines when mirrored/scaled unevenly. */
export function transformPrim(p: Prim, x: Xform): Prim {
  const T = (q: Vec2) => applyX(x, q);
  const s = Math.abs(x.sx);
  switch (p.t) {
    case 'line':
      return { ...p, a: T(p.a), b: T(p.b) };
    case 'poly':
      return { ...p, pts: p.pts.map(T) };
    case 'circle':
      return { ...p, c: T(p.c), r: p.r * s };
    case 'arc': {
      const pts: Vec2[] = [];
      let a1 = p.a1;
      while (a1 < p.a0) a1 += 360;
      const n = Math.max(6, Math.ceil((a1 - p.a0) / 7.5));
      for (let i = 0; i <= n; i++) {
        const a = ((p.a0 + ((a1 - p.a0) * i) / n) * Math.PI) / 180;
        pts.push(T({ x: p.c.x + p.r * Math.cos(a), y: p.c.y + p.r * Math.sin(a) }));
      }
      return { t: 'poly', l: p.l, pts };
    }
    case 'text':
      return { ...p, p: T(p.p), h: p.h * s, rot: (p.rot ?? 0) + x.rot };
    case 'hatch':
      return { ...p, loops: p.loops.map((l) => l.map(T)), spacing: p.spacing };
    case 'insert':
      return { ...p, p: T(p.p), rot: p.rot + x.rot };
    case 'dim':
      return { ...p, a: T(p.a), b: T(p.b) };
  }
}

export interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function primsBox(prims: Prim[]): Box {
  const b: Box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  const add = (p: Vec2) => {
    b.minX = Math.min(b.minX, p.x);
    b.minY = Math.min(b.minY, p.y);
    b.maxX = Math.max(b.maxX, p.x);
    b.maxY = Math.max(b.maxY, p.y);
  };
  for (const p of prims) {
    switch (p.t) {
      case 'line':
        add(p.a);
        add(p.b);
        break;
      case 'poly':
        p.pts.forEach(add);
        break;
      case 'circle':
      case 'arc':
        add({ x: p.c.x - p.r, y: p.c.y - p.r });
        add({ x: p.c.x + p.r, y: p.c.y + p.r });
        break;
      case 'text': {
        const w = textWidth(p.s, p.h);
        add(p.p);
        add({ x: p.p.x + w * (p.align === 'c' ? 0.5 : p.align === 'r' ? -1 : 1), y: p.p.y + p.h });
        if (p.align === 'c') add({ x: p.p.x - w / 2, y: p.p.y });
        break;
      }
      case 'hatch':
        p.loops.forEach((l) => l.forEach(add));
        break;
      default:
        break;
    }
  }
  return b;
}

export function drawingBox(d: Drawing): Box {
  return primsBox(flatten(d));
}

/** Approximate Helvetica/Arial text width for a given cap height. */
export function textWidth(s: string, h: number): number {
  const em = h / 0.716;
  let w = 0;
  for (const ch of s) {
    if (ch === ' ') w += 0.278;
    else if (/[il.,:;'|!]/.test(ch)) w += 0.25;
    else if (/[mwMW@]/.test(ch)) w += 0.85;
    else if (/[A-Z]/.test(ch)) w += 0.68;
    else if (/[0-9]/.test(ch)) w += 0.556;
    else w += 0.52;
  }
  return w * em;
}
