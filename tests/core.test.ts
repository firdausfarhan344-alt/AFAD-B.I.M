import { describe, expect, it } from 'vitest';
import { runChecks } from '../src/core/clash';
import { makeColumn, makeOpening, makeWall } from '../src/core/create';
import { emptyProject, generateBuilding } from '../src/core/demo';
import { fmtLevel, primsBox } from '../src/core/drawing';
import { defaultTitleInfo, exportDXF } from '../src/core/dxf';
import { computeOTTV, DEFAULT_OTTV, orientationOf, ottvFor } from '../src/core/ottv';
import { sheetsToPDF } from '../src/core/pdf';
import { sheetToSVG } from '../src/core/render';
import { layoutSheet, sheetPaperPrims } from '../src/core/sheet';
import { availableViews, defaultSections, sectionDrawing } from '../src/core/views';
import { convexOverlap, polygonArea, rectCorners, wallPieces } from '../src/core/geometry';
import { compressGuid, exportIFC, ifcGuid, ifcGuidFor } from '../src/core/ifc';
import { exportBCF } from '../src/core/bcf';
import { crc32 } from '../src/core/zip';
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

  it('writes a DXF plan with units, layers, blocks, hatches and dimensions', () => {
    const p = generateBuilding({ storeys: 1 });
    const dxf = exportDXF(p, p.levels[0].id);
    const pairs = dxf.split(/\r?\n/);
    const header = (name: string) => pairs[pairs.indexOf(name) + 2]?.trim();
    expect(header('$INSUNITS')).toBe('4');
    expect(header('$MEASUREMENT')).toBe('1');
    for (const s of ['A-WALL', 'S-GRID', 'A-ANNO-TTLB', 'LWPOLYLINE', 'HATCH', 'INSERT', 'DIMENSION', 'ARC', 'DOOR-SGL-']) expect(dxf).toContain(s);
    expect(dxf).toMatch(/\n\*D1\r?\n/);
    expect(dxf.trim().endsWith('EOF')).toBe(true);
  });
});

describe('drawings', () => {
  const p = generateBuilding();
  const views = availableViews(p);

  it('offers plans, four elevations and two sections', () => {
    expect(views.filter((v) => v.id.startsWith('elev-'))).toHaveLength(4);
    expect(views.filter((v) => v.id.startsWith('sect-'))).toHaveLength(2);
    expect(views.filter((v) => v.id.startsWith('plan-')).length).toBeGreaterThanOrEqual(p.levels.length - 1);
  });

  it('cuts walls and slabs in section', () => {
    const d = sectionDrawing(p, defaultSections(p)[0], { scale: 100 });
    expect(d.prims.some((x) => x.l === 'A-SECT-PATT' && x.t === 'hatch')).toBe(true);
    expect(d.prims.some((x) => x.l === 'A-SECT-CUT')).toBe(true);
  });

  it('lays sheets out at a scale that fits', () => {
    const s = layoutSheet(views[0], 'A3', defaultTitleInfo(p), 'auto', 'A-101', '1/1');
    const b = primsBox(sheetPaperPrims(s).view);
    expect(b.minX).toBeGreaterThan(0);
    expect(b.maxX).toBeLessThan(420);
    expect(b.maxY).toBeLessThan(297);
  });

  it('writes a multi-page PDF and SVG', () => {
    const sheets = views.slice(0, 3).map((v, i) => layoutSheet(v, 'A3', defaultTitleInfo(p), 'auto', `A-${i}`, `${i + 1}/3`));
    const pdf = new TextDecoder('latin1').decode(sheetsToPDF(sheets, { title: 'T' }));
    expect(pdf.startsWith('%PDF-1.4')).toBe(true);
    expect(pdf.match(/\/Type \/Page /g)).toHaveLength(3);
    const xref = Number(pdf.match(/startxref\n(\d+)/)![1]);
    expect(pdf.slice(xref, xref + 4)).toBe('xref');
    expect(sheetToSVG(sheets[0])).toContain('<svg');
  });

  it('formats levels with an ASCII sign', () => {
    expect(fmtLevel(-1.5)).toBe('-1.500');
  });
});

describe('OTTV (MS 1525)', () => {
  it('finds the exterior walls of the demo building on four facades', () => {
    const p = generateBuilding();
    const r = computeOTTV(p);
    expect(r.rows.map((x) => x.orientation).sort()).toEqual(['E', 'N', 'S', 'W']);
    const interior = p.elements.filter((e) => e.kind === 'wall').length - r.facade.length;
    expect(interior).toBeGreaterThan(0);
    expect(r.wwr).toBeGreaterThan(0);
    expect(r.wwr).toBeLessThan(1);
  });

  it('applies the formula and north rotation', () => {
    const s = { ...DEFAULT_OTTV };
    expect(ottvFor(0.4, 1.23, s)).toBeCloseTo(15 * 0.6 * 0.6 * 2 + 6 * 0.4 * 5.7 + 194 * 1.23 * 0.4 * 0.8);
    expect(orientationOf({ x: 0, y: 1 }, 0)).toBe('N');
    expect(orientationOf({ x: 1, y: 0 }, 0)).toBe('E');
    expect(orientationOf({ x: 0, y: 1 }, 90)).toBe('W');
  });
});

describe('BCF 2.1', () => {
  it('derives stable IFC GlobalIds shared by IFC and BCF', () => {
    expect(ifcGuidFor('w1')).toBe(ifcGuidFor('w1'));
    expect(ifcGuidFor('w1')).not.toBe(ifcGuidFor('w2'));
    expect(ifcGuidFor('w1')).toMatch(/^[0-3][0-9A-Za-z_$]{21}$/);
    expect(compressGuid('00000000-0000-0000-0000-000000000000')).toBe('0000000000000000000000');
    const p = generateBuilding({ storeys: 1 });
    const wall = p.elements.find((e) => e.kind === 'wall')!;
    expect(exportIFC(p)).toContain(`IFCWALL('${ifcGuidFor(wall.id)}'`);
  });

  it('packs clash topics into a valid zip', () => {
    const p = emptyProject();
    const l = p.levels[0];
    p.elements.push(makeWall(l, 'wall-brick-230', { x: -3, y: 0 }, { x: 3, y: 0 }), makeColumn(l, 'col-rc-400', { x: 0, y: 0 }));
    const issues = runChecks(p).filter((i) => i.severity === 'clash');
    expect(issues.length).toBeGreaterThan(0);
    const bytes = exportBCF(p, issues, { date: new Date('2026-01-02T03:04:05Z') });
    const text = new TextDecoder().decode(bytes);
    expect(text).toContain('bcf.version');
    expect(text).toContain('<Topic Guid=');
    expect(text).toContain(`IfcGuid="${ifcGuidFor(issues[0].ids[0])}"`);
    const view = new DataView(bytes.buffer, bytes.byteOffset);
    expect(view.getUint32(0, true)).toBe(0x04034b50);
    expect(view.getUint32(bytes.length - 22, true)).toBe(0x06054b50);
    expect(view.getUint16(bytes.length - 12, true)).toBe(2 + issues.length * 2);
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
  });
});
