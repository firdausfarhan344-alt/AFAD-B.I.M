// ASCII DXF reader for CAD underlays. Reads LINE, LWPOLYLINE, POLYLINE/VERTEX,
// ARC, CIRCLE, ELLIPSE, SPLINE, TEXT/MTEXT, SOLID and INSERT (block references,
// including dimension blocks) and converts them to polylines and texts in
// metres. Unit detection uses $INSUNITS, with a size-based guess when absent.

import type { Underlay, UnderlayPath, UnderlayText } from './types';

export type ImportUnits = 'auto' | 'mm' | 'cm' | 'm' | 'in' | 'ft';
const UNIT_M: Record<Exclude<ImportUnits, 'auto'>, number> = { mm: 0.001, cm: 0.01, m: 1, in: 0.0254, ft: 0.3048 };
const INSUNITS: Record<number, Exclude<ImportUnits, 'auto'>> = { 1: 'in', 2: 'ft', 4: 'mm', 5: 'cm', 6: 'm' };

type Pair = [number, string];
interface Ent {
  type: string;
  pairs: Pair[];
  vertices?: Ent[];
}

interface Affine {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}
const apply = (m: Affine, x: number, y: number): [number, number] => [m.a * x + m.c * y + m.e, m.b * x + m.d * y + m.f];
const mul = (m: Affine, n: Affine): Affine => ({
  a: m.a * n.a + m.c * n.b,
  b: m.b * n.a + m.d * n.b,
  c: m.a * n.c + m.c * n.d,
  d: m.b * n.c + m.d * n.d,
  e: m.a * n.e + m.c * n.f + m.e,
  f: m.b * n.e + m.d * n.f + m.f,
});
const ID: Affine = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

function tokenize(text: string): Pair[] {
  const lines = text.split(/\r\n|\r|\n/);
  const out: Pair[] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = parseInt(lines[i].trim(), 10);
    if (Number.isNaN(code)) {
      // tolerate a stray blank line
      i -= 1;
      continue;
    }
    out.push([code, lines[i + 1]]);
  }
  return out;
}

/** Splits a section's pairs into entities (each starting at a 0 code). */
function entities(pairs: Pair[]): Ent[] {
  const out: Ent[] = [];
  let cur: Ent | null = null;
  let poly: Ent | null = null;
  for (const [code, value] of pairs) {
    if (code === 0) {
      const type = value.trim();
      if (poly && type === 'VERTEX') {
        cur = { type, pairs: [] };
        poly.vertices!.push(cur);
        continue;
      }
      if (poly && type === 'SEQEND') {
        poly = null;
        cur = null;
        continue;
      }
      cur = { type, pairs: [] };
      if (type === 'POLYLINE') {
        cur.vertices = [];
        poly = cur;
      }
      out.push(cur);
    } else if (cur) cur.pairs.push([code, value]);
  }
  return out;
}

const num = (e: Ent, code: number, d = 0): number => {
  const p = e.pairs.find((q) => q[0] === code);
  const v = p ? parseFloat(p[1]) : NaN;
  return Number.isFinite(v) ? v : d;
};
const str = (e: Ent, code: number): string => e.pairs.find((q) => q[0] === code)?.[1]?.trim() ?? '';

export interface ParsedDXF {
  units: Exclude<ImportUnits, 'auto'> | null;
  paths: UnderlayPath[];
  texts: UnderlayText[];
  layers: string[];
  /** Entity types that were skipped, with counts. */
  skipped: Record<string, number>;
}

/** Bulge arc between two points as intermediate points (excluding the start). */
function bulgePts(x0: number, y0: number, x1: number, y1: number, bulge: number): number[] {
  if (Math.abs(bulge) < 1e-9) return [x1, y1];
  const theta = 4 * Math.atan(bulge);
  const chord = Math.hypot(x1 - x0, y1 - y0);
  if (chord < 1e-12) return [x1, y1];
  const r = chord / (2 * Math.sin(theta / 2));
  const mx = (x0 + x1) / 2;
  const my = (y0 + y1) / 2;
  const h = r * Math.cos(theta / 2);
  const nx = -(y1 - y0) / chord;
  const ny = (x1 - x0) / chord;
  const cx = mx + nx * h;
  const cy = my + ny * h;
  const a0 = Math.atan2(y0 - cy, x0 - cx);
  const n = Math.max(2, Math.ceil(Math.abs(theta) / (Math.PI / 18)));
  const out: number[] = [];
  for (let i = 1; i <= n; i++) {
    const a = a0 + (theta * i) / n;
    out.push(cx + Math.abs(r) * Math.cos(a), cy + Math.abs(r) * Math.sin(a));
  }
  out[out.length - 2] = x1;
  out[out.length - 1] = y1;
  return out;
}

function arcPts(cx: number, cy: number, r: number, a0: number, a1: number): number[] {
  let sweep = a1 - a0;
  while (sweep <= 0) sweep += Math.PI * 2;
  const n = Math.max(6, Math.ceil(sweep / (Math.PI / 24)));
  const out: number[] = [];
  for (let i = 0; i <= n; i++) {
    const a = a0 + (sweep * i) / n;
    out.push(cx + r * Math.cos(a), cy + r * Math.sin(a));
  }
  return out;
}

const cleanText = (s: string) =>
  s
    .replace(/\\P/g, ' ')
    .replace(/\\[A-Za-z][^;\\{}]*;/g, '')
    .replace(/\\[LlOoKk]/g, '')
    .replace(/[{}]/g, '')
    .replace(/%%[cC]/g, 'Ø')
    .replace(/%%[dD]/g, '°')
    .replace(/%%[pP]/g, '±')
    .trim();

export function parseDXF(text: string, opts: { maxDepth?: number; maxSegments?: number } = {}): ParsedDXF {
  const pairs = tokenize(text);
  const maxDepth = opts.maxDepth ?? 8;
  const maxSeg = opts.maxSegments ?? 400_000;
  // sections
  const sections = new Map<string, Pair[]>();
  for (let i = 0; i < pairs.length; i++) {
    if (pairs[i][0] === 0 && pairs[i][1].trim() === 'SECTION' && pairs[i + 1]?.[0] === 2) {
      const name = pairs[i + 1][1].trim();
      const start = i + 2;
      let j = start;
      while (j < pairs.length && !(pairs[j][0] === 0 && pairs[j][1].trim() === 'ENDSEC')) j++;
      sections.set(name, pairs.slice(start, j));
      i = j;
    }
  }
  if (!sections.size) throw new Error('Not an ASCII DXF file (binary DXF and DWG are not supported — save as ASCII DXF)');

  let units: ParsedDXF['units'] = null;
  const header = sections.get('HEADER') ?? [];
  const hi = header.findIndex((p) => p[0] === 9 && p[1].trim() === '$INSUNITS');
  if (hi >= 0) units = INSUNITS[parseInt(header[hi + 1]?.[1] ?? '0', 10)] ?? null;

  // blocks
  const blocks = new Map<string, { base: [number, number]; ents: Ent[] }>();
  let curBlock: { name: string; base: [number, number]; ents: Ent[] } | null = null;
  for (const e of entities(sections.get('BLOCKS') ?? [])) {
    if (e.type === 'BLOCK') {
      curBlock = { name: str(e, 2), base: [num(e, 10), num(e, 20)], ents: [] };
    } else if (e.type === 'ENDBLK') {
      if (curBlock) blocks.set(curBlock.name, curBlock);
      curBlock = null;
    } else if (curBlock) curBlock.ents.push(e);
  }

  const paths: UnderlayPath[] = [];
  const texts: UnderlayText[] = [];
  const layers = new Set<string>();
  const skipped: Record<string, number> = {};
  let segs = 0;
  const push = (m: Affine, flat: number[], closed = false) => {
    if (flat.length < 4 || segs > maxSeg) return;
    const pts: number[] = [];
    for (let i = 0; i < flat.length; i += 2) pts.push(...apply(m, flat[i], flat[i + 1]));
    segs += pts.length / 2;
    paths.push(closed ? { pts, closed } : { pts });
  };

  const walk = (ents: Ent[], m: Affine, depth: number) => {
    for (const e of ents) {
      const layer = str(e, 8);
      if (layer) layers.add(layer);
      // OCS: extrusion (0,0,-1) mirrors X
      const mirror = num(e, 230, 1) < 0;
      const mm = mirror ? mul(m, { a: -1, b: 0, c: 0, d: 1, e: 0, f: 0 }) : m;
      switch (e.type) {
        case 'LINE':
          push(m, [num(e, 10), num(e, 20), num(e, 11), num(e, 21)]);
          break;
        case 'LWPOLYLINE': {
          const xs: number[] = [];
          const ys: number[] = [];
          const bulges: number[] = [];
          for (const [c, v] of e.pairs) {
            if (c === 10) {
              xs.push(parseFloat(v));
              bulges.push(0);
            } else if (c === 20) ys.push(parseFloat(v));
            else if (c === 42 && bulges.length) bulges[bulges.length - 1] = parseFloat(v);
          }
          const closed = (num(e, 70) & 1) === 1;
          const flat: number[] = [xs[0], ys[0]];
          const n = Math.min(xs.length, ys.length);
          for (let i = 1; i < n + (closed ? 1 : 0); i++) {
            const j = i % n;
            flat.push(...bulgePts(xs[i - 1], ys[i - 1], xs[j], ys[j], bulges[i - 1] || 0));
          }
          if (closed) flat.splice(-2, 2);
          push(mm, flat, closed);
          break;
        }
        case 'POLYLINE': {
          const flags = num(e, 70);
          if (flags & (16 | 64)) {
            skipped['POLYLINE (mesh)'] = (skipped['POLYLINE (mesh)'] ?? 0) + 1;
            break;
          }
          const vs = (e.vertices ?? []).filter((v) => !(num(v, 70) & 16));
          if (vs.length < 2) break;
          const closed = (flags & 1) === 1;
          const flat: number[] = [num(vs[0], 10), num(vs[0], 20)];
          for (let i = 1; i < vs.length + (closed ? 1 : 0); i++) {
            const a = vs[i - 1];
            const b = vs[i % vs.length];
            flat.push(...bulgePts(num(a, 10), num(a, 20), num(b, 10), num(b, 20), num(a, 42)));
          }
          if (closed) flat.splice(-2, 2);
          push(mm, flat, closed);
          break;
        }
        case 'ARC':
          push(mm, arcPts(num(e, 10), num(e, 20), num(e, 40), (num(e, 50) * Math.PI) / 180, (num(e, 51) * Math.PI) / 180));
          break;
        case 'CIRCLE': {
          const flat = arcPts(num(e, 10), num(e, 20), num(e, 40), 0, Math.PI * 2);
          push(mm, flat.slice(0, -2), true);
          break;
        }
        case 'ELLIPSE': {
          const cx = num(e, 10);
          const cy = num(e, 20);
          const mx = num(e, 11);
          const my = num(e, 21);
          const ratio = num(e, 40, 1);
          const t0 = num(e, 41, 0);
          let t1 = num(e, 42, Math.PI * 2);
          if (t1 <= t0) t1 += Math.PI * 2;
          const n = Math.max(12, Math.ceil(((t1 - t0) / (Math.PI * 2)) * 72));
          const flat: number[] = [];
          for (let i = 0; i <= n; i++) {
            const t = t0 + ((t1 - t0) * i) / n;
            flat.push(cx + mx * Math.cos(t) - my * ratio * Math.sin(t), cy + my * Math.cos(t) + mx * ratio * Math.sin(t));
          }
          push(mm, flat);
          break;
        }
        case 'SPLINE': {
          // fit points if present, else the control polygon
          const fit: number[] = [];
          const ctrl: number[] = [];
          for (let i = 0; i < e.pairs.length; i++) {
            const [c, v] = e.pairs[i];
            if (c === 11) fit.push(parseFloat(v), parseFloat(e.pairs[i + 1]?.[1] ?? '0'));
            if (c === 10) ctrl.push(parseFloat(v), parseFloat(e.pairs[i + 1]?.[1] ?? '0'));
          }
          push(mm, fit.length >= 4 ? fit : ctrl, (num(e, 70) & 1) === 1);
          break;
        }
        case 'SOLID':
        case 'TRACE':
        case '3DFACE': {
          const q = [num(e, 10), num(e, 20), num(e, 11), num(e, 21), num(e, 13), num(e, 23), num(e, 12), num(e, 22)];
          push(mm, q, true);
          break;
        }
        case 'TEXT':
        case 'MTEXT':
        case 'ATTRIB': {
          let s = '';
          if (e.type === 'MTEXT') s = e.pairs.filter((p) => p[0] === 3 || p[0] === 1).map((p) => p[1]).join('');
          else s = str(e, 1);
          s = cleanText(s);
          if (!s) break;
          const hasAlign = e.type !== 'MTEXT' && (num(e, 72) !== 0 || num(e, 73) !== 0) && e.pairs.some((p) => p[0] === 11);
          const [x, y] = apply(m, hasAlign ? num(e, 11) : num(e, 10), hasAlign ? num(e, 21) : num(e, 20));
          const scale = Math.hypot(m.a, m.b);
          let rot = num(e, 50);
          if (e.type === 'MTEXT' && e.pairs.some((p) => p[0] === 11)) rot = (Math.atan2(num(e, 21), num(e, 11)) * 180) / Math.PI;
          rot += (Math.atan2(m.b, m.a) * 180) / Math.PI;
          texts.push({ x, y, h: num(e, 40, 2.5) * scale, rot, s: s.slice(0, 200) });
          break;
        }
        case 'INSERT':
        case 'DIMENSION': {
          const name = str(e, 2);
          const blk = blocks.get(name);
          if (!blk || depth >= maxDepth) break;
          const sx = e.type === 'INSERT' ? num(e, 41, 1) : 1;
          const sy = e.type === 'INSERT' ? num(e, 42, 1) : 1;
          const r = e.type === 'INSERT' ? (num(e, 50) * Math.PI) / 180 : 0;
          const cols = e.type === 'INSERT' ? Math.max(1, num(e, 70, 1)) : 1;
          const rows = e.type === 'INSERT' ? Math.max(1, num(e, 71, 1)) : 1;
          const dc = num(e, 44);
          const dr = num(e, 45);
          for (let ci = 0; ci < Math.min(cols, 100); ci++) {
            for (let ri = 0; ri < Math.min(rows, 100); ri++) {
              const cos = Math.cos(r);
              const sin = Math.sin(r);
              const ix = e.type === 'INSERT' ? num(e, 10) : 0;
              const iy = e.type === 'INSERT' ? num(e, 20) : 0;
              const ox = ci * dc;
              const oy = ri * dr;
              const t: Affine = {
                a: cos * sx,
                b: sin * sx,
                c: -sin * sy,
                d: cos * sy,
                e: ix + cos * ox - sin * oy,
                f: iy + sin * ox + cos * oy,
              };
              const base: Affine = { a: 1, b: 0, c: 0, d: 1, e: -blk.base[0], f: -blk.base[1] };
              walk(blk.ents, mul(mm, mul(t, base)), depth + 1);
            }
          }
          break;
        }
        case 'POINT':
        case 'VIEWPORT':
        case 'ATTDEF':
        case 'SEQEND':
        case 'VERTEX':
          break;
        default:
          skipped[e.type] = (skipped[e.type] ?? 0) + 1;
      }
    }
  };
  walk(entities(sections.get('ENTITIES') ?? []), ID, 0);
  return { units, paths, texts, layers: [...layers].sort(), skipped };
}

export function extentsOf(paths: UnderlayPath[]): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of paths) {
    for (let i = 0; i < p.pts.length; i += 2) {
      const x = p.pts[i];
      const y = p.pts[i + 1];
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  return { minX, minY, maxX, maxY };
}

/** Guesses drawing units from its size when the header does not say. */
export function guessUnits(parsed: ParsedDXF): Exclude<ImportUnits, 'auto'> {
  if (parsed.units) return parsed.units;
  const b = extentsOf(parsed.paths);
  const size = Math.max(b.maxX - b.minX, b.maxY - b.minY);
  return size > 2000 ? 'mm' : size > 300 ? 'cm' : 'm';
}

export interface ImportOptions {
  units: ImportUnits;
  /** 'origin' keeps CAD coordinates; 'center' moves the drawing onto `target`. */
  position: 'origin' | 'center';
  target?: { x: number; y: number };
}

/** Converts a parsed DXF into an underlay in metres (rounded to 0.1 mm). */
export function toUnderlay(parsed: ParsedDXF, name: string, levelId: string, id: string, opts: ImportOptions): Underlay & { scale: number; unitsUsed: string } {
  const unitsUsed = opts.units === 'auto' ? guessUnits(parsed) : opts.units;
  const k = UNIT_M[unitsUsed];
  let dx = 0;
  let dy = 0;
  if (opts.position === 'center') {
    const b = extentsOf(parsed.paths);
    if (Number.isFinite(b.minX)) {
      dx = (opts.target?.x ?? 0) - ((b.minX + b.maxX) / 2) * k;
      dy = (opts.target?.y ?? 0) - ((b.minY + b.maxY) / 2) * k;
    }
  }
  const r = (v: number) => Math.round(v * 10000) / 10000;
  const paths = parsed.paths
    .map((p) => ({ ...p, pts: p.pts.map((v, i) => r(v * k + (i % 2 ? dy : dx))) }))
    .filter((p) => p.pts.every(Number.isFinite));
  const texts = parsed.texts.map((t) => ({ ...t, x: r(t.x * k + dx), y: r(t.y * k + dy), h: r(t.h * k) }));
  return { id, name, levelId, visible: true, paths, texts, scale: k, unitsUsed };
}
