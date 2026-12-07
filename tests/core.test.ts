import { describe, expect, it } from 'vitest';
import { runChecks } from '../src/core/clash';
import { makeColumn, makeOpening, makeWall } from '../src/core/create';
import { emptyProject, generateBuilding } from '../src/core/demo';
import { exportDXF } from '../src/core/dxf';
import { convexOverlap, polygonArea, rectCorners, wallPieces } from '../src/core/geometry';
import { exportIFC, ifcGuid } from '../src/core/ifc';
import { boq, quantities, schedule } from '../src/core/quantities';

describe('geometry', () => {
  it('computes polygon area', () => {
    expect(polygonArea([{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 3 }, { x: 0, y: 3 }])).toBe(12);
  });

  it('detects convex overlap', () => {
    const a = rectCorners({ x: 0, y: 0 }, 1, 1, 0);
    expect(convexOverlap(a, rectCorners({ x: 0.5, y: 0 }, 1, 1, 0))).toBeCloseTo(0.5);
    expect(convexOverlap(a, rectCorners({ x: 3, y: 0 }, 1, 1, 0))).toBe(0);
  });

  it('splits a wall around a window', () => {
    const p = emptyProject();
    const wall = makeWall(p.levels[0], 'wall-brick-230', { x: 0, y: 0 }, { x: 6, y: 0 });
    wall.height = 3;
    const win = makeOpening('window', wall, 'win-casement-1200', 0.5);
    const pieces = wallPieces(wall, [win]);
    expect(pieces.map((q) => [q.s0, q.s1, q.z0, q.z1])).toEqual([
      [0, 2.4, 0, 3],
      [2.4, 3.6, 0, 0.9],
      [2.4, 3.6, 2.1, 3],
      [3.6, 6, 0, 3],
    ]);
  });
});

describe('quantities', () => {
  it('deducts openings from wall area', () => {
    const p = emptyProject();
    const wall = makeWall(p.levels[0], 'wall-brick-230', { x: 0, y: 0 }, { x: 5, y: 0 });
    wall.height = 3;
    const door = makeOpening('door', wall, 'door-single-900', 0.5);
    p.elements.push(wall, door);
    const q = quantities(wall, p);
    expect(q.area).toBeCloseTo(15);
    expect(q.netArea).toBeCloseTo(15 - 0.9 * 2.1);
  });

  it('prices the demo building', () => {
    const p = generateBuilding();
    const lines = boq(p);
    expect(lines.length).toBeGreaterThan(3);
    expect(lines.every((l) => l.amount >= 0)).toBe(true);
    expect(schedule(p, 'wall').rows.length).toBeGreaterThan(0);
  });
});

describe('coordination', () => {
  it('generated demo building is clash free', () => {
    expect(runChecks(generateBuilding()).filter((i) => i.severity === 'clash')).toEqual([]);
  });

  it('reports a wall running through a column', () => {
    const p = emptyProject();
    const l = p.levels[0];
    p.elements.push(makeWall(l, 'wall-brick-230', { x: -3, y: 0 }, { x: 3, y: 0 }), makeColumn(l, 'col-rc-400', { x: 0, y: 0 }));
    expect(runChecks(p).filter((i) => i.severity === 'clash')).toHaveLength(1);
  });
});

describe('exchange', () => {
  it('writes a well-formed IFC4 file', () => {
    const ifc = exportIFC(generateBuilding({ storeys: 1 }));
    expect(ifc.startsWith('ISO-10303-21;')).toBe(true);
    expect(ifc).toContain("FILE_SCHEMA(('IFC4'));");
    for (const e of ['IFCWALL(', 'IFCCOLUMN(', 'IFCBEAM(', 'IFCSLAB(', 'IFCDOOR(', 'IFCWINDOW(', 'IFCSPACE(', 'IFCOPENINGELEMENT(']) {
      expect(ifc).toContain(e);
    }
    // every referenced entity id exists
    const defined = new Set([...ifc.matchAll(/^#(\d+)=/gm)].map((m) => m[1]));
    const used = [...ifc.matchAll(/#(\d+)(?!=)/g)].map((m) => m[1]);
    expect(used.every((id) => defined.has(id))).toBe(true);
  });

  it('generates 22-char IFC guids', () => {
    expect(ifcGuid()).toMatch(/^[0-3][0-9A-Za-z_$]{21}$/);
  });

  it('writes DXF entities for a level', () => {
    const p = generateBuilding({ storeys: 1 });
    const dxf = exportDXF(p, p.levels[0].id);
    expect(dxf).toContain('A-WALL');
    expect(dxf.trim().endsWith('EOF')).toBe(true);
  });
});
