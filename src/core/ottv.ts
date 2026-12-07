// Overall Thermal Transfer Value (OTTV) of the building envelope, following the
// MS 1525 method used in Malaysia:
//
//   OTTV_i = 15·α·(1 − WWR)·Uw  +  6·WWR·Uf  +  194·CF·WWR·SC      [W/m²]
//   OTTV   = Σ(A_i · OTTV_i) / Σ A_i                                 (limit 50 W/m²)
//
// computed per facade orientation. Exterior walls are found automatically:
// a wall is exterior when exactly one side of it lies inside the floor plate.
// The correction factors and limit are editable defaults: check them against
// the edition of MS 1525 that applies to your project.

import { openingsOf, pointInPolygon, wallLength } from './geometry';
import type { OttvSettings, Project, Vec2, Wall } from './types';

export const ORIENTATIONS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;
export type Orientation = (typeof ORIENTATIONS)[number];

/** Solar correction factors for vertical surfaces (MS 1525 table; verify for your edition). */
export const DEFAULT_CF: Record<Orientation, number> = { N: 0.9, NE: 1.09, E: 1.23, SE: 1.13, S: 0.92, SW: 0.9, W: 0.94, NW: 0.9 };
export const OTTV_LIMIT = 50;

export const DEFAULT_OTTV: OttvSettings = { uWall: 2.0, uGlass: 5.7, sc: 0.8, alpha: 0.6, northDeg: 0 };

export function ottvSettings(project: Project): OttvSettings {
  return { ...DEFAULT_OTTV, ...(project.ottv ?? {}) };
}

export interface FacadeWall {
  wall: Wall;
  orientation: Orientation;
  gross: number;
  glazing: number;
  /** Outward unit normal in plan. */
  normal: Vec2;
}

export interface OttvRow {
  orientation: Orientation;
  cf: number;
  gross: number;
  glazing: number;
  wwr: number;
  ottv: number;
  walls: number;
}

export interface OttvResult {
  rows: OttvRow[];
  gross: number;
  glazing: number;
  wwr: number;
  ottv: number;
  limit: number;
  pass: boolean;
  settings: OttvSettings;
  facade: FacadeWall[];
}

/** Floor plates of a level: slabs on it (or the level below it), else rooms. */
function plates(project: Project, levelId: string): Vec2[][] {
  const levels = [...project.levels].sort((a, b) => a.elevation - b.elevation);
  const i = levels.findIndex((l) => l.id === levelId);
  const on = (id: string | undefined, k: 'slab' | 'room') =>
    project.elements.flatMap((e) => (e.levelId === id && e.kind === k ? [e.points] : []));
  let polys = on(levelId, 'slab');
  if (!polys.length) polys = on(levels[i + 1]?.id, 'slab');
  if (!polys.length) polys = on(levelId, 'room');
  return polys;
}

export function orientationOf(normal: Vec2, northDeg: number): Orientation {
  // bearing of the normal measured clockwise from true north
  const planBearing = (Math.atan2(normal.x, normal.y) * 180) / Math.PI;
  const b = (((planBearing - northDeg) % 360) + 360) % 360;
  return ORIENTATIONS[Math.round(b / 45) % 8];
}

export function facadeWalls(project: Project, settings = ottvSettings(project)): FacadeWall[] {
  const out: FacadeWall[] = [];
  const plateCache = new Map<string, Vec2[][]>();
  for (const e of project.elements) {
    if (e.kind !== 'wall') continue;
    const L = wallLength(e);
    if (L < 0.05) continue;
    let polys = plateCache.get(e.levelId);
    if (!polys) plateCache.set(e.levelId, (polys = plates(project, e.levelId)));
    if (!polys.length) continue;
    const u = { x: (e.b.x - e.a.x) / L, y: (e.b.y - e.a.y) / L };
    const n = { x: -u.y, y: u.x };
    const m = { x: (e.a.x + e.b.x) / 2, y: (e.a.y + e.b.y) / 2 };
    const off = e.thickness / 2 + 0.25;
    const inside = (s: number) => polys!.some((p) => pointInPolygon({ x: m.x + n.x * off * s, y: m.y + n.y * off * s }, p));
    const left = inside(1);
    const right = inside(-1);
    if (left === right) continue;
    const normal = left ? { x: -n.x, y: -n.y } : n;
    const gross = L * e.height;
    const glazing = e.material === 'glass'
      ? gross
      : openingsOf(project, e.id).reduce((s, o) => s + (o.kind === 'window' || o.familyId.includes('sliding') ? o.width * o.height : 0), 0);
    out.push({ wall: e, orientation: orientationOf(normal, settings.northDeg), gross, glazing: Math.min(glazing, gross), normal });
  }
  return out;
}

export function ottvFor(wwr: number, cf: number, s: OttvSettings): number {
  return 15 * s.alpha * (1 - wwr) * s.uWall + 6 * wwr * s.uGlass + 194 * cf * wwr * s.sc;
}

export function computeOTTV(project: Project): OttvResult {
  const settings = ottvSettings(project);
  const facade = facadeWalls(project, settings);
  const rows: OttvRow[] = [];
  for (const o of ORIENTATIONS) {
    const ws = facade.filter((f) => f.orientation === o);
    if (!ws.length) continue;
    const gross = ws.reduce((s, f) => s + f.gross, 0);
    const glazing = ws.reduce((s, f) => s + f.glazing, 0);
    const wwr = gross > 0 ? glazing / gross : 0;
    rows.push({ orientation: o, cf: DEFAULT_CF[o], gross, glazing, wwr, ottv: ottvFor(wwr, DEFAULT_CF[o], settings), walls: ws.length });
  }
  const gross = rows.reduce((s, r) => s + r.gross, 0);
  const glazing = rows.reduce((s, r) => s + r.glazing, 0);
  const ottv = gross > 0 ? rows.reduce((s, r) => s + r.gross * r.ottv, 0) / gross : 0;
  return { rows, gross, glazing, wwr: gross ? glazing / gross : 0, ottv, limit: OTTV_LIMIT, pass: ottv <= OTTV_LIMIT, settings, facade };
}
