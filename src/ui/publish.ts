// Publish dialog: choose views (plans, elevations, sections), sheet size and
// scale, fill in the title block, preview each sheet and export the set as
// PDF, DXF, DWG (desktop app + ODA File Converter) or SVG.

import { defaultTitleInfo, sheetsToDXF } from '../core/dxf';
import { sheetsToPDF } from '../core/pdf';
import { sheetToSVG } from '../core/render';
import { groupViews, layoutGroup, memoView, SCALES, SHEET_SIZES, type Sheet, type SheetSize } from '../core/sheet';
import { download, safeName } from '../core/storage';
import type { Store } from '../core/store';
import type { ProjectMeta } from '../core/types';
import { availableViews, type ViewSpec } from '../core/views';
import { h, toast } from './dom';

interface DesktopBridge {
  convertToDwg(name: string, dxf: string): Promise<{ ok: boolean; path?: string; error?: string; needsOda?: boolean }>;
}
declare global {
  interface Window {
    afadDesktop?: DesktopBridge;
  }
}

const ODA_URL = 'https://www.opendesign.com/guestfiles/oda_file_converter';
const PREFS = 'afad-bim:publish';

/** Drawing number series like Revit sheet sets: plans 1xx, elevations 2xx, sections 3xx. */
function sheetNumbers(views: ViewSpec[], prefix: string): string[] {
  const counters: Record<string, number> = { plan: 100, elev: 200, sect: 300 };
  return views.map((v) => {
    const k = v.id.split('-')[0];
    counters[k] = (counters[k] ?? 400) + 1;
    return `${prefix}${counters[k]}`;
  });
}

export function openPublish(store: Store): void {
  const project = store.project;
  const views = availableViews(project).map(memoView);
  const prefs = JSON.parse(localStorage.getItem(PREFS) ?? '{}') as { size?: SheetSize; scale?: string; units?: 'mm' | 'm'; frames?: boolean; combine?: boolean };
  const state = {
    size: (prefs.size ?? 'A1') as SheetSize,
    scale: prefs.scale ?? 'auto',
    units: prefs.units ?? 'mm',
    frames: prefs.frames ?? true,
    combine: prefs.combine ?? false,
    selected: new Set(views.map((v) => v.id)),
    current: views[0]?.id,
  };
  const meta: ProjectMeta = { ...(project.meta ?? {}) };
  const cache = new Map<string, Sheet>();

  const chosen = () => views.filter((v) => state.selected.has(v.id));
  const scaleArg = () => (state.scale === 'auto' ? 'auto' : Number(state.scale));
  const buildSheet = (group: ViewSpec[], i: number, n: number, number: string): Sheet => {
    const key = `${group.map((v) => v.id).join(',')}|${state.size}|${state.scale}|${number}|${i}/${n}|${JSON.stringify(meta)}`;
    let s = cache.get(key);
    if (!s) {
      s = layoutGroup(group, state.size, defaultTitleInfo(project, meta), scaleArg(), number, `${i + 1}/${n}`) ?? layoutGroup([group[0]], state.size, defaultTitleInfo(project, meta), scaleArg(), number, `${i + 1}/${n}`)!;
      cache.set(key, s);
    }
    return s;
  };
  const groupCache = new Map<string, ViewSpec[][]>();
  /** Views per sheet: one each, or packed several to a sheet. */
  const groups = (list = chosen()): ViewSpec[][] => {
    if (!state.combine) return list.map((v) => [v]);
    const key = `${list.map((v) => v.id).join(',')}|${state.size}|${state.scale}`;
    let g = groupCache.get(key);
    if (!g) groupCache.set(key, (g = groupViews(list, state.size, scaleArg())));
    return g;
  };
  const buildSet = (): Sheet[] => {
    const gs = groups();
    const nums = sheetNumbers(gs.map((g) => g[0]), meta.prefix ?? 'A-');
    return gs.map((g, i) => buildSheet(g, i, gs.length, nums[i]));
  };
  const savePrefs = () => localStorage.setItem(PREFS, JSON.stringify({ size: state.size, scale: state.scale, units: state.units, frames: state.frames, combine: state.combine }));

  // ---------- layout ----------
  const overlay = h('div', { class: 'overlay publish-overlay' });
  const preview = h('div', { class: 'pub-preview' });
  const info = h('div', { class: 'pub-info' });
  const list = h('div', { class: 'pub-list' });

  const renderPreview = () => {
    const list = chosen();
    const v = views.find((x) => x.id === state.current);
    if (!v) {
      preview.replaceChildren(h('div', { class: 'pub-empty' }, 'Select a view'));
      return;
    }
    try {
      const gs = list.includes(v) ? groups(list) : [[v]];
      const idx = Math.max(0, gs.findIndex((g) => g.includes(v)));
      const nums = sheetNumbers(gs.map((g) => g[0]), meta.prefix ?? 'A-');
      const s = buildSheet(gs[idx], idx, gs.length, nums[idx]);
      preview.innerHTML = sheetToSVG(s).replace(/width="[\d.]+mm" height="[\d.]+mm"/, 'preserveAspectRatio="xMidYMid meet"');
      info.textContent = `${s.number} · ${s.title} · ${s.size} · 1:${s.scale}`;
    } catch (e) {
      preview.replaceChildren(h('div', { class: 'pub-empty' }, `Could not draw this view: ${(e as Error).message}`));
    }
  };

  const renderList = () => {
    const kinds: [string, string][] = [['plan', 'Floor plans'], ['elev', 'Elevations'], ['sect', 'Sections'], ['sched', 'Schedules']];
    list.replaceChildren(
      ...kinds.flatMap(([k, label]) => {
        const items = views.filter((v) => v.id.startsWith(`${k}-`));
        if (!items.length) return [];
        return [
          h('div', { class: 'pub-group' }, label),
          ...items.map((v) =>
            h('div', { class: `pub-item${v.id === state.current ? ' on' : ''}`, onclick: () => ((state.current = v.id), renderList(), renderPreview()) },
              h('input', {
                type: 'checkbox',
                checked: state.selected.has(v.id),
                onclick: (e: Event) => e.stopPropagation(),
                onchange: (e: Event) => {
                  if ((e.target as HTMLInputElement).checked) state.selected.add(v.id);
                  else state.selected.delete(v.id);
                  updateCount();
                  if (state.combine) renderPreview();
                },
              }),
              h('span', {}, v.title),
            ),
          ),
        ];
      }),
    );
  };

  const select = <T extends string>(value: T, options: [T, string][], on: (v: T) => void) =>
    h('select', { onchange: (e: Event) => on((e.target as HTMLSelectElement).value as T) },
      ...options.map(([v, l]) => h('option', { value: v, selected: v === value }, l)));

  const metaField = (key: keyof ProjectMeta, label: string, placeholder = '') =>
    h('label', { class: 'pub-field' }, h('span', {}, label),
      h('input', {
        type: 'text', value: meta[key] ?? '', placeholder,
        onchange: (e: Event) => {
          meta[key] = (e.target as HTMLInputElement).value;
          store.transact((p) => (p.meta = { ...meta }));
          renderPreview();
        },
      }));

  const count = h('span', { class: 'pub-count' });
  const updateCount = () => {
    const n = state.combine ? groups().length : state.selected.size;
    count.textContent = `${state.selected.size} view${state.selected.size === 1 ? '' : 's'} → ${n} sheet${n === 1 ? '' : 's'}`;
  };

  const base = () => safeName(project.name);
  const guard = (fn: () => void | Promise<void>) => async () => {
    if (!state.selected.size) return toast('Tick at least one view to publish');
    try {
      await fn();
    } catch (e) {
      toast(`Export failed: ${(e as Error).message}`);
    }
  };
  const dxfText = () => sheetsToDXF(buildSet(), { units: state.units, includeSheets: state.frames });

  const actions = {
    pdf: guard(() => {
      const bytes = sheetsToPDF(buildSet(), { title: project.name, author: meta.drawnBy || meta.firm });
      download(`${base()}_Drawings.pdf`, bytes, 'application/pdf');
      toast(`Exported ${state.selected.size} sheets to PDF`);
    }),
    dxf: guard(() => {
      download(`${base()}_Drawings.dxf`, dxfText(), 'application/dxf');
      toast(`Exported ${state.selected.size} views to DXF (${state.units})`);
    }),
    svg: () => {
      const v = views.find((x) => x.id === state.current);
      if (!v) return;
      const s = buildSheet([v], 0, 1, sheetNumbers([v], meta.prefix ?? 'A-')[0]);
      download(`${base()}_${safeName(s.title)}.svg`, sheetToSVG(s), 'image/svg+xml');
    },
    dwg: guard(async () => {
      if (!window.afadDesktop) {
        dwgHelp('DWG export runs in the AFAD BIM desktop app (Windows). In the browser, export DXF and open it in AutoCAD, then use SAVEAS → DWG.');
        return;
      }
      toast('Converting to DWG…');
      const r = await window.afadDesktop.convertToDwg(`${base()}_Drawings`, dxfText());
      if (r.ok) toast(`Saved DWG: ${r.path}`);
      else if (r.needsOda) dwgHelp('DWG export uses the free ODA File Converter. Install it, then press DWG again.');
      else if (r.error !== 'cancelled') toast(`DWG export failed: ${r.error}`);
    }),
  };

  const dwgHelp = (msg: string) => {
    const box = h('div', { class: 'overlay' });
    box.append(h('div', { class: 'dialog', onclick: (e: Event) => e.stopPropagation() },
      h('h2', {}, 'DWG export'),
      h('p', {}, msg),
      h('p', {}, h('a', { href: ODA_URL, target: '_blank', rel: 'noopener' }, 'Download ODA File Converter (free)')),
      h('div', { class: 'actions' }, h('button', { class: 'btn primary', onclick: () => box.remove() }, 'OK'))));
    box.addEventListener('click', () => box.remove());
    document.body.append(box);
  };

  const close = () => {
    overlay.remove();
    document.removeEventListener('keydown', onKey, true);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && document.body.lastElementChild === overlay) {
      e.stopPropagation();
      close();
    }
  };

  const sizeOpts = (Object.keys(SHEET_SIZES) as SheetSize[]).map((k) => [k, `${k} (${SHEET_SIZES[k][0]}×${SHEET_SIZES[k][1]})`] as [SheetSize, string]);
  const scaleOpts: [string, string][] = [['auto', 'Auto (best fit)'], ...SCALES.map((s) => [String(s), `1:${s}`] as [string, string])];

  overlay.append(
    h('div', { class: 'dialog publish', onclick: (e: Event) => e.stopPropagation(), onkeydown: (e: Event) => e.stopPropagation() },
      h('div', { class: 'pub-head' }, h('h2', {}, 'Publish drawings'), info, h('button', { class: 'btn', onclick: close, title: 'Close (Esc)' }, '✕')),
      h('div', { class: 'pub-body' },
        h('div', { class: 'pub-side' },
          h('div', { class: 'pub-sel' },
            h('button', { class: 'btn small', onclick: () => (views.forEach((v) => state.selected.add(v.id)), renderList(), updateCount()) }, 'All'),
            h('button', { class: 'btn small', onclick: () => (state.selected.clear(), renderList(), updateCount()) }, 'None'),
            count),
          list,
          h('div', { class: 'pub-group' }, 'Sheet'),
          h('label', { class: 'pub-field' }, h('span', {}, 'Size'), select(state.size, sizeOpts, (v) => ((state.size = v), savePrefs(), renderPreview(), updateCount()))),
          h('label', { class: 'pub-field' }, h('span', {}, 'Scale'), select(state.scale, scaleOpts, (v) => ((state.scale = v), savePrefs(), renderPreview(), updateCount()))),
          h('label', { class: 'pub-check', title: 'Pack several views (and schedules) onto one sheet at a common scale, like placing views on a Revit sheet' },
            h('input', { type: 'checkbox', checked: state.combine, onchange: (e: Event) => ((state.combine = (e.target as HTMLInputElement).checked), savePrefs(), renderPreview(), updateCount()) }),
            'Combine views on sheets'),
          h('div', { class: 'pub-group' }, 'Title block'),
          metaField('firm', 'Firm', 'AFAD BIM'),
          metaField('client', 'Client'),
          metaField('drawnBy', 'Drawn by'),
          metaField('checkedBy', 'Checked by'),
          metaField('revision', 'Revision', 'A'),
          metaField('prefix', 'Number prefix', 'A-'),
          h('div', { class: 'pub-group' }, 'CAD (DXF / DWG)'),
          h('label', { class: 'pub-field' }, h('span', {}, 'Units'), select(state.units, [['mm', 'Millimetres'], ['m', 'Metres']], (v) => ((state.units = v), savePrefs()))),
          h('label', { class: 'pub-check' },
            h('input', { type: 'checkbox', checked: state.frames, onchange: (e: Event) => ((state.frames = (e.target as HTMLInputElement).checked), savePrefs()) }),
            'Include sheet border & title block'),
        ),
        preview,
      ),
      h('div', { class: 'pub-foot' },
        h('span', { class: 'muted' }, 'Plans, elevations and sections are generated from the model. DXF has real units, layers, blocks, hatches and dimensions.'),
        h('button', { class: 'btn', onclick: actions.svg, title: 'Current sheet as SVG' }, 'SVG'),
        h('button', { class: 'btn', onclick: actions.dwg, title: 'AutoCAD DWG (desktop app + ODA File Converter)' }, 'DWG'),
        h('button', { class: 'btn', onclick: actions.dxf, title: 'AutoCAD DXF (all ticked views)' }, 'DXF'),
        h('button', { class: 'btn primary', onclick: actions.pdf, title: 'PDF sheet set (all ticked views)' }, 'Export PDF set'),
      ),
    ),
  );
  overlay.addEventListener('click', close);
  document.addEventListener('keydown', onKey, true);
  document.body.append(overlay);
  renderList();
  updateCount();
  renderPreview();
}
