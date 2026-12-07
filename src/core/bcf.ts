// BCF 2.1 (BIM Collaboration Format) export of model-check issues, so clashes
// found in AFAD BIM can be opened in Revit, Navisworks, Solibri, BIMcollab,
// BlenderBIM, etc. Components reference the same IFC GlobalIds as exportIFC.

import { ifcGuidFor, uuidFor } from './ifc';
import type { Issue } from './clash';
import { elementCenter, levelElevation } from './geometry';
import type { Project } from './types';
import { zip, type ZipEntry } from './zip';

export interface BcfCamera {
  /** IFC coordinates (metres, Z up). */
  eye: [number, number, number];
  dir: [number, number, number];
  up: [number, number, number];
  fov: number;
}

export interface BcfViewpoint {
  camera?: BcfCamera;
  /** PNG bytes of the snapshot. */
  snapshot?: Uint8Array;
}

const x = (s: string) => s.replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c]!);
const n = (v: number) => Number(v.toFixed(4)).toString();
const xyz = (tag: string, v: [number, number, number]) => `<${tag}><X>${n(v[0])}</X><Y>${n(v[1])}</Y><Z>${n(v[2])}</Z></${tag}>`;

/** A default 3D camera looking at the issue's elements from the south-west. */
export function defaultCamera(project: Project, issue: Issue): BcfCamera {
  const pts = issue.ids.map((id) => project.elements.find((e) => e.id === id)).filter((e) => !!e);
  const c = pts.length ? pts.map((e) => elementCenter(e, project)).reduce((a, b) => ({ x: a.x + b.x / pts.length, y: a.y + b.y / pts.length }), { x: 0, y: 0 }) : { x: 0, y: 0 };
  const z = pts.length ? levelElevation(project, pts[0].levelId) + 1.5 : 1.5;
  const eye: [number, number, number] = [c.x - 6, c.y - 8, z + 6];
  const d = [c.x - eye[0], c.y - eye[1], z - eye[2]];
  const len = Math.hypot(d[0], d[1], d[2]);
  const dir: [number, number, number] = [d[0] / len, d[1] / len, d[2] / len];
  // up = perpendicular to dir in the vertical plane
  const up: [number, number, number] = [-dir[0] * dir[2], -dir[1] * dir[2], 1 - dir[2] * dir[2]];
  const ul = Math.hypot(...up);
  return { eye, dir, up: [up[0] / ul, up[1] / ul, up[2] / ul], fov: 60 };
}

export function exportBCF(project: Project, issues: Issue[], opts: { author?: string; date?: Date; viewpoints?: Map<string, BcfViewpoint> } = {}): Uint8Array {
  const date = (opts.date ?? new Date()).toISOString().replace(/\.\d+Z$/, 'Z');
  const author = opts.author || 'AFAD BIM';
  const files: ZipEntry[] = [
    { name: 'bcf.version', data: '<?xml version="1.0" encoding="UTF-8"?>\n<Version VersionId="2.1" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><DetailedVersion>2.1</DetailedVersion></Version>\n' },
    { name: 'project.bcfp', data: `<?xml version="1.0" encoding="UTF-8"?>\n<ProjectExtension><Project ProjectId="${uuidFor(`afad-project:${project.name}`)}"><Name>${x(project.name)}</Name></Project><ExtensionSchema></ExtensionSchema></ProjectExtension>\n` },
  ];
  issues.forEach((issue, i) => {
    const topic = uuidFor(`afad-topic:${issue.id}`);
    const vpGuid = uuidFor(`afad-vp:${issue.id}`);
    const vp = opts.viewpoints?.get(issue.id) ?? {};
    const cam = vp.camera ?? defaultCamera(project, issue);
    const comps = issue.ids.map((id) => `<Component IfcGuid="${ifcGuidFor(id)}" AuthoringToolId="${x(id)}"/>`).join('');
    files.push({
      name: `${topic}/markup.bcf`,
      data: `<?xml version="1.0" encoding="UTF-8"?>
<Markup>
  <Topic Guid="${topic}" TopicType="${issue.severity === 'clash' ? 'Clash' : 'Issue'}" TopicStatus="Open">
    <Title>${x(issue.message.slice(0, 120))}</Title>
    <Priority>${issue.severity === 'clash' ? 'High' : 'Normal'}</Priority>
    <Index>${i + 1}</Index>
    <Labels>${issue.severity === 'clash' ? 'Clash' : 'Model check'}</Labels>
    <CreationDate>${date}</CreationDate>
    <CreationAuthor>${x(author)}</CreationAuthor>
    <Description>${x(issue.message)}</Description>
  </Topic>
  <Viewpoints Guid="${vpGuid}">
    <Viewpoint>viewpoint.bcfv</Viewpoint>${vp.snapshot ? '\n    <Snapshot>snapshot.png</Snapshot>' : ''}
  </Viewpoints>
</Markup>
`,
    });
    files.push({
      name: `${topic}/viewpoint.bcfv`,
      data: `<?xml version="1.0" encoding="UTF-8"?>
<VisualizationInfo Guid="${vpGuid}">
  <Components>
    <Selection>${comps}</Selection>
    <Visibility DefaultVisibility="true"/>
    <Coloring><Color Color="FFE53935">${comps}</Color></Coloring>
  </Components>
  <PerspectiveCamera>${xyz('CameraViewPoint', cam.eye)}${xyz('CameraDirection', cam.dir)}${xyz('CameraUpVector', cam.up)}<FieldOfView>${n(cam.fov)}</FieldOfView></PerspectiveCamera>
</VisualizationInfo>
`,
    });
    if (vp.snapshot) files.push({ name: `${topic}/snapshot.png`, data: vp.snapshot });
  });
  return zip(files, opts.date);
}
