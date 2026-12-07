// Parametric family library: each family type supplies default parameters
// for the instances placed from it (like Revit types / aec-studio families).

import type { Discipline, Kind, Material } from './types';

export interface Family {
  id: string;
  kind: Kind;
  discipline: Discipline;
  category: string;
  name: string;
  params: Record<string, number | string | boolean>;
  /** Unit cost for counted elements (doors/windows). */
  cost?: number;
}

export const DEFAULT_MATERIALS: Record<string, Material> = {
  concrete: { id: 'concrete', name: 'Concrete C30/37', color: '#b9b7ae', unit: 'm3', rate: 380 },
  brick: { id: 'brick', name: 'Clay brick masonry', color: '#b5654a', unit: 'm2', rate: 95 },
  block: { id: 'block', name: 'Concrete block masonry', color: '#8f9590', unit: 'm2', rate: 70 },
  gypsum: { id: 'gypsum', name: 'Gypsum board partition', color: '#e6e1d3', unit: 'm2', rate: 60 },
  glass: { id: 'glass', name: 'Glazed curtain wall', color: '#7fb6d8', unit: 'm2', rate: 650 },
  steel: { id: 'steel', name: 'Structural steel S355', color: '#5d6d7e', unit: 'kg', rate: 8.5, density: 7850 },
  timber: { id: 'timber', name: 'Glulam timber', color: '#b08350', unit: 'm3', rate: 3200 },
};

const wall = (id: string, name: string, thickness: number, material: string): Family => ({
  id, kind: 'wall', discipline: 'Architecture', category: 'Walls', name, params: { thickness, material },
});
const column = (id: string, name: string, width: number, depth: number, material: string, shape = 'rect'): Family => ({
  id, kind: 'column', discipline: 'Structure', category: 'Structural Columns', name, params: { width, depth, material, shape },
});
const beam = (id: string, name: string, width: number, depth: number, material: string): Family => ({
  id, kind: 'beam', discipline: 'Structure', category: 'Structural Framing', name, params: { width, depth, material },
});
const slab = (id: string, name: string, thickness: number, material = 'concrete'): Family => ({
  id, kind: 'slab', discipline: 'Structure', category: 'Floors', name, params: { thickness, material },
});
const door = (id: string, name: string, width: number, height: number, cost: number): Family => ({
  id, kind: 'door', discipline: 'Architecture', category: 'Doors', name, params: { width, height, sill: 0 }, cost,
});
const win = (id: string, name: string, width: number, height: number, sill: number, cost: number): Family => ({
  id, kind: 'window', discipline: 'Architecture', category: 'Windows', name, params: { width, height, sill }, cost,
});

export const FAMILIES: Family[] = [
  wall('wall-brick-230', 'Basic Wall: Brick 230', 0.23, 'brick'),
  wall('wall-brick-115', 'Basic Wall: Brick 115', 0.115, 'brick'),
  wall('wall-rc-200', 'Basic Wall: RC 200', 0.2, 'concrete'),
  wall('wall-block-150', 'Basic Wall: Block 150', 0.15, 'block'),
  wall('wall-gyp-100', 'Partition: Gypsum 100', 0.1, 'gypsum'),
  wall('wall-curtain-100', 'Curtain Wall: Glazed 100', 0.1, 'glass'),

  column('col-rc-300', 'RC Column 300x300', 0.3, 0.3, 'concrete'),
  column('col-rc-400', 'RC Column 400x400', 0.4, 0.4, 'concrete'),
  column('col-rc-600x300', 'RC Column 600x300', 0.6, 0.3, 'concrete'),
  column('col-rc-round-450', 'RC Round Column Ø450', 0.45, 0.45, 'concrete', 'round'),
  column('col-steel-uc305', 'Steel UC 305x305x97', 0.305, 0.308, 'steel'),
  column('col-glulam-300', 'Glulam Column 300x300', 0.3, 0.3, 'timber'),

  beam('beam-rc-200x450', 'RC Beam 200x450', 0.2, 0.45, 'concrete'),
  beam('beam-rc-300x600', 'RC Beam 300x600', 0.3, 0.6, 'concrete'),
  beam('beam-steel-ub406', 'Steel UB 406x178x60', 0.178, 0.406, 'steel'),
  beam('beam-glulam-200x500', 'Glulam Beam 200x500', 0.2, 0.5, 'timber'),

  slab('slab-rc-125', 'Floor: RC Slab 125', 0.125),
  slab('slab-rc-150', 'Floor: RC Slab 150', 0.15),
  slab('slab-rc-200', 'Floor: RC Slab 200', 0.2),
  slab('slab-roof-250', 'Roof: RC Slab 250', 0.25),

  door('door-single-900', 'Single Flush 900x2100', 0.9, 2.1, 650),
  door('door-single-800', 'Single Flush 800x2100', 0.8, 2.1, 550),
  door('door-double-1800', 'Double Leaf 1800x2100', 1.8, 2.1, 1500),
  door('door-sliding-2400', 'Sliding Glass 2400x2100', 2.4, 2.1, 2800),

  win('win-casement-1200', 'Casement 1200x1200', 1.2, 1.2, 0.9, 600),
  win('win-sliding-1800', 'Sliding 1800x1200', 1.8, 1.2, 0.9, 900),
  win('win-fixed-2400', 'Fixed Glazed 2400x1500', 2.4, 1.5, 0.6, 1400),
  win('win-louvre-600', 'Louvre 600x600', 0.6, 0.6, 1.8, 250),

  { id: 'room-default', kind: 'room', discipline: 'Architecture', category: 'Rooms', name: 'Room', params: {} },
  { id: 'grid-default', kind: 'grid', discipline: 'Annotation', category: 'Grids', name: 'Grid: 6.5mm Bubble', params: {} },
];

const byId = new Map(FAMILIES.map((f) => [f.id, f]));

export function familyById(id: string): Family | undefined {
  return byId.get(id);
}

export function familiesOf(kind: Kind): Family[] {
  return FAMILIES.filter((f) => f.kind === kind);
}

export function defaultFamily(kind: Kind): Family {
  const preferred: Partial<Record<Kind, string>> = {
    wall: 'wall-brick-230',
    column: 'col-rc-400',
    beam: 'beam-rc-300x600',
    slab: 'slab-rc-150',
    door: 'door-single-900',
    window: 'win-casement-1200',
  };
  return byId.get(preferred[kind] ?? '') ?? familiesOf(kind)[0];
}

export const KIND_LABEL: Record<Kind, string> = {
  wall: 'Wall',
  column: 'Column',
  beam: 'Beam',
  slab: 'Floor',
  door: 'Door',
  window: 'Window',
  room: 'Room',
  grid: 'Grid',
};
