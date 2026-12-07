import { describe, expect, it } from 'vitest';
import { runChecks } from '../src/core/clash';
import { makeBeam, makeColumn, makeMep, makeOpening, makeSlab, makeWall } from '../src/core/create';
import { barSchedule, barsFor, unitMass } from '../src/core/rebar';
import { clipOutside, contours, delaunay, earthworks, elevationAt, parseSurveyCSV, sampleTerrain } from '../src/core/terrain';
import { buildProgramme, cashflow, isoDate, phaseAt, programmeLength, workdayDate } from '../src/core/programme';
import { emptyProject, generateBuilding } from '../src/core/demo';
import { fmtLevel, primsBox } from '../src/core/drawing';
import { defaultTitleInfo, exportDXF, sheetsToDXF } from '../src/core/dxf';
import { openingTable } from '../src/core/schedview';
import { computeOTTV, DEFAULT_OTTV, orientationOf, ottvFor } from '../src/core/ottv';
import { sheetsToPDF } from '../src/core/pdf';
import { sheetToSVG } from '../src/core/render';
import { groupViews, layoutGroup, layoutSheet, memoView, sheetPaperPrims } from '../src/core/sheet';
import { availableViews, defaultSections, nextSectionLabel, planDrawing, sectionDrawing, sectionsOf } from '../src/core/views';
import { extentsOf, guessUnits, parseDXF, toUnderlay } from '../src/core/dxfimport';
import { projectWorkbook } from '../src/core/report';
import { parseProject, serialize } from '../src/core/storage';
import { colName } from '../src/core/xlsx';
import { convexOverlap, polygonArea, rectCorners, wallPieces } from '../src/core/geometry';
import { compressGuid, exportIFC, ifcGuid, ifcGuidFor } from '../src/core/ifc';
import { importIFC } from '../src/core/ifcimport';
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

describe('CAD import (DXF underlay)', () => {
  it('reads back an exported DXF with units, blocks and dimensions', () => {
    const p = generateBuilding({ storeys: 1 });
    const parsed = parseDXF(exportDXF(p, p.levels[0].id));
    expect(parsed.units).toBe('mm');
    expect(parsed.layers).toContain('A-WALL');
    expect(parsed.paths.length).toBeGreaterThan(100);
    expect(parsed.texts.some((t) => t.s === '6000')).toBe(true); // dimension block text
    const u = toUnderlay(parsed, 'plan', p.levels[0].id, 'u1', { units: 'auto', position: 'origin' });
    const b = extentsOf(u.paths);
    // the building is 24 m wide; the sheet around it is A1 at 1:50 (~42 m)
    expect(b.maxX - b.minX).toBeGreaterThan(24);
    expect(b.maxX - b.minX).toBeLessThan(60);
  });

  it('handles polylines with bulges, R12 POLYLINE, inserts and guessed units', () => {
    const dxf = [
      '0', 'SECTION', '2', 'BLOCKS',
      '0', 'BLOCK', '2', 'SQ', '10', '0', '20', '0',
      '0', 'LWPOLYLINE', '8', 'X', '90', '4', '70', '1', '10', '0', '20', '0', '10', '1000', '20', '0', '10', '1000', '20', '1000', '10', '0', '20', '1000',
      '0', 'ENDBLK',
      '0', 'ENDSEC',
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'LWPOLYLINE', '8', 'A', '90', '2', '70', '0', '10', '0', '20', '0', '42', '1', '10', '2000', '20', '0',
      '0', 'POLYLINE', '8', 'B', '66', '1', '70', '0',
      '0', 'VERTEX', '10', '0', '20', '5000', '0', 'VERTEX', '10', '8000', '20', '5000', '0', 'SEQEND',
      '0', 'INSERT', '8', 'C', '2', 'SQ', '10', '3000', '20', '0', '41', '2', '42', '2', '50', '90',
      '0', 'TEXT', '8', 'T', '10', '100', '20', '100', '40', '250', '1', 'HELLO',
      '0', 'ENDSEC', '0', 'EOF',
    ].join('\n');
    const parsed = parseDXF(dxf);
    expect(parsed.units).toBeNull();
    expect(guessUnits(parsed)).toBe('mm');
    expect(parsed.paths).toHaveLength(3);
    const arc = parsed.paths[0].pts;
    // semicircle bulge=1 from (0,0) to (2000,0): passes 1000 mm from the centre
    const ys = arc.filter((_, i) => i % 2 === 1);
    expect(Math.max(...ys.map(Math.abs))).toBeCloseTo(1000, 0);
    const sq = parsed.paths[2];
    expect(sq.closed).toBe(true);
    // rotated 90° and scaled 2×: (1000,0) → (3000, 2000)
    expect(sq.pts[2]).toBeCloseTo(3000);
    expect(sq.pts[3]).toBeCloseTo(2000);
    const u = toUnderlay(parsed, 'x', 'L', 'u', { units: 'auto', position: 'center', target: { x: 10, y: 10 } });
    const b = extentsOf(u.paths);
    expect((b.minX + b.maxX) / 2).toBeCloseTo(10);
    expect(u.texts[0].h).toBeCloseTo(0.25);
  });

  it('rejects binary or non-DXF input', () => {
    expect(() => parseDXF('AutoCAD Binary DXF\r\n\x1a\x00')).toThrow(/ASCII DXF/);
  });
});

describe('sections, tags and Excel', () => {
  it('uses user section lines and labels them', () => {
    const p = generateBuilding({ storeys: 1 });
    expect(sectionsOf(p).map((s) => s.label)).toEqual(['A', 'B']);
    p.sections = [{ id: 's1', label: 'C', a: { x: 0, y: 2 }, b: { x: 30, y: 2 } }];
    expect(availableViews(p).filter((v) => v.id.startsWith('sect-')).map((v) => v.title)).toEqual(['Section C-C']);
    expect(nextSectionLabel(['A', 'B', 'D'])).toBe('C');
    expect(nextSectionLabel(Array.from({ length: 26 }, (_, i) => String.fromCharCode(65 + i)))).toBe('AA');
  });

  it('tags doors and windows on plans', () => {
    const p = generateBuilding({ storeys: 1 });
    const d = planDrawing(p, p.levels[0].id, { scale: 100 });
    expect(d.prims.some((x) => x.l === 'A-DOOR-IDEN' && x.t === 'text')).toBe(true);
    expect(d.prims.some((x) => x.l === 'A-GLAZ-IDEN' && x.t === 'poly')).toBe(true);
  });

  it('writes an xlsx workbook with BOQ formulas', () => {
    const bytes = projectWorkbook(generateBuilding({ storeys: 1 }));
    const text = new TextDecoder().decode(bytes);
    for (const part of ['[Content_Types].xml', 'xl/workbook.xml', 'xl/styles.xml', 'xl/worksheets/sheet2.xml']) expect(text).toContain(part);
    expect(text).toContain('<f>C2*E2</f>');
    expect(text).toContain('<sheet name="5D BOQ"');
    expect(colName(0)).toBe('A');
    expect(colName(27)).toBe('AB');
  });
});

describe('project files', () => {
  it('keep title block, OTTV settings, sections and underlays through save/open', () => {
    const p = generateBuilding({ storeys: 1 });
    p.meta = { client: 'MBPJ', revision: 'B' };
    p.ottv = { sc: 0.5 };
    p.sections = [{ id: 's', label: 'Z', a: { x: 0, y: 0 }, b: { x: 1, y: 0 } }];
    p.underlays = [{ id: 'u', name: 'site', levelId: p.levels[0].id, visible: true, paths: [{ pts: [0, 0, 1, 1] }], texts: [] }];
    const q = parseProject(serialize(p));
    expect(q.meta).toEqual(p.meta);
    expect(q.ottv).toEqual(p.ottv);
    expect(q.sections).toEqual(p.sections);
    expect(q.underlays).toEqual(p.underlays);
  });
});

describe('MEP', () => {
  it('demo building has ducts and pipes that do not clash with the structure', () => {
    const p = generateBuilding();
    const mep = p.elements.filter((e) => e.kind === 'mep');
    expect(mep.length).toBeGreaterThan(4);
    const issues = runChecks(p).filter((i) => i.ids.some((id) => mep.some((m) => m.id === id)));
    expect(issues.filter((i) => i.severity === 'clash')).toEqual([]);
  });

  it('flags a duct running through a beam and a pipe crossing a wall', () => {
    const p = emptyProject();
    const lvl = p.levels[0];
    p.elements.push(makeBeam(lvl, 'beam-rc-300x600', { x: 0, y: 2 }, { x: 8, y: 2 }));
    const duct = makeMep(lvl, 'duct-sa-600x400', { x: 4, y: 0 }, { x: 4, y: 5 });
    duct.offset = lvl.height - 0.3; // right in the beam depth
    p.elements.push(duct);
    p.elements.push(makeWall(lvl, 'wall-brick-230', { x: 6, y: 0 }, { x: 6, y: 5 }));
    p.elements.push(makeMep(lvl, 'pipe-cw-50', { x: 5, y: 3 }, { x: 7, y: 3 }));
    const issues = runChecks(p);
    expect(issues.some((i) => i.severity === 'clash' && i.ids.includes(duct.id))).toBe(true);
    expect(issues.some((i) => /sleeve/i.test(i.message))).toBe(true);
  });

  it('exports IFC duct/pipe segments and distribution systems, priced in the BOQ', () => {
    const p = generateBuilding();
    const ifc = exportIFC(p, { timestamp: new Date(0), rand: () => 0.5 });
    expect(ifc).toMatch(/IFCDUCTSEGMENT\(/);
    expect(ifc).toMatch(/IFCPIPESEGMENT\(/);
    expect(ifc).toMatch(/IFCDISTRIBUTIONSYSTEM\(/);
    const lines = boq(p).filter((l) => /duct|pipe/i.test(l.description));
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.every((l) => l.amount > 0)).toBe(true);
    const plan = planDrawing(p, p.levels[0].id, { scale: 100 });
    expect(plan.prims.some((q) => q.l === 'M-HVAC-DUCT')).toBe(true);
    expect(plan.prims.some((q) => q.l === 'P-PIPE')).toBe(true);
  });
});

describe('rebar / BBS', () => {
  it('uses BS 8666 unit mass and shape code 51 link length', () => {
    expect(unitMass(10)).toBeCloseTo(0.617, 3);
    expect(unitMass(20)).toBeCloseTo(2.466, 3);
    const p = emptyProject();
    const col = makeColumn(p.levels[0], 'col-rc-400', { x: 0, y: 0 });
    col.height = 3;
    p.elements.push(col);
    const rows = barsFor(col, p);
    const main = rows.find((r) => r.shape === '00')!;
    const link = rows.find((r) => r.shape === '51')!;
    expect(main.each).toBe(8); // 4 corners + one per face
    expect(main.length).toBe(3800); // 3000 + 40 × 20 lap
    expect(link.A).toBe(320);
    expect(link.length).toBe(1500); // 2(320+320) + 20×10 = 1480 → 1500
    expect(link.each).toBe(15);
  });

  it('schedules the demo building and prices reinforcement in the BOQ', () => {
    const p = generateBuilding();
    const rows = barSchedule(p);
    expect(rows.length).toBeGreaterThan(50);
    expect(rows.every((r) => r.length % 25 === 0 && r.length <= 12000)).toBe(true);
    const kg = rows.reduce((s, r) => s + r.weight, 0);
    const conc = p.elements.filter((e) => e.kind === 'column' || e.kind === 'beam' || e.kind === 'slab').reduce((s, e) => s + (quantities(e, p).volume ?? 0), 0);
    const intensity = kg / conc;
    expect(intensity).toBeGreaterThan(40);
    expect(intensity).toBeLessThan(250);
    const d = boq(p).filter((l) => l.code.startsWith('D.'));
    expect(d.reduce((s, l) => s + l.qty, 0)).toBeCloseTo(kg, 3);
  });
});

describe('terrain', () => {
  const plane = () => {
    const pts = [];
    for (let x = 0; x <= 10; x += 2) for (let y = 0; y <= 10; y += 2) pts.push({ x, y, z: 0.1 * x + 0.2 * y });
    return pts;
  };
  it('triangulates and interpolates a plane exactly', () => {
    const tin = delaunay(plane());
    expect(tin.tris.length).toBe(2 * 25);
    expect(elevationAt(tin, { x: 3.3, y: 7.1 })).toBeCloseTo(0.33 + 1.42, 9);
    expect(elevationAt(tin, { x: 30, y: 7 })).toBeNull();
    const cs = contours(tin, 0.5);
    const c1 = cs.find((c) => Math.abs(c.z - 1) < 1e-9)!;
    expect(c1.lines.length).toBe(1);
    for (const p of c1.lines[0]) expect(0.1 * p.x + 0.2 * p.y).toBeCloseTo(1, 9);
  });

  it('computes cut and fill against the pad', () => {
    const p = emptyProject();
    p.elements.push(makeSlab(p.levels[0], 'slab-rc-200', [{ x: 2, y: 2 }, { x: 8, y: 2 }, { x: 8, y: 8 }, { x: 2, y: 8 }]));
    p.terrain = { points: plane().map((q) => ({ ...q, z: 1 })), padLevel: 0, padMargin: 1, contourInterval: 0.5, visible: true };
    const ew = earthworks(p)!;
    expect(ew.area).toBeCloseTo(64, 6);
    expect(ew.cut).toBeCloseTo(64, 6);
    expect(ew.fill).toBeCloseTo(0, 9);
    expect(parseSurveyCSV('id,x,y,z\nP1,1,2,3\n4;5;6\n7 8 9')).toEqual([{ x: 1, y: 2, z: 3 }, { x: 4, y: 5, z: 6 }, { x: 7, y: 8, z: 9 }]);
    expect(parseSurveyCSV('1,10,20,30')).toEqual([{ x: 10, y: 20, z: 30 }]);
    const s = sampleTerrain(generateBuilding());
    expect(s.points.length).toBeGreaterThan(50);
  });
});

describe('4D programme', () => {
  it('sequences structure level by level and fit-out after it', () => {
    const p = generateBuilding();
    const tasks = buildProgramme(p);
    const byId = new Map(tasks.map((t) => [t.id, t]));
    const [l1, l2] = [...p.levels].sort((a, b) => a.elevation - b.elevation);
    const end = (id: string) => byId.get(id)!.start + byId.get(id)!.duration;
    expect(byId.get(`slab:${l2.id}`)!.start).toBeGreaterThanOrEqual(end(`beams:${l1.id}`));
    expect(byId.get(`walls:${l1.id}`)!.start).toBeGreaterThanOrEqual(end(`slab:${l2.id}`));
    const n = programmeLength(tasks);
    const done = phaseAt(tasks, n);
    const scheduled = new Set(tasks.flatMap((t) => t.ids));
    expect([...done.values()].every((v) => v === 'done')).toBe(true);
    expect(done.size).toBe(scheduled.size);
    expect(phaseAt(tasks, 0).size).toBeLessThan(done.size);
    const cf = cashflow(tasks);
    const boqTotal = boq(p).reduce((s, l) => s + l.amount, 0);
    expect(cf[cf.length - 1]).toBeCloseTo(boqTotal, 0);
    // Saturday/Sunday skipped on a 5-day week: 2027-01-08 is a Friday.
    expect(isoDate(workdayDate({ start: '2027-01-08', workdays: 5, productivity: 1 }, 1))).toBe('2027-01-11');
    expect(isoDate(workdayDate({ start: '2027-01-08', workdays: 6, productivity: 1 }, 1))).toBe('2027-01-09');
  });
});

describe('multi-view sheets and schedules on sheets', () => {
  it('packs elevations and schedules together at one scale and exports them', () => {
    const p = generateBuilding();
    const views = availableViews(p).map(memoView);
    expect(views.some((v) => v.id === 'sched-door')).toBe(true);
    const doors = openingTable(p, 'door')!;
    expect(Number(doors.footer![doors.header.indexOf('Qty')])).toBe(p.elements.filter((e) => e.kind === 'door').length);
    const picked = views.filter((v) => v.id.startsWith('elev-') || v.id.startsWith('sched-'));
    const groups = groupViews(picked, 'A1', 'auto');
    expect(groups.length).toBeLessThan(picked.length);
    const info = defaultTitleInfo(p);
    const sheets = groups.map((g, i) => layoutGroup(g, 'A1', info, 'auto', `A-20${i + 1}`, `${i + 1}/${groups.length}`)!);
    for (const s of sheets) {
      // every viewport inside the paper
      const { view } = sheetPaperPrims(s);
      const b = primsBox(view);
      expect(b.minX).toBeGreaterThanOrEqual(0);
      expect(b.maxX).toBeLessThanOrEqual(s.width);
      expect(b.minY).toBeGreaterThanOrEqual(0);
      expect(b.maxY).toBeLessThanOrEqual(s.height);
      // viewports do not overlap
      const boxes = s.viewports.map((vp) => {
        const q = primsBox(sheetPaperPrims({ ...s, viewports: [vp] }).view);
        return q;
      });
      for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i], c = boxes[j];
        expect(a.maxX <= c.minX + 1e-6 || c.maxX <= a.minX + 1e-6 || a.maxY <= c.minY + 1e-6 || c.maxY <= a.minY + 1e-6).toBe(true);
      }
    }
    const multi = sheets.find((s) => s.viewports.length > 1)!;
    expect(multi).toBeTruthy();
    const dxf = sheetsToDXF(sheets, { units: 'mm', includeSheets: true });
    expect(dxf).toMatch(/A-ANNO-SCHD/);
    const pdf = sheetsToPDF(sheets, { title: 'x' });
    expect(pdf.length).toBeGreaterThan(1000);
  });
});

describe('contour clipping', () => {
  it('removes the part of a line inside the pad', () => {
    const out = clipOutside([[{ x: 0, y: 5 }, { x: 10, y: 5 }]], [{ x: 2, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 10 }, { x: 2, y: 10 }]);
    expect(out).toEqual([[{ x: 0, y: 5 }, { x: 2, y: 5 }], [{ x: 4, y: 5 }, { x: 10, y: 5 }]]);
  });
});

describe('IFC import', () => {
  it('round-trips the demo building through exportIFC', () => {
    const p = generateBuilding();
    const { project: q, report } = importIFC(exportIFC(p));
    expect(report.unitScale).toBe(1);
    expect(q.levels.map((l) => l.elevation)).toEqual([...p.levels].sort((a, b) => a.elevation - b.elevation).map((l) => l.elevation));
    for (const k of ['wall', 'column', 'beam', 'slab', 'door', 'window', 'room', 'mep'] as const) {
      expect([k, q.elements.filter((e) => e.kind === k).length]).toEqual([k, p.elements.filter((e) => e.kind === k).length]);
    }
    const sum = (pp: typeof p, k: string, key: 'volume' | 'area' | 'length' | 'netArea') => pp.elements.filter((e) => e.kind === k).reduce((s, e) => s + (quantities(e, pp)[key] ?? 0), 0);
    expect(sum(q, 'wall', 'netArea')).toBeCloseTo(sum(p, 'wall', 'netArea'), 1);
    expect(sum(q, 'slab', 'volume')).toBeCloseTo(sum(p, 'slab', 'volume'), 2);
    expect(sum(q, 'beam', 'volume')).toBeCloseTo(sum(p, 'beam', 'volume'), 2);
    expect(sum(q, 'column', 'volume')).toBeCloseTo(sum(p, 'column', 'volume'), 2);
    expect(sum(q, 'mep', 'length')).toBeCloseTo(sum(p, 'mep', 'length'), 2);
    expect(sum(q, 'room', 'area')).toBeCloseTo(sum(p, 'room', 'area'), 2);
    // doors keep their size and stay on the same wall position
    const d0 = p.elements.find((e) => e.kind === 'door' && e.mark === 'D01')!;
    const d1 = q.elements.find((e) => e.kind === 'door' && e.mark === 'D01')!;
    expect(d1 && d1.kind === 'door' && d0.kind === 'door' && [d1.width, d1.height]).toEqual([d0.kind === 'door' && d0.width, d0.kind === 'door' && d0.height]);
    const m = q.elements.find((e) => e.kind === 'mep' && e.service === 'duct');
    expect(m && m.kind === 'mep' && m.system).toBe('Supply Air');
  });

  it('reads millimetre units, mapped items and nested placements', () => {
    const ifc = `ISO-10303-21;
HEADER;FILE_SCHEMA(('IFC2X3'));ENDSEC;
DATA;
#1=IFCPROJECT('p',$,'MM test',$,$,$,$,(#20),#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#10=IFCCARTESIANPOINT((0.,0.,0.));
#11=IFCDIRECTION((0.,0.,1.));
#12=IFCDIRECTION((1.,0.,0.));
#13=IFCAXIS2PLACEMENT3D(#10,$,$);
#14=IFCLOCALPLACEMENT($,#13);
#15=IFCCARTESIANPOINT((0.,0.,3000.));
#16=IFCAXIS2PLACEMENT3D(#15,$,$);
#17=IFCLOCALPLACEMENT(#14,#16);
#18=IFCBUILDINGSTOREY('s',$,'Level 2',$,$,#17,$,$,.ELEMENT.,3000.);
#19=IFCBUILDINGSTOREY('s0',$,'Level 1',$,$,#14,$,$,.ELEMENT.,0.);
#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#13,$);
#30=IFCCARTESIANPOINT((5000.,2000.,0.));
#31=IFCDIRECTION((0.,1.,0.));
#32=IFCAXIS2PLACEMENT3D(#30,#11,#31);
#33=IFCLOCALPLACEMENT(#17,#32);
#40=IFCAXIS2PLACEMENT2D(#41,$);
#41=IFCCARTESIANPOINT((2000.,0.));
#42=IFCRECTANGLEPROFILEDEF(.AREA.,$,#40,4000.,200.);
#43=IFCEXTRUDEDAREASOLID(#42,#13,#11,2800.);
#44=IFCSHAPEREPRESENTATION(#20,'Body','SweptSolid',(#43));
#45=IFCREPRESENTATIONMAP(#13,#44);
#46=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#10,$,$);
#47=IFCMAPPEDITEM(#45,#46);
#48=IFCSHAPEREPRESENTATION(#20,'Body','MappedRepresentation',(#47));
#49=IFCPRODUCTDEFINITIONSHAPE($,$,(#48));
#50=IFCWALLSTANDARDCASE('w',$,'Basic Wall:Generic 200:12345',$,'Concrete wall',#33,#49,'12345');
#60=IFCRELCONTAINEDINSPATIALSTRUCTURE('r',$,$,$,(#50),#18);
#70=IFCFURNISHINGELEMENT('f',$,'Chair',$,$,#33,#49,$);
ENDSEC;
END-ISO-10303-21;`;
    const { project: q, report } = importIFC(ifc);
    expect(report.unitScale).toBe(0.001);
    expect(q.levels.map((l) => [l.name, l.elevation])).toEqual([['Level 1', 0], ['Level 2', 3]]);
    const w = q.elements.find((e) => e.kind === 'wall')!;
    expect(w.kind === 'wall' && [w.a, w.b, w.thickness, w.height, w.baseOffset, w.material]).toEqual([{ x: 5, y: 2 }, { x: 5, y: 6 }, 0.2, 2.8, 0, 'concrete']);
    expect(w.levelId).toBe(q.levels[1].id);
    expect(report.skipped.IFCFURNISHINGELEMENT).toBe(1);
  });
});
