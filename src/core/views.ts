// Drawing generators: floor plans, elevations and sections, derived from the
// BIM model. Output is the shared 2D drawing model (drawing.ts).

import { openingTable, roomTable, tableDrawing, type TableData } from './schedview';
import { clipOutside, contours, delaunay, padPolygon, terrainOf } from './terrain';
import { fmtLevel, primsBox, textWidth, type Drawing, type Prim } from './drawing';
import {
  add, bandCorners, dist, dot, footprint, levelElevation, lineIntersection, norm, openingInterval, openingsOf, perp,
  polygonArea, polygonCentroid, rectCorners, scale as vscale, sub, wallDir, wallLength, wallPieces,
} from './geometry';
import type { Element, Grid, Project, SectionLine, Vec2, Wall } from './types';

export type SectionDef = SectionLine;

const mm = (m: number) => Math.round(m * 1000);
const deg = (v: Vec2) => (Math.atan2(v.y, v.x) * 180) / Math.PI;

function hatchFor(material: string, k: number): Pick<Extract<Prim, { t: 'hatch' }>, 'fill' | 'spacing' | 'shade'> | null {
  switch (material) {
    case 'brick':
    case 'block':
      return { fill: 'ansi31', spacing: 1.2 * k };
    case 'concrete':
      return { fill: 'solid', shade: 0.62 };
    case 'steel':
      return { fill: 'solid', shade: 0.25 };
    case 'timber':
      return { fill: 'ansi31', spacing: 0.8 * k };
    default:
      return null;
  }
}

function buildingBox(project: Project): { minX: number; minY: number; maxX: number; maxY: number } {
  const pts: Vec2[] = [];
  for (const el of project.elements) {
    if (el.kind === 'grid' || el.kind === 'room') continue;
    const fp = footprint(el, project);
    if (fp) pts.push(...fp);
  }
  if (!pts.length) return { minX: 0, minY: 0, maxX: 10, maxY: 10 };
  return {
    minX: Math.min(...pts.map((p) => p.x)),
    minY: Math.min(...pts.map((p) => p.y)),
    maxX: Math.max(...pts.map((p) => p.x)),
    maxY: Math.max(...pts.map((p) => p.y)),
  };
}

/** Default cross sections through the building (offset from grid lines). */
export function defaultSections(project: Project): SectionDef[] {
  const b = buildingBox(project);
  const cy = b.minY + (b.maxY - b.minY) * 0.45;
  const cx = b.minX + (b.maxX - b.minX) * 0.4;
  return [
    { id: 'A', label: 'A', a: { x: b.minX - 3, y: cy }, b: { x: b.maxX + 3, y: cy } },
    { id: 'B', label: 'B', a: { x: cx, y: b.maxY + 3 }, b: { x: cx, y: b.minY - 3 } },
  ];
}

/** The project's section lines: user-drawn ones, else two defaults through the building. */
export function sectionsOf(project: Project): SectionDef[] {
  return project.sections ?? defaultSections(project);
}

/** Next free section label: A, B, … Z, AA, AB… */
export function nextSectionLabel(used: string[]): string {
  for (let i = 0; ; i++) {
    const l = i < 26 ? String.fromCharCode(65 + i) : String.fromCharCode(64 + Math.floor(i / 26)) + String.fromCharCode(65 + (i % 26));
    if (!used.includes(l)) return l;
  }
}

function viewTitle(prims: Prim[], title: string, scale: number, k: number): void {
  const box = primsBox(prims);
  if (!Number.isFinite(box.minX)) return;
  const y = box.minY - 12 * k;
  const h = 5 * k;
  prims.push({ t: 'text', l: 'A-ANNO-TEXT', p: { x: box.minX, y }, h, s: title.toUpperCase(), bold: true });
  prims.push({ t: 'line', l: 'A-ANNO-TEXT', a: { x: box.minX, y: y - 1.5 * k }, b: { x: box.minX + textWidth(title.toUpperCase(), h) * 1.05, y: y - 1.5 * k } });
  prims.push({ t: 'text', l: 'A-ANNO-TEXT', p: { x: box.minX, y: y - 6 * k }, h: 3 * k, s: `SCALE 1:${scale}` });
}

function gridBubble(prims: Prim[], c: Vec2, label: string, k: number): void {
  prims.push({ t: 'circle', l: 'S-GRID-IDEN', c, r: 4.5 * k });
  prims.push({ t: 'text', l: 'S-GRID-IDEN', p: c, h: 3.5 * k, s: label, align: 'c', valign: 'm' });
}

/** Revit-style opening tags: doors in a circle, windows in a hexagon. */
function openingTag(prims: Prim[], kind: 'door' | 'window', mark: string, c: Vec2, k: number): void {
  const h = 2.2 * k;
  const r = Math.max(3.2 * k, (textWidth(mark, h) / 2) * 1.25);
  if (kind === 'door') prims.push({ t: 'circle', l: 'A-DOOR-IDEN', c, r });
  else {
    const pts = Array.from({ length: 6 }, (_, i) => ({ x: c.x + r * 1.1 * Math.cos((i * Math.PI) / 3), y: c.y + r * 0.85 * Math.sin((i * Math.PI) / 3) }));
    prims.push({ t: 'poly', l: 'A-GLAZ-IDEN', pts, closed: true });
  }
  prims.push({ t: 'text', l: kind === 'door' ? 'A-DOOR-IDEN' : 'A-GLAZ-IDEN', p: c, h, s: mark, align: 'c', valign: 'm' });
}

// ===================================================================
// Floor plan
// ===================================================================

export function planDrawing(project: Project, levelId: string, opts: { scale: number; sections?: SectionDef[] }): Drawing {
  const k = opts.scale / 1000;
  const level = project.levels.find((l) => l.id === levelId);
  const prims: Prim[] = [];
  const blocks: Record<string, Prim[]> = {};
  const els = project.elements.filter((e) => e.levelId === levelId);

  // Floors (dashed outline)
  for (const el of els) if (el.kind === 'slab') prims.push({ t: 'poly', l: 'A-FLOR-OTLN', pts: el.points, closed: true });

  // Beams above (hidden)
  for (const el of els) {
    if (el.kind !== 'beam') continue;
    const fp = footprint(el, project)!;
    prims.push({ t: 'line', l: 'S-BEAM', a: fp[0], b: fp[1] }, { t: 'line', l: 'S-BEAM', a: fp[2], b: fp[3] });
  }

  // Site: contours and the building pad on the lowest level
  const terrain = terrainOf(project);
  const lowest = [...project.levels].sort((a, b) => a.elevation - b.elevation)[0];
  if (terrain && terrain.visible && lowest?.id === levelId) {
    const pad = padPolygon(project, terrain.padMargin);
    for (const ct of contours(delaunay(terrain.points), terrain.contourInterval)) {
      for (const line of pad ? clipOutside(ct.lines, pad) : ct.lines) {
        if (line.length < 2) continue;
        prims.push({ t: 'poly', l: ct.major ? 'C-TOPO-MAJR' : 'C-TOPO-MINR', pts: line });
        if (ct.major) prims.push({ t: 'text', l: 'C-TOPO-TEXT', p: line[Math.floor(line.length / 2)], h: 0.2, s: ct.z.toFixed(2), align: 'c', valign: 'b' });
      }
    }
    if (pad) prims.push({ t: 'poly', l: 'C-PAD', pts: pad, closed: true }, { t: 'text', l: 'C-TOPO-TEXT', p: { x: pad[3].x + 0.3, y: pad[3].y - 0.5 }, h: 0.25, s: `PAD ${fmtLevel(terrain.padLevel)}`, align: 'l', valign: 'b' });
  }

  // MEP: ducts as double lines, pipes as single centre lines, with size labels
  for (const el of els) {
    if (el.kind !== 'mep') continue;
    const L = Math.hypot(el.b.x - el.a.x, el.b.y - el.a.y);
    if (L < 1e-6) continue;
    const mid = { x: (el.a.x + el.b.x) / 2, y: (el.a.y + el.b.y) / 2 };
    let rot = (Math.atan2(el.b.y - el.a.y, el.b.x - el.a.x) * 180) / Math.PI;
    if (rot > 90.01 || rot < -89.99) rot += rot > 0 ? -180 : 180;
    const size = el.shape === 'round' ? `Ø${Math.round(el.width * 1000)}` : `${Math.round(el.width * 1000)}x${Math.round(el.height * 1000)}`;
    if (el.service === 'duct') {
      const fp = footprint(el, project)!;
      prims.push({ t: 'poly', l: 'M-HVAC-DUCT', pts: fp, closed: true });
      prims.push({ t: 'text', l: 'M-ANNO-TEXT', p: mid, h: 0.15, s: `${size} ${el.system}`, align: 'c', valign: 'm', rot });
    } else {
      prims.push({ t: 'line', l: 'P-PIPE', a: el.a, b: el.b });
      const n = { x: -(el.b.y - el.a.y) / L, y: (el.b.x - el.a.x) / L };
      prims.push({ t: 'text', l: 'M-ANNO-TEXT', p: { x: mid.x + n.x * 0.15, y: mid.y + n.y * 0.15 }, h: 0.12, s: `${size} ${el.system}`, align: 'c', valign: 'b', rot });
    }
  }

  // Walls: cut outline per solid piece + hatch, openings as blocks
  for (const el of els) {
    if (el.kind !== 'wall' || wallLength(el) < 1e-6) continue;
    const d = wallDir(el);
    const n = vscale(perp(d), el.thickness / 2);
    const ops = openingsOf(project, el.id);
    for (const pc of wallPieces(el, ops)) {
      if (pc.opening) continue;
      const a = add(el.a, vscale(d, pc.s0));
      const b = add(el.a, vscale(d, pc.s1));
      const loop = [add(a, n), add(b, n), sub(b, n), sub(a, n)];
      const h = hatchFor(el.material, k);
      if (h) prims.push({ t: 'hatch', l: 'A-WALL-PATT', loops: [loop], ...h });
      prims.push({ t: 'poly', l: 'A-WALL', pts: loop, closed: true });
      if (el.material === 'glass') prims.push({ t: 'line', l: 'A-GLAZ', a, b });
    }
    for (const op of ops) {
      const [s0, s1] = openingInterval(op, el);
      const w = s1 - s0;
      const start = add(el.a, vscale(d, s0));
      const side = op.flip ? -1 : 1;
      const rot = deg(d);
      if (op.mark) openingTag(prims, op.kind, op.mark, add(add(el.a, vscale(d, (s0 + s1) / 2)), vscale(perp(d), -side * (el.thickness / 2 + 6 * k))), k);
      if (op.kind === 'window') {
        const name = `WIN-${mm(w)}-${mm(el.thickness)}`;
        const t = el.thickness;
        blocks[name] ??= [
          { t: 'line', l: 'A-GLAZ', a: { x: 0, y: -t / 2 }, b: { x: w, y: -t / 2 } },
          { t: 'line', l: 'A-GLAZ', a: { x: 0, y: t / 2 }, b: { x: w, y: t / 2 } },
          { t: 'line', l: 'A-GLAZ', a: { x: 0, y: -t * 0.08 }, b: { x: w, y: -t * 0.08 } },
          { t: 'line', l: 'A-GLAZ', a: { x: 0, y: t * 0.08 }, b: { x: w, y: t * 0.08 } },
          { t: 'line', l: 'A-GLAZ', a: { x: 0, y: -t / 2 }, b: { x: 0, y: t / 2 } },
          { t: 'line', l: 'A-GLAZ', a: { x: w, y: -t / 2 }, b: { x: w, y: t / 2 } },
        ];
        prims.push({ t: 'insert', l: 'A-GLAZ', block: name, p: start, rot, sx: 1, sy: side });
        continue;
      }
      const t = el.thickness;
      if (op.familyId.includes('sliding')) {
        const name = `DOOR-SLD-${mm(w)}`;
        blocks[name] ??= [
          { t: 'poly', l: 'A-DOOR', pts: [{ x: 0, y: 0.01 }, { x: w * 0.55, y: 0.01 }, { x: w * 0.55, y: 0.05 }, { x: 0, y: 0.05 }], closed: true },
          { t: 'poly', l: 'A-DOOR', pts: [{ x: w * 0.45, y: -0.05 }, { x: w, y: -0.05 }, { x: w, y: -0.01 }, { x: w * 0.45, y: -0.01 }], closed: true },
        ];
        prims.push({ t: 'insert', l: 'A-DOOR', block: name, p: start, rot, sx: 1, sy: side });
        continue;
      }
      const face = add(start, vscale(perp(d), (t / 2) * side));
      if (op.familyId.includes('double')) {
        const hw = w / 2;
        const name = `DOOR-DBL-${mm(w)}`;
        blocks[name] ??= [
          { t: 'line', l: 'A-DOOR', a: { x: 0, y: 0 }, b: { x: 0, y: hw } },
          { t: 'arc', l: 'A-DOOR', c: { x: 0, y: 0 }, r: hw, a0: 0, a1: 90 },
          { t: 'line', l: 'A-DOOR', a: { x: w, y: 0 }, b: { x: w, y: hw } },
          { t: 'arc', l: 'A-DOOR', c: { x: w, y: 0 }, r: hw, a0: 90, a1: 180 },
        ];
        prims.push({ t: 'insert', l: 'A-DOOR', block: name, p: face, rot, sx: 1, sy: side });
      } else {
        const name = `DOOR-SGL-${mm(w)}`;
        blocks[name] ??= [
          { t: 'poly', l: 'A-DOOR', pts: [{ x: 0, y: 0 }, { x: 0.04, y: 0 }, { x: 0.04, y: w }, { x: 0, y: w }], closed: true },
          { t: 'arc', l: 'A-DOOR', c: { x: 0, y: 0 }, r: w, a0: 0, a1: 90 },
        ];
        prims.push({ t: 'insert', l: 'A-DOOR', block: name, p: face, rot, sx: 1, sy: side });
      }
    }
  }

  // Columns as blocks (cut, solid)
  for (const el of els) {
    if (el.kind !== 'column') continue;
    const h = hatchFor(el.material, k) ?? { fill: 'solid' as const, shade: 0.62 };
    if (el.shape === 'round') {
      const name = `COL-R${mm(el.width)}-${el.material.toUpperCase()}`;
      const loop = Array.from({ length: 32 }, (_, i) => ({ x: (Math.cos((i / 32) * Math.PI * 2) * el.width) / 2, y: (Math.sin((i / 32) * Math.PI * 2) * el.width) / 2 }));
      blocks[name] ??= [{ t: 'hatch', l: 'S-COLS-PATT', loops: [loop], ...h }, { t: 'circle', l: 'S-COLS', c: { x: 0, y: 0 }, r: el.width / 2 }];
      prims.push({ t: 'insert', l: 'S-COLS', block: name, p: el.pos, rot: el.rotation, sx: 1, sy: 1 });
    } else {
      const name = `COL-${mm(el.width)}x${mm(el.depth)}-${el.material.toUpperCase()}`;
      const loop = rectCorners({ x: 0, y: 0 }, el.width, el.depth, 0);
      blocks[name] ??= [{ t: 'hatch', l: 'S-COLS-PATT', loops: [loop], ...h }, { t: 'poly', l: 'S-COLS', pts: loop, closed: true }];
      prims.push({ t: 'insert', l: 'S-COLS', block: name, p: el.pos, rot: el.rotation, sx: 1, sy: 1 });
    }
  }

  // Room tags
  for (const el of els) {
    if (el.kind !== 'room') continue;
    const c = polygonCentroid(el.points);
    prims.push({ t: 'text', l: 'A-AREA-IDEN', p: { x: c.x, y: c.y + 1 * k }, h: 2.5 * k, s: el.name.toUpperCase(), align: 'c', valign: 'b', bold: true });
    prims.push({ t: 'text', l: 'A-AREA-IDEN', p: { x: c.x, y: c.y - 3 * k }, h: 2 * k, s: `${el.number}   ${polygonArea(el.points).toFixed(2)} m²`, align: 'c', valign: 'b' });
  }

  // Grids, bubbles and grid dimensions
  const grids = project.elements.filter((e): e is Grid => e.kind === 'grid');
  const R = 4.5 * k;
  for (const g of grids) {
    const u = norm(sub(g.b, g.a));
    prims.push({ t: 'line', l: 'S-GRID', a: add(g.a, vscale(u, R)), b: sub(g.b, vscale(u, R)) });
    gridBubble(prims, g.a, g.label, k);
    gridBubble(prims, g.b, g.label, k);
  }
  addPlanDims(prims, project, grids, levelId, k);

  // Section marks
  for (const s of opts.sections ?? []) {
    const dir = norm(sub(s.b, s.a));
    const v = perp(dir);
    const r = 5 * k;
    prims.push({ t: 'line', l: 'A-ANNO-SYMB', a: add(s.a, vscale(dir, r)), b: sub(s.b, vscale(dir, r)) });
    for (const end of [s.a, s.b]) {
      prims.push({ t: 'circle', l: 'A-ANNO-SYMB', c: end, r });
      prims.push({ t: 'text', l: 'A-ANNO-SYMB', p: end, h: 3.5 * k, s: s.label, align: 'c', valign: 'm' });
      const tip = add(end, vscale(v, r * 2));
      const tri = [add(end, vscale(dir, r)), tip, sub(end, vscale(dir, r))];
      prims.push({ t: 'hatch', l: 'A-ANNO-SYMB', loops: [tri], fill: 'solid', shade: 0 });
    }
  }

  viewTitle(prims, `${level?.name ?? ''} Floor Plan`, opts.scale, k);
  return { id: `plan-${levelId}`, title: `${level?.name ?? ''} Floor Plan`, kind: 'plan', scale: opts.scale, prims, blocks };
}

function addPlanDims(prims: Prim[], project: Project, grids: Grid[], levelId: string, k: number): void {
  const L = 'A-ANNO-DIMS';
  const dim = (a: Vec2, b: Vec2): Prim => ({ t: 'dim', l: L, a, b, textH: 2.5 * k, tick: 1.5 * k });
  const vert = grids.filter((g) => Math.abs(g.b.x - g.a.x) < Math.abs(g.b.y - g.a.y));
  const horz = grids.filter((g) => Math.abs(g.b.x - g.a.x) >= Math.abs(g.b.y - g.a.y));
  const R = 4.5 * k;
  if (vert.length >= 2) {
    const top = Math.max(...vert.map((g) => Math.max(g.a.y, g.b.y)));
    const at = (g: Grid, y: number) => lineIntersection(g.a, g.b, { x: 0, y }, { x: 1, y })?.x ?? g.a.x;
    for (const [row, y] of [[0, top + R + 6 * k], [1, top + R + 13 * k]] as const) {
      const xs = vert.map((g) => at(g, y)).sort((p, q) => p - q);
      if (row === 0) for (let i = 1; i < xs.length; i++) prims.push(dim({ x: xs[i - 1], y }, { x: xs[i], y }));
      else prims.push(dim({ x: xs[0], y }, { x: xs[xs.length - 1], y }));
    }
  }
  if (horz.length >= 2) {
    const left = Math.min(...horz.map((g) => Math.min(g.a.x, g.b.x)));
    const at = (g: Grid, x: number) => lineIntersection(g.a, g.b, { x, y: 0 }, { x, y: 1 })?.y ?? g.a.y;
    for (const [row, x] of [[0, left - R - 6 * k], [1, left - R - 13 * k]] as const) {
      const ys = horz.map((g) => at(g, x)).sort((p, q) => p - q);
      if (row === 0) for (let i = 1; i < ys.length; i++) prims.push(dim({ x, y: ys[i - 1] }, { x, y: ys[i] }));
      else prims.push(dim({ x, y: ys[0] }, { x, y: ys[ys.length - 1] }));
    }
  }
  if (vert.length < 2 || horz.length < 2) {
    // No grid system: overall dimensions of the walls on this level.
    const pts = project.elements.filter((e) => e.levelId === levelId && e.kind === 'wall').flatMap((e) => footprint(e, project) ?? []);
    if (pts.length) {
      const minX = Math.min(...pts.map((p) => p.x));
      const maxX = Math.max(...pts.map((p) => p.x));
      const minY = Math.min(...pts.map((p) => p.y));
      const maxY = Math.max(...pts.map((p) => p.y));
      if (vert.length < 2) prims.push(dim({ x: minX, y: minY - 10 * k }, { x: maxX, y: minY - 10 * k }));
      if (horz.length < 2) prims.push(dim({ x: maxX + 10 * k, y: minY }, { x: maxX + 10 * k, y: maxY }));
    }
  }
}

// ===================================================================
// Elevations and sections: projected faces with exact hidden-line removal
// ===================================================================

interface Rect {
  u0: number;
  u1: number;
  z0: number;
  z1: number;
}

interface Face extends Rect {
  depth: number;
  holes: Rect[];
  layer: string;
  /** Extra lines drawn on the face (mullions, door splits). */
  lines?: { a: Vec2; b: Vec2 }[];
  /** Section cut faces are hatched and drawn heavy. */
  cut?: { material: string };
}

const EPS = 1e-4;

function subtract(intervals: [number, number][], c0: number, c1: number): [number, number][] {
  const out: [number, number][] = [];
  for (const [s, e] of intervals) {
    if (c1 <= s + EPS || c0 >= e - EPS) {
      out.push([s, e]);
      continue;
    }
    if (c0 > s + EPS) out.push([s, c0]);
    if (c1 < e - EPS) out.push([c1, e]);
  }
  return out;
}

/** Intervals of an axis-aligned line covered by a face (rect minus holes). */
function coverage(f: Face, horizontal: boolean, at: number): [number, number][] {
  const [lo, hi, a0, a1] = horizontal ? [f.z0, f.z1, f.u0, f.u1] : [f.u0, f.u1, f.z0, f.z1];
  if (!(at > lo + EPS && at < hi - EPS)) return [];
  let cov: [number, number][] = [[a0, a1]];
  for (const h of f.holes) {
    const [hlo, hhi, h0, h1] = horizontal ? [h.z0, h.z1, h.u0, h.u1] : [h.u0, h.u1, h.z0, h.z1];
    if (at > hlo + EPS && at < hhi - EPS) cov = subtract(cov, h0, h1);
  }
  return cov;
}

function visibleParts(a: Vec2, b: Vec2, depth: number, faces: Face[]): [Vec2, Vec2][] {
  const horizontal = Math.abs(a.y - b.y) < EPS;
  const vertical = Math.abs(a.x - b.x) < EPS;
  if (!horizontal && !vertical) return [[a, b]];
  const at = horizontal ? a.y : a.x;
  const s0 = horizontal ? Math.min(a.x, b.x) : Math.min(a.y, b.y);
  const s1 = horizontal ? Math.max(a.x, b.x) : Math.max(a.y, b.y);
  let vis: [number, number][] = [[s0, s1]];
  for (const f of faces) {
    if (f.depth >= depth - EPS) continue;
    for (const [c0, c1] of coverage(f, horizontal, at)) {
      vis = subtract(vis, c0, c1);
      if (!vis.length) return [];
    }
  }
  return vis
    .filter(([s, e]) => e - s > 1e-3)
    .map(([s, e]) => (horizontal ? [{ x: s, y: at }, { x: e, y: at }] : [{ x: at, y: s }, { x: at, y: e }]));
}

function rectEdges(r: Rect): [Vec2, Vec2][] {
  return [
    [{ x: r.u0, y: r.z0 }, { x: r.u1, y: r.z0 }],
    [{ x: r.u1, y: r.z0 }, { x: r.u1, y: r.z1 }],
    [{ x: r.u1, y: r.z1 }, { x: r.u0, y: r.z1 }],
    [{ x: r.u0, y: r.z1 }, { x: r.u0, y: r.z0 }],
  ];
}

interface Frame {
  origin: Vec2;
  u: Vec2;
  v: Vec2;
}

const uOf = (f: Frame, p: Vec2) => dot(sub(p, f.origin), f.u);
const dOf = (f: Frame, p: Vec2) => dot(sub(p, f.origin), f.v);

function projectedFace(f: Frame, pts: Vec2[], z0: number, z1: number, layer: string): Face {
  const us = pts.map((p) => uOf(f, p));
  const ds = pts.map((p) => dOf(f, p));
  return { u0: Math.min(...us), u1: Math.max(...us), z0, z1, depth: Math.min(...ds), holes: [], layer };
}

/** Faces seen when looking along +v (elements behind the frame origin line). */
function beyondFaces(project: Project, f: Frame, skip: (el: Element) => boolean): Face[] {
  const faces: Face[] = [];
  for (const el of project.elements) {
    if (skip(el)) continue;
    const e = levelElevation(project, el.levelId);
    switch (el.kind) {
      case 'wall': {
        if (wallLength(el) < 1e-6) break;
        const z0 = e + el.baseOffset;
        const face = projectedFace(f, bandCorners(el.a, el.b, el.thickness), z0, z0 + el.height, 'A-ELEV');
        const along = Math.abs(dot(wallDir(el), f.u));
        if (along > 0.2) {
          for (const op of openingsOf(project, el.id)) {
            const [s0, s1] = openingInterval(op, el);
            const pa = add(el.a, vscale(wallDir(el), s0));
            const pb = add(el.a, vscale(wallDir(el), s1));
            const hu0 = Math.min(uOf(f, pa), uOf(f, pb));
            const hu1 = Math.max(uOf(f, pa), uOf(f, pb));
            const hz0 = z0 + op.sill;
            const hz1 = Math.min(z0 + el.height, hz0 + op.height);
            const hole = { u0: hu0, u1: hu1, z0: hz0, z1: hz1 };
            face.holes.push(hole);
            const inset = face.depth + el.thickness * 0.5;
            const mid = (hu0 + hu1) / 2;
            if (op.kind === 'window') {
              faces.push({ ...hole, depth: inset, holes: [], layer: 'A-GLAZ', lines: [{ a: { x: mid, y: hz0 }, b: { x: mid, y: hz1 } }] });
            } else {
              const lines = op.familyId.includes('double') || op.familyId.includes('sliding') ? [{ a: { x: mid, y: hz0 }, b: { x: mid, y: hz1 } }] : [];
              faces.push({ ...hole, depth: inset, holes: [], layer: 'A-DOOR', lines });
            }
          }
        }
        if (el.material === 'glass') face.layer = 'A-GLAZ';
        faces.push(face);
        break;
      }
      case 'slab':
        if (el.points.length >= 3) faces.push({ ...projectedFace(f, el.points, e + el.offset - el.thickness, e + el.offset, 'A-ELEV-OTLN') });
        break;
      case 'column':
        faces.push(projectedFace(f, rectCorners(el.pos, el.width, el.depth, el.rotation), e, e + el.height, 'A-ELEV'));
        break;
      case 'beam':
        faces.push(projectedFace(f, bandCorners(el.a, el.b, el.width), e + el.topOffset - el.depth, e + el.topOffset, 'A-ELEV'));
        break;
      case 'mep':
        faces.push(projectedFace(f, bandCorners(el.a, el.b, el.width), e + el.offset - el.height / 2, e + el.offset + el.height / 2, el.service === 'duct' ? 'M-HVAC-DUCT' : 'P-PIPE'));
        break;
      default:
        break;
    }
  }
  return faces;
}

function renderFaces(faces: Face[], prims: Prim[], k: number): void {
  for (const face of faces) {
    if (face.cut) {
      const loop = [{ x: face.u0, y: face.z0 }, { x: face.u1, y: face.z0 }, { x: face.u1, y: face.z1 }, { x: face.u0, y: face.z1 }];
      const h = hatchFor(face.cut.material, k);
      if (h) prims.push({ t: 'hatch', l: 'A-SECT-PATT', loops: [loop], ...h });
    }
    const edges: [Vec2, Vec2][] = [...rectEdges(face), ...face.holes.flatMap(rectEdges), ...(face.lines ?? []).map((ln) => [ln.a, ln.b] as [Vec2, Vec2])];
    for (const [a, b] of edges) {
      for (const [p, q] of visibleParts(a, b, face.depth, faces)) prims.push({ t: 'line', l: face.cut ? 'A-SECT-CUT' : face.layer, a: p, b: q });
    }
  }
}

function addDatumsAndGrids(prims: Prim[], project: Project, f: Frame, k: number, faces: Face[], sectionLine?: { a: Vec2; b: Vec2 }): void {
  const us = faces.flatMap((x) => [x.u0, x.u1]);
  const zs = faces.flatMap((x) => [x.z0, x.z1]);
  if (!us.length) return;
  const minU = Math.min(...us);
  const maxU = Math.max(...us);
  const topZ = Math.max(...zs);
  const ground = Math.min(0, ...project.levels.map((l) => l.elevation));
  prims.push({ t: 'line', l: 'A-ELEV-GRND', a: { x: minU - 15 * k, y: ground }, b: { x: maxU + 15 * k, y: ground } });

  // Level datums on the right
  const x0 = maxU + 5 * k;
  const x1 = maxU + 32 * k;
  for (const lvl of [...project.levels].sort((a, b) => a.elevation - b.elevation)) {
    const z = lvl.elevation;
    prims.push({ t: 'line', l: 'A-ANNO-LEVL', a: { x: x0, y: z }, b: { x: x1, y: z } });
    const tri = [{ x: x0 + 3 * k, y: z }, { x: x0 + 1.5 * k, y: z + 2.5 * k }, { x: x0 + 4.5 * k, y: z + 2.5 * k }];
    prims.push({ t: 'poly', l: 'A-ANNO-LEVL', pts: tri, closed: true });
    prims.push({ t: 'text', l: 'A-ANNO-LEVL', p: { x: x0 + 6 * k, y: z + 1 * k }, h: 2.5 * k, s: `${lvl.name}  ${fmtLevel(z)}` });
  }

  // Grids that cross the view
  const R = 4.5 * k;
  const zTop = topZ + 10 * k;
  for (const g of project.elements.filter((e): e is Grid => e.kind === 'grid')) {
    let u: number | null = null;
    if (sectionLine) {
      const p = lineIntersection(g.a, g.b, sectionLine.a, sectionLine.b);
      if (p) u = uOf(f, p);
    } else if (Math.abs(dot(norm(sub(g.b, g.a)), f.u)) < 0.2) {
      u = uOf(f, g.a);
    }
    if (u === null || u < minU - 1 || u > maxU + 1) continue;
    prims.push({ t: 'line', l: 'S-GRID', a: { x: u, y: ground - 3 * k }, b: { x: u, y: zTop } });
    gridBubble(prims, { x: u, y: zTop + R }, g.label, k);
  }
}

const ELEV: Record<'N' | 'S' | 'E' | 'W', { v: Vec2; name: string }> = {
  S: { v: { x: 0, y: 1 }, name: 'South Elevation' },
  N: { v: { x: 0, y: -1 }, name: 'North Elevation' },
  E: { v: { x: -1, y: 0 }, name: 'East Elevation' },
  W: { v: { x: 1, y: 0 }, name: 'West Elevation' },
};

export type ElevationDir = keyof typeof ELEV;

export function elevationDrawing(project: Project, dir: ElevationDir, opts: { scale: number }): Drawing {
  const k = opts.scale / 1000;
  const { v, name } = ELEV[dir];
  const f: Frame = { origin: { x: 0, y: 0 }, u: { x: v.y, y: -v.x }, v };
  const faces = beyondFaces(project, f, () => false);
  const prims: Prim[] = [];
  renderFaces(faces, prims, k);
  addDatumsAndGrids(prims, project, f, k, faces);
  viewTitle(prims, name, opts.scale, k);
  return { id: `elev-${dir}`, title: name, kind: 'elevation', scale: opts.scale, prims, blocks: {} };
}

/** Parameter ranges (along the cut line) where it passes through a polygon. */
function cutIntervals(poly: Vec2[], a: Vec2, u: Vec2, L: number): [number, number][] {
  const n = perp(u);
  const ts: number[] = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    const dp = dot(sub(p, a), n);
    const dq = dot(sub(q, a), n);
    if ((dp > 0) === (dq > 0) || Math.abs(dp - dq) < 1e-12) continue;
    const t = dp / (dp - dq);
    ts.push(dot(sub(add(p, vscale(sub(q, p), t)), a), u));
  }
  ts.sort((x, y) => x - y);
  const out: [number, number][] = [];
  for (let i = 0; i + 1 < ts.length; i += 2) {
    const s = Math.max(0, ts[i]);
    const e = Math.min(L, ts[i + 1]);
    if (e - s > 1e-4) out.push([s, e]);
  }
  return out;
}

export function sectionDrawing(project: Project, sec: SectionDef, opts: { scale: number }): Drawing {
  const k = opts.scale / 1000;
  const u = norm(sub(sec.b, sec.a));
  const v = perp(u);
  const L = dist(sec.a, sec.b);
  const f: Frame = { origin: sec.a, u, v };
  const faces: Face[] = [];
  const cutIds = new Set<string>();

  const cut = (el: Element, poly: Vec2[], z0: number, z1: number, material: string) => {
    for (const [s, e] of cutIntervals(poly, sec.a, u, L)) {
      faces.push({ u0: s, u1: e, z0, z1, depth: -1, holes: [], layer: 'A-SECT-CUT', cut: { material } });
      cutIds.add(el.id);
    }
  };

  for (const el of project.elements) {
    const e = levelElevation(project, el.levelId);
    switch (el.kind) {
      case 'wall': {
        if (wallLength(el) < 1e-6) break;
        const d = wallDir(el);
        const z0 = e + el.baseOffset;
        for (const pc of wallPieces(el, openingsOf(project, el.id))) {
          const band = bandCorners(add(el.a, vscale(d, pc.s0)), add(el.a, vscale(d, pc.s1)), el.thickness);
          cut(el, band, z0 + pc.z0, z0 + pc.z1, el.material);
        }
        // glazing / door frame lines where the cut passes through an opening
        for (const op of openingsOf(project, el.id)) {
          const fp = footprint(op, project);
          if (!fp) continue;
          for (const [s, en] of cutIntervals(fp, sec.a, u, L)) {
            faces.push({ u0: s, u1: en, z0: z0 + op.sill, z1: z0 + op.sill + op.height, depth: -0.5, holes: [], layer: op.kind === 'window' ? 'A-GLAZ' : 'A-DOOR' });
          }
        }
        break;
      }
      case 'slab':
        if (el.points.length >= 3) cut(el, el.points, e + el.offset - el.thickness, e + el.offset, el.material);
        break;
      case 'beam':
        cut(el, bandCorners(el.a, el.b, el.width), e + el.topOffset - el.depth, e + el.topOffset, el.material);
        break;
      case 'column':
        cut(el, rectCorners(el.pos, el.width, el.depth, el.rotation), e, e + el.height, el.material);
        break;
      default:
        break;
    }
  }

  // Elements beyond the cut plane (in front of the viewer's eye are skipped).
  const beyond = beyondFaces(project, f, (el) => {
    if (cutIds.has(el.id)) return true;
    if (el.kind === 'door' || el.kind === 'window' || el.kind === 'room' || el.kind === 'grid') return true;
    const fp = el.kind === 'column' ? rectCorners(el.pos, el.width, el.depth, el.rotation) : footprint(el, project);
    return !fp || Math.max(...fp.map((p) => dOf(f, p))) <= 0;
  }).map((face) => ({ ...face, depth: Math.max(face.depth, 0.001) }));
  // keep only faces that overlap the section's extent
  const all = [...faces, ...beyond.filter((x) => x.u1 > 0 && x.u0 < L)];
  const prims: Prim[] = [];
  renderFaces(all, prims, k);
  addDatumsAndGrids(prims, project, f, k, all, { a: sec.a, b: sec.b });
  const title = `Section ${sec.label}-${sec.label}`;
  viewTitle(prims, title, opts.scale, k);
  return { id: `sect-${sec.id}`, title, kind: 'section', scale: opts.scale, prims, blocks: {} };
}

export interface ViewSpec {
  id: string;
  title: string;
  make(scale: number): Drawing;
}

/** Every drawing view the project can produce. */
export function availableViews(project: Project): ViewSpec[] {
  const sections = sectionsOf(project);
  const views: ViewSpec[] = [];
  for (const l of [...project.levels].sort((a, b) => a.elevation - b.elevation)) {
    if (!project.elements.some((e) => e.levelId === l.id)) continue;
    views.push({ id: `plan-${l.id}`, title: `${l.name} Floor Plan`, make: (s) => planDrawing(project, l.id, { scale: s, sections }) });
  }
  for (const d of ['S', 'N', 'E', 'W'] as const) views.push({ id: `elev-${d}`, title: ELEV[d].name, make: (s) => elevationDrawing(project, d, { scale: s }) });
  for (const s of sections) views.push({ id: `sect-${s.id}`, title: `Section ${s.label}-${s.label}`, make: (sc) => sectionDrawing(project, s, { scale: sc }) });
  const tables: [string, TableData | null][] = [['door', openingTable(project, 'door')], ['window', openingTable(project, 'window')], ['room', roomTable(project)]];
  for (const [k, t] of tables) if (t) views.push({ id: `sched-${k}`, title: t.title, make: (sc) => tableDrawing(`sched-${k}`, t, sc) });
  return views;
}

