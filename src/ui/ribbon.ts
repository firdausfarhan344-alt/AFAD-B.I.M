import { familiesOf, familyById, KIND_LABEL } from '../core/families';
import type { Store } from '../core/store';
import type { Kind, ToolId } from '../core/types';
import type { PlanView } from '../views/plan';
import { debounce, h } from './dom';
import { ICONS } from './icons';

export interface RibbonActions {
  deleteSelection(): void;
  duplicateSelection(): void;
  rotateSelection(): void;
  importCAD(): void;
  publish(): void;
}

export const TOOL_SHORTCUTS: Record<string, ToolId> = {
  MD: 'select', ME: 'measure', WA: 'wall', DR: 'door', WN: 'window', RM: 'room', SB: 'slab', CL: 'column', BM: 'beam', GR: 'grid', SE: 'section', DT: 'mep',
};
const shortcutOf = (t: ToolId) => Object.entries(TOOL_SHORTCUTS).find(([, v]) => v === t)?.[0] ?? '';

const TOOL_LABEL: Record<ToolId, string> = {
  select: 'Modify', measure: 'Measure', wall: 'Wall', door: 'Door', window: 'Window', room: 'Room', slab: 'Floor', column: 'Column', beam: 'Beam', grid: 'Grid', section: 'Section', mep: 'Duct/Pipe',
};

export function mountRibbon(root: HTMLElement, store: Store, plan: PlanView, actions: RibbonActions): void {
  const render = () => {
    root.replaceChildren();
    const toolBtn = (t: ToolId) =>
      h('button', {
        class: `tool${store.tool === t ? ' on' : ''}`,
        title: `${TOOL_LABEL[t]} (${shortcutOf(t)})`,
        onclick: () => store.setTool(t),
        html: `${ICONS[t]}<span>${TOOL_LABEL[t]}</span>`,
      });
    const actionBtn = (iconKey: string, label: string, title: string, fn: () => void, disabled = false) =>
      h('button', { class: 'tool', title, disabled, onclick: fn, html: `${ICONS[iconKey]}<span>${label}</span>` });
    const group = (label: string, ...btns: HTMLElement[]) =>
      h('div', { class: 'rgroup' }, h('div', { class: 'rbtns' }, ...btns), h('div', { class: 'rlabel' }, label));

    const none = store.selection.size === 0;
    root.append(
      group('Modify',
        toolBtn('select'),
        toolBtn('measure'),
        actionBtn('copy', 'Copy', 'Duplicate selection (Ctrl+D)', actions.duplicateSelection, none),
        actionBtn('rotate', 'Rotate', 'Rotate columns 90° / flip doors & windows (Space)', actions.rotateSelection, none),
        actionBtn('trash', 'Delete', 'Delete selection (Del)', actions.deleteSelection, none),
      ),
      group('Architecture', toolBtn('wall'), toolBtn('door'), toolBtn('window'), toolBtn('slab'), toolBtn('room')),
      group('Structure', toolBtn('column'), toolBtn('beam'), toolBtn('grid')),
      group('MEP', toolBtn('mep')),
      group('View & output',
        toolBtn('section'),
        actionBtn('cad', 'Import CAD', 'Import a DXF drawing as an underlay to trace over', actions.importCAD),
        actionBtn('publish', 'Publish', 'Plans, elevations, sections and sheets → PDF / DXF / DWG (Ctrl+P)', actions.publish),
      ),
      group('Type', typeSelector()),
      group('Snapping', snapping()),
      group('History',
        actionBtn('undo', 'Undo', 'Undo (Ctrl+Z)', () => store.undo(), !store.canUndo),
        actionBtn('redo', 'Redo', 'Redo (Ctrl+Y)', () => store.redo(), !store.canRedo),
      ),
    );
  };

  const typeSelector = () => {
    const sel = store.selected();
    const kinds = new Set(sel.map((e) => e.kind));
    // Edit the selected elements' type when a single kind is selected, else the active tool's type.
    const editKind: Kind | null = kinds.size === 1 ? [...kinds][0] : store.tool !== 'select' && store.tool !== 'measure' && store.tool !== 'section' ? store.tool : null;
    const box = h('div', { class: 'typesel' });
    if (!editKind) {
      box.append(h('select', { disabled: true }, h('option', {}, 'Pick a tool or select elements')));
      box.append(h('div', { class: 'row' }, 'Type selector'));
      return box;
    }
    const current = kinds.size === 1 ? (new Set(sel.map((e) => e.familyId)).size === 1 ? sel[0].familyId : '') : store.activeType[editKind];
    const select = h('select', {
      onchange: (e: Event) => {
        const id = (e.target as HTMLSelectElement).value;
        if (kinds.size === 1) {
          store.transact(() => sel.forEach((el) => store.applyType(el, id)));
        }
        store.activeType[editKind] = id;
        store.emit('view');
      },
    });
    if (!current) select.append(h('option', { value: '', selected: true, disabled: true }, '<varies>'));
    for (const f of familiesOf(editKind)) select.append(h('option', { value: f.id, selected: f.id === current }, f.name));
    box.append(select);
    const fam = familyById(current);
    box.append(h('div', { class: 'row' }, `${KIND_LABEL[editKind]} · ${fam?.category ?? ''}${kinds.size === 1 ? ` · ${sel.length} selected` : ''}`));
    return box;
  };

  const snapping = () => {
    const step = h('select', {
      title: 'Grid snap increment',
      onchange: (e: Event) => {
        plan.opts.snapStep = Number((e.target as HTMLSelectElement).value);
      },
    });
    for (const [v, l] of [[0, 'Off'], [0.01, '10 mm'], [0.05, '50 mm'], [0.1, '100 mm'], [0.5, '500 mm'], [1, '1 m']] as const) {
      step.append(h('option', { value: v, selected: plan.opts.snapStep === v }, l));
    }
    const toggle = (label: string, key: 'ortho' | 'objectSnap' | 'underlay' | 'sections' | 'cad', title: string) =>
      h('label', { class: 'row', title, style: { cursor: 'pointer' } },
        h('input', {
          type: 'checkbox',
          checked: plan.opts[key],
          onchange: (e: Event) => {
            plan.opts[key] = (e.target as HTMLInputElement).checked;
            plan.requestRender();
          },
        }),
        label,
      );
    return h('div', { class: 'typesel', style: { minWidth: '150px' } },
      h('div', { class: 'row' }, 'Step', step),
      h('div', { class: 'row', style: { gap: '10px' } },
        toggle('Ortho', 'ortho', 'Constrain to 0°/90° (Shift inverts)'),
        toggle('Objects', 'objectSnap', 'Snap to endpoints, midpoints, grid intersections'),
        toggle('Underlay', 'underlay', 'Show the level below faintly'),
      ),
      h('div', { class: 'row', style: { gap: '10px' } },
        toggle('Sections', 'sections', 'Show section lines on the plan'),
        toggle('CAD', 'cad', 'Show imported CAD underlays (and snap to them)'),
      ),
    );
  };

  store.on('view', render);
  store.on('selection', render);
  store.on('model', debounce(render));
  render();
}
