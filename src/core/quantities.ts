// Quantity take-off, schedules and the 5D bill of quantities.

import { barSchedule, rebarSummary } from './rebar';
import { familyById, KIND_LABEL } from './families';
import { openingsOf, polygonArea, polygonPerimeter, wallLength } from './geometry';
import type { Element, Kind, Project, Wall } from './types';

export interface Quantities {
  length?: number;
  area?: number;
  netArea?: number;
  volume?: number;
  perimeter?: number;
  weight?: number;
}

export function quantities(el: Element, project: Project): Quantities {
  switch (el.kind) {
    case 'wall': {
      const L = wallLength(el);
      const gross = L * el.height;
      const holes = openingsOf(project, el.id).reduce(
        (s, o) => s + Math.min(o.width, L) * Math.max(0, Math.min(o.height, el.height - o.sill)),
        0,
      );
      const netArea = Math.max(0, gross - holes);
      return { length: L, area: gross, netArea, volume: netArea * el.thickness };
    }
    case 'column': {
      const section = el.shape === 'round' ? Math.PI * (el.width / 2) ** 2 : el.width * el.depth;
      return { length: el.height, volume: section * el.height, ...weight(project, el.material, section * el.height) };
    }
    case 'beam': {
      const L = wallLength(el);
      const vol = L * el.width * el.depth;
      return { length: L, volume: vol, ...weight(project, el.material, vol) };
    }
    case 'slab': {
      const area = polygonArea(el.points);
      return { area, perimeter: polygonPerimeter(el.points), volume: area * el.thickness };
    }
    case 'room':
      return { area: polygonArea(el.points), perimeter: polygonPerimeter(el.points) };
    case 'door':
    case 'window':
      return { area: el.width * el.height };
    case 'grid':
      return { length: wallLength(el) };
    case 'mep': {
      const L = wallLength(el);
      const perim = el.shape === 'round' ? Math.PI * el.width : 2 * (el.width + el.height);
      return { length: L, area: L * perim };
    }
  }
}

function weight(project: Project, material: string, volume: number): Quantities {
  const d = project.materials[material]?.density;
  return d ? { weight: volume * d } : {};
}

// ---------- schedules ----------

export interface Column_ {
  key: string;
  label: string;
  align?: 'right';
}

export interface Schedule {
  title: string;
  columns: Column_[];
  rows: { id: string; cells: Record<string, string | number> }[];
  totals?: Record<string, number>;
}

const f2 = (n: number | undefined) => (n === undefined ? '' : Number(n.toFixed(2)));

export function schedule(project: Project, kind: Kind): Schedule {
  const levelName = (id: string) => project.levels.find((l) => l.id === id)?.name ?? '';
  const typeName = (el: Element) => familyById(el.familyId)?.name ?? el.familyId;
  const els = project.elements.filter((e) => e.kind === kind);
  const order = (id: string) => project.levels.find((l) => l.id === id)?.elevation ?? 0;
  els.sort((a, b) => order(a.levelId) - order(b.levelId) || a.mark.localeCompare(b.mark));

  const base: Column_[] = [
    { key: 'mark', label: 'Mark' },
    { key: 'type', label: 'Type' },
    { key: 'level', label: 'Level' },
  ];
  let cols: Column_[] = base;
  const totals: Record<string, number> = {};
  const rows = els.map((el) => {
    const q = quantities(el, project);
    const cells: Record<string, string | number> = { mark: el.mark, type: typeName(el), level: levelName(el.levelId) };
    switch (el.kind) {
      case 'wall':
        Object.assign(cells, { thk: f2(el.thickness), height: f2(el.height), length: f2(q.length), area: f2(q.netArea), volume: f2(q.volume) });
        break;
      case 'column':
        Object.assign(cells, { size: el.shape === 'round' ? `Ø${el.width * 1000}` : `${el.width * 1000}x${el.depth * 1000}`, height: f2(el.height), volume: f2(q.volume), weight: f2(q.weight) });
        break;
      case 'beam':
        Object.assign(cells, { size: `${el.width * 1000}x${el.depth * 1000}`, length: f2(q.length), volume: f2(q.volume), weight: f2(q.weight) });
        break;
      case 'slab':
        Object.assign(cells, { thk: f2(el.thickness), area: f2(q.area), perimeter: f2(q.perimeter), volume: f2(q.volume) });
        break;
      case 'door':
      case 'window': {
        const host = project.elements.find((h) => h.id === el.hostId) as Wall | undefined;
        Object.assign(cells, { width: f2(el.width), height: f2(el.height), sill: f2(el.sill), host: host?.mark ?? '' });
        break;
      }
      case 'room':
        Object.assign(cells, { number: el.number, name: el.name, area: f2(q.area), perimeter: f2(q.perimeter) });
        break;
      case 'grid':
        Object.assign(cells, { label: el.label, length: f2(q.length) });
        break;
      case 'mep':
        Object.assign(cells, { system: el.system, size: el.shape === 'round' ? `Ø${Math.round(el.width * 1000)}` : `${Math.round(el.width * 1000)}x${Math.round(el.height * 1000)}`, offset: f2(el.offset), length: f2(q.length), area: el.service === 'duct' ? f2(q.area) : '' });
        break;
    }
    for (const [k, val] of Object.entries(cells)) {
      if (typeof val === 'number' && ['length', 'area', 'volume', 'weight'].includes(k)) totals[k] = (totals[k] ?? 0) + val;
    }
    return { id: el.id, cells };
  });

  const R = 'right' as const;
  const extra: Record<Kind, Column_[]> = {
    wall: [{ key: 'thk', label: 'Thk (m)', align: R }, { key: 'height', label: 'Height (m)', align: R }, { key: 'length', label: 'Length (m)', align: R }, { key: 'area', label: 'Net area (m²)', align: R }, { key: 'volume', label: 'Volume (m³)', align: R }],
    column: [{ key: 'size', label: 'Size (mm)' }, { key: 'height', label: 'Height (m)', align: R }, { key: 'volume', label: 'Volume (m³)', align: R }, { key: 'weight', label: 'Weight (kg)', align: R }],
    beam: [{ key: 'size', label: 'Size (mm)' }, { key: 'length', label: 'Length (m)', align: R }, { key: 'volume', label: 'Volume (m³)', align: R }, { key: 'weight', label: 'Weight (kg)', align: R }],
    slab: [{ key: 'thk', label: 'Thk (m)', align: R }, { key: 'area', label: 'Area (m²)', align: R }, { key: 'perimeter', label: 'Perimeter (m)', align: R }, { key: 'volume', label: 'Volume (m³)', align: R }],
    door: [{ key: 'width', label: 'Width (m)', align: R }, { key: 'height', label: 'Height (m)', align: R }, { key: 'host', label: 'Host wall' }],
    window: [{ key: 'width', label: 'Width (m)', align: R }, { key: 'height', label: 'Height (m)', align: R }, { key: 'sill', label: 'Sill (m)', align: R }, { key: 'host', label: 'Host wall' }],
    room: [{ key: 'number', label: 'Number' }, { key: 'name', label: 'Name' }, { key: 'area', label: 'Area (m²)', align: R }, { key: 'perimeter', label: 'Perimeter (m)', align: R }],
    grid: [{ key: 'label', label: 'Label' }, { key: 'length', label: 'Length (m)', align: R }],
    mep: [{ key: 'system', label: 'System' }, { key: 'size', label: 'Size (mm)' }, { key: 'offset', label: 'Offset (m)', align: R }, { key: 'length', label: 'Length (m)', align: R }, { key: 'area', label: 'Duct surface (m²)', align: R }],
  };
  cols = kind === 'room' || kind === 'grid' ? [base[2], ...extra[kind]] : [...base, ...extra[kind]];
  return { title: `${KIND_LABEL[kind]} Schedule`, columns: cols, rows, totals };
}

// ---------- 5D bill of quantities ----------

export interface BoqLine {
  code: string;
  description: string;
  unit: string;
  qty: number;
  rate: number;
  amount: number;
  /** What the rate belongs to: a material id or family id. */
  rateKey: { kind: 'material' | 'family'; id: string };
}

export function boq(project: Project): BoqLine[] {
  const byMat = new Map<string, number>();
  const byFamily = new Map<string, number>();
  const byRun = new Map<string, number>();
  for (const el of project.elements) {
    const q = quantities(el, project);
    if (el.kind === 'mep') {
      byRun.set(el.familyId, (byRun.get(el.familyId) ?? 0) + (q.length ?? 0));
      continue;
    }
    if (el.kind === 'door' || el.kind === 'window') {
      byFamily.set(el.familyId, (byFamily.get(el.familyId) ?? 0) + 1);
      continue;
    }
    if (!('material' in el)) continue;
    const m = project.materials[el.material];
    if (!m) continue;
    let qty = 0;
    if (m.unit === 'm2') qty = el.kind === 'wall' ? q.netArea ?? 0 : q.area ?? 0;
    else if (m.unit === 'm3') qty = q.volume ?? 0;
    else if (m.unit === 'kg') qty = q.weight ?? (q.volume ?? 0) * (m.density ?? 7850);
    byMat.set(m.id, (byMat.get(m.id) ?? 0) + qty);
  }

  const lines: BoqLine[] = [];
  let n = 1;
  for (const [id, qty] of byMat) {
    const m = project.materials[id];
    lines.push({ code: `A.${n++}`, description: m.name, unit: m.unit === 'm2' ? 'm²' : m.unit === 'm3' ? 'm³' : 'kg', qty, rate: m.rate, amount: qty * m.rate, rateKey: { kind: 'material', id } });
  }
  n = 1;
  for (const [id, qty] of byFamily) {
    const fam = familyById(id);
    const rate = project.familyRates[id] ?? fam?.cost ?? 0;
    lines.push({ code: `B.${n++}`, description: `${fam?.category ?? 'Item'}: ${fam?.name ?? id}`, unit: 'nr', qty, rate, amount: qty * rate, rateKey: { kind: 'family', id } });
  }
  n = 1;
  for (const [id, qty] of byRun) {
    const fam = familyById(id);
    const rate = project.familyRates[id] ?? fam?.cost ?? 0;
    lines.push({ code: `C.${n++}`, description: `MEP ${fam?.category ?? ''}: ${fam?.name.replace(/^[^:]*:\s*/, '') ?? id}`, unit: 'm', qty, rate, amount: qty * rate, rateKey: { kind: 'family', id } });
  }
  // Reinforcement from the bar bending schedule, per bar size.
  const rebar = project.materials.rebar;
  if (rebar) {
    n = 1;
    for (const t of rebarSummary(barSchedule(project))) {
      lines.push({ code: `D.${n++}`, description: `${rebar.name}: H${t.dia} (per BBS)`, unit: 'kg', qty: t.weight, rate: rebar.rate, amount: t.weight * rebar.rate, rateKey: { kind: 'material', id: 'rebar' } });
    }
  }
  return lines;
}

export function toCSV(header: string[], rows: (string | number)[][]): string {
  const esc = (s: string | number) => {
    const t = String(s);
    return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  return [header, ...rows].map((r) => r.map(esc).join(',')).join('\n');
}
