// Bar bending schedule (BBS) to BS 8666 conventions, generated from project
// detailing rules for concrete columns, beams and slabs.
//
// This is a quantity take-off for estimating and coordination, not a design:
// bar sizes and spacings come from editable defaults, not from analysis.

import { familyById } from './families';
import type { Beam, Column, Element, Project, RebarSettings, Slab, Vec2 } from './types';

export const DEFAULT_REBAR: RebarSettings = {
  coverColumn: 0.04,
  coverBeam: 0.03,
  coverSlab: 0.025,
  colBar: 20,
  colMinBars: 4,
  colLink: 10,
  colLinkSpacing: 0.2,
  beamTop: 16,
  beamTopN: 2,
  beamBot: 20,
  beamBotN: 3,
  beamLink: 10,
  beamLinkSpacing: 0.2,
  slabBar: 10,
  slabSpacing: 0.2,
  slabTopBar: 10,
  slabTopSpacing: 0.25,
  lapFactor: 40,
  stockLength: 12,
};

export const BAR_SIZES = [6, 8, 10, 12, 16, 20, 25, 32, 40];

export function rebarSettings(project: Project): RebarSettings {
  return { ...DEFAULT_REBAR, ...(project.rebar ?? {}) };
}

/** kg per metre for a bar of diameter d (mm): d²/162.2 (BS 8666). */
export const unitMass = (d: number): number => (d * d) / 162.2;

/** BS 8666: cutting lengths are rounded up to the nearest 25 mm. */
const roundUp25 = (mm: number): number => Math.ceil(mm / 25 - 1e-9) * 25;

export interface BarRow {
  /** Member mark (e.g. C01, B12, F01). */
  member: string;
  memberKind: 'column' | 'beam' | 'slab';
  elementId: string;
  levelName: string;
  barMark: string;
  /** High-yield bar: H + diameter. */
  type: string;
  dia: number;
  /** Number of members (always 1, rows are per member). */
  members: number;
  /** Bars in each member. */
  each: number;
  total: number;
  /** Cutting length of each bar (mm). */
  length: number;
  shape: '00' | '51';
  A: number;
  B?: number;
  /** Total weight (kg). */
  weight: number;
  note?: string;
}

function isConcrete(project: Project, el: Element): boolean {
  if (!('material' in el)) return false;
  const m = project.materials[el.material];
  return el.material === 'concrete' || /concrete|rc\b/i.test(m?.name ?? '');
}

/** Straight bar longer than stock: split into equal pieces with laps. */
function straight(lengthM: number, dia: number, s: RebarSettings): { pieces: number; length: number } {
  const lap = (s.lapFactor * dia) / 1000;
  let pieces = 1;
  while (lengthM + (pieces - 1) * lap > pieces * s.stockLength + 1e-9) pieces++;
  return { pieces, length: roundUp25(((lengthM + (pieces - 1) * lap) / pieces) * 1000) };
}

/** BS 8666 shape code 51 (closed link): L = 2(A+B) + 20d, A and B outside dimensions. */
function link(aM: number, bM: number, dia: number): { length: number; A: number; B: number } {
  const A = Math.round(aM * 1000);
  const B = Math.round(bM * 1000);
  return { length: roundUp25(2 * (A + B) + 20 * dia), A, B };
}

/** Lengths of a line clipped to a polygon (scanline), as separate runs. */
function clipRuns(poly: Vec2[], fixed: number, axis: 'x' | 'y'): [number, number][] {
  const xs: number[] = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    const pf = axis === 'x' ? p.y : p.x;
    const qf = axis === 'x' ? q.y : q.x;
    if ((pf <= fixed && qf > fixed) || (qf <= fixed && pf > fixed)) {
      const t = (fixed - pf) / (qf - pf);
      xs.push(axis === 'x' ? p.x + t * (q.x - p.x) : p.y + t * (q.y - p.y));
    }
  }
  xs.sort((a, b) => a - b);
  const runs: [number, number][] = [];
  for (let i = 0; i + 1 < xs.length; i += 2) runs.push([xs[i], xs[i + 1]]);
  return runs;
}

export function barsFor(el: Element, project: Project, s = rebarSettings(project)): BarRow[] {
  if (!isConcrete(project, el)) return [];
  const level = project.levels.find((l) => l.id === el.levelId);
  const base = { memberKind: el.kind as BarRow['memberKind'], elementId: el.id, levelName: level?.name ?? '', members: 1 };
  const rows: BarRow[] = [];
  let k = 1;
  const add = (r: Omit<BarRow, 'member' | 'memberKind' | 'elementId' | 'levelName' | 'members' | 'barMark' | 'total' | 'weight' | 'type'> & { member: string }) => {
    const total = r.each;
    rows.push({
      ...base,
      ...r,
      barMark: `${r.member}-${String(k++).padStart(2, '0')}`,
      type: `H${r.dia}`,
      total,
      weight: (total * r.length * unitMass(r.dia)) / 1000,
    });
  };
  const mark = el.mark || familyById(el.familyId)?.name || el.id.slice(0, 6);

  if (el.kind === 'column') {
    const c = el as Column;
    const cov = s.coverColumn;
    let n: number;
    if (c.shape === 'round') n = Math.max(6, s.colMinBars, Math.ceil((Math.PI * (c.width - 2 * cov)) / 0.15));
    else {
      const perSide = (w: number) => Math.max(0, Math.ceil((w - 2 * cov) / 0.2) - 1);
      n = Math.max(s.colMinBars, 4 + 2 * perSide(c.width) + 2 * perSide(c.depth));
      if (n % 2) n++;
    }
    // Main bars run the storey height plus a lap into the column above.
    const lap = (s.lapFactor * s.colBar) / 1000;
    const main = straight(c.height + lap, s.colBar, s);
    add({ member: mark, dia: s.colBar, each: n * main.pieces, length: main.length, shape: '00', A: main.length, note: 'main bars incl. lap' });
    const lk = c.shape === 'round' ? link(c.width - 2 * cov, c.width - 2 * cov, s.colLink) : link(c.width - 2 * cov, c.depth - 2 * cov, s.colLink);
    const nl = Math.floor((c.height - 0.1) / s.colLinkSpacing) + 1;
    add({ member: mark, dia: s.colLink, each: nl, length: lk.length, shape: '51', A: lk.A, B: lk.B, note: c.shape === 'round' ? 'links (helical equivalent)' : 'links' });
  } else if (el.kind === 'beam') {
    const b = el as Beam;
    const cov = s.coverBeam;
    const L = Math.hypot(b.b.x - b.a.x, b.b.y - b.a.y);
    if (L < 0.2) return [];
    // Bars run support centre to support centre and stop at the cover.
    const run = L - 2 * cov;
    const top = straight(run, s.beamTop, s);
    const bot = straight(run, s.beamBot, s);
    add({ member: mark, dia: s.beamTop, each: s.beamTopN * top.pieces, length: top.length, shape: '00', A: top.length, note: 'top bars' });
    add({ member: mark, dia: s.beamBot, each: s.beamBotN * bot.pieces, length: bot.length, shape: '00', A: bot.length, note: 'bottom bars' });
    const lk = link(b.width - 2 * cov, b.depth - 2 * cov, s.beamLink);
    add({ member: mark, dia: s.beamLink, each: Math.floor(run / s.beamLinkSpacing) + 1, length: lk.length, shape: '51', A: lk.A, B: lk.B, note: 'links' });
  } else if (el.kind === 'slab') {
    const sl = el as Slab;
    if (sl.points.length < 3) return [];
    const cov = s.coverSlab;
    const xs = sl.points.map((p) => p.x);
    const ys = sl.points.map((p) => p.y);
    const layer = (dia: number, sp: number, axis: 'x' | 'y', note: string) => {
      const lo = axis === 'x' ? Math.min(...ys) : Math.min(...xs);
      const hi = axis === 'x' ? Math.max(...ys) : Math.max(...xs);
      const byLen = new Map<number, number>();
      for (let f = lo + cov; f <= hi - cov + 1e-9; f += sp) {
        for (const [r0, r1] of clipRuns(sl.points, f, axis)) {
          const len = r1 - r0 - 2 * cov;
          if (len < 0.3) continue;
          const st = straight(len, dia, s);
          byLen.set(st.length, (byLen.get(st.length) ?? 0) + st.pieces);
        }
      }
      for (const [length, each] of [...byLen].sort((a, b) => b[0] - a[0])) add({ member: mark, dia, each, length, shape: '00', A: length, note });
    };
    layer(s.slabBar, s.slabSpacing, 'x', 'B1 bottom, x-direction');
    layer(s.slabBar, s.slabSpacing, 'y', 'B2 bottom, y-direction');
    if (s.slabTopBar > 0 && s.slabTopSpacing > 0) {
      layer(s.slabTopBar, s.slabTopSpacing, 'x', 'T1 top, x-direction');
      layer(s.slabTopBar, s.slabTopSpacing, 'y', 'T2 top, y-direction');
    }
  }
  return rows;
}

export function barSchedule(project: Project): BarRow[] {
  const s = rebarSettings(project);
  const order = { column: 0, beam: 1, slab: 2 } as Record<string, number>;
  const levelIdx = new Map(project.levels.map((l, i) => [l.id, i]));
  return project.elements
    .filter((e) => e.kind === 'column' || e.kind === 'beam' || e.kind === 'slab')
    .sort((a, b) => (levelIdx.get(a.levelId) ?? 0) - (levelIdx.get(b.levelId) ?? 0) || order[a.kind] - order[b.kind] || (a.mark ?? '').localeCompare(b.mark ?? '', undefined, { numeric: true }))
    .flatMap((e) => barsFor(e, project, s));
}

export interface RebarSummary {
  dia: number;
  length: number; // m
  weight: number; // kg
}

/** Totals per bar size. */
export function rebarSummary(rows: BarRow[]): RebarSummary[] {
  const m = new Map<number, RebarSummary>();
  for (const r of rows) {
    const t = m.get(r.dia) ?? { dia: r.dia, length: 0, weight: 0 };
    t.length += (r.total * r.length) / 1000;
    t.weight += r.weight;
    m.set(r.dia, t);
  }
  return [...m.values()].sort((a, b) => a.dia - b.dia);
}

/** Reinforcement intensity (kg per m³ of concrete) for a quick sanity check. */
export function rebarIntensity(rows: BarRow[], concreteM3: number): number {
  return concreteM3 > 0 ? rows.reduce((s, r) => s + r.weight, 0) / concreteM3 : 0;
}
