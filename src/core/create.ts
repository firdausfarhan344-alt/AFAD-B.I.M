// Element factories: build instances from a family type with sensible defaults.

import { familyById } from './families';
import { clampOpeningT } from './geometry';
import { uid } from './store';
import type { Beam, Column, Door, Grid, Level, Mep, Room, Slab, Vec2, Wall, Window } from './types';

const p = (fid: string) => familyById(fid)?.params ?? {};
const num = (x: unknown, d: number) => (typeof x === 'number' ? x : d);
const str = (x: unknown, d: string) => (typeof x === 'string' ? x : d);

export function makeWall(level: Level, fid: string, a: Vec2, b: Vec2, mark = ''): Wall {
  const f = p(fid);
  return {
    id: uid(), kind: 'wall', levelId: level.id, familyId: fid, mark, comments: '',
    a: { ...a }, b: { ...b },
    thickness: num(f.thickness, 0.2),
    height: level.height || 3,
    baseOffset: 0,
    material: str(f.material, 'brick'),
  };
}

export function makeColumn(level: Level, fid: string, pos: Vec2, mark = ''): Column {
  const f = p(fid);
  return {
    id: uid(), kind: 'column', levelId: level.id, familyId: fid, mark, comments: '',
    pos: { ...pos },
    width: num(f.width, 0.4),
    depth: num(f.depth, 0.4),
    height: level.height || 3,
    rotation: 0,
    shape: f.shape === 'round' ? 'round' : 'rect',
    material: str(f.material, 'concrete'),
  };
}

export function makeBeam(level: Level, fid: string, a: Vec2, b: Vec2, mark = ''): Beam {
  const f = p(fid);
  return {
    id: uid(), kind: 'beam', levelId: level.id, familyId: fid, mark, comments: '',
    a: { ...a }, b: { ...b },
    width: num(f.width, 0.3),
    depth: num(f.depth, 0.6),
    topOffset: level.height || 3,
    material: str(f.material, 'concrete'),
  };
}

export function makeMep(level: Level, fid: string, a: Vec2, b: Vec2, mark = ''): Mep {
  const f = p(fid);
  const round = f.shape === 'round';
  const w = num(f.width, 0.3);
  return {
    id: uid(), kind: 'mep', levelId: level.id, familyId: fid, mark, comments: '',
    a: { ...a }, b: { ...b },
    service: f.service === 'pipe' ? 'pipe' : 'duct',
    shape: round ? 'round' : 'rect',
    width: w,
    height: round ? w : num(f.height, 0.3),
    offset: Math.min(num(f.offset, 2.9), Math.max(0.3, (level.height || 3) - 0.5)),
    system: str(f.system, 'Supply Air'),
  };
}

export function makeSlab(level: Level, fid: string, points: Vec2[], mark = ''): Slab {
  const f = p(fid);
  return {
    id: uid(), kind: 'slab', levelId: level.id, familyId: fid, mark, comments: '',
    points: points.map((q) => ({ ...q })),
    thickness: num(f.thickness, 0.15),
    offset: 0,
    material: str(f.material, 'concrete'),
  };
}

export function makeOpening(kind: 'door', host: Wall, fid: string, t: number, mark?: string): Door;
export function makeOpening(kind: 'window', host: Wall, fid: string, t: number, mark?: string): Window;
export function makeOpening(kind: 'door' | 'window', host: Wall, fid: string, t: number, mark = ''): Door | Window {
  const f = p(fid);
  const width = num(f.width, 0.9);
  return {
    id: uid(), kind, levelId: host.levelId, familyId: fid, mark, comments: '',
    hostId: host.id,
    t: clampOpeningT(t, width, host),
    width,
    height: num(f.height, 2.1),
    sill: num(f.sill, 0),
    flip: false,
  } as Door | Window;
}

export function makeRoom(level: Level, points: Vec2[], name = 'Room', number = ''): Room {
  return {
    id: uid(), kind: 'room', levelId: level.id, familyId: 'room-default', mark: '', comments: '',
    points: points.map((q) => ({ ...q })), name, number,
  };
}

export function makeGrid(a: Vec2, b: Vec2, label: string): Grid {
  return {
    id: uid(), kind: 'grid', levelId: '', familyId: 'grid-default', mark: '', comments: '',
    a: { ...a }, b: { ...b }, label,
  };
}

/** Next grid label: numbers for vertical-ish grids, letters for horizontal. */
export function nextGridLabel(existing: string[], vertical: boolean): string {
  if (vertical) {
    let n = 1;
    while (existing.includes(String(n))) n++;
    return String(n);
  }
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // I and O skipped, as is customary
  for (const l of letters) if (!existing.includes(l)) return l;
  return `G${existing.length + 1}`;
}
