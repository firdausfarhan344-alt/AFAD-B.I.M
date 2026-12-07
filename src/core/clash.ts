// Coordination checks: hard clashes between physical elements, plus
// model warnings (Revit-style) such as overlapping openings.

import { KIND_LABEL } from './families';
import {
  bandCorners, convexOverlap, dist, footprint, lerp, lineIntersection, openingInterval, openingsOf, pointInPolygon,
  rectCorners, segmentDistance, wallLength, zRange,
} from './geometry';
import type { Beam, Column, Element, Mep, Project, Slab, Vec2, Wall } from './types';

export interface Issue {
  id: string;
  severity: 'clash' | 'warning';
  message: string;
  ids: string[];
}

const TOL = 0.01;

function label(el: Element): string {
  return `${KIND_LABEL[el.kind]}${el.mark ? ' ' + el.mark : ''}`;
}

/** True when a linear element's endpoint sits on (joins) another element. */
function joined(a: Wall | Beam | Mep, b: Wall | Beam | Mep): boolean {
  const half = (e: Wall | Beam | Mep) => (e.kind === 'wall' ? e.thickness : e.width) / 2;
  for (const p of [a.a, a.b]) if (segmentDistance(p, b.a, b.b).d <= half(b) + TOL) return true;
  for (const p of [b.a, b.b]) if (segmentDistance(p, a.a, a.b).d <= half(a) + TOL) return true;
  return false;
}

/** True when a duct/pipe run crosses or lies inside a (possibly concave) polygon. */
function bandInPolygon(m: Mep, poly: Vec2[]): boolean {
  if (pointInPolygon(m.a, poly) || pointInPolygon(m.b, poly) || pointInPolygon(lerp(m.a, m.b, 0.5), poly)) return true;
  for (let i = 0; i < poly.length; i++) {
    const x = lineIntersection(m.a, m.b, poly[i], poly[(i + 1) % poly.length]);
    if (x && segmentDistance(x, m.a, m.b).d < 1e-6 && segmentDistance(x, poly[i], poly[(i + 1) % poly.length]).d < 1e-6) return true;
  }
  return false;
}

function framesInto(beam: Beam, col: Column): boolean {
  const poly = rectCorners(col.pos, col.width + 0.05, col.depth + 0.05, col.rotation);
  return [beam.a, beam.b].some((p) => pointInPolygon(p, poly) || dist(p, col.pos) <= Math.max(col.width, col.depth) / 2 + TOL);
}

function shape(el: Element, project: Project): Vec2[] | null {
  if (el.kind === 'column' && el.shape === 'round') return rectCorners(el.pos, el.width * 0.85, el.width * 0.85, 45);
  return footprint(el, project);
}

export function runChecks(project: Project): Issue[] {
  const issues: Issue[] = [];
  const solids = project.elements.filter((e) => e.kind === 'wall' || e.kind === 'column' || e.kind === 'beam') as (Wall | Column | Beam)[];
  const geo = solids.map((e) => ({ el: e, poly: shape(e, project), z: zRange(e, project) }));

  for (let i = 0; i < geo.length; i++) {
    for (let j = i + 1; j < geo.length; j++) {
      const A = geo[i];
      const B = geo[j];
      if (!A.poly || !B.poly) continue;
      const zo = Math.min(A.z[1], B.z[1]) - Math.max(A.z[0], B.z[0]);
      if (zo <= TOL) continue;
      const a = A.el;
      const b = B.el;
      if ((a.kind === 'wall' || a.kind === 'beam') && (b.kind === 'wall' || b.kind === 'beam') && a.kind === b.kind && joined(a, b)) continue;
      if (a.kind === 'beam' && b.kind === 'column' && framesInto(a, b)) continue;
      if (b.kind === 'beam' && a.kind === 'column' && framesInto(b, a)) continue;
      const depth = convexOverlap(A.poly, B.poly);
      if (depth <= TOL) continue;
      issues.push({
        id: `clash:${a.id}:${b.id}`,
        severity: 'clash',
        message: `${label(a)} intersects ${label(b)} (${(depth * 1000).toFixed(0)} mm × ${(zo * 1000).toFixed(0)} mm)`,
        ids: [a.id, b.id],
      });
    }
  }

  // MEP coordination: ducts/pipes against structure, walls and each other.
  const meps = project.elements.filter((e): e is Mep => e.kind === 'mep');
  const mepGeo = meps.map((m) => ({ el: m, poly: bandCorners(m.a, m.b, m.width), z: zRange(m, project) }));
  const hosts = [...geo, ...project.elements.filter((e): e is Slab => e.kind === 'slab').map((s) => ({ el: s as Element, poly: s.points, z: zRange(s, project) }))];
  for (const M of mepGeo) {
    for (const H of hosts) {
      if (!H.poly) continue;
      const zo = Math.min(M.z[1], H.z[1]) - Math.max(M.z[0], H.z[0]);
      if (zo <= TOL) continue;
      const depth = H.el.kind === 'slab' ? (bandInPolygon(M.el, H.poly) ? M.el.width : 0) : convexOverlap(M.poly, H.poly);
      if (depth <= TOL) continue;
      const wall = H.el.kind === 'wall';
      issues.push({
        id: `mep:${M.el.id}:${H.el.id}`,
        severity: wall ? 'warning' : 'clash',
        message: wall ? `${label(M.el)} (${M.el.system}) passes through ${label(H.el)} — needs a sleeve / opening` : `${label(M.el)} (${M.el.system}) clashes with ${label(H.el)} (${(zo * 1000).toFixed(0)} mm vertical overlap)`,
        ids: [M.el.id, H.el.id],
      });
    }
  }
  for (let i = 0; i < mepGeo.length; i++) {
    for (let j = i + 1; j < mepGeo.length; j++) {
      const A = mepGeo[i];
      const B = mepGeo[j];
      const zo = Math.min(A.z[1], B.z[1]) - Math.max(A.z[0], B.z[0]);
      if (zo <= TOL || joined(A.el, B.el)) continue;
      const depth = convexOverlap(A.poly, B.poly);
      if (depth <= TOL) continue;
      issues.push({ id: `mepx:${A.el.id}:${B.el.id}`, severity: 'clash', message: `${label(A.el)} (${A.el.system}) clashes with ${label(B.el)} (${B.el.system})`, ids: [A.el.id, B.el.id] });
    }
  }

  for (const el of project.elements) {
    if (el.kind === 'wall') {
      if (wallLength(el) < 0.05) issues.push({ id: `short:${el.id}`, severity: 'warning', message: `${label(el)} is too short`, ids: [el.id] });
      const ops = openingsOf(project, el.id);
      for (let i = 0; i < ops.length; i++) {
        for (let j = i + 1; j < ops.length; j++) {
          const [a0, a1] = openingInterval(ops[i], el);
          const [b0, b1] = openingInterval(ops[j], el);
          if (Math.min(a1, b1) - Math.max(a0, b0) > TOL) {
            issues.push({ id: `ovl:${ops[i].id}:${ops[j].id}`, severity: 'warning', message: `${label(ops[i])} overlaps ${label(ops[j])} in ${label(el)}`, ids: [ops[i].id, ops[j].id] });
          }
        }
        if (ops[i].width > wallLength(el) + TOL || ops[i].sill + ops[i].height > el.height + TOL) {
          issues.push({ id: `fit:${ops[i].id}`, severity: 'warning', message: `${label(ops[i])} does not fit in host ${label(el)}`, ids: [ops[i].id, el.id] });
        }
      }
    }
    if ((el.kind === 'door' || el.kind === 'window') && !project.elements.some((h) => h.id === el.hostId)) {
      issues.push({ id: `orphan:${el.id}`, severity: 'warning', message: `${label(el)} has no host wall`, ids: [el.id] });
    }
  }

  // Identical duplicates (a common Revit warning).
  const seen = new Map<string, string>();
  for (const el of project.elements) {
    const { id, mark, comments, ...geom } = el as Element & Record<string, unknown>;
    const key = JSON.stringify(geom);
    const other = seen.get(key);
    if (other) issues.push({ id: `dup:${other}:${id}`, severity: 'warning', message: `Identical instances in the same place (${label(el)})`, ids: [other, id] });
    else seen.set(key, id);
  }
  return issues;
}
