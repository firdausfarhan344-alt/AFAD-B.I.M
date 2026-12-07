// Properties palette: edit instance parameters of the selection, or the
// active level and project when nothing is selected.

import { familiesOf, familyById, KIND_LABEL, SYSTEM_COLORS } from '../core/families';
import { add, clampOpeningT, norm, scale, sub, wallLength } from '../core/geometry';
import { quantities } from '../core/quantities';
import type { Store } from '../core/store';
import type { Element, Mep, Wall } from '../core/types';
import { debounce, fmt, h } from './dom';
import { ICONS } from './icons';

interface Field {
  label: string;
  type: 'number' | 'text' | 'select' | 'checkbox';
  unit?: string;
  step?: number;
  get(el: Element): number | string | boolean;
  set?(el: Element, v: number | string | boolean): void;
  options?: () => [string, string][];
}

const num = (key: string, label: string, unit = 'm', step = 0.01): Field => ({
  label, type: 'number', unit, step,
  get: (el) => (el as unknown as Record<string, number>)[key],
  set: (el, v) => {
    (el as unknown as Record<string, number>)[key] = Number(v);
  },
});
const txt = (key: string, label: string): Field => ({
  label, type: 'text',
  get: (el) => (el as unknown as Record<string, string>)[key] ?? '',
  set: (el, v) => {
    (el as unknown as Record<string, string>)[key] = String(v);
  },
});
const pt = (key: 'a' | 'b' | 'pos', axis: 'x' | 'y', label: string): Field => ({
  label, type: 'number', unit: 'm', step: 0.05,
  get: (el) => ((el as unknown as Record<string, { x: number; y: number }>)[key])[axis],
  set: (el, v) => {
    ((el as unknown as Record<string, { x: number; y: number }>)[key])[axis] = Number(v);
  },
});

export function mountProperties(root: HTMLElement, store: Store): void {
  const materialField = (): Field => ({
    label: 'Material', type: 'select',
    options: () => Object.values(store.project.materials).filter((m) => m.id !== 'rebar').map((m) => [m.id, m.name]),
    get: (el) => (el as unknown as { material: string }).material,
    set: (el, v) => {
      (el as unknown as { material: string }).material = String(v);
    },
  });
  const levelField = (): Field => ({
    label: 'Level', type: 'select',
    options: () => store.sortedLevels().map((l) => [l.id, l.name]),
    get: (el) => el.levelId,
    set: (el, v) => {
      el.levelId = String(v);
    },
  });
  const lengthField: Field = {
    label: 'Length', type: 'number', unit: 'm', step: 0.05,
    get: (el) => wallLength(el as Wall),
    set: (el, v) => {
      const w = el as Wall;
      w.b = add(w.a, scale(norm(sub(w.b, w.a)), Math.max(0.05, Number(v))));
    },
  };
  const hostOffset: Field = {
    label: 'Offset from start', type: 'number', unit: 'm', step: 0.05,
    get: (el) => {
      const op = el as Extract<Element, { kind: 'door' | 'window' }>;
      const host = store.get(op.hostId) as Wall | undefined;
      return host ? op.t * wallLength(host) - op.width / 2 : 0;
    },
    set: (el, v) => {
      const op = el as Extract<Element, { kind: 'door' | 'window' }>;
      const host = store.get(op.hostId) as Wall | undefined;
      if (host) op.t = clampOpeningT((Number(v) + op.width / 2) / wallLength(host), op.width, host);
    },
  };

  const schema = (el: Element): Field[] => {
    const common = [txt('mark', 'Mark'), txt('comments', 'Comments')];
    switch (el.kind) {
      case 'wall':
        return [levelField(), num('thickness', 'Thickness'), num('height', 'Unconnected height', 'm', 0.05), num('baseOffset', 'Base offset', 'm', 0.05), lengthField, materialField(),
          pt('a', 'x', 'Start X'), pt('a', 'y', 'Start Y'), pt('b', 'x', 'End X'), pt('b', 'y', 'End Y'), ...common];
      case 'column':
        return [levelField(), num('width', 'Width (b)'), num('depth', 'Depth (h)'), num('height', 'Height', 'm', 0.05), num('rotation', 'Rotation', '°', 1),
          { label: 'Shape', type: 'select', options: () => [['rect', 'Rectangular'], ['round', 'Round']], get: (e) => (e as { shape: string }).shape, set: (e, v) => ((e as { shape: string }).shape = String(v)) },
          materialField(), pt('pos', 'x', 'X'), pt('pos', 'y', 'Y'), ...common];
      case 'beam':
        return [levelField(), num('width', 'Width (b)'), num('depth', 'Depth (h)'), num('topOffset', 'Top offset', 'm', 0.05), lengthField, materialField(),
          pt('a', 'x', 'Start X'), pt('a', 'y', 'Start Y'), pt('b', 'x', 'End X'), pt('b', 'y', 'End Y'), ...common];
      case 'slab':
        return [levelField(), num('thickness', 'Thickness'), num('offset', 'Height offset', 'm', 0.05), materialField(), ...common];
      case 'door':
      case 'window': {
        const f: Field[] = [num('width', 'Width', 'm', 0.05), num('height', 'Height', 'm', 0.05)];
        if (el.kind === 'window') f.push(num('sill', 'Sill height', 'm', 0.05));
        f.push(hostOffset, { label: el.kind === 'door' ? 'Flip swing' : 'Flip facing', type: 'checkbox', get: (e) => (e as { flip: boolean }).flip, set: (e, v) => ((e as { flip: boolean }).flip = Boolean(v)) });
        return [...f, ...common];
      }
      case 'room':
        return [levelField(), txt('number', 'Number'), txt('name', 'Name'), txt('comments', 'Comments')];
      case 'mep':
        return [levelField(),
          { label: 'System', type: 'select', options: () => Object.keys(SYSTEM_COLORS).map((s) => [s, s] as [string, string]), get: (e) => (e as Mep).system, set: (e, v) => ((e as Mep).system = String(v)) },
          { label: 'Shape', type: 'select', options: () => [['rect', 'Rectangular'], ['round', 'Round']], get: (e) => (e as Mep).shape, set: (e, v) => { const m = e as Mep; m.shape = v === 'round' ? 'round' : 'rect'; if (m.shape === 'round') m.height = m.width; } },
          num('width', 'Width / Ø'), num('height', 'Height'), num('offset', 'Centreline offset', 'm', 0.05), lengthField,
          pt('a', 'x', 'Start X'), pt('a', 'y', 'Start Y'), pt('b', 'x', 'End X'), pt('b', 'y', 'End Y'), ...common];
      case 'grid':
        return [txt('label', 'Label'), pt('a', 'x', 'Start X'), pt('a', 'y', 'Start Y'), pt('b', 'x', 'End X'), pt('b', 'y', 'End Y')];
    }
  };

  const fieldInput = (f: Field, el: Element): HTMLElement => {
    const commit = (v: number | string | boolean) => {
      if (!f.set) return;
      store.transact(() => {
        f.set!(el, v);
        if (el.kind === 'door' || el.kind === 'window') {
          const host = store.get(el.hostId) as Wall | undefined;
          if (host) el.t = clampOpeningT(el.t, el.width, host);
        }
      });
    };
    const v = f.get(el);
    if (f.type === 'select') {
      const s = h('select', { onchange: (e: Event) => commit((e.target as HTMLSelectElement).value) });
      for (const [val, label] of f.options!()) s.append(h('option', { value: val, selected: val === v }, label));
      return s;
    }
    if (f.type === 'checkbox') {
      return h('input', { type: 'checkbox', checked: Boolean(v), onchange: (e: Event) => commit((e.target as HTMLInputElement).checked), style: { width: 'auto', justifySelf: 'start' } });
    }
    const input = h('input', {
      type: f.type,
      step: f.step,
      value: f.type === 'number' ? String(Number(Number(v).toFixed(4))) : String(v),
      onchange: (e: Event) => {
        const raw = (e.target as HTMLInputElement).value;
        if (f.type === 'number' && !Number.isFinite(Number(raw))) return;
        commit(f.type === 'number' ? Number(raw) : raw);
      },
    });
    if (!f.unit) return input;
    return h('div', { class: 'unit-input' }, input, h('span', {}, f.unit));
  };

  const render = () => {
    const active = document.activeElement;
    if (active && root.contains(active) && active.tagName === 'INPUT') return; // don't clobber typing
    root.replaceChildren();
    const sel = store.selected();
    if (sel.length === 0) return renderLevel();
    if (sel.length > 1) return renderMulti(sel);
    const el = sel[0];
    const fam = familyById(el.familyId);
    root.append(
      h('div', { class: 'prop-head' },
        h('div', { class: 'big-icon', html: ICONS[el.kind] }),
        h('div', {}, h('div', { class: 'title' }, `${KIND_LABEL[el.kind]}${el.mark ? ' ' + el.mark : ''}`), h('div', { class: 'sub' }, fam?.name ?? el.familyId)),
      ),
    );
    if (familiesOf(el.kind).length > 1) {
      const typeSel = h('select', { onchange: (e: Event) => store.transact(() => store.applyType(el, (e.target as HTMLSelectElement).value)) });
      for (const f of familiesOf(el.kind)) typeSel.append(h('option', { value: f.id, selected: f.id === el.familyId }, f.name));
      root.append(h('div', { class: 'section' }, h('h3', {}, 'Type'), typeSel));
      typeSel.style.width = '100%';
    }
    const grid = h('div', { class: 'props-grid' });
    for (const f of schema(el)) grid.append(h('label', {}, f.label), fieldInput(f, el));
    root.append(h('div', { class: 'section' }, h('h3', {}, 'Instance parameters'), grid));

    const q = quantities(el, store.project);
    const qg = h('div', { class: 'props-grid' });
    const row = (label: string, val: number | undefined, unit: string) => {
      if (val === undefined) return;
      qg.append(h('label', {}, label), h('div', { class: 'ro' }, `${fmt(val)} ${unit}`));
    };
    row('Length', q.length, 'm');
    row(el.kind === 'wall' ? 'Gross area' : 'Area', q.area, 'm²');
    row('Net area', q.netArea, 'm²');
    row('Perimeter', q.perimeter, 'm');
    row('Volume', q.volume, 'm³');
    row('Weight', q.weight, 'kg');
    if (qg.childElementCount) root.append(h('div', { class: 'section' }, h('h3', {}, 'Quantities (read-only)'), qg));
    root.append(h('div', { class: 'section', style: { color: 'var(--muted)', fontSize: '11px' } }, `GUID ${el.id}`));
  };

  const renderMulti = (sel: Element[]) => {
    const counts = new Map<string, number>();
    for (const e of sel) counts.set(KIND_LABEL[e.kind], (counts.get(KIND_LABEL[e.kind]) ?? 0) + 1);
    root.append(
      h('div', { class: 'prop-head' }, h('div', { class: 'big-icon', html: ICONS.select }), h('div', {}, h('div', { class: 'title' }, `${sel.length} elements`), h('div', { class: 'sub' }, 'Multiple selection'))),
      h('div', { class: 'section' }, h('h3', {}, 'Selection'), h('div', { class: 'list' }, ...[...counts].map(([k, n]) => h('div', { class: 'item' }, k, h('span', { class: 'meta' }, n))))),
      h('div', { class: 'section' }, h('button', { class: 'btn danger', onclick: () => store.remove([...store.selection]) }, 'Delete selection')),
    );
  };

  const renderLevel = () => {
    const l = store.activeLevel;
    const P = store.project;
    if (!l) return;
    const input = (value: string | number, type: string, onchange: (v: string) => void, step?: number) =>
      h('input', { type, value: String(value), step, onchange: (e: Event) => onchange((e.target as HTMLInputElement).value) });
    root.append(
      h('div', { class: 'prop-head' }, h('div', { class: 'big-icon', html: ICONS.layers }), h('div', {}, h('div', { class: 'title' }, `Floor Plan: ${l.name}`), h('div', { class: 'sub' }, 'Nothing selected'))),
      h('div', { class: 'section' }, h('h3', {}, 'Level'), h('div', { class: 'props-grid' },
        h('label', {}, 'Name'), input(l.name, 'text', (v) => store.transact(() => (l.name = v))),
        h('label', {}, 'Elevation'), h('div', { class: 'unit-input' }, input(l.elevation, 'number', (v) => store.transact(() => (l.elevation = Number(v))), 0.05), h('span', {}, 'm')),
        h('label', {}, 'Floor height'), h('div', { class: 'unit-input' }, input(l.height, 'number', (v) => store.transact(() => (l.height = Number(v))), 0.05), h('span', {}, 'm')),
      )),
      h('div', { class: 'section' }, h('h3', {}, 'Project'), h('div', { class: 'props-grid' },
        h('label', {}, 'Currency'), input(P.currency, 'text', (v) => store.transact(() => (P.currency = v))),
        h('label', {}, 'Levels'), h('div', { class: 'ro' }, P.levels.length),
        h('label', {}, 'Elements'), h('div', { class: 'ro' }, P.elements.length),
      )),
      h('div', { class: 'section' }, h('h3', {}, 'Materials'), h('div', { class: 'list' },
        ...Object.values(P.materials).map((m) =>
          h('div', { class: 'item' },
            h('input', { type: 'color', value: m.color, title: 'Change colour', style: { width: '22px', height: '18px', padding: 0, border: 0, background: 'none' }, onchange: (e: Event) => store.transact(() => (m.color = (e.target as HTMLInputElement).value)) }),
            m.name, h('span', { class: 'meta' }, m.unit)),
        ),
      )),
      h('div', { class: 'section', style: { color: 'var(--muted)', fontSize: '12px' } },
        'Tip: press ', h('kbd', {}, 'Ctrl K'), ' for the command palette, or type two-letter shortcuts like ', h('kbd', {}, 'WA'), ' (wall), ', h('kbd', {}, 'CL'), ' (column).'),
    );
  };

  store.on('selection', render);
  store.on('view', render);
  store.on('model', debounce(render, 80));
  render();
}
