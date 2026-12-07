// Parametric building generator: grids, RC frame, envelope, partitions,
// openings, floors and rooms from a handful of inputs.

import { makeBeam, makeColumn, makeGrid, makeMep, makeOpening, makeRoom, makeSlab, makeWall } from './create';
import { DEFAULT_MATERIALS } from './families';
import { uid } from './store';
import type { Element, Level, Project, Vec2 } from './types';

export interface BuildingOptions {
  name?: string;
  baysX?: number;
  baysY?: number;
  spanX?: number;
  spanY?: number;
  storeys?: number;
  floorHeight?: number;
}

export function emptyProject(name = 'Untitled Project'): Project {
  return {
    version: 1,
    name,
    currency: 'RM',
    levels: [
      { id: uid(), name: 'L01', elevation: 0, height: 3.6 },
      { id: uid(), name: 'L02', elevation: 3.6, height: 3.6 },
    ],
    elements: [],
    materials: structuredClone(DEFAULT_MATERIALS),
    familyRates: {},
  };
}

export function generateBuilding(o: BuildingOptions = {}): Project {
  const bx = o.baysX ?? 4;
  const by = o.baysY ?? 3;
  const sx = o.spanX ?? 6;
  const sy = o.spanY ?? 5;
  const n = o.storeys ?? 3;
  const fh = o.floorHeight ?? 3.6;
  const Lx = bx * sx;
  const Ly = by * sy;

  const levels: Level[] = [];
  for (let i = 0; i < n; i++) levels.push({ id: uid(), name: `L${String(i + 1).padStart(2, '0')}`, elevation: i * fh, height: fh });
  const roof: Level = { id: uid(), name: 'Roof', elevation: n * fh, height: 3 };
  levels.push(roof);

  const els: Element[] = [];
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  for (let i = 0; i <= bx; i++) els.push(makeGrid({ x: i * sx, y: Ly + 2 }, { x: i * sx, y: -2 }, String(i + 1)));
  for (let j = 0; j <= by; j++) els.push(makeGrid({ x: -2, y: j * sy }, { x: Lx + 2, y: j * sy }, letters[j] ?? `G${j}`));

  const colHalf = 0.2;
  const beamDepth = 0.6;
  let c = 1;
  let b = 1;
  let w = 1;
  let d = 1;
  let wn = 1;
  let mp = 1;
  const mark = (p: string, k: number) => `${p}${String(k).padStart(2, '0')}`;

  for (const lvl of levels.slice(0, n)) {
    const ground = lvl.elevation === 0;
    // Floor slab
    const inset = 0.3;
    const slabPts: Vec2[] = [
      { x: -inset, y: -inset }, { x: Lx + inset, y: -inset }, { x: Lx + inset, y: Ly + inset }, { x: -inset, y: Ly + inset },
    ];
    els.push(makeSlab(lvl, ground ? 'slab-rc-200' : 'slab-rc-150', slabPts, mark('F', els.filter((e) => e.kind === 'slab').length + 1)));

    // Columns at grid intersections
    for (let i = 0; i <= bx; i++) for (let j = 0; j <= by; j++) els.push(makeColumn(lvl, 'col-rc-400', { x: i * sx, y: j * sy }, mark('C', c++)));

    // Beams along grid lines between columns
    for (let j = 0; j <= by; j++) for (let i = 0; i < bx; i++) els.push(makeBeam(lvl, 'beam-rc-300x600', { x: i * sx, y: j * sy }, { x: (i + 1) * sx, y: j * sy }, mark('B', b++)));
    for (let i = 0; i <= bx; i++) for (let j = 0; j < by; j++) els.push(makeBeam(lvl, 'beam-rc-300x600', { x: i * sx, y: j * sy }, { x: i * sx, y: (j + 1) * sy }, mark('B', b++)));

    // Envelope: infill brick walls between column faces, under the beams.
    const envelope: [Vec2, Vec2, 'S' | 'N' | 'W' | 'E'][] = [];
    for (let i = 0; i < bx; i++) {
      envelope.push([{ x: i * sx + colHalf, y: 0 }, { x: (i + 1) * sx - colHalf, y: 0 }, 'S']);
      envelope.push([{ x: (i + 1) * sx - colHalf, y: Ly }, { x: i * sx + colHalf, y: Ly }, 'N']);
    }
    for (let j = 0; j < by; j++) {
      envelope.push([{ x: Lx, y: j * sy + colHalf }, { x: Lx, y: (j + 1) * sy - colHalf }, 'E']);
      envelope.push([{ x: 0, y: (j + 1) * sy - colHalf }, { x: 0, y: j * sy + colHalf }, 'W']);
    }
    envelope.forEach(([a, bb, side], k) => {
      const wall = makeWall(lvl, 'wall-brick-230', a, bb, mark('W', w++));
      wall.height = fh - beamDepth;
      els.push(wall);
      const isEntrance = ground && side === 'S' && k === 2 * Math.floor(bx / 2);
      if (isEntrance) els.push(makeOpening('door', wall, 'door-double-1800', 0.5, mark('D', d++)));
      else if (ground && side === 'N' && k === 1) els.push(makeOpening('door', wall, 'door-single-900', 0.3, mark('D', d++)));
      else els.push(makeOpening('window', wall, side === 'S' || side === 'N' ? 'win-fixed-2400' : 'win-sliding-1800', 0.5, mark('WN', wn++)));
    });

    // Interior partition along grid (bx/2) with a door in each bay.
    const px = Math.max(1, Math.floor(bx / 2)) * sx;
    for (let j = 0; j < by; j++) {
      const wall = makeWall(lvl, 'wall-gyp-100', { x: px, y: j * sy + colHalf }, { x: px, y: (j + 1) * sy - colHalf }, mark('W', w++));
      wall.height = fh - beamDepth;
      els.push(wall);
      els.push(makeOpening('door', wall, 'door-single-900', 0.5, mark('D', d++)));
    }

    // MEP in the ceiling void, below the beams (beam soffit at fh - 0.6)
    const soffit = fh - beamDepth;
    const run = (fid: string, a: Vec2, bb: Vec2, offset: number) => {
      const m = makeMep(lvl, fid, a, bb, mark('M', mp++));
      m.offset = offset;
      els.push(m);
    };
    run('duct-sa-600x400', { x: sx / 2, y: 1 }, { x: sx / 2, y: Ly - 1 }, soffit - 0.25);
    if (bx > 2) run('duct-ra-500x300', { x: Lx - sx / 2, y: 1 }, { x: Lx - sx / 2, y: Ly - 1 }, soffit - 0.2);
    if (bx > 1) run('pipe-cw-50', { x: sx * 1.5, y: 0.6 }, { x: sx * 1.5, y: Ly - 0.6 }, soffit - 0.5);
    run('pipe-fp-150', { x: sx / 2 + 1, y: Ly / 2 }, { x: px - 1, y: Ly / 2 }, soffit - 0.15);

    const no = lvl.name.replace(/\D/g, '') || '1';
    const names = ground ? ['Lobby', 'Retail'] : ['Open Office', 'Meeting Suite'];
    const r = 0.115;
    els.push(makeRoom(lvl, [{ x: r, y: r }, { x: px - 0.05, y: r }, { x: px - 0.05, y: Ly - r }, { x: r, y: Ly - r }], names[0], `${Number(no)}01`));
    els.push(makeRoom(lvl, [{ x: px + 0.05, y: r }, { x: Lx - r, y: r }, { x: Lx - r, y: Ly - r }, { x: px + 0.05, y: Ly - r }], names[1], `${Number(no)}02`));
  }

  // Roof slab
  els.push(
    makeSlab(roof, 'slab-roof-250', [
      { x: -0.5, y: -0.5 }, { x: Lx + 0.5, y: -0.5 }, { x: Lx + 0.5, y: Ly + 0.5 }, { x: -0.5, y: Ly + 0.5 },
    ], 'RF01'),
  );
  // Parapet
  const parapet: [Vec2, Vec2][] = [
    [{ x: -0.4, y: -0.4 }, { x: Lx + 0.4, y: -0.4 }],
    [{ x: Lx + 0.4, y: -0.4 }, { x: Lx + 0.4, y: Ly + 0.4 }],
    [{ x: Lx + 0.4, y: Ly + 0.4 }, { x: -0.4, y: Ly + 0.4 }],
    [{ x: -0.4, y: Ly + 0.4 }, { x: -0.4, y: -0.4 }],
  ];
  for (const [a, bb] of parapet) {
    const wall = makeWall(roof, 'wall-rc-200', a, bb, mark('W', w++));
    wall.height = 1.1;
    els.push(wall);
  }

  return {
    version: 1,
    name: o.name ?? 'AFAD Demo Office',
    currency: 'RM',
    levels,
    elements: els,
    materials: structuredClone(DEFAULT_MATERIALS),
    familyRates: {},
  };
}
