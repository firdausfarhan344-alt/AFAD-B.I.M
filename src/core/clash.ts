// Coordination checks: hard clashes between physical elements, plus
// model warnings (Revit-style) such as overlapping openings.

import { KIND_LABEL } from './families';
import {
  convexOverlap, dist, footprint, openingInterval, openingsOf, pointInPolygon,
  rectCorners, segmentDistance, wallLength, zRange,
} from './geometry';
import type { Beam, Column, Element, Project, Vec2, Wall } from './types';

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
function joined(a: Wall | Beam, b: Wall | Beam): boolean {
  const half = (e: Wall | Beam) => (e.kind === 'wall' ? e.thickness : e.width) / 2;
  for (const p of [a.a, a.b]) if (segmentDistance(p, b.a, b.b).d <= half(b) + TOL) return true;
  for (const p of [b.a, b.b]) if (segmentDistance(p, a.a, a.b).d <= half(a) + TOL) return true;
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
