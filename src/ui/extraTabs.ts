// Schedule-panel tabs for the bar bending schedule, the site (terrain and
// earthworks) and the 4D construction programme.

import { buildProgramme, cashflow, DEFAULT_PROGRAMME, isoDate, phaseAt, programmeLength, programmeSettings, TRADE_COLOR, workdayDate } from '../core/programme';
import { barSchedule, BAR_SIZES, DEFAULT_REBAR, rebarIntensity, rebarSettings, rebarSummary } from '../core/rebar';
import { quantities } from '../core/quantities';
import { pickNamedFile } from '../core/storage';
import type { Store } from '../core/store';
import { DEFAULT_TERRAIN, delaunay, earthworks, parseSurveyCSV, sampleTerrain, terrainOf } from '../core/terrain';
import type { ProgrammeSettings, RebarSettings, Terrain } from '../core/types';
import { fmt, h, toast } from './dom';

export interface TabHooks {
  focus(id: string): void;
  phase(m: Map<string, 'done' | 'active'> | null): void;
}

export interface CsvTable {
  header: string[];
  rows: (string | number)[][];
}

const numField = (label: string, value: number, step: number, onset: (v: number) => void, title = '', width = 64) =>
  h('label', { title }, label, h('input', {
    type: 'number', step, value: String(value), style: { width: `${width}px` },
    onchange: (e: Event) => {
      const v = Number((e.target as HTMLInputElement).value);
      if (Number.isFinite(v)) onset(v);
    },
  }));

// ---------------- Bar bending schedule ----------------

export function bbsCsv(store: Store): CsvTable {
  return {
    header: ['Member', 'Level', 'Bar mark', 'Type & size', 'No. mbrs', 'No. each', 'Total no.', 'Length (mm)', 'Shape code', 'A (mm)', 'B (mm)', 'Weight (kg)', 'Note'],
    rows: barSchedule(store.project).map((r) => [r.member, r.levelName, r.barMark, r.type, r.members, r.each, r.total, r.length, r.shape, r.A, r.B ?? '', r.weight.toFixed(2), r.note ?? '']),
  };
}

export function bbsTab(store: Store, hooks: TabHooks): HTMLElement {
  const P = store.project;
  const s = rebarSettings(P);
  const set = (k: keyof RebarSettings) => (v: number) => store.transact((p) => (p.rebar = { ...(p.rebar ?? {}), [k]: v }));
  const size = (k: keyof RebarSettings, label: string, title: string) =>
    h('label', { title }, label, h('select', { onchange: (e: Event) => set(k)(Number((e.target as HTMLSelectElement).value)) },
      ...BAR_SIZES.map((d) => h('option', { value: String(d), selected: d === s[k] }, `H${d}`))));
  const rows = barSchedule(P);
  const conc = P.elements.filter((e) => e.kind === 'column' || e.kind === 'beam' || e.kind === 'slab').reduce((t, e) => t + (quantities(e, P).volume ?? 0), 0);
  const total = rows.reduce((t, r) => t + r.weight, 0);
  const settings = h('div', { class: 'ottv-set' },
    h('b', {}, 'Columns'), size('colBar', 'main', 'Column main bar'), numField('min nr', s.colMinBars, 2, set('colMinBars'), 'Minimum number of main bars', 48), size('colLink', 'link', 'Column link'), numField('@ m', s.colLinkSpacing, 0.025, set('colLinkSpacing'), 'Link spacing (m)', 56),
    h('b', {}, 'Beams'), numField('top nr', s.beamTopN, 1, set('beamTopN'), '', 44), size('beamTop', '', 'Top bars'), numField('bot nr', s.beamBotN, 1, set('beamBotN'), '', 44), size('beamBot', '', 'Bottom bars'), size('beamLink', 'link', 'Beam link'), numField('@ m', s.beamLinkSpacing, 0.025, set('beamLinkSpacing'), 'Link spacing (m)', 56),
    h('b', {}, 'Slabs'), size('slabBar', 'bottom', 'Bottom mesh bar (both ways)'), numField('@ m', s.slabSpacing, 0.025, set('slabSpacing'), '', 56), size('slabTopBar', 'top', 'Top mesh bar (both ways)'), numField('@ m', s.slabTopSpacing, 0.025, set('slabTopSpacing'), '', 56),
    h('b', {}, 'Cover m'), numField('col', s.coverColumn, 0.005, set('coverColumn'), '', 56), numField('beam', s.coverBeam, 0.005, set('coverBeam'), '', 56), numField('slab', s.coverSlab, 0.005, set('coverSlab'), '', 56),
    numField('lap ×d', s.lapFactor, 5, set('lapFactor'), 'Lap length in bar diameters', 48), numField('stock m', s.stockLength, 0.5, set('stockLength'), 'Longest stock bar', 48),
    h('button', { class: 'btn small', onclick: () => store.transact((p) => (p.rebar = { ...DEFAULT_REBAR })) }, 'Reset'),
  );
  const summary = h('div', { class: 'ottv-set' },
    ...rebarSummary(rows).map((t) => h('span', {}, h('b', {}, `H${t.dia}`), ` ${fmt(t.length, 0)} m · ${fmt(t.weight / 1000, 3)} t`)),
    h('span', { class: 'ottv-badge ok' }, `Total ${fmt(total / 1000, 2)} t · ${fmt(rebarIntensity(rows, conc), 0)} kg/m³ of concrete`),
  );
  if (!rows.length) return h('div', {}, settings, h('div', { class: 'empty' }, 'No concrete columns, beams or slabs in the model.'));
  const table = h('table', { class: 'sched' });
  const cols = bbsCsv(store).header;
  table.append(h('thead', {}, h('tr', {}, ...cols.map((c, i) => h('th', { class: i >= 4 && i <= 11 ? 'r' : '' }, c)))));
  const tbody = h('tbody');
  for (const r of rows.slice(0, 3000)) {
    tbody.append(h('tr', { class: store.selection.has(r.elementId) ? 'on' : '', onclick: () => { store.select([r.elementId]); hooks.focus(r.elementId); } },
      h('td', {}, r.member), h('td', {}, r.levelName), h('td', {}, r.barMark), h('td', {}, r.type), h('td', { class: 'r' }, r.members), h('td', { class: 'r' }, r.each), h('td', { class: 'r' }, r.total),
      h('td', { class: 'r' }, r.length), h('td', { class: 'r' }, r.shape), h('td', { class: 'r' }, r.A), h('td', { class: 'r' }, r.B ?? ''), h('td', { class: 'r' }, fmt(r.weight)), h('td', {}, r.note ?? '')));
  }
  table.append(tbody);
  const note = h('div', { class: 'ottv-note' },
    'Bar bending schedule to BS 8666 conventions (shape codes 00 straight, 51 closed link; lengths rounded up to 25 mm; mass d²/162.2 kg/m). ',
    'Bars come from the default detailing rules above, not from structural analysis — use it for estimating and coordination, and replace with the engineer\'s schedule for construction.');
  return h('div', {}, settings, summary, table, note);
}

// ---------------- Site / terrain ----------------

export function siteCsv(store: Store): CsvTable {
  const t = store.project.terrain;
  return { header: ['x', 'y', 'z'], rows: (t?.points ?? []).map((p) => [p.x, p.y, p.z]) };
}

export function siteTab(store: Store): HTMLElement {
  const P = store.project;
  const t = terrainOf(P);
  const setT = (patch: Partial<Terrain>) => store.transact((p) => (p.terrain = { ...DEFAULT_TERRAIN, points: [], ...(p.terrain ?? {}), ...patch }));
  const importCsv = async () => {
    try {
      const f = await pickNamedFile('.csv,.txt,.xyz,.pts');
      const pts = parseSurveyCSV(f.text);
      if (pts.length < 3) return toast('Need at least 3 x,y,z points');
      setT({ points: pts });
      toast(`Imported ${pts.length} survey points from ${f.name}`);
    } catch (e) {
      if ((e as Error).message !== 'cancelled') toast(`Import failed: ${(e as Error).message}`);
    }
  };
  const actions = h('div', { class: 'ottv-set' },
    h('button', { class: 'btn small', onclick: importCsv, title: 'CSV / TXT with x,y,z (or id,x,y,z) per line, metres in project coordinates' }, 'Import survey CSV'),
    h('button', { class: 'btn small', onclick: () => store.transact((p) => (p.terrain = sampleTerrain(p))), title: 'Generate a sloping sample site around the building' }, 'Sample site'),
    t ? h('button', { class: 'btn small', onclick: () => store.transact((p) => delete p.terrain) }, 'Remove terrain') : null,
    t ? h('label', {}, h('input', { type: 'checkbox', checked: t.visible, onchange: (e: Event) => setT({ visible: (e.target as HTMLInputElement).checked }) }), 'Show') : null,
    t ? numField('Pad level m', t.padLevel, 0.05, (v) => setT({ padLevel: v }), 'Formation level of the building platform', 70) : null,
    t ? numField('Pad margin m', t.padMargin, 0.5, (v) => setT({ padMargin: Math.max(0, v) }), 'Platform extends this far past the ground floor', 56) : null,
    t ? numField('Contour m', t.contourInterval, 0.1, (v) => v > 0 && setT({ contourInterval: v }), 'Contour interval (every 5th is major)', 56) : null,
  );
  if (!t) return h('div', {}, actions, h('div', { class: 'empty' }, 'No terrain yet. Import survey points (x,y,z) or generate a sample site.'));
  const tin = delaunay(t.points);
  const ew = earthworks(P);
  const zs = tin.pts.map((p) => p.z);
  const rows: [string, string][] = [
    ['Survey points', `${tin.pts.length}`],
    ['TIN triangles', `${tin.tris.length}`],
    ['Ground range', `${fmt(Math.min(...zs))} … ${fmt(Math.max(...zs))} m`],
  ];
  if (ew) {
    rows.push(
      ['Pad level', `${fmt(ew.padLevel)} m`],
      ['Pad area (in survey)', `${fmt(ew.area)} m²${ew.outside > 0.5 ? `  ·  ${fmt(ew.outside)} m² outside survey, not measured` : ''}`],
      ['Ground under pad', `${fmt(ew.minGround)} … ${fmt(ew.maxGround)} m`],
      ['Cut', `${fmt(ew.cut)} m³`],
      ['Fill', `${fmt(ew.fill)} m³`],
      ['Net', `${fmt(Math.abs(ew.cut - ew.fill))} m³ ${ew.cut >= ew.fill ? 'surplus (cart away)' : 'deficit (import fill)'}`],
    );
  } else rows.push(['Earthworks', 'Add a ground-floor slab to define the building pad.']);
  const table = h('table', { class: 'sched' }, h('tbody', {}, ...rows.map(([k, v]) => h('tr', {}, h('td', {}, k), h('td', {}, v)))));
  const note = h('div', { class: 'ottv-note' }, 'Volumes are grid-sampled (0.5 m) between the Delaunay TIN of the survey and a flat pad; no bulking/shrinkage factors or side slopes are applied.');
  return h('div', {}, actions, table, note);
}

// ---------------- 4D programme ----------------

export function programmeCsv(store: Store): CsvTable {
  const set = programmeSettings(store.project);
  return {
    header: ['ID', 'Task', 'Trade', 'Qty', 'Unit', 'Start', 'Finish', 'Working days', 'Predecessors', `Cost (${store.project.currency})`],
    rows: buildProgramme(store.project).map((t) => [t.id, t.name, t.trade, t.qty.toFixed(2), t.unit, isoDate(workdayDate(set, t.start)), isoDate(workdayDate(set, t.start + t.duration - 1)), t.duration, t.deps.join(' '), t.cost.toFixed(2)]),
  };
}

export function programmeTab(store: Store, hooks: TabHooks, state: { day: number; live: boolean; timer: number }): HTMLElement {
  const P = store.project;
  const set = programmeSettings(P);
  const tasks = buildProgramme(P);
  const n = programmeLength(tasks);
  const cf = cashflow(tasks);
  const total = cf[cf.length - 1] ?? 0;
  const cur = P.currency;
  state.day = Math.min(state.day, n);
  const patch = (k: keyof ProgrammeSettings) => (v: number | string) => store.transact((p) => (p.programme = { ...(p.programme ?? {}), [k]: v }));
  const dateLabel = h('span', { class: 'ottv-badge ok' });
  const marker = h('div', { class: 'gantt-today' });
  const show = () => {
    const date = isoDate(workdayDate(set, Math.max(0, state.day - 1)));
    const spent = state.day > 0 ? cf[Math.min(state.day, cf.length) - 1] : 0;
    dateLabel.textContent = `Day ${state.day}/${n} · ${date} · ${cur} ${fmt(spent, 0)} (${total ? fmt((spent / total) * 100, 0) : 0}%)`;
    marker.style.left = `${n ? (state.day / n) * 100 : 0}%`;
    if (state.live) hooks.phase(phaseAt(tasks, state.day));
  };
  const slider = h('input', {
    type: 'range', min: 0, max: n, value: String(state.day), style: { flex: '1', minWidth: '160px' },
    oninput: (e: Event) => {
      state.day = Number((e.target as HTMLInputElement).value);
      state.live = true;
      liveBox.checked = true;
      show();
    },
  });
  const liveBox = h('input', {
    type: 'checkbox', checked: state.live,
    onchange: (e: Event) => {
      state.live = (e.target as HTMLInputElement).checked;
      if (!state.live) hooks.phase(null);
      show();
    },
  }) as HTMLInputElement;
  const play = h('button', {
    class: 'btn small',
    onclick: () => {
      if (state.timer) {
        clearInterval(state.timer);
        state.timer = 0;
        play.textContent = '▶ Play';
        return;
      }
      state.live = true;
      liveBox.checked = true;
      if (state.day >= n) state.day = 0;
      play.textContent = '❚❚ Pause';
      const step = Math.max(1, Math.round(n / 120));
      state.timer = window.setInterval(() => {
        state.day = Math.min(n, state.day + step);
        slider.value = String(state.day);
        show();
        if (state.day >= n) {
          clearInterval(state.timer);
          state.timer = 0;
          play.textContent = '▶ Play';
        }
      }, 80);
    },
  }, state.timer ? '❚❚ Pause' : '▶ Play');
  const settings = h('div', { class: 'ottv-set' },
    h('label', {}, 'Start', h('input', { type: 'date', value: set.start, onchange: (e: Event) => patch('start')((e.target as HTMLInputElement).value || DEFAULT_PROGRAMME.start) })),
    h('label', {}, 'Week', h('select', { onchange: (e: Event) => patch('workdays')(Number((e.target as HTMLSelectElement).value)) },
      h('option', { value: '5', selected: set.workdays === 5 }, '5 days'), h('option', { value: '6', selected: set.workdays === 6 }, '6 days'))),
    numField('Productivity ×', set.productivity, 0.1, (v) => v > 0 && patch('productivity')(v), 'Crew output multiplier (2 = twice as fast)', 52),
    h('span', {}, `${tasks.length} tasks · ${n} working days · finish ${n ? isoDate(workdayDate(set, n - 1)) : '—'}`),
  );
  const player = h('div', { class: 'ottv-set' }, play, slider, h('label', { title: 'Show the construction state in the 3D view' }, liveBox, '4D in 3D view'), dateLabel);
  if (!tasks.length) return h('div', {}, settings, h('div', { class: 'empty' }, 'Nothing to schedule yet.'));

  const table = h('table', { class: 'sched gantt' });
  table.append(h('thead', {}, h('tr', {}, h('th', {}, 'Task'), h('th', { class: 'r' }, 'Qty'), h('th', {}, 'Start'), h('th', {}, 'Finish'), h('th', { class: 'r' }, 'Days'), h('th', { class: 'r' }, `Cost (${cur})`),
    h('th', { class: 'gantt-col' }, h('div', { class: 'gantt-track' }, marker)))));
  const tbody = h('tbody');
  for (const t of tasks) {
    const bar = h('div', { class: 'gantt-bar', title: `${t.name}: day ${t.start + 1}–${t.start + t.duration}`, style: { left: `${(t.start / n) * 100}%`, width: `${Math.max(0.5, (t.duration / n) * 100)}%`, background: TRADE_COLOR[t.trade] } });
    tbody.append(h('tr', {
      class: t.ids.length && t.ids.every((id) => store.selection.has(id)) ? 'on' : '',
      onclick: () => {
        if (t.ids.length) store.select(t.ids);
        state.day = t.start + t.duration;
        slider.value = String(state.day);
        show();
      },
    },
    h('td', {}, t.name), h('td', { class: 'r' }, `${fmt(t.qty, t.unit === 'nr' ? 0 : 1)} ${t.unit}`),
    h('td', {}, isoDate(workdayDate(set, t.start))), h('td', {}, isoDate(workdayDate(set, t.start + t.duration - 1))),
    h('td', { class: 'r' }, t.duration), h('td', { class: 'r' }, fmt(t.cost, 0)),
    h('td', { class: 'gantt-col' }, h('div', { class: 'gantt-track' }, bar))));
  }
  table.append(tbody);
  // Cashflow S-curve
  const W = 600, H = 70;
  const path = cf.map((v, i) => `${i ? 'L' : 'M'}${((i + 1) / n) * W},${H - (total ? (v / total) * H : 0)}`).join('');
  const curve = h('div', { class: 'ottv-set', html: `<span>Cashflow (5D)</span><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="width:100%;height:60px;flex:1"><path d="M0,${H}${path.replace(/^M/, 'L')}" fill="none" stroke="var(--accent)" stroke-width="2" vector-effect="non-scaling-stroke"/></svg><span>${cur} ${fmt(total, 0)}</span>` });
  queueMicrotask(show);
  return h('div', {}, settings, player, table, curve);
}
