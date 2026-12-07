// Schedules / quantities panel with a 5D bill of quantities (cost) tab.

import { polygonArea } from '../core/geometry';
import { boq, schedule, toCSV } from '../core/quantities';
import { safeName, download } from '../core/storage';
import type { Store } from '../core/store';
import type { Kind } from '../core/types';
import { debounce, fmt, h } from './dom';
import { ICONS } from './icons';

type Tab = Kind | 'boq';
const TABS: [Tab, string][] = [
  ['wall', 'Walls'], ['door', 'Doors'], ['window', 'Windows'], ['room', 'Rooms'], ['slab', 'Floors'],
  ['column', 'Columns'], ['beam', 'Beams'], ['boq', '5D · Cost (BOQ)'],
];

export function mountSchedules(root: HTMLElement, store: Store, hooks: { focus(id: string): void }): { toggle(open?: boolean): void } {
  let tab: Tab = 'boq';

  const render = () => {
    const scroll = root.querySelector('.sched-body')?.scrollTop ?? 0;
    root.replaceChildren();
    const head = h('div', { class: 'sched-head' },
      h('button', { class: 'btn icon ghost', title: 'Show/hide schedules', onclick: () => toggle(), html: ICONS.table }),
      h('div', { class: 'tabs' }, ...TABS.map(([t, label]) => h('button', { class: t === tab ? 'on' : '', onclick: () => { tab = t; toggle(true); render(); } }, label))),
      h('div', { class: 'spacer' }),
      h('button', { class: 'btn small', onclick: exportCSV }, 'Export CSV'),
    );
    const body = h('div', { class: 'sched-body' });
    body.append(tab === 'boq' ? boqTable() : scheduleTable(tab));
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

  const exportCSV = () => {
    const name = safeName(store.project.name);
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

