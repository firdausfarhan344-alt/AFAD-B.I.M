// Project browser: levels / floor plans, element tree, family library and
// the coordination (clash + warnings) panel.

import { runChecks, type Issue } from '../core/clash';
import { sectionsOf } from '../core/views';
import { FAMILIES, familyById, KIND_LABEL } from '../core/families';
import type { Store } from '../core/store';
import type { Kind, SectionLine } from '../core/types';
import { debounce, formDialog, h, toast } from './dom';
import { ICONS } from './icons';

export interface BrowserHooks {
  focus(id: string): void;
  /** Exports the given issues as a BCF 2.1 file (with 3D snapshots when available). */
  exportBCF(issues: Issue[]): void;
  setMode(mode: 'plan' | 'split' | '3d'): void;
}

type Tab = 'model' | 'library' | 'coord';

export function mountBrowser(root: HTMLElement, store: Store, hooks: BrowserHooks): { showTab(t: Tab): void } {
  let tab: Tab = 'model';
  let issues: Issue[] = runChecks(store.project);
  let query = '';
  const open = new Set<string>();

  const recheck = debounce(() => {
    issues = runChecks(store.project);
    render();
  }, 250);

  const render = () => {
    const scroll = root.scrollTop;
    root.replaceChildren();
    const clashes = issues.filter((i) => i.severity === 'clash').length;
    const warnings = issues.length - clashes;
    const tabBtn = (t: Tab, label: string, badge?: HTMLElement | null) =>
      h('button', { class: tab === t ? 'on' : '', onclick: () => ((tab = t), render()) }, label, badge);
    root.append(
      h('div', { class: 'tabs' },
        tabBtn('model', 'Project'),
        tabBtn('library', 'Library'),
        tabBtn('coord', 'Coordination', issues.length ? h('span', { class: `badge ${clashes ? 'bad' : 'warn'}` }, clashes || warnings) : null),
      ),
    );
    if (tab === 'model') root.append(...modelTab().filter((x): x is HTMLDivElement => !!x));
    if (tab === 'library') root.append(...libraryTab());
    if (tab === 'coord') root.append(...coordTab());
    root.scrollTop = scroll;
  };

  const sectionsPanel = () => {
    const secs = sectionsOf(store.project);
    const update = (fn: (list: SectionLine[]) => SectionLine[]) => store.transact((p) => (p.sections = fn(sectionsOf(p).map((x) => ({ ...x })))));
    return h('div', { class: 'section' },
      h('h3', {}, 'Sections', h('button', { class: 'btn small', title: 'Draw a section line on the plan (SE)', onclick: () => store.setTool('section') }, '+ Section')),
      h('div', { class: 'list' }, ...secs.map((sec) =>
        h('div', { class: 'item' },
          h('span', { html: ICONS.section }), h('span', {}, `Section ${sec.label}-${sec.label}`),
          h('span', { class: 'meta item-btns' },
            h('button', { class: 'btn icon ghost xs', title: 'Flip the view direction', onclick: () => update((l) => l.map((x) => (x.id === sec.id ? { ...x, a: x.b, b: x.a } : x))) }, '⇄'),
            h('button', { class: 'btn icon ghost xs', title: 'Delete section', onclick: () => update((l) => l.filter((x) => x.id !== sec.id)) }, '✕'))))),
      project().sections ? null : h('div', { class: 'empty', style: { padding: '2px 8px' } }, 'Default sections — draw your own with + Section.'),
    );
  };

  const underlaysPanel = () => {
    const list = (store.project.underlays ?? []).filter((u) => u.levelId === store.activeLevelId);
    if (!list.length) return null;
    return h('div', { class: 'section' },
      h('h3', {}, 'CAD underlays'),
      h('div', { class: 'list' }, ...list.map((u) =>
        h('div', { class: 'item' },
          h('input', { type: 'checkbox', checked: u.visible, title: 'Show / hide', onchange: (e: Event) => store.transact((p) => { const x = p.underlays?.find((y) => y.id === u.id); if (x) x.visible = (e.target as HTMLInputElement).checked; }) }),
          h('span', {}, u.name),
          h('span', { class: 'meta item-btns' },
            `${u.paths.length}`,
            h('button', { class: 'btn icon ghost xs', title: 'Remove underlay', onclick: () => store.transact((p) => (p.underlays = (p.underlays ?? []).filter((y) => y.id !== u.id))) }, '✕'))))),
    );
  };
  const project = () => store.project;

  const modelTab = () => {
    const levels = store.sortedLevels().reverse();
    const lvlList = h('div', { class: 'list' });
    for (const l of levels) {
      const count = store.project.elements.filter((e) => e.levelId === l.id).length;
      lvlList.append(
        h('div', {
          class: `item${l.id === store.activeLevelId ? ' on' : ''}`,
          title: 'Open floor plan · double-click to rename',
          onclick: () => store.setActiveLevel(l.id),
          ondblclick: async () => {
            const v = await formDialog('Level properties', [
              { key: 'name', label: 'Name', type: 'text', value: l.name },
              { key: 'elevation', label: 'Elevation (m)', type: 'number', value: l.elevation, step: 0.05 },
              { key: 'height', label: 'Floor height (m)', type: 'number', value: l.height, step: 0.05 },
            ]);
            if (v) store.transact(() => Object.assign(l, v));
            store.emit('view');
          },
          html: `${ICONS.layers}<span>${escapeHtml(l.name)}</span><span class="meta">${l.elevation >= 0 ? '+' : ''}${l.elevation.toFixed(2)} · ${count}</span>`,
        }),
      );
    }

    const kinds: Kind[] = ['wall', 'door', 'window', 'slab', 'room', 'column', 'beam', 'mep', 'grid'];
    const tree = h('div', { class: 'list' });
    for (const k of kinds) {
      const els = store.project.elements.filter((e) => e.kind === k && (k === 'grid' || e.levelId === store.activeLevelId));
      if (!els.length) continue;
      const det = h('details', { class: 'tree', open: open.has(k) });
      det.addEventListener('toggle', () => (det.open ? open.add(k) : open.delete(k)));
      const sum = h('summary', { html: `${ICONS[k]}<span>${KIND_LABEL[k]}s</span><span class="meta" style="margin-left:auto">${els.length}</span>` });
      det.append(sum);
      const list = h('div', { class: 'list' });
      for (const el of els.slice(0, 300)) {
        const name = el.kind === 'room' ? `${el.number} ${el.name}` : el.kind === 'grid' ? `Grid ${el.label}` : el.mark || el.id;
        list.append(
          h('div', {
            class: `item${store.selection.has(el.id) ? ' on' : ''}`,
            onclick: (e: MouseEvent) => {
              store.select([el.id], e.shiftKey || e.ctrlKey);
              hooks.focus(el.id);
            },
          }, name, h('span', { class: 'meta' }, familyById(el.familyId)?.name.replace(/^[^:]*:\s*/, '') ?? '')),
        );
      }
      det.append(list);
      tree.append(det);
    }

    return [
      h('div', { class: 'section' },
        h('h3', {}, 'Views'),
        h('div', { class: 'list' },
          h('div', { class: 'item', onclick: () => hooks.setMode('3d'), html: `${ICONS.box}<span>3D View: {3D}</span>` }),
          h('div', { class: 'item', onclick: () => hooks.setMode('split'), html: `${ICONS.fit}<span>Plan + 3D (tiled)</span>` }),
        ),
      ),
      sectionsPanel(),
      underlaysPanel(),
      h('div', { class: 'section' },
        h('h3', {}, 'Levels / Floor plans', h('span', { class: 'row-btns' },
          h('button', { class: 'btn small', title: 'Add a level above the top level', onclick: addLevel, html: `+ Level` }),
          h('button', { class: 'btn small', title: 'Copy everything on this level to the level above (creates it if needed)', onclick: copyUp, html: `Copy ↑` }),
        )),
        lvlList,
      ),
      h('div', { class: 'section' }, h('h3', {}, `Elements on ${store.activeLevel?.name ?? ''}`), tree.childElementCount ? tree : h('div', { class: 'empty' }, 'Nothing here yet — pick a tool and start drawing.')),
    ];
  };

  const addLevel = () => {
    const top = store.sortedLevels().at(-1);
    const elev = top ? top.elevation + (top.height || 3.6) : 0;
    const n = store.project.levels.length + 1;
    const lvl = store.addLevel(`L${String(n).padStart(2, '0')}`, elev, top?.height || 3.6);
    store.setActiveLevel(lvl.id);
    toast(`Added ${lvl.name} at +${elev.toFixed(2)} m`);
  };

  const copyUp = () => {
    const cur = store.activeLevel;
    const ls = store.sortedLevels();
    let above = ls[ls.findIndex((l) => l.id === cur.id) + 1];
    if (!above) above = store.addLevel(`L${String(ls.length + 1).padStart(2, '0')}`, cur.elevation + (cur.height || 3.6), cur.height || 3.6);
    const n = store.copyLevelElements(cur.id, above.id);
    store.setActiveLevel(above.id);
    toast(`Copied ${n} elements from ${cur.name} to ${above.name}`);
  };

  const libraryTab = () => {
    const search = h('input', {
      type: 'text', class: 'search', placeholder: 'Search families…', value: query,
      oninput: (e: Event) => {
        query = (e.target as HTMLInputElement).value;
        const pos = (e.target as HTMLInputElement).selectionStart;
        render();
        const again = root.querySelector<HTMLInputElement>('.search');
        again?.focus();
        if (pos !== null) again?.setSelectionRange(pos, pos);
      },
    });
    const out: HTMLElement[] = [h('div', { class: 'section' }, search)];
    const q = query.toLowerCase();
    for (const disc of ['Architecture', 'Structure', 'Annotation'] as const) {
      const fams = FAMILIES.filter((f) => f.discipline === disc && (!q || `${f.name} ${f.category}`.toLowerCase().includes(q)));
      if (!fams.length) continue;
      const sec = h('div', { class: 'section' }, h('h3', {}, disc, h('span', { class: 'badge' }, fams.length)));
      const list = h('div', { class: 'list' });
      for (const f of fams) {
        const mat = typeof f.params.material === 'string' ? store.project.materials[f.params.material] : undefined;
        const active = store.tool === f.kind && store.activeType[f.kind] === f.id;
        list.append(
          h('div', {
            class: `item${active ? ' on' : ''}`,
            title: `Place ${f.name}`,
            onclick: () => {
              store.activeType[f.kind] = f.id;
              store.setTool(f.kind);
            },
          },
          h('span', { html: ICONS[f.kind], style: { display: 'inline-flex' } }),
          h('span', {}, f.name),
          mat ? h('span', { class: 'swatch', style: { background: mat.color, marginLeft: 'auto' }, title: mat.name }) : null),
        );
      }
      sec.append(list);
      out.push(sec);
    }
    return out;
  };

  const coordTab = () => {
    const clashes = issues.filter((i) => i.severity === 'clash');
    const warns = issues.filter((i) => i.severity === 'warning');
    const head = h('div', { class: 'section' },
      h('h3', {}, 'Model checks', h('button', { class: 'btn small', onclick: () => { issues = runChecks(store.project); render(); toast('Checks re-run'); } }, 'Re-run')),
      issues.length
        ? h('div', { class: 'row-btns' }, h('span', { class: 'sev clash' }, `${clashes.length} clashes`), h('span', { class: 'sev warning' }, `${warns.length} warnings`),
          h('button', { class: 'btn small', style: { marginLeft: 'auto' }, title: 'BCF 2.1 issues with 3D snapshots, for Revit, Navisworks, Solibri, BIMcollab…', onclick: () => hooks.exportBCF(issues) }, 'Export BCF'))
        : h('div', { class: 'ok-banner' }, '✓ No clashes or warnings found'),
      h('p', { style: { color: 'var(--muted)', fontSize: '12px', margin: '8px 0 0' } },
        'Hard clashes between walls, columns and beams (joins and beam-to-column connections are ignored), plus model warnings. Checks run automatically as you edit.'),
    );
    const list = h('div', { class: 'section list' });
    for (const i of issues.slice(0, 400)) {
      list.append(
        h('div', {
          class: 'issue',
          onclick: () => {
            const first = store.get(i.ids[0]);
            if (first && first.kind !== 'grid' && first.levelId !== store.activeLevelId) store.setActiveLevel(first.levelId);
            store.select(i.ids);
            hooks.focus(i.ids[0]);
          },
        }, h('span', { class: `sev ${i.severity}` }, i.severity), h('span', {}, i.message)),
      );
    }
    return issues.length ? [head, list] : [head];
  };

  store.on('model', recheck);
  store.on('view', render);
  store.on('selection', debounce(render, 30));
  render();
  return {
    showTab(t: Tab) {
      tab = t;
      render();
    },
  };
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
