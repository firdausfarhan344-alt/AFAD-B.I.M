// Site terrain: survey points → Delaunay TIN → contours, spot levels and
// cut/fill volumes against a flat building pad.

import { bboxOf, pointInPolygon } from './geometry';
import type { Project, Terrain, TerrainPoint, Vec2 } from './types';

export interface Tin {
  pts: TerrainPoint[];
  /** Triangles as index triples (counter-clockwise). */
  tris: [number, number, number][];
}

export const DEFAULT_TERRAIN: Omit<Terrain, 'points'> = { padLevel: -0.15, padMargin: 3, contourInterval: 0.5, visible: true };

export function terrainOf(project: Project): Terrain | null {
  const t = project.terrain;
  if (!t || t.points.length < 3) return null;
  return { ...DEFAULT_TERRAIN, ...t };
}

// ---------- Delaunay (Bowyer–Watson) ----------

export function delaunay(points: TerrainPoint[]): Tin {
  // Drop duplicates (same x,y within 1 mm).
  const seen = new Set<string>();
  const pts = points.filter((p) => {
    const k = `${Math.round(p.x * 1000)},${Math.round(p.y * 1000)}`;
    if (seen.has(k) || !Number.isFinite(p.x + p.y + p.z)) return false;
    seen.add(k);
    return true;
  });
  const n = pts.length;
  if (n < 3) return { pts, tris: [] };
  const b = bboxOf(pts);
  const d = Math.max(b.maxX - b.minX, b.maxY - b.minY) * 20 || 1;
  const cx = (b.minX + b.maxX) / 2;
  const cy = (b.minY + b.maxY) / 2;
  const all: Vec2[] = [...pts, { x: cx - d, y: cy - d }, { x: cx + d, y: cy - d }, { x: cx, y: cy + d }];

  interface Tri { a: number; b: number; c: number; x: number; y: number; r2: number }
  const circum = (a: number, bb: number, c: number): Tri => {
    const A = all[a], B = all[bb], C = all[c];
    const D = 2 * (A.x * (B.y - C.y) + B.x * (C.y - A.y) + C.x * (A.y - B.y));
    if (Math.abs(D) < 1e-12) return { a, b: bb, c, x: 0, y: 0, r2: Infinity };
    const a2 = A.x * A.x + A.y * A.y, b2 = B.x * B.x + B.y * B.y, c2 = C.x * C.x + C.y * C.y;
    const x = (a2 * (B.y - C.y) + b2 * (C.y - A.y) + c2 * (A.y - B.y)) / D;
    const y = (a2 * (C.x - B.x) + b2 * (A.x - C.x) + c2 * (B.x - A.x)) / D;
    return { a, b: bb, c, x, y, r2: (A.x - x) ** 2 + (A.y - y) ** 2 };
  };
  let tris: Tri[] = [circum(n, n + 1, n + 2)];
  // Insert in a spatially coherent order for speed.
  const order = pts.map((_, i) => i).sort((i, j) => pts[i].x - pts[j].x || pts[i].y - pts[j].y);
  for (const i of order) {
    const p = all[i];
    const bad: Tri[] = [];
    const keep: Tri[] = [];
    for (const t of tris) ((p.x - t.x) ** 2 + (p.y - t.y) ** 2 < t.r2 * (1 + 1e-12) ? bad : keep).push(t);
    const edges = new Map<string, [number, number]>();
    for (const t of bad) {
      for (const [u, v] of [[t.a, t.b], [t.b, t.c], [t.c, t.a]] as [number, number][]) {
        const k = u < v ? `${u}_${v}` : `${v}_${u}`;
        if (edges.has(k)) edges.delete(k);
        else edges.set(k, [u, v]);
      }
    }
    for (const [u, v] of edges.values()) keep.push(circum(u, v, i));
    tris = keep;
  }
  const out: [number, number, number][] = [];
  for (const t of tris) {
    if (t.a >= n || t.b >= n || t.c >= n) continue;
    const A = all[t.a], B = all[t.b], C = all[t.c];
    const cross = (B.x - A.x) * (C.y - A.y) - (B.y - A.y) * (C.x - A.x);
    if (Math.abs(cross) < 1e-9) continue;
    out.push(cross > 0 ? [t.a, t.b, t.c] : [t.a, t.c, t.b]);
  }
  return { pts, tris: out };
}

/** Ground elevation at p, or null outside the TIN. */
export function elevationAt(tin: Tin, p: Vec2): number | null {
  for (const [i, j, k] of tin.tris) {
    const A = tin.pts[i], B = tin.pts[j], C = tin.pts[k];
    const det = (B.y - C.y) * (A.x - C.x) + (C.x - B.x) * (A.y - C.y);
    const l1 = ((B.y - C.y) * (p.x - C.x) + (C.x - B.x) * (p.y - C.y)) / det;
    const l2 = ((C.y - A.y) * (p.x - C.x) + (A.x - C.x) * (p.y - C.y)) / det;
    const l3 = 1 - l1 - l2;
    if (l1 >= -1e-9 && l2 >= -1e-9 && l3 >= -1e-9) return l1 * A.z + l2 * B.z + l3 * C.z;
  }
  return null;
}

// ---------- contours ----------

export interface Contour {
  z: number;
  major: boolean;
  lines: Vec2[][];
}

/** Contour polylines at every `interval`; every fifth is major. */
export function contours(tin: Tin, interval: number): Contour[] {
  if (!tin.tris.length || !(interval > 0)) return [];
  const zs = tin.pts.map((p) => p.z);
  const z0 = Math.ceil(Math.min(...zs) / interval) * interval;
  const z1 = Math.max(...zs);
  const out: Contour[] = [];
  for (let z = z0, guard = 0; z <= z1 + 1e-9 && guard < 2000; z += interval, guard++) {
    const zz = Math.round(z / interval) * interval;
    const segs: [Vec2, Vec2][] = [];
    for (const tri of tin.tris) {
      const P = tri.map((i) => tin.pts[i]);
      const hits: Vec2[] = [];
      for (let e = 0; e < 3; e++) {
        const a = P[e], b = P[(e + 1) % 3];
        // Half-open test avoids double hits at vertices exactly on the level.
        if ((a.z < zz && b.z >= zz) || (b.z < zz && a.z >= zz)) {
          const t = (zz - a.z) / (b.z - a.z);
          hits.push({ x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) });
        }
      }
      if (hits.length === 2) segs.push([hits[0], hits[1]]);
    }
    if (segs.length) out.push({ z: zz, major: Math.abs(zz / (interval * 5) - Math.round(zz / (interval * 5))) < 1e-6, lines: chain(segs) });
  }
  return out;
}

/** Joins segments that share endpoints into polylines. */
function chain(segs: [Vec2, Vec2][]): Vec2[][] {
  const key = (p: Vec2) => `${Math.round(p.x * 1e4)},${Math.round(p.y * 1e4)}`;
  const ends = new Map<string, number[]>();
  segs.forEach(([a, b], i) => {
    for (const p of [a, b]) {
      const k = key(p);
      const l = ends.get(k);
      if (l) l.push(i);
      else ends.set(k, [i]);
    }
  });
  const used = new Array(segs.length).fill(false);
  const lines: Vec2[][] = [];
  const extend = (line: Vec2[]) => {
    for (;;) {
      const tail = line[line.length - 1];
      const next = (ends.get(key(tail)) ?? []).find((i) => !used[i]);
      if (next === undefined) return;
      used[next] = true;
      const [a, b] = segs[next];
      line.push(key(a) === key(tail) ? b : a);
    }
  };
  for (let i = 0; i < segs.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    const line = [segs[i][0], segs[i][1]];
    extend(line);
    line.reverse();
    extend(line);
    lines.push(line);
  }
  return lines;
}

/** Parts of polylines that lie outside an axis-aligned rectangle (contours stop at the pad). */
export function clipOutside(lines: Vec2[][], rect: Vec2[]): Vec2[][] {
  const b = bboxOf(rect);
  const out: Vec2[][] = [];
  for (const line of lines) {
    let cur: Vec2[] = [];
    const flush = () => {
      if (cur.length > 1) out.push(cur);
      cur = [];
    };
    for (let i = 0; i + 1 < line.length; i++) {
      const p = line[i], q = line[i + 1];
      const d = { x: q.x - p.x, y: q.y - p.y };
      // Liang–Barsky: [t0, t1] is the part inside the rectangle.
      let t0 = 0, t1 = 1;
      const clip = (den: number, num: number) => {
        if (Math.abs(den) < 1e-12) return num >= 0;
        const t = num / den;
        if (den < 0) { if (t > t1) return false; if (t > t0) t0 = t; }
        else { if (t < t0) return false; if (t < t1) t1 = t; }
        return true;
      };
      const hit = clip(-d.x, p.x - b.minX) && clip(d.x, b.maxX - p.x) && clip(-d.y, p.y - b.minY) && clip(d.y, b.maxY - p.y) && t1 > t0;
      const at = (t: number) => ({ x: p.x + d.x * t, y: p.y + d.y * t });
      if (!hit) {
        if (!cur.length) cur.push(p);
        cur.push(q);
        continue;
      }
      if (t0 > 1e-9) {
        if (!cur.length) cur.push(p);
        cur.push(at(t0));
      }
      flush();
      if (t1 < 1 - 1e-9) cur.push(at(t1), q);
    }
    flush();
  }
  return out;
}

// ---------- building pad and earthworks ----------

/** Pad outline: the lowest level's slabs' bounding box grown by the margin. */
export function padPolygon(project: Project, margin: number): Vec2[] | null {
  const lowest = [...project.levels].sort((a, b) => a.elevation - b.elevation)[0];
  const pts = project.elements.flatMap((e) => (e.kind === 'slab' && e.levelId === lowest?.id ? e.points : e.kind === 'column' && e.levelId === lowest?.id ? [e.pos] : []));
  if (!pts.length) return null;
  const b = bboxOf(pts);
  return [
    { x: b.minX - margin, y: b.minY - margin },
    { x: b.maxX + margin, y: b.minY - margin },
    { x: b.maxX + margin, y: b.maxY + margin },
    { x: b.minX - margin, y: b.maxY + margin },
  ];
}

export interface Earthworks {
  pad: Vec2[];
  padLevel: number;
  /** Plan area sampled inside the TIN (m²). */
  area: number;
  cut: number;
  fill: number;
  /** Pad area outside the survey (not measured). */
  outside: number;
  minGround: number;
  maxGround: number;
}

/** Grid-sampled cut and fill volumes (m³) between ground and the pad level. */
export function earthworks(project: Project, cell = 0.5): Earthworks | null {
  const t = terrainOf(project);
  if (!t) return null;
  const pad = padPolygon(project, t.padMargin);
  if (!pad) return null;
  const tin = delaunay(t.points);
  const b = bboxOf(pad);
  let cut = 0, fill = 0, area = 0, outside = 0, lo = Infinity, hi = -Infinity;
  const a = cell * cell;
  for (let x = b.minX + cell / 2; x < b.maxX; x += cell) {
    for (let y = b.minY + cell / 2; y < b.maxY; y += cell) {
      if (!pointInPolygon({ x, y }, pad)) continue;
      const z = elevationAt(tin, { x, y });
      if (z === null) {
        outside += a;
        continue;
      }
      area += a;
      lo = Math.min(lo, z);
      hi = Math.max(hi, z);
      const d = z - t.padLevel;
      if (d > 0) cut += d * a;
      else fill -= d * a;
    }
  }
  return { pad, padLevel: t.padLevel, area, cut, fill, outside, minGround: Number.isFinite(lo) ? lo : 0, maxGround: Number.isFinite(hi) ? hi : 0 };
}

// ---------- input ----------

/** Reads "x,y,z" lines (comma, semicolon, tab or space separated); skips headers. Also accepts P,N,E,Z with a leading point id. */
export function parseSurveyCSV(text: string): TerrainPoint[] {
  const out: TerrainPoint[] = [];
  for (const line of text.split(/\r?\n/)) {
    const nums = line.trim().split(/[,;\t ]+/).map(Number);
    if (nums.length < 3) continue;
    const v = nums.length >= 4 && nums.slice(1, 4).every(Number.isFinite) ? nums.slice(1, 4) : nums.slice(0, 3);
    if (v.every(Number.isFinite)) out.push({ x: v[0], y: v[1], z: v[2] });
  }
  return out;
}

/** A plausible sloping site with a mound, around the building, for trying the tools. */
export function sampleTerrain(project: Project): Terrain {
  const pts = project.elements.flatMap((e) => (e.kind === 'slab' ? e.points : []));
  const b = pts.length ? bboxOf(pts) : { minX: 0, minY: 0, maxX: 20, maxY: 15 };
  const m = 12;
  const x0 = b.minX - m, x1 = b.maxX + m, y0 = b.minY - m, y1 = b.maxY + m;
  const cx = (x0 + x1) / 2 + (x1 - x0) * 0.3, cy = (y0 + y1) / 2 - (y1 - y0) * 0.2;
  const points: TerrainPoint[] = [];
  // Deterministic jitter so the TIN is not a perfect grid.
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5;
  const step = 4;
  for (let x = x0; x <= x1 + 1e-9; x += step) {
    for (let y = y0; y <= y1 + 1e-9; y += step) {
      const edge = x === x0 || y === y0 || Math.abs(x - x1) < 1e-6 || Math.abs(y - y1) < 1e-6;
      const px = edge ? x : x + rnd() * 1.5, py = edge ? y : y + rnd() * 1.5;
      const z = -1.2 + 0.06 * (px - x0) + 0.025 * (py - y0) + 1.6 * Math.exp(-((px - cx) ** 2 + (py - cy) ** 2) / 120);
      points.push({ x: +px.toFixed(3), y: +py.toFixed(3), z: +z.toFixed(3) });
    }
  }
  return { ...DEFAULT_TERRAIN, points };
}
