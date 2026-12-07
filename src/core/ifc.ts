// IFC4 (ISO 10303-21 / STEP physical file) exporter.
// Walls, columns, beams and slabs are written as extruded solids, openings as
// IfcOpeningElement voids filled by IfcDoor / IfcWindow, rooms as IfcSpace.

import { familyById } from './families';
import { openingInterval, wallLength } from './geometry';
import type { Element, Project, Vec2, Wall } from './types';

const B64 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$';

/** 22-character IFC GlobalId (compressed 128-bit GUID). */
export function ifcGuid(rand: () => number = Math.random): string {
  let s = B64[Math.floor(rand() * 4)];
  for (let i = 0; i < 21; i++) s += B64[Math.floor(rand() * 64)];
  return s;
}

/** 128-bit hash of a string (cyrb128), used for stable ids. */
function hash128(str: string): number[] {
  let h1 = 1779033703, h2 = 3144134277, h3 = 1013904242, h4 = 2773480762;
  for (let i = 0; i < str.length; i++) {
    const k = str.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  h1 ^= h2 ^ h3 ^ h4;
  h2 ^= h1;
  h3 ^= h1;
  h4 ^= h1;
  return [h1 >>> 0, h2 >>> 0, h3 >>> 0, h4 >>> 0];
}

/** Standard 36-char UUID derived from a seed (stable across exports). */
export function uuidFor(seed: string): string {
  const hex = hash128(seed).map((n) => n.toString(16).padStart(8, '0')).join('').split('');
  hex[12] = '4';
  hex[16] = '89ab'[parseInt(hex[16], 16) & 3];
  const h = hex.join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** IFC GlobalId for a UUID (128 bits → 22 base-64 chars). */
export function compressGuid(uuid: string): string {
  const hex = uuid.replace(/-/g, '');
  let bits = '';
  for (const c of hex) bits += parseInt(c, 16).toString(2).padStart(4, '0');
  let s = B64[parseInt(bits.slice(0, 2), 2)];
  for (let i = 2; i < 128; i += 6) s += B64[parseInt(bits.slice(i, i + 6), 2)];
  return s;
}

/** Stable IFC GlobalId for a model element, so IFC, BCF and re-exports agree. */
export const ifcGuidFor = (id: string): string => compressGuid(uuidFor(`afad-element:${id}`));

const num = (n: number): string => {
  const s = String(Number(n.toFixed(6)));
  return s.includes('.') || s.includes('e') ? s : `${s}.`;
};
const str = (s: string | undefined | null): string =>
  s ? `'${s.replace(/[^\x20-\x7e]/g, '').replace(/\\/g, '\\\\').replace(/'/g, "''")}'` : '$';

class Writer {
  private lines: string[] = [];
  private n = 0;
  add(entity: string): string {
    this.n += 1;
    this.lines.push(`#${this.n}=${entity};`);
    return `#${this.n}`;
  }
  get body(): string {
    return this.lines.join('\n');
  }
}

export function exportIFC(project: Project, opts: { timestamp?: Date; rand?: () => number } = {}): string {
  const w = new Writer();
  const guid = () => ifcGuid(opts.rand);
  const now = opts.timestamp ?? new Date();

  const person = w.add(`IFCPERSON($,$,'Designer',$,$,$,$,$)`);
  const org = w.add(`IFCORGANIZATION($,'AFAD BIM',$,$,$)`);
  const po = w.add(`IFCPERSONANDORGANIZATION(${person},${org},$)`);
  const app = w.add(`IFCAPPLICATION(${org},'0.1.0','AFAD BIM','AFADBIM')`);
  const oh = w.add(`IFCOWNERHISTORY(${po},${app},$,.ADDED.,$,$,$,${Math.floor(now.getTime() / 1000)})`);

  const units = w.add(
    `IFCUNITASSIGNMENT((${[
      w.add(`IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)`),
      w.add(`IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.)`),
      w.add(`IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.)`),
      w.add(`IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.)`),
    ].join(',')}))`,
  );

  const pt3 = (x: number, y: number, z: number) => w.add(`IFCCARTESIANPOINT((${num(x)},${num(y)},${num(z)}))`);
  const pt2 = (x: number, y: number) => w.add(`IFCCARTESIANPOINT((${num(x)},${num(y)}))`);
  const dir3 = (x: number, y: number, z: number) => w.add(`IFCDIRECTION((${num(x)},${num(y)},${num(z)}))`);
  const origin = pt3(0, 0, 0);
  const zUp = dir3(0, 0, 1);
  const xDir = dir3(1, 0, 0);
  const worldAxis = w.add(`IFCAXIS2PLACEMENT3D(${origin},${zUp},${xDir})`);
  const ctx = w.add(`IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,${worldAxis},$)`);
  const body = w.add(`IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,${ctx},$,.MODEL_VIEW.,$)`);

  const axis = (x: number, y: number, z: number, dx = 1, dy = 0) =>
    w.add(`IFCAXIS2PLACEMENT3D(${pt3(x, y, z)},${zUp},${dx === 1 && dy === 0 ? xDir : dir3(dx, dy, 0)})`);
  const placement = (rel: string | null, ax: string) => w.add(`IFCLOCALPLACEMENT(${rel ?? '$'},${ax})`);

  const extrudedRect = (cx: number, cy: number, xdim: number, ydim: number, z: number, depth: number) => {
    const p2 = w.add(`IFCAXIS2PLACEMENT2D(${pt2(cx, cy)},$)`);
    const prof = w.add(`IFCRECTANGLEPROFILEDEF(.AREA.,$,${p2},${num(xdim)},${num(ydim)})`);
    return w.add(`IFCEXTRUDEDAREASOLID(${prof},${axis(0, 0, z)},${zUp},${num(depth)})`);
  };
  const extrudedCircle = (r: number, depth: number) => {
    const p2 = w.add(`IFCAXIS2PLACEMENT2D(${pt2(0, 0)},$)`);
    const prof = w.add(`IFCCIRCLEPROFILEDEF(.AREA.,$,${p2},${num(r)})`);
    return w.add(`IFCEXTRUDEDAREASOLID(${prof},${axis(0, 0, 0)},${zUp},${num(depth)})`);
  };
  const extrudedPoly = (pts: Vec2[], z: number, depth: number) => {
    const ring = [...pts, pts[0]].map((q) => pt2(q.x, q.y)).join(',');
    const poly = w.add(`IFCPOLYLINE((${ring}))`);
    const prof = w.add(`IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,${poly})`);
    return w.add(`IFCEXTRUDEDAREASOLID(${prof},${axis(0, 0, z)},${zUp},${num(depth)})`);
  };
  const shape = (solid: string) =>
    w.add(`IFCPRODUCTDEFINITIONSHAPE($,$,(${w.add(`IFCSHAPEREPRESENTATION(${body},'Body','SweptSolid',(${solid}))`)}))`);

  const projectId = w.add(`IFCPROJECT('${guid()}',${oh},${str(project.name)},$,$,$,$,(${ctx}),${units})`);
  const sitePl = placement(null, worldAxis);
  const site = w.add(`IFCSITE('${guid()}',${oh},'Site',$,$,${sitePl},$,$,.ELEMENT.,$,$,$,$,$)`);
  const bldgPl = placement(sitePl, axis(0, 0, 0));
  const building = w.add(`IFCBUILDING('${guid()}',${oh},${str(project.name)},$,$,${bldgPl},$,$,.ELEMENT.,$,$,$)`);
  w.add(`IFCRELAGGREGATES('${guid()}',${oh},$,$,${projectId},(${site}))`);
  w.add(`IFCRELAGGREGATES('${guid()}',${oh},$,$,${site},(${building}))`);

  // Materials
  const matRefs = new Map<string, string>();
  const matUse = new Map<string, string[]>();
  const useMaterial = (id: string, ref: string) => {
    const m = project.materials[id];
    if (!m) return;
    if (!matRefs.has(id)) matRefs.set(id, w.add(`IFCMATERIAL(${str(m.name)},$,$)`));
    matUse.set(id, [...(matUse.get(id) ?? []), ref]);
  };

  // MEP systems (IfcDistributionSystem groups)
  const systemMembers = new Map<string, string[]>();
  const SYSTEM_TYPE: Record<string, string> = {
    'Supply Air': 'VENTILATION', 'Return Air': 'VENTILATION', 'Exhaust Air': 'EXHAUST', 'Domestic Cold Water': 'DOMESTICCOLDWATER',
    'Domestic Hot Water': 'DOMESTICHOTWATER', Sanitary: 'SEWAGE', 'Fire Protection': 'FIREPROTECTION', 'Chilled Water': 'CHILLEDWATER',
  };
  const xUp = dir3(0, 0, 1);
  const runAxis = w.add(`IFCAXIS2PLACEMENT3D(${origin},${xDir},${xUp})`);

  const storeys: string[] = [];
  const levels = [...project.levels].sort((a, b) => a.elevation - b.elevation);
  const wallRefs = new Map<string, { ref: string; pl: string }>();

  for (const lvl of levels) {
    const pl = placement(bldgPl, axis(0, 0, lvl.elevation));
    const storey = w.add(`IFCBUILDINGSTOREY('${guid()}',${oh},${str(lvl.name)},$,$,${pl},$,$,.ELEMENT.,${num(lvl.elevation)})`);
    storeys.push(storey);
    const contained: string[] = [];
    const spaces: string[] = [];
    const els = project.elements.filter((e) => e.levelId === lvl.id);

    const tag = (el: Element) => str(el.mark || null);
    const typeName = (el: Element) => str(familyById(el.familyId)?.name ?? null);

    for (const el of els) {
      switch (el.kind) {
        case 'wall': {
          const L = wallLength(el);
          if (L < 1e-6) break;
          const dx = (el.b.x - el.a.x) / L;
          const dy = (el.b.y - el.a.y) / L;
          const ep = placement(pl, axis(el.a.x, el.a.y, el.baseOffset, dx, dy));
          const ref = w.add(`IFCWALL('${ifcGuidFor(el.id)}',${oh},${str(el.mark || 'Wall')},$,${typeName(el)},${ep},${shape(extrudedRect(L / 2, 0, L, el.thickness, 0, el.height))},${tag(el)},.STANDARD.)`);
          contained.push(ref);
          wallRefs.set(el.id, { ref, pl: ep });
          useMaterial(el.material, ref);
          break;
        }
        case 'column': {
          const r = (el.rotation * Math.PI) / 180;
          const ep = placement(pl, axis(el.pos.x, el.pos.y, 0, Math.cos(r), Math.sin(r)));
          const solid = el.shape === 'round' ? extrudedCircle(el.width / 2, el.height) : extrudedRect(0, 0, el.width, el.depth, 0, el.height);
          const ref = w.add(`IFCCOLUMN('${ifcGuidFor(el.id)}',${oh},${str(el.mark || 'Column')},$,${typeName(el)},${ep},${shape(solid)},${tag(el)},.COLUMN.)`);
          contained.push(ref);
          useMaterial(el.material, ref);
          break;
        }
        case 'beam': {
          const L = wallLength(el);
          if (L < 1e-6) break;
          const dx = (el.b.x - el.a.x) / L;
          const dy = (el.b.y - el.a.y) / L;
          const ep = placement(pl, axis(el.a.x, el.a.y, el.topOffset - el.depth, dx, dy));
          const ref = w.add(`IFCBEAM('${ifcGuidFor(el.id)}',${oh},${str(el.mark || 'Beam')},$,${typeName(el)},${ep},${shape(extrudedRect(L / 2, 0, L, el.width, 0, el.depth))},${tag(el)},.BEAM.)`);
          contained.push(ref);
          useMaterial(el.material, ref);
          break;
        }
        case 'mep': {
          const L = wallLength(el);
          if (L < 1e-6) break;
          const dx = (el.b.x - el.a.x) / L;
          const dy = (el.b.y - el.a.y) / L;
          const ep = placement(pl, axis(el.a.x, el.a.y, el.offset, dx, dy));
          const p2 = w.add(`IFCAXIS2PLACEMENT2D(${pt2(0, 0)},$)`);
          const prof = el.shape === 'round'
            ? w.add(`IFCCIRCLEPROFILEDEF(.AREA.,$,${p2},${num(el.width / 2)})`)
            : w.add(`IFCRECTANGLEPROFILEDEF(.AREA.,$,${p2},${num(el.height)},${num(el.width)})`);
          // extruded along the run (local X of the element)
          const solid = w.add(`IFCEXTRUDEDAREASOLID(${prof},${runAxis},${zUp},${num(L)})`);
          const entity = el.service === 'duct' ? 'IFCDUCTSEGMENT' : 'IFCPIPESEGMENT';
          const ref = w.add(`${entity}('${ifcGuidFor(el.id)}',${oh},${str(el.mark || (el.service === 'duct' ? 'Duct' : 'Pipe'))},${str(el.system)},${typeName(el)},${ep},${shape(solid)},${tag(el)},.RIGIDSEGMENT.)`);
          contained.push(ref);
          systemMembers.set(el.system, [...(systemMembers.get(el.system) ?? []), ref]);
          break;
        }
        case 'slab': {
          if (el.points.length < 3) break;
          const ep = placement(pl, axis(0, 0, 0));
          const ref = w.add(`IFCSLAB('${ifcGuidFor(el.id)}',${oh},${str(el.mark || 'Floor')},$,${typeName(el)},${ep},${shape(extrudedPoly(el.points, el.offset - el.thickness, el.thickness))},${tag(el)},.FLOOR.)`);
          contained.push(ref);
          useMaterial(el.material, ref);
          break;
        }
        case 'room': {
          if (el.points.length < 3) break;
          const ep = placement(pl, axis(0, 0, 0));
          const ref = w.add(`IFCSPACE('${ifcGuidFor(el.id)}',${oh},${str(el.number || el.name)},$,$,${ep},${shape(extrudedPoly(el.points, 0, lvl.height || 3))},${str(el.name)},.ELEMENT.,.INTERNAL.,$)`);
          spaces.push(ref);
          break;
        }
        default:
          break;
      }
    }

    // Openings need their host's placement, so do them after the walls.
    for (const el of els) {
      if (el.kind !== 'door' && el.kind !== 'window') continue;
      const host = project.elements.find((h) => h.id === el.hostId) as Wall | undefined;
      const hw = host && wallRefs.get(host.id);
      if (!host || !hw) continue;
      const [s0, s1] = openingInterval(el, host);
      const width = s1 - s0;
      const opPl = placement(hw.pl, axis(s0, 0, el.sill));
      const opening = w.add(`IFCOPENINGELEMENT('${guid()}',${oh},'Opening',$,$,${opPl},${shape(extrudedRect(width / 2, 0, width, host.thickness + 0.1, 0, el.height))},$,.OPENING.)`);
      w.add(`IFCRELVOIDSELEMENT('${guid()}',${oh},$,$,${hw.ref},${opening})`);
      const fillPl = placement(opPl, axis(0, 0, 0));
      const fillShape = shape(extrudedRect(width / 2, 0, width, el.kind === 'door' ? 0.05 : 0.08, 0, el.height));
      const fill =
        el.kind === 'door'
          ? w.add(`IFCDOOR('${ifcGuidFor(el.id)}',${oh},${str(el.mark || 'Door')},$,${typeName(el)},${fillPl},${fillShape},${tag(el)},${num(el.height)},${num(el.width)},.DOOR.,$,$)`)
          : w.add(`IFCWINDOW('${ifcGuidFor(el.id)}',${oh},${str(el.mark || 'Window')},$,${typeName(el)},${fillPl},${fillShape},${tag(el)},${num(el.height)},${num(el.width)},.WINDOW.,$,$)`);
      w.add(`IFCRELFILLSELEMENT('${guid()}',${oh},$,$,${opening},${fill})`);
      contained.push(fill);
    }

    if (contained.length) w.add(`IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid()}',${oh},$,$,(${contained.join(',')}),${storey})`);
    if (spaces.length) w.add(`IFCRELAGGREGATES('${guid()}',${oh},$,$,${storey},(${spaces.join(',')}))`);
  }
  if (storeys.length) w.add(`IFCRELAGGREGATES('${guid()}',${oh},$,$,${building},(${storeys.join(',')}))`);

  for (const [name, refs] of systemMembers) {
    const sys = w.add(`IFCDISTRIBUTIONSYSTEM('${compressGuid(uuidFor(`afad-system:${name}`))}',${oh},${str(name)},$,$,${str(name)},.${SYSTEM_TYPE[name] ?? 'USERDEFINED'}.)`);
    w.add(`IFCRELASSIGNSTOGROUP('${guid()}',${oh},$,$,(${refs.join(',')}),$,${sys})`);
  }
  for (const [id, refs] of matUse) {
    w.add(`IFCRELASSOCIATESMATERIAL('${guid()}',${oh},$,$,(${refs.join(',')}),${matRefs.get(id)})`);
  }

  const iso = now.toISOString().slice(0, 19);
  const fname = `${project.name.replace(/[^\w-]+/g, '_') || 'model'}.ifc`;
  return [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('ViewDefinition [ReferenceView_V1.2]'),'2;1');",
    `FILE_NAME(${str(fname)},'${iso}',('Designer'),('AFAD BIM'),'AFAD BIM 0.1.0','AFAD BIM','');`,
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    'DATA;',
    w.body,
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');
}

