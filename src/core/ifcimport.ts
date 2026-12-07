// IFC (STEP physical file) import: walls, columns, beams, slabs, doors,
// windows, spaces, ducts and pipes, with storeys, units and object placements.
//
// Geometry is read from swept solids (rectangle, circle, I/L/T/U/C shapes,
// arbitrary closed profiles), mapped items and boolean results; faceted or
// tessellated bodies fall back to their bounding points. Every element is then
// fitted to AFAD's parametric kinds (an oriented rectangle in plan + height),
// so imported objects stay editable like native ones.

import { makeBeam, makeColumn, makeMep, makeOpening, makeRoom, makeSlab, makeWall } from './create';
import { DEFAULT_MATERIALS, familiesOf, SYSTEM_COLORS } from './families';
import { uid } from './store';
import type { Element, Kind, Level, Project, Vec2, Wall } from './types';

// ---------------- STEP parsing ----------------

export type Val = number | string | null | Ref | Enum | Val[] | Typed;
export interface Ref { ref: number }
export interface Enum { e: string }
export interface Typed { t: string; v: Val[] }
export interface Ent { id: number; type: string; a: Val[] }

const isRef = (v: Val): v is Ref => !!v && typeof v === 'object' && 'ref' in v;
const isEnum = (v: Val): v is Enum => !!v && typeof v === 'object' && 'e' in v;

/** Decodes STEP string escapes (\X2\…\X0\, \X\hh, \S\c). */
function decodeStr(s: string): string {
  return s
    .replace(/\\X2\\([0-9A-F]+?)\\X0\\/gi, (_, hex: string) => {
      let out = '';
      for (let i = 0; i + 3 < hex.length + 1; i += 4) out += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16));
      return out;
    })
    .replace(/\\X\\([0-9A-F]{2})/gi, (_, hh: string) => String.fromCharCode(parseInt(hh, 16)))
    .replace(/\\S\\(.)/g, (_, c: string) => String.fromCharCode(c.charCodeAt(0) + 128));
}

export function parseStep(text: string): Map<number, Ent> {
  const ents = new Map<number, Ent>();
  const start = text.search(/\bDATA\s*;/i);
  let i = start < 0 ? 0 : text.indexOf(';', start) + 1;
  const n = text.length;
  const ws = () => {
    for (;;) {
      while (i < n && text.charCodeAt(i) <= 32) i++;
      if (text.startsWith('/*', i)) {
        const e = text.indexOf('*/', i + 2);
        i = e < 0 ? n : e + 2;
      } else return;
    }
  };
  const value = (): Val => {
    ws();
    const c = text[i];
    if (c === "'") {
      let s = '';
      i++;
      for (;;) {
        const j = text.indexOf("'", i);
        if (j < 0) {
          i = n;
          break;
        }
        s += text.slice(i, j);
        if (text[j + 1] === "'") {
          s += "'";
          i = j + 2;
        } else {
          i = j + 1;
          break;
        }
      }
      return decodeStr(s);
    }
    if (c === '(') return list();
    if (c === '#') {
      i++;
      const m = /^\d+/.exec(text.slice(i, i + 20))!;
      i += m[0].length;
      return { ref: Number(m[0]) };
    }
    if (c === '$' || c === '*') {
      i++;
      return null;
    }
    if (c === '.') {
      const j = text.indexOf('.', i + 1);
      const e = text.slice(i + 1, j);
      i = j + 1;
      return { e };
    }
    if (c === '"') {
      const j = text.indexOf('"', i + 1);
      i = j + 1;
      return null; // binary – unused
    }
    if (/[A-Za-z]/.test(c)) {
      const m = /^[A-Za-z0-9_]+/.exec(text.slice(i, i + 80))!;
      i += m[0].length;
      ws();
      const v = text[i] === '(' ? list() : [];
      return { t: m[0].toUpperCase(), v };
    }
    const m = /^[-+0-9.Ee]+/.exec(text.slice(i, i + 40));
    if (!m) {
      i++;
      return null;
    }
    i += m[0].length;
    return Number(m[0]);
  };
  const list = (): Val[] => {
    const out: Val[] = [];
    i++; // (
    ws();
    if (text[i] === ')') {
      i++;
      return out;
    }
    for (;;) {
      out.push(value());
      ws();
      if (text[i] === ',') {
        i++;
        continue;
      }
      if (text[i] === ')') i++;
      return out;
    }
  };
  while (i < n) {
    ws();
    if (text[i] !== '#') {
      if (text.startsWith('ENDSEC', i)) break;
      const j = text.indexOf(';', i);
      if (j < 0) break;
      i = j + 1;
      continue;
    }
    i++;
    const m = /^(\d+)\s*=\s*/.exec(text.slice(i, i + 40));
    if (!m) continue;
    i += m[0].length;
    const id = Number(m[1]);
    const tm = /^[A-Za-z0-9_]+/.exec(text.slice(i, i + 80));
    if (!tm) {
      // complex entity instance: (A(...)B(...)) – keep the first part's name
      if (text[i] === '(') {
        const parts: Typed[] = [];
        i++;
        ws();
        while (i < n && text[i] !== ')') {
          const v = value();
          if (v && typeof v === 'object' && 't' in v) parts.push(v);
          ws();
        }
        i++;
        ents.set(id, { id, type: parts.map((p) => p.t).join('+'), a: parts.flatMap((p) => p.v) });
      }
    } else {
      i += tm[0].length;
      ws();
      const a = text[i] === '(' ? list() : [];
      ents.set(id, { id, type: tm[0].toUpperCase(), a });
    }
    const j = text.indexOf(';', i);
    i = j < 0 ? n : j + 1;
  }
  return ents;
}

// ---------------- maths ----------------

type V3 = [number, number, number];
/** Affine transform: rows of a 3×4 matrix. */
type M = [number, number, number, number, number, number, number, number, number, number, number, number];
const I: M = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
const mul = (a: M, b: M): M => {
  const r = new Array(12).fill(0) as M;
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 4; col++) {
      let s = col === 3 ? a[row * 4 + 3] : 0;
      for (let k = 0; k < 3; k++) s += a[row * 4 + k] * b[k * 4 + col];
      r[row * 4 + col] = s;
    }
  }
  return r;
};
const apply = (m: M, p: V3): V3 => [
  m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + m[3],
  m[4] * p[0] + m[5] * p[1] + m[6] * p[2] + m[7],
  m[8] * p[0] + m[9] * p[1] + m[10] * p[2] + m[11],
];
const applyDir = (m: M, p: V3): V3 => [m[0] * p[0] + m[1] * p[1] + m[2] * p[2], m[4] * p[0] + m[5] * p[1] + m[6] * p[2], m[8] * p[0] + m[9] * p[1] + m[10] * p[2]];
const norm = (v: V3): V3 => {
  const l = Math.hypot(...v) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const fromAxes = (o: V3, x: V3, y: V3, z: V3): M => [x[0], y[0], z[0], o[0], x[1], y[1], z[1], o[1], x[2], y[2], z[2], o[2]];

// ---------------- reader ----------------

export interface IfcImportReport {
  schema: string;
  unitScale: number;
  storeys: number;
  imported: Partial<Record<Kind, number>>;
  skipped: Record<string, number>;
  warnings: string[];
}

class Reader {
  scale = 1;
  private plCache = new Map<number, M>();
  constructor(readonly ents: Map<number, Ent>) {}

  get(v: Val | undefined): Ent | undefined {
    return v && isRef(v) ? this.ents.get(v.ref) : undefined;
  }
  num(v: Val | undefined): number {
    if (typeof v === 'number') return v;
    if (v && typeof v === 'object' && 't' in v && typeof v.v[0] === 'number') return v.v[0];
    return NaN;
  }
  str(v: Val | undefined): string {
    if (typeof v === 'string') return v;
    if (v && typeof v === 'object' && 't' in v && typeof v.v[0] === 'string') return v.v[0];
    return '';
  }
  point(v: Val | undefined): V3 {
    const e = this.get(v);
    const c = (e?.a[0] as number[] | undefined) ?? [0, 0, 0];
    return [(c[0] ?? 0) * this.scale, (c[1] ?? 0) * this.scale, (c[2] ?? 0) * this.scale];
  }
  dir(v: Val | undefined, fallback: V3): V3 {
    const e = this.get(v);
    if (!e) return fallback;
    const c = e.a[0] as number[];
    return norm([c[0] ?? 0, c[1] ?? 0, c[2] ?? 0]);
  }

  /** IfcAxis2Placement2D/3D → matrix. */
  axis(v: Val | undefined): M {
    const e = this.get(v);
    if (!e) return I;
    const o = this.point(e.a[0]);
    if (e.type === 'IFCAXIS2PLACEMENT2D') {
      const x = this.dir(e.a[1], [1, 0, 0]);
      const xx = norm([x[0], x[1], 0]);
      return fromAxes(o, xx, [-xx[1], xx[0], 0], [0, 0, 1]);
    }
    const z = this.dir(e.a[1], [0, 0, 1]);
    let x = this.dir(e.a[2], Math.abs(z[2]) > 0.99 ? [1, 0, 0] : norm(cross([0, 0, 1], z)));
    x = norm(([x[0] - z[0] * dot(x, z), x[1] - z[1] * dot(x, z), x[2] - z[2] * dot(x, z)] as V3));
    return fromAxes(o, x, cross(z, x), z);
  }

  /** IfcLocalPlacement chain → world matrix. */
  placement(v: Val | undefined, depth = 0): M {
    const e = this.get(v);
    if (!e || depth > 50) return I;
    const cached = this.plCache.get(e.id);
    if (cached) return cached;
    let m = I;
    if (e.type === 'IFCLOCALPLACEMENT') m = mul(this.placement(e.a[0], depth + 1), this.axis(e.a[1]));
    this.plCache.set(e.id, m);
    return m;
  }

  /** Profile outline (in profile coords) and whether it is circular. */
  profile(v: Val | undefined): { pts: V3[]; round?: number } | null {
    const e = this.get(v);
    if (!e) return null;
    const s = this.scale;
    const pos = e.type.endsWith('PROFILEDEF') && e.type !== 'IFCARBITRARYCLOSEDPROFILEDEF' && e.type !== 'IFCARBITRARYPROFILEDEFWITHVOIDS' ? this.axis(e.a[2]) : I;
    const rect = (w: number, d: number): V3[] => [[-w / 2, -d / 2, 0], [w / 2, -d / 2, 0], [w / 2, d / 2, 0], [-w / 2, d / 2, 0]].map((p) => apply(pos, p as V3));
    switch (e.type) {
      case 'IFCRECTANGLEPROFILEDEF':
      case 'IFCROUNDEDRECTANGLEPROFILEDEF':
      case 'IFCRECTANGLEHOLLOWPROFILEDEF':
        return { pts: rect(this.num(e.a[3]) * s, this.num(e.a[4]) * s) };
      case 'IFCCIRCLEPROFILEDEF':
      case 'IFCCIRCLEHOLLOWPROFILEDEF': {
        const r = this.num(e.a[3]) * s;
        const pts: V3[] = Array.from({ length: 16 }, (_, k) => apply(pos, [r * Math.cos((k * Math.PI) / 8), r * Math.sin((k * Math.PI) / 8), 0]));
        return { pts, round: r };
      }
      case 'IFCELLIPSEPROFILEDEF':
        return { pts: rect(2 * this.num(e.a[3]) * s, 2 * this.num(e.a[4]) * s) };
      case 'IFCISHAPEPROFILEDEF':
      case 'IFCASYMMETRICISHAPEPROFILEDEF':
      case 'IFCTSHAPEPROFILEDEF':
      case 'IFCUSHAPEPROFILEDEF':
      case 'IFCCSHAPEPROFILEDEF':
      case 'IFCZSHAPEPROFILEDEF':
        // IfcI/T/U/C/Z: Depth and FlangeWidth (attribute order differs: I has width first)
        return e.type === 'IFCISHAPEPROFILEDEF' || e.type === 'IFCASYMMETRICISHAPEPROFILEDEF'
          ? { pts: rect(this.num(e.a[3]) * s, this.num(e.a[4]) * s) }
          : { pts: rect(this.num(e.a[4]) * s, this.num(e.a[3]) * s) };
      case 'IFCLSHAPEPROFILEDEF':
        return { pts: rect((this.num(e.a[4]) || this.num(e.a[3])) * s, this.num(e.a[3]) * s) };
      case 'IFCARBITRARYCLOSEDPROFILEDEF':
      case 'IFCARBITRARYPROFILEDEFWITHVOIDS':
        return { pts: this.curve(e.a[2]) };
      case 'IFCDERIVEDPROFILEDEF': {
        const base = this.profile(e.a[2]);
        const op = this.get(e.a[3]);
        if (!base || !op) return base;
        const m = this.operator(op);
        return { ...base, pts: base.pts.map((p) => apply(m, p)) };
      }
      default:
        return null;
    }
  }

  /** Closed curve → polygon points (polyline, indexed poly curve, composite of polylines). */
  curve(v: Val | undefined, depth = 0): V3[] {
    const e = this.get(v);
    if (!e || depth > 10) return [];
    const s = this.scale;
    switch (e.type) {
      case 'IFCPOLYLINE': {
        const pts = (e.a[0] as Val[]).map((p) => this.point(p));
        if (pts.length > 1 && Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]) < 1e-9) pts.pop();
        return pts;
      }
      case 'IFCINDEXEDPOLYCURVE': {
        const list = this.get(e.a[0]);
        const coords = ((list?.a[0] as number[][]) ?? []).map((c) => [c[0] * s, c[1] * s, (c[2] ?? 0) * s] as V3);
        const segs = e.a[1] as Val[] | null;
        let pts: V3[] = coords;
        if (Array.isArray(segs) && segs.length) {
          pts = [];
          for (const sg of segs) {
            const idx = (sg as Typed).v?.[0] as number[] | undefined;
            for (const k of idx ?? []) {
              const p = coords[k - 1];
              if (p && !(pts.length && pts[pts.length - 1] === p)) pts.push(p);
            }
          }
        }
        if (pts.length > 1 && pts[0] === pts[pts.length - 1]) pts.pop();
        return pts;
      }
      case 'IFCCOMPOSITECURVE': {
        const out: V3[] = [];
        for (const seg of (e.a[0] as Val[]) ?? []) {
          const se = this.get(seg);
          for (const p of this.curve(se?.a[2], depth + 1)) out.push(p);
        }
        return out;
      }
      case 'IFCTRIMMEDCURVE':
        return this.curve(e.a[0], depth + 1);
      case 'IFCCIRCLE': {
        const m = this.axis(e.a[0]);
        const r = this.num(e.a[1]) * s;
        return Array.from({ length: 16 }, (_, k) => apply(m, [r * Math.cos((k * Math.PI) / 8), r * Math.sin((k * Math.PI) / 8), 0]));
      }
      default:
        return [];
    }
  }

  operator(e: Ent): M {
    // IfcCartesianTransformationOperator(2D/3D)(Axis1, Axis2, LocalOrigin, Scale, [Axis3])
    const o = this.point(e.a[2]);
    const sc = typeof e.a[3] === 'number' ? e.a[3] : 1;
    const x = this.dir(e.a[0], [1, 0, 0]);
    const z = e.type.includes('3D') ? this.dir(e.a[4], [0, 0, 1]) : ([0, 0, 1] as V3);
    const y = e.a[1] ? this.dir(e.a[1], cross(z, x)) : cross(z, x);
    return fromAxes(o, x.map((c) => c * sc) as V3, y.map((c) => c * sc) as V3, z.map((c) => c * sc) as V3);
  }

  /** Representation item → solids in item coordinates. */
  solids(v: Val | undefined, m: M, out: Solid[], depth = 0): void {
    const e = this.get(v);
    if (!e || depth > 12) return;
    switch (e.type) {
      case 'IFCEXTRUDEDAREASOLID':
      case 'IFCEXTRUDEDAREASOLIDTAPERED': {
        const prof = this.profile(e.a[0]);
        if (!prof || prof.pts.length < 2) return;
        const pm = mul(m, this.axis(e.a[1]));
        const d = this.dir(e.a[2], [0, 0, 1]);
        const depthV = this.num(e.a[3]) * this.scale;
        const base = prof.pts.map((p) => apply(pm, p));
        const ext = applyDir(pm, [d[0] * depthV, d[1] * depthV, d[2] * depthV]);
        out.push({ base, ext, round: prof.round, profileArea: Math.abs(area2(prof.pts)) });
        return;
      }
      case 'IFCMAPPEDITEM': {
        const map = this.get(e.a[0]);
        const target = this.get(e.a[1]);
        if (!map) return;
        let mm = target ? mul(m, this.operator(target)) : m;
        mm = mul(mm, this.axis(map.a[0]));
        const rep = this.get(map.a[1]);
        for (const it of (rep?.a[3] as Val[]) ?? []) this.solids(it, mm, out, depth + 1);
        return;
      }
      case 'IFCBOOLEANRESULT':
      case 'IFCBOOLEANCLIPPINGRESULT':
        this.solids(e.a[1], m, out, depth + 1);
        return;
      case 'IFCFACETEDBREP':
      case 'IFCFACETEDBREPWITHVOIDS':
      case 'IFCPOLYGONALFACESET':
      case 'IFCTRIANGULATEDFACESET':
      case 'IFCSHELLBASEDSURFACEMODEL':
      case 'IFCFACEBASEDSURFACEMODEL': {
        const pts = this.cloud(e).map((p) => apply(m, p));
        if (pts.length) out.push({ base: pts, ext: [0, 0, 0], cloud: true });
        return;
      }
      case 'IFCBOUNDINGBOX': {
        const c = this.point(e.a[0]);
        const [x, y, z] = [this.num(e.a[1]) * this.scale, this.num(e.a[2]) * this.scale, this.num(e.a[3]) * this.scale];
        const pts: V3[] = [c, [c[0] + x, c[1], c[2]], [c[0] + x, c[1] + y, c[2]], [c[0], c[1] + y, c[2]]].map((p) => apply(m, p as V3));
        out.push({ base: pts, ext: applyDir(m, [0, 0, z]) });
        return;
      }
      default:
        return;
    }
  }

  /** Every vertex of a faceted/tessellated body. */
  private cloud(e: Ent): V3[] {
    const s = this.scale;
    if (e.type === 'IFCTRIANGULATEDFACESET' || e.type === 'IFCPOLYGONALFACESET') {
      const list = this.get(e.a[0]);
      return ((list?.a[0] as number[][]) ?? []).map((c) => [c[0] * s, c[1] * s, c[2] * s] as V3);
    }
    const seen = new Set<number>();
    const out: V3[] = [];
    const visit = (v: Val | undefined, d: number) => {
      const x = this.get(v);
      if (!x || d > 8 || seen.has(x.id)) return;
      seen.add(x.id);
      if (x.type === 'IFCCARTESIANPOINT') {
        out.push(this.point(v));
        return;
      }
      for (const a of x.a) {
        if (isRef(a)) visit(a, d + 1);
        else if (Array.isArray(a)) for (const b of a) if (isRef(b)) visit(b, d + 1);
      }
    };
    visit({ ref: e.id }, 0);
    return out;
  }

  /** Product → world-space solids from its Body (or first) representation. */
  productSolids(p: Ent): Solid[] {
    const m = this.placement(p.a[5]);
    const shape = this.get(p.a[6]);
    if (!shape) return [];
    const reps = ((shape.a[2] as Val[]) ?? []).map((r) => this.get(r)).filter((r): r is Ent => !!r);
    const ranked = [...reps].sort((a, b) => rank(this.str(b.a[1])) - rank(this.str(a.a[1])));
    for (const rep of ranked) {
      const out: Solid[] = [];
      for (const it of (rep.a[3] as Val[]) ?? []) this.solids(it, m, out);
      if (out.length) return out;
    }
    return [];
  }
}

const rank = (id: string) => (id === 'Body' ? 3 : id === 'Box' ? 1 : id === 'Axis' || id === 'FootPrint' ? 0 : 2);

interface Solid {
  base: V3[];
  ext: V3;
  round?: number;
  profileArea?: number;
  cloud?: boolean;
}

const area2 = (pts: { 0: number; 1: number }[]) => {
  let a = 0;
  for (let k = 0; k < pts.length; k++) {
    const p = pts[k], q = pts[(k + 1) % pts.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
};

// ---------------- fitting ----------------

interface Fit {
  /** Plan footprint (convex hull) and its oriented rectangle. */
  hull: Vec2[];
  center: Vec2;
  /** Unit vector along the long side. */
  u: Vec2;
  length: number;
  width: number;
  z0: number;
  z1: number;
  round?: number;
  /** Plan outline when the body is a vertical extrusion (slabs, spaces). */
  outline?: Vec2[];
  /** Extrusion length of a single swept solid, and whether it is a sloped (non-horizontal) one. */
  thick?: number;
  sloped?: boolean;
}

function convexHull(pts: Vec2[]): Vec2[] {
  const p = [...pts].sort((a, b) => a.x - b.x || a.y - b.y);
  if (p.length < 3) return p;
  const cr = (o: Vec2, a: Vec2, b: Vec2) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: Vec2[] = [];
  for (const q of p) {
    while (lower.length >= 2 && cr(lower[lower.length - 2], lower[lower.length - 1], q) <= 1e-12) lower.pop();
    lower.push(q);
  }
  const upper: Vec2[] = [];
  for (let k = p.length - 1; k >= 0; k--) {
    const q = p[k];
    while (upper.length >= 2 && cr(upper[upper.length - 2], upper[upper.length - 1], q) <= 1e-12) upper.pop();
    upper.push(q);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

function fit(solids: Solid[]): Fit | null {
  const all: V3[] = [];
  for (const s of solids) for (const p of s.base) all.push(p, [p[0] + s.ext[0], p[1] + s.ext[1], p[2] + s.ext[2]]);
  if (all.length < 2) return null;
  const hull = convexHull(all.map((p) => ({ x: p[0], y: p[1] })));
  if (hull.length < 2) return null;
  // Minimum-area rectangle over hull edge directions (rotating calipers, brute force).
  let best = { area: Infinity, u: { x: 1, y: 0 }, min: [0, 0], max: [0, 0] };
  for (let k = 0; k < hull.length; k++) {
    const a = hull[k], b = hull[(k + 1) % hull.length];
    const L = Math.hypot(b.x - a.x, b.y - a.y);
    if (L < 1e-9) continue;
    const u = { x: (b.x - a.x) / L, y: (b.y - a.y) / L };
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const p of hull) {
      const pu = p.x * u.x + p.y * u.y, pv = -p.x * u.y + p.y * u.x;
      u0 = Math.min(u0, pu); u1 = Math.max(u1, pu); v0 = Math.min(v0, pv); v1 = Math.max(v1, pv);
    }
    const area = (u1 - u0) * (v1 - v0);
    if (area < best.area - 1e-9) best = { area, u, min: [u0, v0], max: [u1, v1] };
  }
  let u = best.u;
  let length = best.max[0] - best.min[0];
  let width = best.max[1] - best.min[1];
  const cu = (best.min[0] + best.max[0]) / 2, cv = (best.min[1] + best.max[1]) / 2;
  const center = { x: cu * u.x - cv * u.y, y: cu * u.y + cv * u.x };
  if (width > length) {
    [length, width] = [width, length];
    u = { x: -u.y, y: u.x };
  }
  // Prefer directions pointing +x / +y for stable a→b.
  if (u.x < -1e-9 || (Math.abs(u.x) < 1e-9 && u.y < 0)) u = { x: -u.x, y: -u.y };
  const zs = all.map((p) => p[2]);
  const single = solids.length === 1 ? solids[0] : null;
  const vertical = single && !single.cloud && Math.abs(single.ext[0]) + Math.abs(single.ext[1]) < 1e-6 && single.base.length >= 3;
  return {
    hull,
    center,
    u,
    length,
    width,
    z0: Math.min(...zs),
    z1: Math.max(...zs),
    round: single?.round,
    outline: vertical ? single!.base.map((p) => ({ x: p[0], y: p[1] })) : undefined,
    thick: single && !single.cloud ? Math.hypot(...single.ext) : undefined,
    sloped: !!single && !single.cloud && (!vertical || Math.max(...single.base.map((p) => p[2])) - Math.min(...single.base.map((p) => p[2])) > 0.01),
  };
}

// ---------------- mapping ----------------

const KIND_OF: Record<string, Kind> = {
  IFCWALL: 'wall', IFCWALLSTANDARDCASE: 'wall', IFCWALLELEMENTEDCASE: 'wall', IFCCURTAINWALL: 'wall',
  IFCCOLUMN: 'column', IFCCOLUMNSTANDARDCASE: 'column',
  IFCBEAM: 'beam', IFCBEAMSTANDARDCASE: 'beam',
  IFCSLAB: 'slab', IFCSLABSTANDARDCASE: 'slab', IFCSLABELEMENTEDCASE: 'slab',
  IFCDOOR: 'door', IFCDOORSTANDARDCASE: 'door',
  IFCWINDOW: 'window', IFCWINDOWSTANDARDCASE: 'window',
  IFCSPACE: 'room',
  IFCDUCTSEGMENT: 'mep', IFCPIPESEGMENT: 'mep', IFCFLOWSEGMENT: 'mep', IFCCABLECARRIERSEGMENT: 'mep',
};
const IGNORE = /^(IFCOPENINGELEMENT|IFCOPENINGSTANDARDCASE|IFCSITE|IFCBUILDING|IFCBUILDINGSTOREY|IFCPROJECT|IFCVIRTUALELEMENT|IFCANNOTATION|IFCGRID)$/;
const PRODUCT = /^IFC[A-Z]+$/;

function guessMaterial(name: string, kind: Kind): string {
  const n = name.toLowerCase();
  if (/concrete|beton|\brc\b|cast.in|precast/.test(n)) return 'concrete';
  if (/brick|bata/.test(n)) return 'brick';
  if (/block|cmu|masonry/.test(n)) return 'block';
  if (/gyps|plaster|drywall|partition/.test(n)) return 'gypsum';
  if (/glass|glaz|curtain/.test(n)) return 'glass';
  if (/steel|metal|\bs\d{3}\b/.test(n)) return 'steel';
  if (/timber|wood|glulam|clt/.test(n)) return 'timber';
  return kind === 'wall' ? 'block' : 'concrete';
}

/** Family of the right kind whose main size is closest to the measured one. */
function pickFamily(kind: Kind, size: number, material?: string): string {
  const fams = familiesOf(kind);
  const key = kind === 'wall' || kind === 'slab' ? 'thickness' : 'width';
  let best = fams[0];
  let bestD = Infinity;
  for (const f of fams) {
    const v = Number(f.params[key] ?? NaN);
    let d = Number.isFinite(v) ? Math.abs(v - size) : 1;
    if (material && f.params.material && f.params.material !== material) d += 0.5;
    if (d < bestD) {
      bestD = d;
      best = f;
    }
  }
  return best.id;
}

export function importIFC(text: string, opts: { name?: string } = {}): { project: Project; report: IfcImportReport } {
  if (!/ISO-10303-21/.test(text.slice(0, 200))) throw new Error('Not an IFC (STEP) file');
  const schema = /FILE_SCHEMA\s*\(\s*\(\s*'([^']+)'/i.exec(text)?.[1] ?? 'IFC';
  const ents = parseStep(text);
  const R = new Reader(ents);
  const report: IfcImportReport = { schema, unitScale: 1, storeys: 0, imported: {}, skipped: {}, warnings: [] };

  // --- units ---
  const byType = new Map<string, Ent[]>();
  for (const e of ents.values()) {
    const l = byType.get(e.type);
    if (l) l.push(e);
    else byType.set(e.type, [e]);
  }
  const ofType = (...t: string[]) => t.flatMap((x) => byType.get(x) ?? []);
  const proj = ofType('IFCPROJECT')[0];
  const ua = R.get(proj?.a[8]);
  for (const u of (ua?.a[0] as Val[]) ?? []) {
    const ue = R.get(u);
    if (!ue) continue;
    if (ue.type === 'IFCSIUNIT' && isEnum(ue.a[1]) && ue.a[1].e === 'LENGTHUNIT') {
      const pre = isEnum(ue.a[2]) ? ue.a[2].e : '';
      R.scale = { MILLI: 0.001, CENTI: 0.01, DECI: 0.1, KILO: 1000 }[pre] ?? 1;
    } else if (ue.type === 'IFCCONVERSIONBASEDUNIT' && isEnum(ue.a[1]) && ue.a[1].e === 'LENGTHUNIT') {
      const mwu = R.get(ue.a[3]);
      const factor = R.num(mwu?.a[0]);
      const base = R.get(mwu?.a[1]);
      const bp = base && isEnum(base.a[2]) ? ({ MILLI: 0.001, CENTI: 0.01 } as Record<string, number>)[base.a[2].e] ?? 1 : 1;
      if (Number.isFinite(factor)) R.scale = factor * bp;
      else if (/FOOT/i.test(R.str(ue.a[2]))) R.scale = 0.3048;
      else if (/INCH/i.test(R.str(ue.a[2]))) R.scale = 0.0254;
    }
  }
  report.unitScale = R.scale;

  // --- storeys ---
  const storeyEnts = ofType('IFCBUILDINGSTOREY');
  const levels: Level[] = storeyEnts
    .map((s) => {
      const m = R.placement(s.a[5]);
      const z = Number.isFinite(m[11]) && (m[11] !== 0 || !Number.isFinite(R.num(s.a[9]))) ? m[11] : R.num(s.a[9]) * R.scale;
      return { id: uid(), name: R.str(s.a[2]) || R.str(s.a[7]) || 'Level', elevation: Number((Number.isFinite(z) ? z : 0).toFixed(4)), height: 3, sid: s.id };
    })
    .sort((a, b) => a.elevation - b.elevation)
    .map((l, k, arr) => ({ ...l, height: k + 1 < arr.length ? Math.max(2.4, arr[k + 1].elevation - l.elevation) : 3.5 }));
  if (!levels.length) levels.push({ id: uid(), name: 'Level 1', elevation: 0, height: 3.5, sid: -1 } as Level & { sid: number });
  report.storeys = storeyEnts.length;
  const levelBySid = new Map((levels as (Level & { sid: number })[]).map((l) => [l.sid, l]));

  // --- containment (product → storey), incl. spaces aggregated under storeys ---
  const storeyOf = new Map<number, Level>();
  for (const r of ofType('IFCRELCONTAINEDINSPATIALSTRUCTURE')) {
    const target = (r.a[5] as Ref | null)?.ref;
    const lvl = target !== undefined ? levelBySid.get(target) : undefined;
    if (lvl) for (const x of (r.a[4] as Val[]) ?? []) if (isRef(x)) storeyOf.set(x.ref, lvl);
  }
  const children = new Map<number, number[]>();
  for (const r of ofType('IFCRELAGGREGATES')) {
    const parent = (r.a[4] as Ref | null)?.ref;
    if (parent === undefined) continue;
    const list = ((r.a[5] as Val[]) ?? []).filter(isRef).map((x) => x.ref);
    children.set(parent, [...(children.get(parent) ?? []), ...list]);
    const lvl = levelBySid.get(parent);
    if (lvl) for (const c of list) storeyOf.set(c, lvl);
  }
  // Parts of aggregates (e.g. roof → slabs, curtain wall → plates) inherit the storey.
  for (const [parent, kids] of children) {
    const lvl = storeyOf.get(parent);
    if (lvl) for (const c of kids) if (!storeyOf.has(c)) storeyOf.set(c, lvl);
  }
  const levelFor = (id: number, z: number): Level => {
    const l = storeyOf.get(id);
    if (l) return l;
    let best = levels[0];
    for (const lv of levels) if (lv.elevation <= z + 0.05) best = lv;
    return best;
  };

  // --- materials and systems ---
  const matName = new Map<number, string>();
  for (const r of ofType('IFCRELASSOCIATESMATERIAL')) {
    const m = R.get(r.a[5]);
    let name = '';
    if (m?.type === 'IFCMATERIAL') name = R.str(m.a[0]);
    else if (m) {
      // layer set usage / layer set / constituent set: first material name found
      const seen = new Set<number>();
      const dig = (e: Ent | undefined, d: number): string => {
        if (!e || d > 5 || seen.has(e.id)) return '';
        seen.add(e.id);
        if (e.type === 'IFCMATERIAL') return R.str(e.a[0]);
        for (const a of e.a) {
          const vals = Array.isArray(a) ? a : [a];
          for (const v of vals) {
            const got = dig(R.get(v as Val), d + 1);
            if (got) return got;
          }
        }
        return '';
      };
      name = dig(m, 0);
    }
    if (name) for (const x of (r.a[4] as Val[]) ?? []) if (isRef(x)) matName.set(x.ref, name);
  }
  const systemOf = new Map<number, string>();
  for (const r of ofType('IFCRELASSIGNSTOGROUP')) {
    const g = R.get(r.a[6]);
    if (!g || !/SYSTEM/.test(g.type)) continue;
    const name = R.str(g.a[2]) || R.str(g.a[5]);
    for (const x of (r.a[4] as Val[]) ?? []) if (isRef(x)) systemOf.set(x.ref, name);
  }

  // --- openings: element → host wall ---
  const openingHost = new Map<number, number>();
  for (const r of ofType('IFCRELVOIDSELEMENT')) {
    const host = (r.a[4] as Ref | null)?.ref;
    const op = (r.a[5] as Ref | null)?.ref;
    if (host !== undefined && op !== undefined) openingHost.set(op, host);
  }
  const fillOpening = new Map<number, number>();
  for (const r of ofType('IFCRELFILLSELEMENT')) {
    const op = (r.a[4] as Ref | null)?.ref;
    const fill = (r.a[5] as Ref | null)?.ref;
    if (op !== undefined && fill !== undefined) fillOpening.set(fill, op);
  }

  // --- products ---
  const elements: Element[] = [];
  const wallByEnt = new Map<number, Wall>();
  const marks = new Map<Kind, number>();
  const nextMark = (k: Kind) => {
    const n = (marks.get(k) ?? 0) + 1;
    marks.set(k, n);
    return `${{ wall: 'W', column: 'C', beam: 'B', slab: 'F', door: 'D', window: 'WN', room: '', grid: '', mep: 'M' }[k]}${String(n).padStart(2, '0')}`;
  };
  const count = (k: Kind) => (report.imported[k] = (report.imported[k] ?? 0) + 1);
  const skip = (t: string) => (report.skipped[t] = (report.skipped[t] ?? 0) + 1);
  const deferred: { e: Ent; kind: 'door' | 'window' }[] = [];
  const nameOf = (e: Ent) => R.str(e.a[2]);
  const tagOf = (e: Ent, k: Kind) => {
    const tag = R.str(e.a[7]);
    const nm = nameOf(e);
    // Revit puts element ids in Tag; prefer short readable names.
    return tag && tag.length <= 8 && !/^\d{5,}$/.test(tag) ? tag : nm && nm.length <= 8 ? nm : nextMark(k);
  };

  for (const e of ents.values()) {
    const kind = KIND_OF[e.type];
    if (!kind) {
      if (PRODUCT.test(e.type) && !IGNORE.test(e.type) && e.a.length >= 7 && R.get(e.a[6])?.type === 'IFCPRODUCTDEFINITIONSHAPE') skip(e.type);
      continue;
    }
    if (kind === 'door' || kind === 'window') {
      deferred.push({ e, kind });
      continue;
    }
    // Slabs/walls made of parts (aggregates) are imported via their parts.
    if (children.has(e.id) && !R.get(e.a[6])) continue;
    const solids = R.productSolids(e);
    const f = fit(solids);
    if (!f) {
      skip(`${e.type} (no geometry)`);
      continue;
    }
    const lvl = levelFor(e.id, f.z0);
    const el = lvl.elevation;
    const mat = guessMaterial(matName.get(e.id) ?? R.str(e.a[4]) ?? '', kind);
    const a = { x: f.center.x - (f.u.x * f.length) / 2, y: f.center.y - (f.u.y * f.length) / 2 };
    const b = { x: f.center.x + (f.u.x * f.length) / 2, y: f.center.y + (f.u.y * f.length) / 2 };
    switch (kind) {
      case 'wall': {
        const w = makeWall(lvl, pickFamily('wall', f.width, e.type === 'IFCCURTAINWALL' ? 'glass' : mat), a, b, tagOf(e, 'wall'));
        w.thickness = Number(Math.max(0.05, f.width).toFixed(4));
        w.height = Number(Math.max(0.1, f.z1 - f.z0).toFixed(4));
        w.baseOffset = Number((f.z0 - el).toFixed(4));
        w.material = e.type === 'IFCCURTAINWALL' ? 'glass' : mat;
        elements.push(w);
        wallByEnt.set(e.id, w);
        count('wall');
        break;
      }
      case 'column': {
        const c = makeColumn(lvl, pickFamily('column', f.width, mat), f.center, tagOf(e, 'column'));
        if (f.round) {
          c.shape = 'round';
          c.width = c.depth = Number((f.round * 2).toFixed(4));
        } else {
          c.width = Number(f.length.toFixed(4));
          c.depth = Number(f.width.toFixed(4));
          c.rotation = Number(((Math.atan2(f.u.y, f.u.x) * 180) / Math.PI).toFixed(3));
        }
        c.height = Number((f.z1 - f.z0).toFixed(4));
        c.material = mat;
        elements.push(c);
        count('column');
        break;
      }
      case 'beam': {
        const bm = makeBeam(lvl, pickFamily('beam', f.width, mat), a, b, tagOf(e, 'beam'));
        bm.width = Number(f.width.toFixed(4));
        bm.depth = Number((f.z1 - f.z0).toFixed(4));
        bm.topOffset = Number((f.z1 - el).toFixed(4));
        bm.material = mat;
        elements.push(bm);
        count('beam');
        break;
      }
      case 'slab': {
        const pts = (f.outline && Math.abs(polyArea(f.outline)) > 0.01 ? f.outline : f.hull).map((p) => ({ x: Number(p.x.toFixed(4)), y: Number(p.y.toFixed(4)) }));
        if (pts.length < 3) {
          skip(`${e.type} (degenerate)`);
          break;
        }
        // Sloped roofs/ramps become flat slabs at their mean height with their true thickness.
        const thk = f.sloped && f.thick ? f.thick : f.z1 - f.z0;
        const top = f.sloped && f.thick ? (f.z0 + f.z1) / 2 + thk / 2 : f.z1;
        if (f.sloped) report.warnings.push(`${nameOf(e) || e.type}: sloped slab flattened at mean height ${((f.z0 + f.z1) / 2).toFixed(2)} m.`);
        const s = makeSlab(lvl, pickFamily('slab', thk, mat), polyArea(pts) < 0 ? pts.reverse() : pts, tagOf(e, 'slab'));
        s.thickness = Number(Math.max(0.02, thk).toFixed(4));
        s.offset = Number((top - el).toFixed(4));
        s.material = mat;
        elements.push(s);
        count('slab');
        break;
      }
      case 'room': {
        const pts = (f.outline ?? f.hull).map((p) => ({ x: Number(p.x.toFixed(4)), y: Number(p.y.toFixed(4)) }));
        if (pts.length < 3) break;
        const long = R.str(e.a[7]);
        const r = makeRoom(lvl, polyArea(pts) < 0 ? pts.reverse() : pts, long || nameOf(e) || 'Room', long ? nameOf(e) : '');
        elements.push(r);
        count('room');
        break;
      }
      case 'mep': {
        const isPipe = /PIPE/.test(e.type);
        const dz = f.z1 - f.z0;
        const vertical = f.length < dz * 0.8;
        if (vertical) {
          skip(`${e.type} (vertical riser)`);
          break;
        }
        const fid = isPipe ? 'pipe-cw-50' : 'duct-sa-600x400';
        const m = makeMep(lvl, fid, a, b, tagOf(e, 'mep'));
        m.service = isPipe ? 'pipe' : 'duct';
        m.shape = f.round ? 'round' : 'rect';
        m.width = Number((f.round ? f.round * 2 : f.width).toFixed(4));
        m.height = Number((f.round ? f.round * 2 : dz).toFixed(4));
        m.offset = Number(((f.z0 + f.z1) / 2 - el).toFixed(4));
        const sys = systemOf.get(e.id) || R.str(e.a[3]);
        m.system = SYSTEM_COLORS[sys] ? sys : sys ? sys : isPipe ? 'Domestic Cold Water' : 'Supply Air';
        elements.push(m);
        count('mep');
        break;
      }
      default:
        break;
    }
  }

  // --- doors and windows, hosted on imported walls ---
  for (const { e, kind } of deferred) {
    const op = fillOpening.get(e.id);
    const hostEnt = op !== undefined ? openingHost.get(op) : undefined;
    let host = hostEnt !== undefined ? wallByEnt.get(hostEnt) : undefined;
    const opEnt = op !== undefined ? ents.get(op) : undefined;
    const f = fit(opEnt ? R.productSolids(opEnt) : []) ?? fit(R.productSolids(e));
    const m = R.placement(e.a[5]);
    const centre = f ? f.center : { x: m[3], y: m[7] };
    if (!host) {
      // nearest wall on the same level within half a metre
      let best = 0.5;
      for (const w of wallByEnt.values()) {
        const d = distToSeg(centre, w.a, w.b);
        if (d < best) {
          best = d;
          host = w;
        }
      }
    }
    if (!host) {
      skip(`${e.type} (no host wall)`);
      continue;
    }
    const L = Math.hypot(host.b.x - host.a.x, host.b.y - host.a.y);
    const ux = (host.b.x - host.a.x) / L, uy = (host.b.y - host.a.y) / L;
    let width = R.num(e.a[9]) * R.scale;
    let height = R.num(e.a[8]) * R.scale;
    let s0: number, s1: number, z0: number;
    const lvlEl = (levels.find((l) => l.id === host!.levelId) ?? levels[0]).elevation;
    if (f) {
      const proj = f.hull.map((p) => (p.x - host!.a.x) * ux + (p.y - host!.a.y) * uy);
      s0 = Math.min(...proj);
      s1 = Math.max(...proj);
      z0 = f.z0;
      if (!(width > 0)) width = s1 - s0;
      if (!(height > 0)) height = f.z1 - f.z0;
      if (opEnt) {
        width = s1 - s0;
        height = f.z1 - f.z0;
      }
    } else {
      const s = (centre.x - host.a.x) * ux + (centre.y - host.a.y) * uy;
      if (!(width > 0)) width = 0.9;
      if (!(height > 0)) height = 2.1;
      s0 = s - width / 2;
      s1 = s + width / 2;
      z0 = m[11];
    }
    const t = Math.min(1, Math.max(0, (s0 + s1) / 2 / L));
    const fid = kind === 'door' ? (width > 1.3 ? 'door-double-1800' : 'door-single-900') : 'win-sliding-1800';
    const o = makeOpening(kind as 'door', host, fid, t, tagOf(e, kind));
    o.width = Number(width.toFixed(4));
    o.height = Number(height.toFixed(4));
    o.sill = Number(Math.max(0, z0 - lvlEl - host.baseOffset).toFixed(4));
    if (kind === 'door') o.sill = Math.min(o.sill, 0.05) < 0.05 ? 0 : o.sill;
    elements.push(o);
    count(kind);
  }

  // --- recentre georeferenced models ---
  const xs: number[] = [];
  const ys: number[] = [];
  for (const el of elements) {
    if ('a' in el && 'b' in el) xs.push(el.a.x, el.b.x), ys.push(el.a.y, el.b.y);
    else if ('pos' in el) xs.push(el.pos.x), ys.push(el.pos.y);
    else if ('points' in el) for (const p of el.points) xs.push(p.x), ys.push(p.y);
  }
  if (xs.length && Math.max(...xs.map(Math.abs), ...ys.map(Math.abs)) > 5000) {
    const dx = -Math.min(...xs), dy = -Math.min(...ys);
    const sh = (p: Vec2) => ({ x: p.x + dx, y: p.y + dy });
    for (const el of elements) {
      if ('a' in el && 'b' in el) {
        el.a = sh(el.a);
        el.b = sh(el.b);
      } else if ('pos' in el) el.pos = sh(el.pos);
      else if ('points' in el) el.points = el.points.map(sh);
    }
    report.warnings.push(`Model was far from the origin; moved by (${dx.toFixed(1)}, ${dy.toFixed(1)}) m.`);
  }

  // Levels without elements are kept (they are the project's storeys).
  const project: Project = {
    version: 1,
    name: opts.name || R.str(proj?.a[2]) || 'Imported IFC',
    currency: 'RM',
    levels: levels.map(({ id, name, elevation, height }) => ({ id, name, elevation, height })),
    elements,
    materials: structuredClone(DEFAULT_MATERIALS),
    familyRates: {},
  };
  const total = Object.values(report.imported).reduce((s, n) => s + (n ?? 0), 0);
  if (!total) report.warnings.push('No supported elements were found.');
  return { project, report };
}

function polyArea(pts: Vec2[]): number {
  let a = 0;
  for (let k = 0; k < pts.length; k++) {
    const p = pts[k], q = pts[(k + 1) % pts.length];
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

function distToSeg(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const L2 = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L2));
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}
