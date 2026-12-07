// 4D: a construction programme generated from the model. Tasks are created per
// level and trade, durations come from quantities and crew output rates, and
// each task carries its elements so the 3D view can play the sequence.
// Cost per task (5D) gives a cashflow S-curve.

import { familyById } from './families';
import { quantities } from './quantities';
import { barsFor, rebarSettings } from './rebar';
import { earthworks } from './terrain';
import type { Element, Kind, Project, ProgrammeSettings } from './types';

export const DEFAULT_PROGRAMME: ProgrammeSettings = { start: '2027-01-04', workdays: 5, productivity: 1 };

export function programmeSettings(project: Project): ProgrammeSettings {
  return { ...DEFAULT_PROGRAMME, ...(project.programme ?? {}) };
}

export interface Task {
  id: string;
  name: string;
  levelId: string | null;
  trade: Trade;
  ids: string[];
  qty: number;
  unit: string;
  /** Working-day index of the first day (0-based) and length in working days. */
  start: number;
  duration: number;
  deps: string[];
  cost: number;
}

export type Trade = 'earthworks' | 'slab' | 'columns' | 'beams' | 'walls' | 'openings' | 'mep' | 'finishes';

const TRADES: { trade: Trade; label: string; kinds: Kind[]; unit: string; perDay: number; min: number }[] = [
  { trade: 'slab', label: 'Floor slab', kinds: ['slab'], unit: 'm³', perDay: 18, min: 3 },
  { trade: 'columns', label: 'Columns', kinds: ['column'], unit: 'm³', perDay: 5, min: 2 },
  { trade: 'beams', label: 'Beams', kinds: ['beam'], unit: 'm³', perDay: 8, min: 3 },
  { trade: 'walls', label: 'Walls & envelope', kinds: ['wall'], unit: 'm²', perDay: 30, min: 2 },
  { trade: 'openings', label: 'Doors & windows', kinds: ['door', 'window'], unit: 'nr', perDay: 10, min: 1 },
  { trade: 'mep', label: 'MEP services', kinds: ['mep'], unit: 'm', perDay: 35, min: 2 },
  { trade: 'finishes', label: 'Finishes', kinds: ['room'], unit: 'm²', perDay: 60, min: 3 },
];

export const TRADE_COLOR: Record<Trade, string> = {
  earthworks: '#9b7b52', slab: '#7d8794', columns: '#5f6b7a', beams: '#6f7f91', walls: '#b5654a', openings: '#4f8fc0', mep: '#4fa06a', finishes: '#c9a74b',
};

/** Direct cost of one element using the same rates as the BOQ (rebar included). */
export function elementCost(el: Element, project: Project, rs = rebarSettings(project)): number {
  const q = quantities(el, project);
  if (el.kind === 'door' || el.kind === 'window') return project.familyRates[el.familyId] ?? familyById(el.familyId)?.cost ?? 0;
  if (el.kind === 'mep') return (q.length ?? 0) * (project.familyRates[el.familyId] ?? familyById(el.familyId)?.cost ?? 0);
  if (!('material' in el)) return 0;
  const m = project.materials[el.material];
  if (!m) return 0;
  let qty = 0;
  if (m.unit === 'm2') qty = el.kind === 'wall' ? q.netArea ?? 0 : q.area ?? 0;
  else if (m.unit === 'm3') qty = q.volume ?? 0;
  else if (m.unit === 'kg') qty = q.weight ?? (q.volume ?? 0) * (m.density ?? 7850);
  let cost = qty * m.rate;
  const rebar = project.materials.rebar;
  if (rebar) cost += barsFor(el, project, rs).reduce((s, b) => s + b.weight, 0) * rebar.rate;
  return cost;
}

function tradeQty(trade: Trade, els: Element[], project: Project): number {
  let s = 0;
  for (const el of els) {
    const q = quantities(el, project);
    if (trade === 'slab' || trade === 'columns' || trade === 'beams') s += q.volume ?? 0;
    else if (trade === 'walls') s += q.netArea ?? q.area ?? 0;
    else if (trade === 'openings') s += 1;
    else if (trade === 'mep') s += q.length ?? 0;
    else if (trade === 'finishes') s += q.area ?? 0;
  }
  return s;
}

export function buildProgramme(project: Project): Task[] {
  const set = programmeSettings(project);
  const prod = set.productivity > 0 ? set.productivity : 1;
  const rs = rebarSettings(project);
  const levels = [...project.levels].sort((a, b) => a.elevation - b.elevation);
  const tasks: Task[] = [];
  const byKey = new Map<string, Task>();
  const ew = earthworks(project);
  if (ew && ew.cut + ew.fill > 0.5) {
    const t: Task = { id: 'earthworks', name: 'Site earthworks (cut & fill to pad)', levelId: null, trade: 'earthworks', ids: [], qty: ew.cut + ew.fill, unit: 'm³', start: 0, duration: Math.max(3, Math.ceil((ew.cut + ew.fill) / 250 / prod)), deps: [], cost: 0 };
    tasks.push(t);
    byKey.set('earthworks', t);
  }
  // Structure for every level first, then fit-out (which waits on the floor above).
  const structural: Trade[] = ['slab', 'columns', 'beams'];
  for (const pass of [true, false]) levels.forEach((lvl, li) => {
    for (const tr of TRADES) {
      if (structural.includes(tr.trade) !== pass) continue;
      const els = project.elements.filter((e) => e.levelId === lvl.id && tr.kinds.includes(e.kind));
      if (!els.length) continue;
      const qty = tradeQty(tr.trade, els, project);
      const t: Task = {
        id: `${tr.trade}:${lvl.id}`,
        name: `${tr.label} · ${lvl.name}`,
        levelId: lvl.id,
        trade: tr.trade,
        ids: els.map((e) => e.id),
        qty,
        unit: tr.unit,
        start: 0,
        duration: Math.max(tr.min, Math.ceil(qty / tr.perDay / prod)),
        deps: [],
        cost: els.reduce((s, e) => s + elementCost(e, project, rs), 0),
      };
      // Logic: structure climbs level by level; fit-out follows structure
      // and each fit-out crew moves up floor by floor.
      const prevLevel = li > 0 ? levels[li - 1].id : null;
      const dep = (key: string) => {
        if (byKey.has(key)) t.deps.push(byKey.get(key)!.id);
      };
      switch (tr.trade) {
        case 'slab':
          if (prevLevel) {
            dep(`beams:${prevLevel}`);
            dep(`columns:${prevLevel}`);
          } else dep('earthworks');
          break;
        case 'columns':
          dep(`slab:${lvl.id}`);
          if (prevLevel) dep(`beams:${prevLevel}`);
          else dep('earthworks');
          break;
        case 'beams':
          dep(`columns:${lvl.id}`);
          dep(`slab:${lvl.id}`);
          break;
        default: {
          // Fit-out on this floor once the floor above is cast (or this one, at the top).
          const above = levels[li + 1]?.id;
          if (above && byKey.has(`slab:${above}`)) dep(`slab:${above}`);
          else {
            dep(`beams:${lvl.id}`);
            dep(`slab:${lvl.id}`);
          }
          const order: Trade[] = ['walls', 'openings', 'mep', 'finishes'];
          const i = order.indexOf(tr.trade);
          for (let j = i - 1; j >= 0; j--) {
            if (byKey.has(`${order[j]}:${lvl.id}`)) {
              dep(`${order[j]}:${lvl.id}`);
              break;
            }
          }
          if (prevLevel) dep(`${tr.trade}:${prevLevel}`);
        }
      }
      tasks.push(t);
      byKey.set(t.id, t);
    }
  });
  // Forward pass (tasks are already in dependency order).
  const finish = new Map<string, number>();
  for (const t of tasks) {
    t.start = Math.max(0, ...t.deps.map((d) => finish.get(d) ?? 0));
    finish.set(t.id, t.start + t.duration);
  }
  return tasks;
}

export const programmeLength = (tasks: Task[]): number => Math.max(0, ...tasks.map((t) => t.start + t.duration));

/** Calendar date of working day n (0 = start). */
export function workdayDate(set: ProgrammeSettings, n: number): Date {
  const d = new Date(`${set.start}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return workdayDate({ ...set, start: DEFAULT_PROGRAMME.start }, n);
  const off = (day: number) => day === 0 || (set.workdays < 6 && day === 6);
  while (off(d.getUTCDay())) d.setUTCDate(d.getUTCDate() + 1);
  for (let i = 0; i < n; ) {
    d.setUTCDate(d.getUTCDate() + 1);
    if (!off(d.getUTCDay())) i++;
  }
  return d;
}

export const isoDate = (d: Date): string => d.toISOString().slice(0, 10);

/** Element states on working day `day`: built, under construction, or absent. */
export function phaseAt(tasks: Task[], day: number): Map<string, 'done' | 'active'> {
  const m = new Map<string, 'done' | 'active'>();
  for (const t of tasks) {
    if (day >= t.start + t.duration) for (const id of t.ids) m.set(id, 'done');
    else if (day >= t.start) for (const id of t.ids) m.set(id, 'active');
  }
  return m;
}

/** Cumulative cost at the end of each working day (straight-line within a task). */
export function cashflow(tasks: Task[]): number[] {
  const n = programmeLength(tasks);
  const daily = new Array(n).fill(0);
  for (const t of tasks) for (let d = t.start; d < t.start + t.duration; d++) daily[d] += t.cost / t.duration;
  let s = 0;
  return daily.map((v) => (s += v));
}
