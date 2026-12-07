import type { Element, Opening, Project, Vec2, Wall } from './types';

export const v = (x: number, y: number): Vec2 => ({ x, y });
export const add = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x + b.x, y: a.y + b.y });
export const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
export const scale = (a: Vec2, s: number): Vec2 => ({ x: a.x * s, y: a.y * s });
export const dot = (a: Vec2, b: Vec2): number => a.x * b.x + a.y * b.y;
export const len = (a: Vec2): number => Math.hypot(a.x, a.y);
export const dist = (a: Vec2, b: Vec2): number => Math.hypot(a.x - b.x, a.y - b.y);
export const lerp = (a: Vec2, b: Vec2, t: number): Vec2 => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
export const norm = (a: Vec2): Vec2 => {
  const l = len(a) || 1;
  return { x: a.x / l, y: a.y / l };
};
/** Left-hand perpendicular. */
export const perp = (a: Vec2): Vec2 => ({ x: -a.y, y: a.x });
export const round = (n: number, step: number): number => Math.round(n / step) * step;

export function segmentDistance(p: Vec2, a: Vec2, b: Vec2): { d: number; t: number; point: Vec2 } {
  const ab = sub(b, a);
  const l2 = dot(ab, ab);
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, dot(sub(p, a), ab) / l2));
  const point = lerp(a, b, t);
  return { d: dist(p, point), t, point };
}

/** Intersection of two infinite lines, or null when parallel. */
export function lineIntersection(a1: Vec2, a2: Vec2, b1: Vec2, b2: Vec2): Vec2 | null {
  const d = (a2.x - a1.x) * (b2.y - b1.y) - (a2.y - a1.y) * (b2.x - b1.x);
  if (Math.abs(d) < 1e-9) return null;
  const t = ((b1.x - a1.x) * (b2.y - b1.y) - (b1.y - a1.y) * (b2.x - b1.x)) / d;
  return lerp(a1, a2, t);
}

export function polygonArea(pts: Vec2[]): number {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    s += a.x * b.y - b.x * a.y;
  }
  return Math.abs(s) / 2;
}

export function polygonPerimeter(pts: Vec2[]): number {
  let s = 0;
  for (let i = 0; i < pts.length; i++) s += dist(pts[i], pts[(i + 1) % pts.length]);
  return s;
}

export function polygonCentroid(pts: Vec2[]): Vec2 {
  let a = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    const f = p.x * q.y - q.x * p.y;
    a += f;
    cx += (p.x + q.x) * f;
    cy += (p.y + q.y) * f;
  }
  if (Math.abs(a) < 1e-9) {
    const n = pts.length || 1;
    return { x: pts.reduce((s, p) => s + p.x, 0) / n, y: pts.reduce((s, p) => s + p.y, 0) / n };
  }
  return { x: cx / (3 * a), y: cy / (3 * a) };
}

export function pointInPolygon(p: Vec2, poly: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

export interface BBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function bboxOf(pts: Vec2[]): BBox {
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const p of pts) {
    b.minX = Math.min(b.minX, p.x);
    b.minY = Math.min(b.minY, p.y);
    b.maxX = Math.max(b.maxX, p.x);
    b.maxY = Math.max(b.maxY, p.y);
  }
  return b;
}

/** Rectangle around a centre-line segment, ordered counter-clockwise. */
export function bandCorners(a: Vec2, b: Vec2, width: number): Vec2[] {
  const n = scale(perp(norm(sub(b, a))), width / 2);
  return [sub(a, n), sub(b, n), add(b, n), add(a, n)];
}

export function rectCorners(c: Vec2, w: number, d: number, rotationDeg: number): Vec2[] {
  const r = (rotationDeg * Math.PI) / 180;
  const ux = { x: Math.cos(r), y: Math.sin(r) };
  const uy = perp(ux);
  const hw = w / 2;
  const hd = d / 2;
  return [
    add(c, add(scale(ux, -hw), scale(uy, -hd))),
    add(c, add(scale(ux, hw), scale(uy, -hd))),
    add(c, add(scale(ux, hw), scale(uy, hd))),
    add(c, add(scale(ux, -hw), scale(uy, hd))),
  ];
}

export const wallLength = (w: { a: Vec2; b: Vec2 }): number => dist(w.a, w.b);
export const wallDir = (w: { a: Vec2; b: Vec2 }): Vec2 => norm(sub(w.b, w.a));

export function openingsOf(project: Project, wallId: string): Opening[] {
  return project.elements.filter(
    (e): e is Opening => (e.kind === 'door' || e.kind === 'window') && e.hostId === wallId,
  );
}

/** Interval [s0, s1] (distance along the host) occupied by an opening. */
export function openingInterval(op: Opening, host: Wall): [number, number] {
  const L = wallLength(host);
  const c = op.t * L;
  return [Math.max(0, c - op.width / 2), Math.min(L, c + op.width / 2)];
}

export function openingCenter(op: Opening, host: Wall): Vec2 {
  return lerp(host.a, host.b, op.t);
}

/**
 * Splits a wall into solid pieces along its length. Each piece is a
 * distance range plus a vertical range (relative to wall base).
 */
export function wallPieces(
  wall: Wall,
  openings: Opening[],
): { s0: number; s1: number; z0: number; z1: number; opening?: Opening }[] {
  const L = wallLength(wall);
  const H = wall.height;
  const sorted = [...openings].sort((p, q) => p.t - q.t);
  const pieces: { s0: number; s1: number; z0: number; z1: number; opening?: Opening }[] = [];
  let cursor = 0;
  for (const op of sorted) {
    const [s0, s1] = openingInterval(op, wall);
    if (s1 <= cursor) continue;
    const start = Math.max(s0, cursor);
    if (start > cursor) pieces.push({ s0: cursor, s1: start, z0: 0, z1: H });
    const sill = Math.max(0, Math.min(H, op.sill));
    const head = Math.max(sill, Math.min(H, op.sill + op.height));
    if (sill > 0) pieces.push({ s0: start, s1, z0: 0, z1: sill, opening: op });
    if (head < H) pieces.push({ s0: start, s1, z0: head, z1: H, opening: op });
    cursor = s1;
  }
  if (cursor < L) pieces.push({ s0: cursor, s1: L, z0: 0, z1: H });
  return pieces;
}

/** Plan footprint polygon of an element, if it has one. */
export function footprint(el: Element, project: Project): Vec2[] | null {
  switch (el.kind) {
    case 'wall':
      return bandCorners(el.a, el.b, el.thickness);
    case 'beam':
    case 'mep':
      return bandCorners(el.a, el.b, el.width);
    case 'column':
      return rectCorners(el.pos, el.width, el.depth, el.rotation);
    case 'slab':
    case 'room':
      return el.points;
    case 'door':
    case 'window': {
      const host = project.elements.find((h) => h.id === el.hostId) as Wall | undefined;
      if (!host) return null;
      const [s0, s1] = openingInterval(el, host);
      const d = wallDir(host);
      return bandCorners(add(host.a, scale(d, s0)), add(host.a, scale(d, s1)), host.thickness + 0.02);
    }
    case 'grid':
      return [el.a, el.b];
  }
}

export function levelElevation(project: Project, levelId: string): number {
  return project.levels.find((l) => l.id === levelId)?.elevation ?? 0;
}

/** Absolute vertical extent [zMin, zMax] of an element. */
export function zRange(el: Element, project: Project): [number, number] {
  const e = levelElevation(project, el.levelId);
  switch (el.kind) {
    case 'wall':
      return [e + el.baseOffset, e + el.baseOffset + el.height];
    case 'column':
      return [e, e + el.height];
    case 'beam':
      return [e + el.topOffset - el.depth, e + el.topOffset];
    case 'mep':
      return [e + el.offset - el.height / 2, e + el.offset + el.height / 2];
    case 'slab':
      return [e + el.offset - el.thickness, e + el.offset];
    case 'door':
    case 'window': {
      const host = project.elements.find((h) => h.id === el.hostId) as Wall | undefined;
      const base = e + (host?.baseOffset ?? 0);
      return [base + el.sill, base + el.sill + el.height];
    }
    default:
      return [e, e];
  }
}

/** Key points used for object snapping. */
export function snapPoints(el: Element): Vec2[] {
  switch (el.kind) {
    case 'wall':
    case 'beam':
    case 'mep':
    case 'grid':
      return [el.a, el.b, lerp(el.a, el.b, 0.5)];
    case 'column':
      return [el.pos];
    case 'slab':
    case 'room':
      return el.points;
    default:
      return [];
  }
}

export function translateElement(el: Element, d: Vec2, project: Project): void {
  switch (el.kind) {
    case 'wall':
    case 'beam':
    case 'mep':
    case 'grid':
      el.a = add(el.a, d);
      el.b = add(el.b, d);
      break;
    case 'column':
      el.pos = add(el.pos, d);
      break;
    case 'slab':
    case 'room':
      el.points = el.points.map((p) => add(p, d));
      break;
    case 'door':
    case 'window': {
      const host = project.elements.find((h) => h.id === el.hostId) as Wall | undefined;
      if (!host) break;
      const c = add(openingCenter(el, host), d);
      el.t = clampOpeningT(segmentDistance(c, host.a, host.b).t, el.width, host);
      break;
    }
  }
}

export function clampOpeningT(t: number, width: number, host: Wall): number {
  const L = wallLength(host);
  if (L <= width) return 0.5;
  const m = width / 2 / L;
  return Math.max(m, Math.min(1 - m, t));
}

/** Element centre in plan, used for zooming and labels. */
export function elementCenter(el: Element, project: Project): Vec2 {
  if (el.kind === 'column') return el.pos;
  const fp = footprint(el, project);
  if (!fp || fp.length === 0) return { x: 0, y: 0 };
  const b = bboxOf(fp);
  return { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
}

/** Plan hit-test on a level; returns the top-most element under p. */
export function hitTest(project: Project, levelId: string, p: Vec2, tol: number): Element | null {
  const priority: Record<string, number> = { door: 0, window: 0, mep: 1, column: 1, wall: 2, beam: 3, grid: 4, room: 5, slab: 6 };
  const candidates = project.elements
    .filter((e) => e.levelId === levelId || e.kind === 'grid')
    .sort((x, y) => priority[x.kind] - priority[y.kind]);
  for (const el of candidates) {
    if (hitsElement(el, project, p, tol)) return el;
  }
  return null;
}

export function hitsElement(el: Element, project: Project, p: Vec2, tol: number): boolean {
  switch (el.kind) {
    case 'wall':
      return segmentDistance(p, el.a, el.b).d <= el.thickness / 2 + tol;
    case 'beam':
    case 'mep':
      return segmentDistance(p, el.a, el.b).d <= el.width / 2 + tol;
    case 'grid':
      return segmentDistance(p, el.a, el.b).d <= tol;
    case 'column': {
      if (el.shape === 'round') return dist(p, el.pos) <= el.width / 2 + tol;
      return pointInPolygon(p, rectCorners(el.pos, el.width + tol * 2, el.depth + tol * 2, el.rotation));
    }
    case 'slab':
    case 'room':
      return pointInPolygon(p, el.points);
    case 'door':
    case 'window': {
      const fp = footprint(el, project);
      return !!fp && pointInPolygon(p, bandCorners(fp[0], fp[1], dist(fp[0], fp[3]) + tol * 2));
    }
  }
}

/** Separating-axis overlap depth for two convex polygons (0 when apart). */
export function convexOverlap(a: Vec2[], b: Vec2[]): number {
  let min = Infinity;
  for (const poly of [a, b]) {
    for (let i = 0; i < poly.length; i++) {
      const e = sub(poly[(i + 1) % poly.length], poly[i]);
      if (len(e) < 1e-9) continue;
      const axis = norm(perp(e));
      const pa = a.map((p) => dot(p, axis));
      const pb = b.map((p) => dot(p, axis));
      const o = Math.min(Math.max(...pa), Math.max(...pb)) - Math.max(Math.min(...pa), Math.min(...pb));
      if (o <= 0) return 0;
      min = Math.min(min, o);
    }
  }
  return min === Infinity ? 0 : min;
}
