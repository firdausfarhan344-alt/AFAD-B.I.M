// Schedules / quantities panel with a 5D bill of quantities (cost) tab.

import { bbsCsv, bbsTab, programmeCsv, programmeTab, siteCsv, siteTab, type TabHooks } from './extraTabs';
import { polygonArea } from '../core/geometry';
import { computeOTTV, DEFAULT_OTTV } from '../core/ottv';
import { boq, schedule, toCSV } from '../core/quantities';
import { projectWorkbook } from '../core/report';
import { safeName, download } from '../core/storage';
import type { Store } from '../core/store';
import type { Kind, OttvSettings } from '../core/types';
import { debounce, fmt, h } from './dom';
import { ICONS } from './icons';

type Tab = Kind | 'boq' | 'ottv' | 'bbs' | 'site' | '4d';
const TABS: [Tab, string][] = [
  ['wall', 'Walls'], ['door', 'Doors'], ['window', 'Windows'], ['room', 'Rooms'], ['slab', 'Floors'],
  ['column', 'Columns'], ['beam', 'Beams'], ['mep', 'Duct/Pipe'], ['boq', '5D · Cost (BOQ)'], ['bbs', 'Rebar · BBS'], ['site', 'Site · Terrain'], ['4d', '4D · Programme'], ['ottv', 'OTTV · MS 1525'],
];

export function exportXLSX(store: Store): void {
  download(`${safeName(store.project.name)}_Schedules.xlsx`, projectWorkbook(store.project, { author: store.project.meta?.drawnBy }), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
}

export function mountSchedules(root: HTMLElement, store: Store, hooks: TabHooks): { toggle(open?: boolean): void } {
  let tab: Tab = 'boq';
  const play = { day: 0, live: false, timer: 0 };
  const leave4d = () => {
    if (play.timer) clearInterval(play.timer);
    play.timer = 0;
    if (play.live) hooks.phase(null);
    play.live = false;
  };

  const render = () => {
    const scroll = root.querySelector('.sched-body')?.scrollTop ?? 0;
    root.replaceChildren();
    const head = h('div', { class: 'sched-head' },
      h('button', { class: 'btn icon ghost', title: 'Show/hide schedules', onclick: () => toggle(), html: ICONS.table }),
      h('div', { class: 'tabs' }, ...TABS.map(([t, label]) => h('button', { class: t === tab ? 'on' : '', onclick: () => { if (tab === '4d' && t !== '4d') leave4d(); tab = t; toggle(true); render(); } }, label))),
      h('div', { class: 'spacer' }),
      h('button', { class: 'btn small', onclick: exportCSV, title: 'This tab as CSV' }, 'Export CSV'),
      h('button', { class: 'btn small', onclick: () => exportXLSX(store), title: 'Summary, 5D BOQ (with formulas), all schedules and OTTV in one Excel workbook' }, 'Export Excel'),
    );
    const body = h('div', { class: 'sched-body' });
    body.append(
      tab === 'boq' ? boqTable()
        : tab === 'ottv' ? ottvTable()
          : tab === 'bbs' ? bbsTab(store, hooks)
            : tab === 'site' ? siteTab(store)
              : tab === '4d' ? programmeTab(store, hooks, play)
                : scheduleTable(tab),
    );
    root.append(head, body);
    body.scrollTop = scroll;
  };

  const scheduleTable = (kind: Kind) => {
    const s = schedule(store.project, kind);
    if (!s.rows.length) return h('div', { class: 'empty' }, `No ${kind}s in the model yet.`);
    const table = h('table', { class: 'sched' });
    table.append(h('thead', {}, h('tr', {}, ...s.columns.map((c) => h('th', { class: c.align === 'right' ? 'r' : '' }, c.label)))));
    const tbody = h('tbody');
    for (const r of s.rows) {
      tbody.append(
        h('tr', {
          class: store.selection.has(r.id) ? 'on' : '',
          onclick: (e: MouseEvent) => {
            const el = store.get(r.id);
            if (el && el.levelId !== store.activeLevelId && el.kind !== 'grid') store.setActiveLevel(el.levelId);
            store.select([r.id], e.shiftKey || e.ctrlKey);
            hooks.focus(r.id);
          },
        }, ...s.columns.map((c) => h('td', { class: c.align === 'right' ? 'r' : '' }, typeof r.cells[c.key] === 'number' ? fmt(r.cells[c.key] as number) : r.cells[c.key]))),
      );
    }
    table.append(tbody);
    const t = s.totals ?? {};
    table.append(h('tfoot', {}, h('tr', {}, ...s.columns.map((c, i) => h('td', { class: c.align === 'right' ? 'r' : '' }, i === 0 ? `Total: ${s.rows.length}` : t[c.key] !== undefined ? fmt(t[c.key]) : '')))));
    return table;
  };

  const boqTable = () => {
    const lines = boq(store.project);
    const cur = store.project.currency;
    if (!lines.length) return h('div', { class: 'empty' }, 'Nothing to price yet.');
    const table = h('table', { class: 'sched' });
    table.append(h('thead', {}, h('tr', {},
      h('th', {}, 'Item'), h('th', {}, 'Description'), h('th', { class: 'r' }, 'Qty'), h('th', {}, 'Unit'), h('th', { class: 'r' }, `Rate (${cur})`), h('th', { class: 'r' }, `Amount (${cur})`))));
    const tbody = h('tbody');
    let total = 0;
    for (const l of lines) {
      total += l.amount;
      const rate = h('input', {
        type: 'number', step: 0.5, value: String(l.rate), title: 'Edit unit rate',
        onchange: (e: Event) => {
          const v = Number((e.target as HTMLInputElement).value);
          if (!Number.isFinite(v)) return;
          store.transact((p) => {
            if (l.rateKey.kind === 'material') p.materials[l.rateKey.id].rate = v;
            else p.familyRates[l.rateKey.id] = v;
          });
        },
      });
      tbody.append(h('tr', {}, h('td', {}, l.code), h('td', {}, l.description), h('td', { class: 'r' }, fmt(l.qty)), h('td', {}, l.unit), h('td', { class: 'r' }, rate), h('td', { class: 'r' }, fmt(l.amount))));
    }
    table.append(tbody);
    const gfa = store.project.elements.filter((e) => e.kind === 'room').reduce((s, e) => s + (e.kind === 'room' ? polygonArea(e.points) : 0), 0);
    table.append(h('tfoot', {}, h('tr', {},
      h('td', {}, ''), h('td', {}, gfa > 0 ? `Total  ·  ${fmt(total / gfa)} ${cur}/m² over ${fmt(gfa, 0)} m² room area` : 'Total'),
      h('td', {}), h('td', {}), h('td', {}), h('td', { class: 'r' }, `${cur} ${fmt(total)}`))));
    return table;
  };

  const ottvTable = () => {
    const r = computeOTTV(store.project);
    const set = (k: keyof OttvSettings) => (e: Event) => {
      const v = Number((e.target as HTMLInputElement).value);
      if (Number.isFinite(v)) store.transact((p) => (p.ottv = { ...(p.ottv ?? {}), [k]: v }));
    };
    const field = (k: keyof OttvSettings, label: string, step: number, title: string) =>
      h('label', { title }, label, h('input', { type: 'number', step, value: String(r.settings[k]), onchange: set(k) }));
    const settings = h('div', { class: 'ottv-set' },
      field('uWall', 'Wall U', 0.1, 'Opaque wall U-value, W/m²K'),
      field('uGlass', 'Glass U', 0.1, 'Fenestration U-value, W/m²K'),
      field('sc', 'SC', 0.05, 'Shading coefficient (glass × external shading)'),
      field('alpha', 'α', 0.05, 'Solar absorptivity of the wall finish'),
      field('northDeg', 'North °', 5, 'True north, degrees clockwise from plan up'),
      h('button', { class: 'btn small', onclick: () => store.transact((p) => (p.ottv = { ...DEFAULT_OTTV })), title: 'Reset to defaults' }, 'Reset'),
      h('span', { class: `ottv-badge ${r.pass ? 'ok' : 'bad'}` }, r.gross ? `OTTV ${fmt(r.ottv, 1)} W/m² · ${r.pass ? 'PASS' : 'FAIL'} (≤ ${r.limit})` : 'No exterior walls found'),
    );
    const table = h('table', { class: 'sched' });
    table.append(h('thead', {}, h('tr', {},
      ...['Facade', 'Walls', 'Wall area m²', 'Glazing m²', 'WWR', 'CF', 'OTTV W/m²'].map((c, i) => h('th', { class: i ? 'r' : '' }, c)))));
    const tbody = h('tbody');
    for (const row of r.rows) {
      const ids = r.facade.filter((f) => f.orientation === row.orientation).map((f) => f.wall.id);
      tbody.append(h('tr', { class: row.ottv > r.limit ? 'warn' : '', title: 'Select these walls', onclick: () => store.select(ids) },
        h('td', {}, row.orientation), h('td', { class: 'r' }, row.walls), h('td', { class: 'r' }, fmt(row.gross)), h('td', { class: 'r' }, fmt(row.glazing)),
        h('td', { class: 'r' }, `${fmt(row.wwr * 100, 1)}%`), h('td', { class: 'r' }, fmt(row.cf)), h('td', { class: 'r' }, fmt(row.ottv, 1))));
    }
    table.append(tbody);
    table.append(h('tfoot', {}, h('tr', {}, h('td', {}, 'Building'), h('td', { class: 'r' }, r.facade.length), h('td', { class: 'r' }, fmt(r.gross)), h('td', { class: 'r' }, fmt(r.glazing)),
      h('td', { class: 'r' }, `${fmt(r.wwr * 100, 1)}%`), h('td', {}), h('td', { class: 'r' }, fmt(r.ottv, 1)))));
    const note = h('div', { class: 'ottv-note' },
      'OTTV = 15α(1−WWR)Uw + 6·WWR·Uf + 194·CF·WWR·SC, area-weighted over exterior walls (found automatically from floor slabs). ',
      'Correction factors and the 50 W/m² limit are defaults — verify them against the MS 1525 edition required for your submission.');
    return h('div', {}, settings, table, note);
  };

  const exportCSV = () => {
    const name = safeName(store.project.name);
    if (tab === 'ottv') {
      const r = computeOTTV(store.project);
      download(`${name}_OTTV.csv`, toCSV(['Facade', 'Walls', 'Wall area m2', 'Glazing m2', 'WWR', 'CF', 'OTTV W/m2'],
        [...r.rows.map((x) => [x.orientation, x.walls, x.gross.toFixed(2), x.glazing.toFixed(2), x.wwr.toFixed(3), x.cf, x.ottv.toFixed(2)]),
          ['Building', r.facade.length, r.gross.toFixed(2), r.glazing.toFixed(2), r.wwr.toFixed(3), '', r.ottv.toFixed(2)]]), 'text/csv');
      return;
    }
    if (tab === 'bbs' || tab === 'site' || tab === '4d') {
      const t = tab === 'bbs' ? bbsCsv(store) : tab === 'site' ? siteCsv(store) : programmeCsv(store);
      download(`${name}_${tab === 'bbs' ? 'BBS' : tab === 'site' ? 'survey_points' : '4D_programme'}.csv`, toCSV(t.header, t.rows), 'text/csv');
      return;
    }
    if (tab === 'boq') {
      const lines = boq(store.project);
      download(`${name}_BOQ.csv`, toCSV(['Item', 'Description', 'Qty', 'Unit', 'Rate', 'Amount'], lines.map((l) => [l.code, l.description, l.qty.toFixed(3), l.unit, l.rate, l.amount.toFixed(2)])), 'text/csv');
      return;
    }
    const s = schedule(store.project, tab);
    download(`${name}_${tab}_schedule.csv`, toCSV(s.columns.map((c) => c.label), s.rows.map((r) => s.columns.map((c) => r.cells[c.key] ?? ''))), 'text/csv');
  };

  const toggle = (open?: boolean) => {
    const collapsed = open === undefined ? !root.classList.contains('collapsed') : !open;
    root.classList.toggle('collapsed', collapsed);
  };

  store.on('model', debounce(render, 200));
  store.on('selection', debounce(render, 50));
  render();
  return { toggle };
}

