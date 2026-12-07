// DXF (AutoCAD 2007 / AC1021) export of drawing sheets.
//  - real units in the header ($INSUNITS = mm or m, metric measurement)
//  - layer table with colour, linetype and lineweight (AIA/NCS names)
//  - doors, windows and columns as blocks (INSERT), walls as closed LWPOLYLINEs
//  - door swing ARCs, HATCH for walls/columns/sections, true DIMENSION entities
//  - every view laid out side by side in model space inside its scaled sheet
//    border + title block.

import {
  BlockFlags, DxfWriter, HatchBoundaryPaths, HatchPolylineBoundary, HatchPredefinedPatterns, LWPolylineFlags, pattern,
  point3d, TextHorizontalAlignment, TextVerticalAlignment, Units, vertex,
} from '@tarikjabiri/dxf';
import { explodeDim, LAYERS, LINETYPES, type Drawing, type Prim } from './drawing';
import { layoutSheet, SHEET_SIZES, type Sheet, type SheetSize, type TitleInfo } from './sheet';
import type { Project, Vec2 } from './types';
import { planDrawing, type ViewSpec } from './views';

export interface DxfOptions {
  units: 'mm' | 'm';
  /** Draw each view's sheet border and title block around it (scaled to model space). */
  includeSheets: boolean;
}

type Target = Pick<DxfWriter, 'addLine' | 'addLWPolyline' | 'addArc' | 'addCircle' | 'addText' | 'addHatch' | 'addInsert' | 'addAlignedDim'>;

/** Uniform scale + translate that keeps arcs as arcs. */
function mapPrim(p: Prim, s: number, t: Vec2): Prim {
  const T = (q: Vec2) => ({ x: q.x * s + t.x, y: q.y * s + t.y });
  switch (p.t) {
    case 'line':
      return { ...p, a: T(p.a), b: T(p.b) };
    case 'poly':
      return { ...p, pts: p.pts.map(T) };
    case 'arc':
    case 'circle':
      return { ...p, c: T(p.c), r: p.r * s };
    case 'text':
      return { ...p, p: T(p.p), h: p.h * s };
    case 'hatch':
      return { ...p, loops: p.loops.map((l) => l.map(T)), spacing: p.spacing !== undefined ? p.spacing * s : undefined };
    case 'insert':
      return { ...p, p: T(p.p), sx: p.sx * s, sy: p.sy * s };
    case 'dim':
      return { ...p, a: T(p.a), b: T(p.b), textH: p.textH * s, tick: p.tick * s };
  }
}

/** ACI grey closest to a shade (0 = black, 1 = white). */
function greyACI(shade: number): number {
  const ramp: [number, number][] = [[250, 0.2], [251, 0.31], [252, 0.41], [253, 0.51], [254, 0.75], [9, 0.75], [8, 0.5]];
  if (shade <= 0.08) return 250;
  return ramp.reduce((best, c) => (Math.abs(c[1] - shade) < Math.abs(best[1] - shade) ? c : best))[0];
}

export function sheetsToDXF(sheets: Sheet[], opts: DxfOptions): string {
  const U = opts.units === 'mm' ? 1000 : 1;
  const dxf = new DxfWriter();
  dxf.setUnits(opts.units === 'mm' ? Units.Millimeters : Units.Meters);
  dxf.setVariable('$MEASUREMENT', { 70: 1 });
  dxf.setVariable('$LUNITS', { 70: 2 });
  dxf.setVariable('$LUPREC', { 70: opts.units === 'mm' ? 0 : 3 });
  dxf.setVariable('$PSLTSCALE', { 70: 0 });
  dxf.setVariable('$LTSCALE', { 40: 1 });
  dxf.setVariable('$LWDISPLAY', { 290: 1 });
  const standard = dxf.tables.styleTable.records.find((r) => r.name.toLowerCase() === 'standard');
  if (standard) standard.fontFileName = 'arial.ttf';

  for (const [name, lt] of Object.entries(LINETYPES)) dxf.addLType(name, lt.desc, lt.pattern);
  const layerNames = new Set<string>();
  const ensureLayer = (name: string) => {
    if (layerNames.has(name)) return;
    layerNames.add(name);
    const def = LAYERS[name] ?? { aci: 7, linetype: 'Continuous', lw: 25 };
    const layer = dxf.addLayer(name, def.aci, def.linetype);
    const base = layer.dxfy.bind(layer);
    layer.dxfy = (dx) => {
      base(dx);
      dx.push(370, def.lw);
    };
  };

  const P = (q: Vec2) => point3d(q.x * U, q.y * U, 0);
  const dimStyles = new Map<number, string>();
  const dimStyleFor = (scale: number) => {
    let name = dimStyles.get(scale);
    if (name) return name;
    name = `AFAD-1-${scale}`;
    const ds = dxf.addDimStyle(name);
    Object.assign(ds, {
      DIMSCALE: (scale * U) / 1000, DIMTXT: 2.5, DIMTSZ: 1.5, DIMASZ: 1.5, DIMEXO: 1, DIMEXE: 1.5, DIMGAP: 0.8,
      DIMTAD: 1, DIMTIH: 0, DIMTOH: 0, DIMDEC: 0, DIMLFAC: U === 1 ? 1000 : 1, DIMZIN: 8, DIMLUNIT: 2,
    });
    dimStyles.set(scale, name);
    return name;
  };

  let dimCount = 0;
  const emit = (target: Target, p: Prim, ltscale: number, scale: number) => {
    ensureLayer(p.l);
    const def = LAYERS[p.l];
    const base = { layerName: p.l, ...(def && def.linetype !== 'Continuous' ? { lineTypeScale: ltscale } : {}) };
    switch (p.t) {
      case 'line':
        target.addLine(P(p.a), P(p.b), base);
        break;
      case 'poly':
        target.addLWPolyline(p.pts.map((q) => ({ point: { x: q.x * U, y: q.y * U } })), { ...base, flags: p.closed ? LWPolylineFlags.Closed : LWPolylineFlags.None });
        break;
      case 'arc':
        target.addArc(P(p.c), p.r * U, p.a0, p.a1, base);
        break;
      case 'circle':
        target.addCircle(P(p.c), p.r * U, base);
        break;
      case 'text': {
        const h = { l: TextHorizontalAlignment.Left, c: TextHorizontalAlignment.Center, r: TextHorizontalAlignment.Right }[p.align ?? 'l'];
        const v = p.valign === 'm' ? TextVerticalAlignment.Middle : TextVerticalAlignment.BaseLine;
        const aligned = h !== TextHorizontalAlignment.Left || v !== TextVerticalAlignment.BaseLine;
        target.addText(P(p.p), p.h * U, p.s.replace(/−/g, '-'), {
          layerName: p.l,
          rotation: p.rot ?? 0,
          ...(aligned ? { horizontalAlignment: h, verticalAlignment: v, secondAlignmentPoint: P(p.p) } : {}),
        });
        break;
      }
      case 'hatch': {
        const paths = new HatchBoundaryPaths();
        for (const loop of p.loops) {
          if (loop.length < 3) continue;
          const b = new HatchPolylineBoundary();
          loop.forEach((q) => b.add(vertex(q.x * U, q.y * U)));
          paths.addPolylineBoundary(b);
        }
        if (p.fill === 'solid') {
          target.addHatch(paths, pattern({ name: HatchPredefinedPatterns.SOLID }), { layerName: p.l, colorNumber: greyACI(p.shade ?? 0.5) });
        } else {
          target.addHatch(paths, pattern({ name: HatchPredefinedPatterns.ANSI31, scale: ((p.spacing ?? 0.1) * U) / 3.175 }), { layerName: p.l });
        }
        break;
      }
      case 'insert':
        target.addInsert(p.block, P(p.p), { layerName: p.l, rotationAngle: p.rot, scaleFactor: { x: p.sx, y: p.sy, z: 1 } });
        break;
      case 'dim': {
        const name = `AFADDIMBLK${++dimCount}`;
        const blk = dxf.addBlock(name);
        blk.flags = BlockFlags.AnonymousBlock;
        const geo = explodeDim(p);
        for (const g of geo) emit(blk, g, ltscale, scale);
        const label = geo.find((g) => g.t === 'text');
        target.addAlignedDim(P(p.a), P(p.b), {
          layerName: p.l,
          blockName: name,
          styleName: dimStyleFor(scale),
          middlePoint: label && label.t === 'text' ? P(label.p) : undefined,
          ...(p.text ? { text: p.text } : {}),
        });
        break;
      }
    }
  };

  // Block definitions (shared by every view; names encode their geometry)
  const blockDefs = new Map<string, Prim[]>();
  for (const s of sheets) for (const vp of s.viewports) for (const [name, prims] of Object.entries(vp.view.blocks)) blockDefs.set(name, prims);
  for (const [name, prims] of blockDefs) {
    const blk = dxf.addBlock(name);
    for (const p of prims) emit(blk, p, 1, 100);
  }

  // Lay sheets out left to right in model space.
  let cursor = 0;
  let maxY = 0;
  for (const s of sheets) {
    // Model space at 1:1; paper mm map to model via 1/f, with this sheet's
    // bottom-left at (cursor, 0). Every viewport shares the sheet scale.
    const f = s.place.sx;
    const lt = (s.scale * U) / 1000;
    for (const vp of s.viewports) {
      const shift = { x: cursor + vp.place.offset.x / f, y: vp.place.offset.y / f };
      for (const p of vp.view.prims) emit(dxf, mapPrim(p, 1, shift), lt, s.scale);
    }
    if (opts.includeSheets) for (const p of s.paper) emit(dxf, mapPrim(p, 1 / f, { x: cursor, y: 0 }), lt, s.scale);
    const w = s.width / f;
    cursor += w * 1.06;
    maxY = Math.max(maxY, s.height / f);
  }
  dxf.setVariable('$EXTMIN', { 10: 0, 20: 0, 30: 0 });
  dxf.setVariable('$EXTMAX', { 10: cursor * U, 20: maxY * U, 30: 0 });

  return dxf.stringify().replace(/\nAFADDIMBLK(\d+)(?=\r?\n)/g, '\n*D$1');
}

/** Quick export of one floor plan (used by the toolbar and scripting API). */
export function exportDXF(project: Project, levelId: string, opts: Partial<DxfOptions> & { size?: SheetSize; info?: Partial<TitleInfo> } = {}): string {
  const level = project.levels.find((l) => l.id === levelId);
  const view: ViewSpec = { id: `plan-${levelId}`, title: `${level?.name ?? ''} Floor Plan`, make: (s) => planDrawing(project, levelId, { scale: s }) };
  const sheet = layoutSheet(view, opts.size ?? 'A1', defaultTitleInfo(project, opts.info), 'auto', `${opts.info?.prefix ?? 'A-'}101`, '1/1');
  return sheetsToDXF([sheet], { units: opts.units ?? 'mm', includeSheets: opts.includeSheets ?? true });
}

export function defaultTitleInfo(project: Project, over: Partial<TitleInfo> = {}): TitleInfo {
  const meta = project.meta ?? {};
  return {
    firm: meta.firm || 'AFAD BIM',
    project: project.name,
    client: meta.client ?? '',
    drawnBy: meta.drawnBy ?? '',
    checkedBy: meta.checkedBy ?? '',
    revision: meta.revision ?? 'A',
    prefix: meta.prefix ?? 'A-',
    date: new Date().toISOString().slice(0, 10),
    ...over,
  };
}

export { SHEET_SIZES };
export type { Drawing };
