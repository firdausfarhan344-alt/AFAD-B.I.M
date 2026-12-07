// Schedules as drawing views, so door, window and room schedules can be placed
// on sheets next to plans (and exported to PDF/DXF like any other view).
// Tables are sized in paper millimetres and converted to model units for the
// print scale, the same way annotation is.

import { familyById } from './families';
import { polygonArea } from './geometry';
import { textWidth, type Drawing, type Prim } from './drawing';
import type { Element, Opening, Project } from './types';

export interface TableData {
  title: string;
  header: string[];
  rows: string[][];
  /** Column alignment: true = right. */
  right?: boolean[];
  footer?: string[];
}

const L = 'A-ANNO-SCHD';
const mm = (v: number) => (Math.round(v * 1000)).toString();

/** Type schedule: one row per family, with the marks that use it. */
export function openingTable(project: Project, kind: 'door' | 'window'): TableData | null {
  const els = project.elements.filter((e): e is Opening => e.kind === kind);
  if (!els.length) return null;
  const groups = new Map<string, Opening[]>();
  for (const e of els) {
    const k = `${e.familyId}|${mm(e.width)}|${mm(e.height)}|${kind === 'window' ? mm(e.sill) : ''}`;
    groups.set(k, [...(groups.get(k) ?? []), e]);
  }
  const marks = (list: Element[]) => {
    const m = list.map((e) => e.mark).filter(Boolean).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    return m.length > 6 ? `${m.slice(0, 5).join(', ')} ... +${m.length - 5}` : m.join(', ');
  };
  const prefix = kind === 'door' ? 'D' : 'W';
  const rows = [...groups.values()].map((list, i) => {
    const e = list[0];
    const r = [`${prefix}T${String(i + 1).padStart(2, '0')}`, familyById(e.familyId)?.name ?? e.familyId, mm(e.width), mm(e.height)];
    if (kind === 'window') r.push(mm(e.sill));
    r.push(String(list.length), marks(list));
    return r;
  });
  const header = ['Type', 'Description', 'Width', 'Height', ...(kind === 'window' ? ['Sill'] : []), 'Qty', 'Marks'];
  const right = header.map((h) => ['Width', 'Height', 'Sill', 'Qty'].includes(h));
  const footer = header.map((h, i) => (i === 0 ? 'TOTAL' : h === 'Qty' ? String(els.length) : ''));
  return { title: `${kind === 'door' ? 'Door' : 'Window'} schedule`, header, rows, right, footer };
}

export function roomTable(project: Project): TableData | null {
  const lv = new Map(project.levels.map((l) => [l.id, l]));
  const rooms = project.elements.filter((e) => e.kind === 'room');
  if (!rooms.length) return null;
  rooms.sort((a, b) => (lv.get(a.levelId)?.elevation ?? 0) - (lv.get(b.levelId)?.elevation ?? 0) || (a.kind === 'room' && b.kind === 'room' ? a.number.localeCompare(b.number, undefined, { numeric: true }) : 0));
  let total = 0;
  const rows = rooms.map((r) => {
    if (r.kind !== 'room') return [];
    const a = polygonArea(r.points);
    total += a;
    return [r.number, r.name, lv.get(r.levelId)?.name ?? '', a.toFixed(2)];
  });
  return { title: 'Room schedule', header: ['No.', 'Name', 'Level', 'Area m²'], rows, right: [false, false, false, true], footer: ['TOTAL', '', '', total.toFixed(2)] };
}

/** The table as prims in paper millimetres, top-left at (0,0), growing down. */
export function tablePrims(t: TableData): Prim[] {
  const th = 2.2;
  const hh = 2.4;
  const rowH = 6;
  const pad = 2;
  const all = [t.header, ...t.rows, ...(t.footer ? [t.footer] : [])];
  const widths = t.header.map((_, i) => Math.max(...all.map((r) => textWidth(r[i] ?? '', i === 0 || r === t.header ? hh : th))) + pad * 2 + 1);
  const W = widths.reduce((s, w) => s + w, 0);
  const out: Prim[] = [];
  const titleH = 4;
  out.push({ t: 'text', l: L, p: { x: 0, y: 2 }, h: titleH, s: t.title.toUpperCase(), bold: true });
  let y = 0;
  const xs = [0];
  for (const w of widths) xs.push(xs[xs.length - 1] + w);
  const row = (cells: string[], bold: boolean, shade: boolean) => {
    if (shade) out.push({ t: 'hatch', l: L, loops: [[{ x: 0, y }, { x: W, y }, { x: W, y: y - rowH }, { x: 0, y: y - rowH }]], fill: 'solid', shade: 0.88 });
    cells.forEach((c, i) => {
      if (!c) return;
      const right = !bold && t.right?.[i];
      out.push({ t: 'text', l: L, p: { x: right ? xs[i + 1] - pad : xs[i] + pad, y: y - rowH / 2 }, h: bold ? hh : th, s: c, align: right ? 'r' : 'l', valign: 'm', bold });
    });
    y -= rowH;
    out.push({ t: 'line', l: L, a: { x: 0, y }, b: { x: W, y } });
  };
  out.push({ t: 'line', l: L, a: { x: 0, y: 0 }, b: { x: W, y: 0 } });
  row(t.header, true, true);
  for (const r of t.rows) row(r, false, false);
  if (t.footer) row(t.footer, true, false);
  for (const x of xs) out.push({ t: 'line', l: L, a: { x, y: 0 }, b: { x, y } });
  return out;
}

/** A table as a Drawing in model units for print scale `scale`. */
export function tableDrawing(id: string, t: TableData, scale: number): Drawing {
  const k = scale / 1000;
  const s = (p: { x: number; y: number }) => ({ x: p.x * k, y: p.y * k });
  const prims = tablePrims(t).map((p): Prim => {
    switch (p.t) {
      case 'line':
        return { ...p, a: s(p.a), b: s(p.b) };
      case 'text':
        return { ...p, p: s(p.p), h: p.h * k };
      case 'hatch':
        return { ...p, loops: p.loops.map((l) => l.map(s)) };
      default:
        return p;
    }
  });
  return { id, title: t.title, kind: 'schedule', scale, prims, blocks: {} };
}
