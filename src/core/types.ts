// Core BIM data model. All lengths are in metres; plan coordinates are (x, y),
// elevations are measured upward (z). Every building element lives on a Level.

export interface Vec2 {
  x: number;
  y: number;
}

export type Kind = 'wall' | 'column' | 'beam' | 'slab' | 'door' | 'window' | 'room' | 'grid' | 'mep';

export type Discipline = 'Architecture' | 'Structure' | 'MEP' | 'Annotation';

export interface Level {
  id: string;
  name: string;
  /** Elevation of the finished floor, in metres. */
  elevation: number;
  /** Floor-to-floor height; walls and columns default to this. */
  height: number;
}

interface BaseElement {
  id: string;
  kind: Kind;
  levelId: string;
  /** Family type this instance was placed from (see families.ts). */
  familyId: string;
  mark: string;
  comments: string;
}

export interface Wall extends BaseElement {
  kind: 'wall';
  a: Vec2;
  b: Vec2;
  thickness: number;
  height: number;
  baseOffset: number;
  material: string;
}

export interface Column extends BaseElement {
  kind: 'column';
  pos: Vec2;
  width: number;
  depth: number;
  height: number;
  /** Rotation in degrees, counter-clockwise. */
  rotation: number;
  shape: 'rect' | 'round';
  material: string;
}

export interface Beam extends BaseElement {
  kind: 'beam';
  a: Vec2;
  b: Vec2;
  width: number;
  depth: number;
  /** Top of beam, measured from the level elevation. */
  topOffset: number;
  material: string;
}

export interface Slab extends BaseElement {
  kind: 'slab';
  points: Vec2[];
  thickness: number;
  /** Top of slab, measured from the level elevation. */
  offset: number;
  material: string;
}

interface OpeningBase extends BaseElement {
  /** The wall that hosts this opening. */
  hostId: string;
  /** Position of the opening centre along the host wall, 0..1. */
  t: number;
  width: number;
  height: number;
  sill: number;
  /** Door swing / window side flip. */
  flip: boolean;
}

export interface Door extends OpeningBase {
  kind: 'door';
}

export interface Window extends OpeningBase {
  kind: 'window';
}

export type Opening = Door | Window;

export interface Room extends BaseElement {
  kind: 'room';
  points: Vec2[];
  name: string;
  number: string;
}

export interface Grid extends BaseElement {
  kind: 'grid';
  a: Vec2;
  b: Vec2;
  label: string;
}

/** Duct or pipe segment (MEP). */
export interface Mep extends BaseElement {
  kind: 'mep';
  a: Vec2;
  b: Vec2;
  service: 'duct' | 'pipe';
  shape: 'rect' | 'round';
  /** Width (or diameter when round), metres. */
  width: number;
  /** Height (equal to width when round), metres. */
  height: number;
  /** Centreline height above the level, metres. */
  offset: number;
  /** System name, e.g. Supply Air, Domestic Cold Water. */
  system: string;
}

export type Element = Wall | Column | Beam | Slab | Door | Window | Room | Grid | Mep;

export type CostUnit = 'm3' | 'm2' | 'kg';

export interface Material {
  id: string;
  name: string;
  color: string;
  /** Unit the material is measured in for cost (5D). */
  unit: CostUnit;
  rate: number;
  /** kg/m3, used when unit is kg. */
  density?: number;
}

export interface Project {
  version: 1;
  name: string;
  currency: string;
  levels: Level[];
  elements: Element[];
  materials: Record<string, Material>;
  /** Unit-cost overrides for counted families (doors, windows). */
  familyRates: Record<string, number>;
  /** Title-block and publishing details. */
  meta?: ProjectMeta;
  /** OTTV envelope settings (MS 1525). */
  ottv?: Partial<OttvSettings>;
  /** User section lines (when absent, two default sections are generated). */
  sections?: SectionLine[];
  /** Imported CAD drawings shown under a level's plan for tracing. */
  underlays?: Underlay[];
  /** Default reinforcement detailing rules for the bar bending schedule. */
  rebar?: Partial<RebarSettings>;
  /** Survey points and the building pad for cut/fill. */
  terrain?: Terrain;
  /** 4D construction programme settings. */
  programme?: Partial<ProgrammeSettings>;
}

export interface RebarSettings {
  /** Nominal cover (m). */
  coverColumn: number;
  coverBeam: number;
  coverSlab: number;
  /** Column main bar diameter (mm) and minimum count; more bars are added on long faces. */
  colBar: number;
  colMinBars: number;
  colLink: number;
  colLinkSpacing: number;
  beamTop: number;
  beamTopN: number;
  beamBot: number;
  beamBotN: number;
  beamLink: number;
  beamLinkSpacing: number;
  slabBar: number;
  slabSpacing: number;
  slabTopBar: number;
  slabTopSpacing: number;
  /** Lap length in bar diameters. */
  lapFactor: number;
  /** Longest stock bar (m). */
  stockLength: number;
}

export interface TerrainPoint {
  x: number;
  y: number;
  /** Elevation relative to the project datum (m). */
  z: number;
}

export interface Terrain {
  points: TerrainPoint[];
  /** Formation (pad) level relative to the datum. */
  padLevel: number;
  /** Pad extends this far past the building footprint (m). */
  padMargin: number;
  contourInterval: number;
  visible: boolean;
}

export interface ProgrammeSettings {
  /** ISO date (yyyy-mm-dd) of the first working day. */
  start: string;
  /** Working days per week (5 or 6). */
  workdays: number;
  /** Productivity multiplier: >1 = faster crews. */
  productivity: number;
}

export interface SectionLine {
  id: string;
  label: string;
  /** Looks to the left of a→b. */
  a: Vec2;
  b: Vec2;
}

export interface UnderlayPath {
  /** Flat x,y list in metres. */
  pts: number[];
  closed?: boolean;
}

export interface UnderlayText {
  x: number;
  y: number;
  h: number;
  rot: number;
  s: string;
}

export interface Underlay {
  id: string;
  name: string;
  levelId: string;
  visible: boolean;
  paths: UnderlayPath[];
  texts: UnderlayText[];
}

export interface ProjectMeta {
  firm?: string;
  client?: string;
  drawnBy?: string;
  checkedBy?: string;
  revision?: string;
  prefix?: string;
}

export interface OttvSettings {
  /** Opaque wall U-value W/m²K. */
  uWall: number;
  /** Fenestration U-value W/m²K. */
  uGlass: number;
  /** Shading coefficient of glass × external shading. */
  sc: number;
  /** Solar absorptivity of wall surface. */
  alpha: number;
  /** Building rotation: degrees from plan +Y to true north (clockwise). */
  northDeg: number;
}

export type ToolId = 'select' | 'measure' | 'section' | Kind;
