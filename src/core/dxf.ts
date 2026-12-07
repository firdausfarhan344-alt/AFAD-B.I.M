// Minimal AutoCAD R12 ASCII DXF writer for a floor plan (one level).

import { add, footprint, openingCenter, perp, polygonArea, polygonCentroid, scale, wallDir, wallPieces, openingsOf } from './geometry';
import type { Project, Vec2, Wall } from './types';

export function exportDXF(project: Project, levelId: string): string {
  const out: string[] = ['0', 'SECTION', '2', 'ENTITIES'];
  const f = (n: number) => n.toFixed(4);
  const line = (layer: string, a: Vec2, b: Vec2) =>
    out.push('0', 'LINE', '8', layer, '10', f(a.x), '20', f(a.y), '30', '0', '11', f(b.x), '21', f(b.y), '31', '0');
  const poly = (layer: string, pts: Vec2[]) => pts.forEach((p, i) => line(layer, p, pts[(i + 1) % pts.length]));
  const text = (layer: string, p: Vec2, h: number, s: string) =>
    out.push('0', 'TEXT', '8', layer, '10', f(p.x), '20', f(p.y), '30', '0', '40', f(h), '1', s.replace(/[^\x20-\x7e]/g, ''), '72', '1', '11', f(p.x), '21', f(p.y), '31', '0');
  const circle = (layer: string, c: Vec2, r: number) => out.push('0', 'CIRCLE', '8', layer, '10', f(c.x), '20', f(c.y), '30', '0', '40', f(r));

  for (const el of project.elements) {
    if (el.kind === 'grid') {
      line('S-GRID', el.a, el.b);
      circle('S-GRID', el.b, 0.4);
      text('S-GRID', add(el.b, { x: 0, y: -0.15 }), 0.3, el.label);
      continue;
    }
    if (el.levelId !== levelId) continue;
    switch (el.kind) {
      case 'wall': {
        const d = wallDir(el);
        const n = scale(perp(d), el.thickness / 2);
        for (const pc of wallPieces(el, openingsOf(project, el.id))) {
          if (pc.opening) continue; // plan cut shows only full-height pieces
          const a = add(el.a, scale(d, pc.s0));
          const b = add(el.a, scale(d, pc.s1));
          poly('A-WALL', [add(a, n), add(b, n), add(b, scale(n, -1)), add(a, scale(n, -1))]);
        }
        break;
      }
      case 'column':
        if (el.shape === 'round') circle('S-COLS', el.pos, el.width / 2);
        else poly('S-COLS', footprint(el, project)!);
        break;
      case 'beam': {
        const fp = footprint(el, project)!;
        line('S-BEAM', fp[0], fp[1]);
        line('S-BEAM', fp[2], fp[3]);
        break;
      }
      case 'slab':
        poly('S-SLAB', el.points);
        break;
      case 'room': {
        const c = polygonCentroid(el.points);
        text('A-AREA', c, 0.3, `${el.number} ${el.name}`.trim());
        text('A-AREA', add(c, { x: 0, y: -0.45 }), 0.22, `${polygonArea(el.points).toFixed(2)} m2`);
        break;
      }
      case 'door':
      case 'window': {
        const host = project.elements.find((h) => h.id === el.hostId) as Wall | undefined;
        if (!host) break;
        const fp = footprint(el, project)!;
        poly(el.kind === 'door' ? 'A-DOOR' : 'A-GLAZ', fp);
        if (el.kind === 'door') {
          const c = openingCenter(el, host);
          const d = wallDir(host);
          const hinge = add(c, scale(d, -el.width / 2));
          const nrm = scale(perp(d), el.flip ? -1 : 1);
          line('A-DOOR', hinge, add(hinge, scale(nrm, el.width)));
        }
        break;
      }
    }
  }
  out.push('0', 'ENDSEC', '0', 'EOF');
  return out.join('\n') + '\n';
}
