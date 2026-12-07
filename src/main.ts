import './styles.css';
import { makeBeam, makeColumn, makeGrid, makeRoom, makeWall } from './core/create';
import { emptyProject, generateBuilding } from './core/demo';
import { exportDXF } from './core/dxf';
import { KIND_LABEL } from './core/families';
import { computeOTTV } from './core/ottv';
import { add, clampOpeningT, elementCenter, polygonCentroid, sub, wallLength } from './core/geometry';
import { exportBCF, type BcfViewpoint } from './core/bcf';
import { guessUnits, parseDXF, toUnderlay, type ImportUnits, type ParsedDXF } from './core/dxfimport';
import { runChecks } from './core/clash';
import { exportIFC } from './core/ifc';
import { importIFC } from './core/ifcimport';
import { autosave, download, loadAutosave, parseProject, pickFile, pickNamedFile, safeName, serialize } from './core/storage';
import { Store, uid } from './core/store';
import type { Element, Kind, ToolId, Vec2, Wall } from './core/types';
import { mountBrowser } from './ui/browser';
import { debounce, formDialog, h, toast } from './ui/dom';
import { ICONS } from './ui/icons';
import { mountPalette, type Command, type ScriptCommand } from './ui/palette';
import { mountProperties } from './ui/properties';
import { openPublish } from './ui/publish';
import { mountRibbon, TOOL_SHORTCUTS } from './ui/ribbon';
import { exportXLSX, mountSchedules } from './ui/schedules';
import { PlanView, type PlanStatus } from './views/plan';
import { Viewer3D } from './views/viewer3d';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

// ---------- bootstrap ----------

const recovered = loadAutosave();
const store = new Store(recovered?.project ?? generateBuilding());
const theme = localStorage.getItem('afad-bim:theme');
if (theme) document.documentElement.dataset.theme = theme;

const plan = new PlanView($<HTMLCanvasElement>('plan'), store);
const viewer = new Viewer3D($('three'), store);

const focus = (id: string) => {
  const el = store.get(id);
  if (!el) return;
  plan.zoomTo(el);
  viewer.focus(id);
};

viewer.onPick = (id, additive) => {
  if (!id) {
    if (!additive) store.clearSelection();
    return;
  }
  const el = store.get(id);
  if (el && el.kind !== 'grid' && el.levelId !== store.activeLevelId) store.setActiveLevel(el.levelId);
  store.select([id], additive);
};

// ---------- view mode ----------

type Mode = 'plan' | 'split' | '3d';
let mode: Mode = (localStorage.getItem('afad-bim:mode') as Mode) || 'split';
const setMode = (m: Mode) => {
  mode = m;
  localStorage.setItem('afad-bim:mode', m);
  $('views').className = `mode-${m}`;
  renderModeSwitch();
  requestAnimationFrame(() => plan.zoomExtents());
};
const renderModeSwitch = () => {
  $('viewmode').replaceChildren(
    ...(['plan', 'split', '3d'] as Mode[]).map((m) =>
      h('button', { class: mode === m ? 'on' : '', onclick: () => setMode(m) }, m === 'plan' ? 'Plan' : m === 'split' ? 'Plan + 3D' : '3D'),
    ),
  );
};
setMode(mode);

// ---------- edit actions ----------

const actions = {
  importCAD: () => file.importCAD(),
  publish: () => file.publish(),
  deleteSelection() {
    const n = store.selection.size;
    if (!n) return;
    store.remove([...store.selection]);
    toast(`Deleted ${n} element${n > 1 ? 's' : ''}`);
  },

  duplicateSelection() {
    const sel = store.selected();
    if (!sel.length) return;
    const offset: Vec2 = { x: 1, y: -1 };
    const idMap = new Map<string, string>();
    const copies: Element[] = [];
    const ids = new Set(sel.map((e) => e.id));
    for (const el of sel) {
      if ((el.kind === 'door' || el.kind === 'window') && ids.has(el.hostId)) continue;
      const c = structuredClone(el) as Element;
      c.id = uid();
      idMap.set(el.id, c.id);
      if (c.kind === 'door' || c.kind === 'window') {
        const host = store.get(c.hostId) as Wall | undefined;
        if (host) c.t = clampOpeningT(c.t + (c.width + 0.3) / wallLength(host), c.width, host);
      } else {
        moveBy(c, offset);
      }
      copies.push(c);
    }
    // carry hosted openings along with copied walls
    for (const el of store.project.elements) {
      if ((el.kind === 'door' || el.kind === 'window') && idMap.has(el.hostId) && !idMap.has(el.id)) {
        const c = structuredClone(el);
        c.id = uid();
        c.hostId = idMap.get(el.hostId)!;
        copies.push(c);
      }
    }
    store.transact((p) => p.elements.push(...copies));
    store.select(copies.filter((c) => c.kind !== 'door' && c.kind !== 'window' || !idMap.has((c as { hostId: string }).hostId)).map((c) => c.id));
    toast(`Copied ${copies.length} element(s)`);
  },

  rotateSelection() {
    const sel = store.selected();
    if (!sel.length) return;
    store.transact(() => {
      for (const el of sel) {
        switch (el.kind) {
          case 'column':
            el.rotation = (el.rotation + 90) % 360;
            break;
          case 'door':
          case 'window':
            el.flip = !el.flip;
            break;
          case 'wall':
          case 'beam':
          case 'mep':
          case 'grid': {
            const c = { x: (el.a.x + el.b.x) / 2, y: (el.a.y + el.b.y) / 2 };
            el.a = rot90(el.a, c);
            el.b = rot90(el.b, c);
            break;
          }
          case 'slab':
          case 'room': {
            const c = polygonCentroid(el.points);
            el.points = el.points.map((p) => rot90(p, c));
            break;
          }
        }
      }
    });
  },

  selectAll() {
    store.select(store.project.elements.filter((e) => e.levelId === store.activeLevelId).map((e) => e.id));
  },
};

function rot90(p: Vec2, c: Vec2): Vec2 {
  const d = sub(p, c);
  return add(c, { x: -d.y, y: d.x });
}

function moveBy(el: Element, d: Vec2) {
  if (el.kind === 'wall' || el.kind === 'beam' || el.kind === 'mep' || el.kind === 'grid') {
    el.a = add(el.a, d);
    el.b = add(el.b, d);
  } else if (el.kind === 'column') el.pos = add(el.pos, d);
  else if (el.kind === 'slab' || el.kind === 'room') el.points = el.points.map((p) => add(p, d));
}

// ---------- file operations ----------

const file = {
  async newProject() {
    if (store.dirty && !confirm('Start a new project? Unsaved changes in the current project will be lost.')) return;
    store.setProject(emptyProject());
    plan.zoomExtents();
    viewer.home();
    toast('New project');
  },
  async open() {
    try {
      const text = await pickFile('.json,.afad,application/json');
      store.setProject(parseProject(text));
      plan.zoomExtents();
      viewer.home();
      toast(`Opened ${store.project.name}`);
    } catch (e) {
      toast(`Could not open file: ${(e as Error).message}`);
    }
  },
  save() {
    download(`${safeName(store.project.name)}.afad.json`, serialize(store.project), 'application/json');
    store.dirty = false;
    toast('Project saved');
  },
  async importIFC() {
    let picked: { name: string; text: string };
    try {
      picked = await pickNamedFile('.ifc');
    } catch (e) {
      if ((e as Error).message !== 'cancelled') toast(`Could not read file: ${(e as Error).message}`);
      return;
    }
    if (store.dirty && !confirm('Open this IFC as a new project? Unsaved changes in the current project will be lost.')) return;
    try {
      const { project, report } = importIFC(picked.text, { name: picked.name.replace(/\.ifc$/i, '') });
      store.setProject(project);
      plan.zoomExtents();
      viewer.home();
      const got = Object.entries(report.imported).map(([k, n]) => `${n} ${k}${n === 1 ? '' : 's'}`).join(', ');
      const skipped = Object.entries(report.skipped).map(([k, n]) => `${n} × ${k}`).join(', ');
      toast(`IFC (${report.schema}) imported: ${got || 'nothing'}`);
      if (skipped || report.warnings.length) console.info('[IFC import]', { skipped: report.skipped, warnings: report.warnings });
      showImportReport(picked.name, got, skipped, report.warnings, report.storeys, report.unitScale);
    } catch (e) {
      toast(`IFC import failed: ${(e as Error).message}`);
    }
  },
  exportIFC() {
    download(`${safeName(store.project.name)}.ifc`, exportIFC(store.project), 'application/x-step');
    toast('Exported IFC4');
  },
  publish() {
    openPublish(store);
  },
  async importCAD() {
    let text: string;
    let name = 'CAD';
    try {
      const picked = await pickNamedFile('.dxf');
      text = picked.text;
      name = picked.name.replace(/\.dxf$/i, '');
    } catch (e) {
      if ((e as Error).message !== 'cancelled') toast(`Could not read file: ${(e as Error).message}`);
      return;
    }
    let parsed: ParsedDXF;
    try {
      parsed = parseDXF(text);
    } catch (e) {
      toast((e as Error).message);
      return;
    }
    if (!parsed.paths.length && !parsed.texts.length) return toast('No drawable 2D entities found in this DXF');
    const guess = guessUnits(parsed);
    const v = await formDialog(`Import CAD: ${name}`, [
      { key: 'units', label: 'Units', type: 'select', value: 'auto', options: [['auto', `Auto (${parsed.units ? 'from file' : 'guessed'}: ${guess})`], ['mm', 'Millimetres'], ['cm', 'Centimetres'], ['m', 'Metres'], ['in', 'Inches'], ['ft', 'Feet']] },
      { key: 'position', label: 'Position', type: 'select', value: store.project.elements.length ? 'origin' : 'center', options: [['origin', 'CAD origin to model origin'], ['center', 'Centre on the model']] },
      { key: 'level', label: 'Level', type: 'select', value: store.activeLevelId, options: store.project.levels.map((l) => [l.id, l.name] as [string, string]) },
    ], 'Import');
    if (!v) return;
    const box = store.project.elements.length ? elementsCenter() : { x: 0, y: 0 };
    const u = toUnderlay(parsed, name, String(v.level), uid(), { units: v.units as ImportUnits, position: v.position as 'origin' | 'center', target: box });
    const { scale: _s, unitsUsed, ...underlay } = u;
    store.transact((p) => (p.underlays = [...(p.underlays ?? []), underlay]));
    if (v.level !== store.activeLevelId) store.setActiveLevel(String(v.level));
    plan.opts.cad = true;
    plan.zoomExtents();
    const skipped = Object.entries(parsed.skipped).map(([k, n]) => `${n} ${k}`).join(', ');
    toast(`Imported ${underlay.paths.length} lines and ${underlay.texts.length} texts (${unitsUsed})${skipped ? ` · skipped ${skipped}` : ''}`);
  },
  exportBCF(issues = runChecks(store.project)) {
    if (!issues.length) return toast('No issues to export — the model is clean');
    const viewpoints = new Map<string, BcfViewpoint>();
    const restore = viewer.saveCamera();
    const selection = [...store.selection];
    for (const i of issues.slice(0, 200)) {
      store.select(i.ids);
      const cap = viewer.capture(i.ids);
      if (cap) viewpoints.set(i.id, { camera: { eye: cap.eye, dir: cap.dir, up: cap.up, fov: cap.fov }, snapshot: dataUrlBytes(cap.png) });
    }
    store.select(selection);
    restore();
    download(`${safeName(store.project.name)}_issues.bcfzip`, exportBCF(store.project, issues, { author: store.project.meta?.drawnBy, viewpoints }), 'application/octet-stream');
    toast(`Exported ${issues.length} issues to BCF 2.1${viewpoints.size ? ' with snapshots' : ''}`);
  },
  exportDXF() {
    const lvl = store.activeLevel;
    download(`${safeName(store.project.name)}_${safeName(lvl.name)}.dxf`, exportDXF(store.project, lvl.id), 'application/dxf');
    toast(`Exported ${lvl.name} plan as DXF`);
  },
  screenshot() {
    const url = viewer.screenshot();
    if (!url) return toast('3D view is not available on this computer');
    const a = document.createElement('a');
    a.href = url;
    a.download = `${safeName(store.project.name)}_3d.png`;
    a.click();
  },
  async generate() {
    const v = await formDialog('Generate building', [
      { key: 'name', label: 'Project name', type: 'text', value: 'Generated Building' },
      { key: 'baysX', label: 'Bays in X', type: 'number', value: 4, min: 1 },
      { key: 'baysY', label: 'Bays in Y', type: 'number', value: 3, min: 1 },
      { key: 'spanX', label: 'Span X (m)', type: 'number', value: 6, step: 0.5 },
      { key: 'spanY', label: 'Span Y (m)', type: 'number', value: 5, step: 0.5 },
      { key: 'storeys', label: 'Storeys', type: 'number', value: 3, min: 1 },
      { key: 'floorHeight', label: 'Floor height (m)', type: 'number', value: 3.6, step: 0.1 },
    ], 'Generate');
    if (!v) return;
    generate(v as Record<string, number> & { name: string });
  },
};

function elementsCenter(): Vec2 {
  const pts = store.project.elements.map((e) => elementCenter(e, store.project));
  if (!pts.length) return { x: 0, y: 0 };
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  return { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
}

function dataUrlBytes(url: string): Uint8Array {
  const bin = atob(url.slice(url.indexOf(',') + 1));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function generate(v: { name?: string; baysX?: number; baysY?: number; spanX?: number; spanY?: number; storeys?: number; floorHeight?: number }) {
  const clamp = (n: number | undefined, lo: number, hi: number, d: number) => (Number.isFinite(n) ? Math.max(lo, Math.min(hi, n as number)) : d);
  store.setProject(
    generateBuilding({
      name: v.name || 'Generated Building',
      baysX: Math.round(clamp(v.baysX, 1, 12, 4)),
      baysY: Math.round(clamp(v.baysY, 1, 12, 3)),
      spanX: clamp(v.spanX, 2, 20, 6),
      spanY: clamp(v.spanY, 2, 20, 5),
      storeys: Math.round(clamp(v.storeys, 1, 20, 3)),
      floorHeight: clamp(v.floorHeight, 2.4, 8, 3.6),
    }),
  );
  store.dirty = true;
  plan.zoomExtents();
  viewer.home();
  toast(`Generated ${store.project.elements.length} elements`);
}

function showImportReport(name: string, got: string, skipped: string, warnings: string[], storeys: number, unit: number) {
  const box = h('div', { class: 'overlay' });
  box.append(h('div', { class: 'dialog', onclick: (e: Event) => e.stopPropagation() },
    h('h2', {}, `Imported ${name}`),
    h('p', {}, `${storeys} storey${storeys === 1 ? '' : 's'} · length unit ${unit === 1 ? 'm' : unit === 0.001 ? 'mm' : `${unit} m`}`),
    h('p', {}, h('b', {}, 'Imported: '), got || 'nothing'),
    skipped ? h('p', { class: 'muted' }, h('b', {}, 'Not imported (no matching AFAD element): '), skipped) : null,
    warnings.length ? h('ul', { class: 'muted' }, ...warnings.slice(0, 8).map((w) => h('li', {}, w))) : null,
    h('p', { class: 'muted' }, 'Elements are fitted to editable AFAD walls, columns, beams, slabs, openings, rooms and ducts/pipes. Check sloped or curved geometry.'),
    h('div', { class: 'actions' }, h('button', { class: 'btn primary', onclick: () => box.remove() }, 'OK'))));
  box.addEventListener('click', () => box.remove());
  document.body.append(box);
}

$('filemenu').append(
  h('button', { class: 'btn', onclick: file.newProject }, 'New'),
  h('button', { class: 'btn', onclick: file.open }, 'Open'),
  h('button', { class: 'btn', onclick: file.save, title: 'Ctrl+S' }, 'Save'),
  h('button', { class: 'btn', onclick: file.importIFC, title: 'Open an IFC 2x3 / IFC4 model (Revit, ArchiCAD, Tekla…) as editable elements' }, 'Import IFC'),
  h('button', { class: 'btn', onclick: file.exportIFC, title: 'Export the model as IFC4' }, 'Export IFC'),
  h('button', { class: 'btn primary', onclick: file.publish, title: 'Plans, elevations, sections and sheets → PDF / DXF / DWG (Ctrl+P)' }, 'Publish…'),
  h('button', { class: 'btn', onclick: file.generate, title: 'Parametric building generator' }, 'Generate…'),
);

const nameInput = $<HTMLInputElement>('projectName');
const syncName = () => (nameInput.value = store.project.name);
nameInput.addEventListener('change', () => store.transact((p) => (p.name = nameInput.value || 'Untitled')));
store.on('model', syncName);
syncName();

$('themeBtn').addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  localStorage.setItem('afad-bim:theme', next);
  store.emit('view');
});

// ---------- panels ----------

mountRibbon($('ribbon'), store, plan, actions);
const browser = mountBrowser($('browser'), store, { focus, setMode, exportBCF: (issues) => file.exportBCF(issues) });
mountProperties($('props'), store);
const schedules = mountSchedules($('schedulePanel'), store, { focus, phase: (m) => viewer.setPhase(m) });
schedules.toggle(false);

// plan overlay tools
$('planTools').append(
  h('button', { title: 'Zoom to fit (ZE)', onclick: () => plan.zoomExtents(), html: `${ICONS.fit}<span>Fit</span>` }),
);

// 3D overlay tools
const sectionPanel = $('sectionPanel');
const renderViewTools = () => {
  const toggle = (key: 'xray' | 'upToActive' | 'section' | 'grids', iconKey: string, label: string, title: string) =>
    h('button', {
      class: viewer.opts[key] ? 'on' : '',
      title,
      onclick: () => {
        viewer.setOption(key, !viewer.opts[key]);
        sectionPanel.hidden = !viewer.opts.section;
        renderViewTools();
      },
      html: `${ICONS[iconKey]}<span>${label}</span>`,
    });
  $('viewTools').replaceChildren(
    h('button', { title: 'Home view', onclick: () => viewer.home(), html: `${ICONS.home}<span>Home</span>` }),
    h('button', { title: 'Top view', onclick: () => viewer.top(), html: `${ICONS.layers}<span>Top</span>` }),
    toggle('section', 'box', 'Section box', 'Clip the model with a section box'),
    toggle('upToActive', 'levelUp', '≤ Level', 'Show only levels up to the active floor plan'),
    toggle('xray', 'xray', 'X-ray', 'See-through materials'),
    toggle('grids', 'grid', 'Grids', 'Show grid lines'),
    h('button', { title: 'Save a PNG of the 3D view', onclick: file.screenshot, html: `${ICONS.camera}` }),
  );
};
renderViewTools();

const renderSectionPanel = () => {
  const row = (axis: 'x' | 'y' | 'z', label: string) => {
    const mk = (i: 0 | 1) =>
      h('input', {
        type: 'range', min: 0, max: 100, value: viewer.section[axis][i] * 100,
        oninput: (e: Event) => {
          const v = Number((e.target as HTMLInputElement).value) / 100;
          const r = viewer.section[axis];
          if (i === 0) r[0] = Math.min(v, r[1] - 0.01);
          else r[1] = Math.max(v, r[0] + 0.01);
          viewer.applySection();
        },
      });
    return h('div', { class: 'range-row' }, h('span', {}, label), mk(0), mk(1));
  };
  sectionPanel.replaceChildren(
    h('h4', {}, 'Section box'),
    row('x', 'X'),
    row('y', 'Y'),
    row('z', 'Z'),
    h('button', {
      class: 'btn small',
      onclick: () => {
        viewer.section = { x: [0, 1], y: [0, 1], z: [0, 1] };
        viewer.applySection();
        renderSectionPanel();
      },
    }, 'Reset'),
    h('button', {
      class: 'btn small', style: { marginLeft: '6px' }, title: 'Cut just above the active level',
      onclick: () => {
        const b = viewer.bounds;
        const lvl = store.activeLevel;
        const span = b.max.y - b.min.y + 1;
        viewer.section.z = [0, Math.min(1, Math.max(0.02, (lvl.elevation + 1.2 - (b.min.y - 0.5)) / span))];
        viewer.applySection();
        renderSectionPanel();
      },
    }, 'Cut at level'),
  );
};
renderSectionPanel();

// ---------- status bar ----------

const statusEl = $('status');
let lastStatus: PlanStatus = { x: 0, y: 0, hint: '' };
let saveState = recovered ? `Recovered draft from ${new Date(recovered.savedAt).toLocaleTimeString()}` : 'Draft autosave on';
const renderStatus = () => {
  const s = lastStatus;
  statusEl.replaceChildren(
    h('span', { class: 'hint' }, s.hint),
    h('span', { class: 'sp' }),
    s.snap ? h('span', { style: { color: 'var(--plan-annot)' } }, s.snap) : '',
    h('span', {}, `X ${s.x.toFixed(3)}  Y ${s.y.toFixed(3)}`),
    h('span', {}, `${store.activeLevel?.name ?? ''} (${(store.activeLevel?.elevation ?? 0).toFixed(2)} m)`),
    h('span', {}, store.selection.size ? `${store.selection.size} selected` : `${store.project.elements.length} elements`),
    h('span', {}, saveState),
  );
};
plan.onStatus = (s) => {
  lastStatus = s;
  renderStatus();
};
store.on('selection', renderStatus);

const renderTitles = () => {
  const l = store.activeLevel;
  $('planTitle').textContent = `Floor Plan: ${l?.name ?? ''}`;
  $('planHint').textContent = l ? `${l.elevation >= 0 ? '+' : ''}${l.elevation.toFixed(2)} m` : '';
  renderStatus();
};
store.on('view', renderTitles);
store.on('model', renderTitles);
renderTitles();

// Autosave: a crash-recovery draft written shortly after every change.
store.on(
  'model',
  debounce(() => {
    autosave(store.project);
    saveState = `Draft saved ${new Date().toLocaleTimeString()}`;
    renderStatus();
  }, 600),
);
window.addEventListener('beforeunload', () => autosave(store.project));

// ---------- command palette ----------

const tools: [ToolId, string][] = [['select', 'Modify / Select'], ['measure', 'Measure'], ['section', 'Section line'], ['wall', 'Wall'], ['door', 'Door'], ['window', 'Window'], ['slab', 'Floor'], ['room', 'Room'], ['column', 'Structural column'], ['beam', 'Beam'], ['mep', 'Duct / pipe'], ['grid', 'Grid']];
const keyFor = (t: ToolId) => Object.entries(TOOL_SHORTCUTS).find(([, v]) => v === t)?.[0];

const commands = (): Command[] => [
  ...tools.map(([t, label]) => ({ id: `tool:${t}`, title: label, group: 'Tool', icon: ICONS[t], keys: keyFor(t), run: () => store.setTool(t) })),
  ...store.sortedLevels().map((l) => ({ id: `lvl:${l.id}`, title: `Go to floor plan ${l.name}`, group: 'View', icon: ICONS.layers, run: () => store.setActiveLevel(l.id) })),
  { id: 'mode:plan', title: 'Show floor plan only', group: 'View', run: () => setMode('plan') },
  { id: 'mode:split', title: 'Show plan + 3D side by side', group: 'View', run: () => setMode('split') },
  { id: 'mode:3d', title: 'Show 3D view only', group: 'View', icon: ICONS.box, run: () => setMode('3d') },
  { id: 'zoom', title: 'Zoom to fit', group: 'View', icon: ICONS.fit, keys: 'ZE', run: () => { plan.zoomExtents(); viewer.home(); } },
  { id: 'section', title: 'Toggle section box', group: 'View', icon: ICONS.box, run: () => { viewer.setOption('section', !viewer.opts.section); sectionPanel.hidden = !viewer.opts.section; renderViewTools(); } },
  { id: 'xray', title: 'Toggle X-ray', group: 'View', icon: ICONS.xray, run: () => { viewer.setOption('xray', !viewer.opts.xray); renderViewTools(); } },
  { id: 'theme', title: 'Toggle light / dark theme', group: 'View', run: () => $('themeBtn').click() },
  { id: 'sched', title: 'Show schedules & 5D cost', group: 'View', icon: ICONS.table, run: () => schedules.toggle(true) },
  { id: 'coord', title: 'Run clash detection', group: 'Coordinate', run: () => browser.showTab('coord') },
  { id: 'lib', title: 'Open family library', group: 'View', run: () => browser.showTab('library') },
  { id: 'undo', title: 'Undo', group: 'Edit', icon: ICONS.undo, keys: 'Ctrl Z', run: () => store.undo() },
  { id: 'redo', title: 'Redo', group: 'Edit', icon: ICONS.redo, keys: 'Ctrl Y', run: () => store.redo() },
  { id: 'all', title: 'Select all on level', group: 'Edit', keys: 'Ctrl A', run: actions.selectAll },
  { id: 'dup', title: 'Duplicate selection', group: 'Edit', icon: ICONS.copy, keys: 'Ctrl D', run: actions.duplicateSelection },
  { id: 'rot', title: 'Rotate / flip selection', group: 'Edit', icon: ICONS.rotate, keys: 'Space', run: actions.rotateSelection },
  { id: 'del', title: 'Delete selection', group: 'Edit', icon: ICONS.trash, keys: 'Del', run: actions.deleteSelection },
  { id: 'new', title: 'New project', group: 'File', run: file.newProject },
  { id: 'open', title: 'Open project…', group: 'File', run: file.open },
  { id: 'save', title: 'Save project', group: 'File', keys: 'Ctrl S', run: file.save },
  { id: 'ifc', title: 'Export IFC4', group: 'File', run: file.exportIFC },
  { id: 'importifc', title: 'Import IFC model', group: 'File', run: () => file.importIFC() },
  { id: 'bcf', title: 'Export clashes & issues as BCF 2.1', group: 'Coordinate', run: () => file.exportBCF() },
  { id: 'xlsx', title: 'Export schedules, BOQ and OTTV to Excel (.xlsx)', group: 'File', run: () => exportXLSX(store) },
  { id: 'importcad', title: 'Import CAD (DXF) underlay', group: 'File', run: () => file.importCAD() },
  { id: 'publish', title: 'Publish drawings (PDF / DXF / DWG sheets)', group: 'File', run: file.publish },
  { id: 'dxf', title: 'Export current floor plan DXF', group: 'File', run: file.exportDXF },
  { id: 'png', title: 'Save 3D screenshot (PNG)', group: 'File', icon: ICONS.camera, run: file.screenshot },
  { id: 'gen', title: 'Generate building…', group: 'Model', icon: ICONS.sparkle, run: file.generate },
  { id: 'demo', title: 'Load demo office building', group: 'Model', icon: ICONS.sparkle, run: () => generate({ name: 'AFAD Demo Office' }) },
];

const nums = (parts: string[]) => parts.map(Number);
const allFinite = (a: number[]) => a.length > 0 && a.every(Number.isFinite);
const scripts: ScriptCommand[] = [
  {
    usage: 'wall x1 y1 x2 y2 …',
    parse(t) {
      const m = t.match(/^wall\s+(.+)$/i);
      if (!m) return null;
      const n = nums(m[1].trim().split(/[\s,]+/));
      if (n.length < 4 || n.length % 2 || !allFinite(n)) return null;
      const pts: Vec2[] = [];
      for (let i = 0; i < n.length; i += 2) pts.push({ x: n[i], y: n[i + 1] });
      return {
        label: `Draw ${pts.length - 1} wall(s) on ${store.activeLevel.name}`,
        run: () => store.transact((p) => {
          for (let i = 1; i < pts.length; i++) p.elements.push(makeWall(store.activeLevel, store.activeType.wall, pts[i - 1], pts[i], store.nextMark('wall')));
        }),
      };
    },
  },
  {
    usage: 'rect x y width depth',
    parse(t) {
      const m = t.match(/^rect\s+(.+)$/i);
      if (!m) return null;
      const n = nums(m[1].trim().split(/[\s,]+/));
      if (n.length !== 4 || !allFinite(n) || n[2] <= 0 || n[3] <= 0) return null;
      const [x, y, w, d] = n;
      const pts = [{ x, y }, { x: x + w, y }, { x: x + w, y: y + d }, { x, y: y + d }];
      return {
        label: `Draw a ${w} × ${d} m room enclosed by walls`,
        run: () => store.transact((p) => {
          for (let i = 0; i < 4; i++) p.elements.push(makeWall(store.activeLevel, store.activeType.wall, pts[i], pts[(i + 1) % 4], store.nextMark('wall')));
          p.elements.push(makeRoom(store.activeLevel, pts, 'Room', ''));
        }),
      };
    },
  },
  {
    usage: 'column x y',
    parse(t) {
      const m = t.match(/^col(?:umn)?\s+(-?[\d.]+)[\s,]+(-?[\d.]+)$/i);
      if (!m) return null;
      const [x, y] = nums([m[1], m[2]]);
      if (!allFinite([x, y])) return null;
      return { label: `Place column at (${x}, ${y})`, run: () => store.transact((p) => p.elements.push(makeColumn(store.activeLevel, store.activeType.column, { x, y }, store.nextMark('column')))) };
    },
  },
  {
    usage: 'beam x1 y1 x2 y2',
    parse(t) {
      const m = t.match(/^beam\s+(.+)$/i);
      if (!m) return null;
      const n = nums(m[1].trim().split(/[\s,]+/));
      if (n.length !== 4 || !allFinite(n)) return null;
      return { label: `Draw beam (${n[0]}, ${n[1]}) → (${n[2]}, ${n[3]})`, run: () => store.transact((p) => p.elements.push(makeBeam(store.activeLevel, store.activeType.beam, { x: n[0], y: n[1] }, { x: n[2], y: n[3] }, store.nextMark('beam')))) };
    },
  },
  {
    usage: 'grid A x1 y1 x2 y2',
    parse(t) {
      const m = t.match(/^grid\s+(\S+)\s+(.+)$/i);
      if (!m) return null;
      const n = nums(m[2].trim().split(/[\s,]+/));
      if (n.length !== 4 || !allFinite(n)) return null;
      return { label: `Add grid ${m[1]}`, run: () => store.transact((p) => p.elements.push(makeGrid({ x: n[0], y: n[1] }, { x: n[2], y: n[3] }, m[1]))) };
    },
  },
  {
    usage: 'level NAME elevation',
    parse(t) {
      const m = t.match(/^level\s+(\S+)\s+(-?[\d.]+)(?:\s+([\d.]+))?$/i);
      if (!m) return null;
      const elev = Number(m[2]);
      const ht = m[3] ? Number(m[3]) : 3.6;
      if (!allFinite([elev, ht])) return null;
      return { label: `Add level ${m[1]} at ${elev} m`, run: () => store.setActiveLevel(store.addLevel(m[1], elev, ht).id) };
    },
  },
  {
    usage: 'select wall|column|…',
    parse(t) {
      const m = t.match(/^select\s+(\w+?)s?$/i);
      if (!m) return null;
      const kind = (Object.keys(KIND_LABEL) as Kind[]).find((k) => k === m[1].toLowerCase() || KIND_LABEL[k].toLowerCase() === m[1].toLowerCase());
      if (!kind) return null;
      return { label: `Select all ${KIND_LABEL[kind].toLowerCase()}s on ${store.activeLevel.name}`, run: () => store.select(store.project.elements.filter((e) => e.kind === kind && (kind === 'grid' || e.levelId === store.activeLevelId)).map((e) => e.id)) };
    },
  },
  {
    usage: 'generate bx by sx sy storeys',
    parse(t) {
      const m = t.match(/^gen(?:erate)?((?:\s+[\d.]+){0,5})$/i);
      if (!m) return null;
      const [bx, by, sx, sy, st] = nums(m[1].trim() ? m[1].trim().split(/\s+/) : []);
      return {
        label: `Generate building ${bx ?? 4}×${by ?? 3} bays, ${st ?? 3} storeys (replaces the model)`,
        run: () => {
          if (store.dirty && !confirm('Replace the current model with a generated building?')) return;
          generate({ baysX: bx, baysY: by, spanX: sx, spanY: sy, storeys: st });
        },
      };
    },
  },
];

const palette = mountPalette($('palette'), commands, scripts);
$('paletteBtn').addEventListener('click', () => palette.open());

// ---------- keyboard ----------

let keyBuf = '';
let keyTimer = 0;
window.addEventListener('keydown', (e) => {
  const target = e.target as HTMLElement;
  const typing = target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA';
  const mod = e.ctrlKey || e.metaKey;
  if (document.querySelector('.publish-overlay')) return;
  if (mod && e.key.toLowerCase() === 'p') {
    e.preventDefault();
    file.publish();
    return;
  }
  if (mod && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    palette.open();
    return;
  }
  if (typing) {
    if (e.key === 'Escape') target.blur();
    return;
  }
  if (mod) {
    const k = e.key.toLowerCase();
    if (k === 'z' && !e.shiftKey) store.undo();
    else if (k === 'y' || (k === 'z' && e.shiftKey)) store.redo();
    else if (k === 's') file.save();
    else if (k === 'd') actions.duplicateSelection();
    else if (k === 'a') actions.selectAll();
    else return;
    e.preventDefault();
    return;
  }
  if (plan.handleKey(e)) {
    e.preventDefault();
    return;
  }
  if (e.key === 'Escape') {
    if (plan.cancel()) return;
    if (store.tool !== 'select') store.setTool('select');
    else store.clearSelection();
    return;
  }
  if (e.key === 'Delete' || e.key === 'Backspace') {
    actions.deleteSelection();
    e.preventDefault();
    return;
  }
  if (e.key === ' ') {
    actions.rotateSelection();
    e.preventDefault();
    return;
  }
  if (/^[a-zA-Z]$/.test(e.key)) {
    keyBuf += e.key.toUpperCase();
    clearTimeout(keyTimer);
    keyTimer = window.setTimeout(() => (keyBuf = ''), 900);
    if (keyBuf.length >= 2) {
      const code = keyBuf.slice(-2);
      keyBuf = '';
      if (TOOL_SHORTCUTS[code]) store.setTool(TOOL_SHORTCUTS[code]);
      else if (code === 'ZE' || code === 'ZF') {
        plan.zoomExtents();
        viewer.home();
      }
    }
  }
});
window.addEventListener('keyup', (e) => plan.handleKeyUp(e));

// ---------- scripting API (for the browser console / automation) ----------

declare global {
  interface Window {
    afad: unknown;
  }
}
window.afad = {
  store,
  plan,
  viewer,
  exportIFC: () => exportIFC(store.project),
  importIFC: (text: string) => {
    const r = importIFC(text);
    store.setProject(r.project);
    return r.report;
  },
  exportDXF: (levelId = store.activeLevelId) => exportDXF(store.project, levelId),
  exportBCF: () => file.exportBCF(),
  ottv: () => computeOTTV(store.project),
  publish: () => file.publish(),
  elementCenter: (id: string) => {
    const el = store.get(id);
    return el ? elementCenter(el, store.project) : null;
  },
  run: (cmd: string) => {
    for (const s of scripts) {
      const m = s.parse(cmd.trim());
      if (m) {
        m.run();
        return m.label;
      }
    }
    throw new Error(`Unknown command: ${cmd}`);
  },
};

requestAnimationFrame(() => {
  plan.resize();
  plan.zoomExtents();
  if (recovered) toast('Recovered your last session');
});
