import { defaultFamily, familyById } from './families';
import { clampOpeningT, openingsOf } from './geometry';
import type { Element, Kind, Level, Project, ToolId } from './types';

export type Topic = 'model' | 'selection' | 'view';

export const uid = (): string => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

/**
 * Central application state. Mutations go through `transact`, which takes an
 * undo snapshot first, so every edit is undoable.
 */
export class Store {
  project: Project;
  selection = new Set<string>();
  activeLevelId: string;
  tool: ToolId = 'select';
  activeType: Record<Kind, string>;
  /** Set while an edit is in progress (dragging) to avoid extra snapshots. */
  private undoStack: string[] = [];
  private redoStack: string[] = [];
  private subs = new Map<Topic, Set<() => void>>();
  dirty = false;

  constructor(project: Project) {
    this.project = project;
    this.activeLevelId = project.levels[0]?.id ?? '';
    const kinds: Kind[] = ['wall', 'column', 'beam', 'slab', 'door', 'window', 'room', 'grid', 'mep'];
    this.activeType = Object.fromEntries(kinds.map((k) => [k, defaultFamily(k).id])) as Record<Kind, string>;
  }

  on(topic: Topic, fn: () => void): () => void {
    if (!this.subs.has(topic)) this.subs.set(topic, new Set());
    this.subs.get(topic)!.add(fn);
    return () => this.subs.get(topic)!.delete(fn);
  }

  emit(...topics: Topic[]): void {
    for (const t of topics) this.subs.get(t)?.forEach((fn) => fn());
  }

  // ---------- history ----------

  checkpoint(): void {
    this.undoStack.push(JSON.stringify(this.project));
    if (this.undoStack.length > 150) this.undoStack.shift();
    this.redoStack = [];
    this.dirty = true;
  }

  transact(fn: (p: Project) => void): void {
    this.checkpoint();
    fn(this.project);
    this.emit('model');
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  undo(): void {
    const prev = this.undoStack.pop();
    if (!prev) return;
    this.redoStack.push(JSON.stringify(this.project));
    this.restore(prev);
  }

  redo(): void {
    const next = this.redoStack.pop();
    if (!next) return;
    this.undoStack.push(JSON.stringify(this.project));
    this.restore(next);
  }

  private restore(json: string): void {
    this.project = JSON.parse(json);
    this.pruneSelection();
    if (!this.level(this.activeLevelId)) this.activeLevelId = this.project.levels[0]?.id ?? '';
    this.dirty = true;
    this.emit('model', 'selection', 'view');
  }

  setProject(p: Project): void {
    this.project = p;
    this.undoStack = [];
    this.redoStack = [];
    this.selection.clear();
    this.activeLevelId = p.levels[0]?.id ?? '';
    this.dirty = false;
    this.emit('model', 'selection', 'view');
  }

  // ---------- queries ----------

  get(id: string): Element | undefined {
    return this.project.elements.find((e) => e.id === id);
  }

  level(id: string): Level | undefined {
    return this.project.levels.find((l) => l.id === id);
  }

  get activeLevel(): Level {
    return this.level(this.activeLevelId) ?? this.project.levels[0];
  }

  sortedLevels(): Level[] {
    return [...this.project.levels].sort((a, b) => a.elevation - b.elevation);
  }

  levelBelow(id: string): Level | undefined {
    const ls = this.sortedLevels();
    const i = ls.findIndex((l) => l.id === id);
    return i > 0 ? ls[i - 1] : undefined;
  }

  selected(): Element[] {
    return [...this.selection].map((id) => this.get(id)).filter((e): e is Element => !!e);
  }

  nextMark(kind: Kind): string {
    const prefix: Record<Kind, string> = { wall: 'W', column: 'C', beam: 'B', slab: 'F', door: 'D', window: 'WN', room: '', grid: '', mep: 'M' };
    const n = this.project.elements.filter((e) => e.kind === kind).length + 1;
    return prefix[kind] ? `${prefix[kind]}${String(n).padStart(2, '0')}` : '';
  }

  // ---------- mutations ----------

  select(ids: string[], additive = false): void {
    if (!additive) this.selection.clear();
    for (const id of ids) {
      if (additive && this.selection.has(id)) this.selection.delete(id);
      else this.selection.add(id);
    }
    this.emit('selection');
  }

  clearSelection(): void {
    if (this.selection.size === 0) return;
    this.selection.clear();
    this.emit('selection');
  }

  pruneSelection(): void {
    for (const id of [...this.selection]) if (!this.get(id)) this.selection.delete(id);
  }

  setTool(tool: ToolId): void {
    this.tool = tool;
    this.emit('view');
  }

  setActiveLevel(id: string): void {
    if (!this.level(id)) return;
    this.activeLevelId = id;
    this.emit('view');
  }

  /** Removes elements together with the openings they host. */
  remove(ids: string[]): void {
    if (ids.length === 0) return;
    const kill = new Set(ids);
    for (const id of ids) for (const op of openingsOf(this.project, id)) kill.add(op.id);
    this.transact((p) => {
      p.elements = p.elements.filter((e) => !kill.has(e.id));
    });
    this.pruneSelection();
    this.emit('selection');
  }

  /** Applies a family type to an element, copying its default parameters. */
  applyType(el: Element, familyId: string): void {
    const fam = familyById(familyId);
    if (!fam || fam.kind !== el.kind) return;
    el.familyId = familyId;
    Object.assign(el, fam.params);
    if (el.kind === 'door' || el.kind === 'window') {
      const host = this.get(el.hostId);
      if (host && host.kind === 'wall') el.t = clampOpeningT(el.t, el.width, host);
    }
  }

  addLevel(name: string, elevation: number, height: number): Level {
    const lvl: Level = { id: uid(), name, elevation, height };
    this.transact((p) => p.levels.push(lvl));
    this.emit('view');
    return lvl;
  }

  /** Copies every element (except grids) on a level to another level. */
  copyLevelElements(fromId: string, toId: string): number {
    const src = this.project.elements.filter((e) => e.levelId === fromId && e.kind !== 'grid');
    const idMap = new Map<string, string>();
    for (const e of src) idMap.set(e.id, uid());
    const copies = src.map((e) => {
      const c = JSON.parse(JSON.stringify(e)) as Element;
      c.id = idMap.get(e.id)!;
      c.levelId = toId;
      if (c.kind === 'door' || c.kind === 'window') c.hostId = idMap.get(c.hostId) ?? c.hostId;
      return c;
    });
    this.transact((p) => p.elements.push(...copies));
    return copies.length;
  }
}
