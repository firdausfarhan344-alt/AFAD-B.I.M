// Project workbook (.xlsx): summary, 5D BOQ with live formulas, every
// schedule, and the OTTV calculation.

import { KIND_LABEL } from './families';
import { polygonArea } from './geometry';
import { computeOTTV } from './ottv';
import { buildProgramme, isoDate, programmeSettings, workdayDate } from './programme';
import { boq, schedule } from './quantities';
import { barSchedule, rebarSummary } from './rebar';
import { earthworks } from './terrain';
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

  // --- bar bending schedule (BS 8666) ---
  const bars = barSchedule(project);
  if (bars.length) {
    sheets.push({
      name: 'BBS BS8666',
      header: ['Member', 'Level', 'Bar mark', 'Type & size', 'No. mbrs', 'No. each', 'Total no.', 'Length mm', 'Shape code', 'A mm', 'B mm', 'Weight kg', 'Note'],
      rows: bars.map((r, i) => [r.member, r.levelName, r.barMark, r.type, r.members, r.each, { f: `E${i + 2}*F${i + 2}`, v: r.total, fmt: 'num' }, r.length, r.shape, r.A, r.B ?? null, { f: `G${i + 2}*H${i + 2}/1000*${r.dia}^2/162.2`, v: r.weight }, r.note ?? '']),
      footer: ['Total', null, null, null, null, null, null, null, null, null, null, { f: `SUM(L2:L${bars.length + 1})`, v: bars.reduce((s, r) => s + r.weight, 0) }, ''],
      formats: ['text', 'text', 'text', 'text', 'int', 'int', 'int', 'int', 'text', 'int', 'int', 'num', 'text'],
    });
    const sum = rebarSummary(bars);
    sheets.push({
      name: 'Rebar summary',
      header: ['Bar', 'Total length m', 'Weight kg', 'Weight t'],
      rows: sum.map((t, i) => [`H${t.dia}`, Number(t.length.toFixed(2)), Number(t.weight.toFixed(2)), { f: `C${i + 2}/1000`, v: t.weight / 1000 }]),
      footer: ['Total', { f: `SUM(B2:B${sum.length + 1})`, v: sum.reduce((s, t) => s + t.length, 0) }, { f: `SUM(C2:C${sum.length + 1})`, v: sum.reduce((s, t) => s + t.weight, 0) }, { f: `SUM(D2:D${sum.length + 1})`, v: sum.reduce((s, t) => s + t.weight, 0) / 1000 }],
      formats: ['text', 'num', 'num', 'num3'],
    });
  }

  // --- 4D programme ---
  const tasks = buildProgramme(project);
  if (tasks.length) {
    const ps = programmeSettings(project);
    sheets.push({
      name: '4D programme',
      header: ['ID', 'Task', 'Trade', 'Qty', 'Unit', 'Start', 'Finish', 'Working days', 'Predecessors', `Cost (${cur})`],
      rows: tasks.map((t) => [t.id, t.name, t.trade, Number(t.qty.toFixed(2)), t.unit, isoDate(workdayDate(ps, t.start)), isoDate(workdayDate(ps, t.start + t.duration - 1)), t.duration, t.deps.join(' '), Number(t.cost.toFixed(2))]),
      formats: ['text', 'text', 'text', 'num', 'text', 'text', 'text', 'int', 'text', 'money'],
    });
  }

  // --- earthworks ---
  const ew = earthworks(project);
  if (ew) {
    sheets.push({
      name: 'Earthworks',
      header: ['Item', 'Value', 'Unit'],
      rows: [['Pad level', ew.padLevel, 'm'], ['Pad area measured', Number(ew.area.toFixed(2)), 'm²'], ['Cut', Number(ew.cut.toFixed(2)), 'm³'], ['Fill', Number(ew.fill.toFixed(2)), 'm³'], ['Net (cut − fill)', { f: 'B4-B5', v: ew.cut - ew.fill }, 'm³']],
      widths: [24, 14, 8],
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
