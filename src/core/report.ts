// Project workbook (.xlsx): summary, 5D BOQ with live formulas, every
// schedule, and the OTTV calculation.

import { KIND_LABEL } from './families';
import { polygonArea } from './geometry';
import { computeOTTV } from './ottv';
import { boq, schedule } from './quantities';
import type { Kind, Project } from './types';
import { workbook, type Cell, type SheetData } from './xlsx';

export function projectWorkbook(project: Project, opts: { author?: string } = {}): Uint8Array {
  const cur = project.currency;
  const sheets: SheetData[] = [];

  // --- BOQ with formulas so rates can be edited in Excel ---
  const lines = boq(project);
  const n = lines.length;
  const total = lines.reduce((s, l) => s + l.amount, 0);
  sheets.push({
    name: '5D BOQ',
    header: ['Item', 'Description', 'Qty', 'Unit', `Rate (${cur})`, `Amount (${cur})`],
    rows: lines.map((l, i) => [l.code, l.description, Number(l.qty.toFixed(3)), l.unit, l.rate, { f: `C${i + 2}*E${i + 2}`, v: l.amount, fmt: 'money' }]),
    footer: ['', 'TOTAL', null, null, null, { f: `SUM(F2:F${n + 1})`, v: total, fmt: 'money' }],
    formats: ['text', 'text', 'num3', 'text', 'money', 'money'],
    widths: [8, 46, 12, 7, 14, 16],
  });

  // --- schedules ---
  const kinds: Kind[] = ['wall', 'door', 'window', 'room', 'slab', 'column', 'beam', 'mep'];
  for (const k of kinds) {
    const s = schedule(project, k);
    if (!s.rows.length) continue;
    sheets.push({
      name: `${KIND_LABEL[k]} schedule`,
      header: s.columns.map((c) => c.label),
      rows: s.rows.map((r) => s.columns.map((c) => (r.cells[c.key] ?? null) as Cell)),
      footer: s.totals ? s.columns.map((c, i) => (i === 0 ? `Total: ${s.rows.length}` : s.totals![c.key] ?? null)) : undefined,
    });
  }

  // --- OTTV ---
  const o = computeOTTV(project);
  if (o.rows.length) {
    sheets.push({
      name: 'OTTV MS1525',
      header: ['Facade', 'Walls', 'Wall area m²', 'Glazing m²', 'WWR', 'CF', 'OTTV W/m²', 'Area × OTTV'],
      rows: o.rows.map((r, i) => [r.orientation, r.walls, Number(r.gross.toFixed(2)), Number(r.glazing.toFixed(2)), { f: `D${i + 2}/C${i + 2}`, v: r.wwr, fmt: 'pct' }, r.cf, Number(r.ottv.toFixed(2)), { f: `C${i + 2}*G${i + 2}`, v: r.gross * r.ottv }]),
      footer: ['Building', o.facade.length, { f: `SUM(C2:C${o.rows.length + 1})`, v: o.gross }, { f: `SUM(D2:D${o.rows.length + 1})`, v: o.glazing }, { f: `D${o.rows.length + 2}/C${o.rows.length + 2}`, v: o.wwr, fmt: 'pct' }, null, { f: `H${o.rows.length + 2}/C${o.rows.length + 2}`, v: o.ottv }, { f: `SUM(H2:H${o.rows.length + 1})`, v: o.ottv * o.gross }],
      formats: ['text', 'int', 'num', 'num', 'pct', 'num', 'num', 'num'],
    });
  }

  // --- summary first ---
  const gfa = project.elements.reduce((s, e) => s + (e.kind === 'room' ? polygonArea(e.points) : 0), 0);
  const summary: SheetData = {
    name: 'Summary',
    header: ['Item', 'Value'],
    rows: [
      ['Project', project.name],
      ['Client', project.meta?.client ?? ''],
      ['Exported', new Date().toISOString().slice(0, 16).replace('T', ' ')],
      ['Levels', project.levels.length],
      ['Elements', project.elements.length],
      ['Room area (m²)', Number(gfa.toFixed(2))],
      [`Construction cost (${cur})`, { f: `'5D BOQ'!F${n + 2}`, v: total, fmt: 'money' }],
      [`Cost per m² (${cur}/m²)`, gfa > 0 ? { f: `B8/B7`, v: total / gfa, fmt: 'money' } : null],
      ...(o.rows.length ? ([['Building OTTV (W/m²)', Number(o.ottv.toFixed(2))], ['OTTV check (≤ 50 W/m²)', o.pass ? 'PASS' : 'FAIL']] as Cell[][]) : []),
    ],
    widths: [30, 34],
  };
  return workbook([summary, ...sheets], { title: project.name, author: opts.author });
}
