// 3D model view (Three.js). The scene is rebuilt from the data model whenever
// it changes; meshes carry the element id so picking selects in every view.

import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { systemColor } from '../core/families';
import { levelElevation, openingsOf, wallLength, wallPieces } from '../core/geometry';
import type { Store } from '../core/store';
import { contours, delaunay, padPolygon, terrainOf } from '../core/terrain';
import type { Element, Project, Wall } from '../core/types';

/** Plan (x, y) + elevation z → Three.js (x, z, -y), Y up. */
const T = (x: number, y: number, z: number) => new THREE.Vector3(x, z, -y);

export class Viewer3D {
  private renderer: THREE.WebGLRenderer | null = null;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: OrbitControls;
  private model = new THREE.Group();
  private helpers = new THREE.Group();
  private sun: THREE.DirectionalLight;
  private ground: THREE.Mesh;
  private gridHelper: THREE.GridHelper | null = null;
  private mats = new Map<string, THREE.MeshStandardMaterial>();
  private allMats: THREE.Material[] = [];
  private selMat: THREE.MeshStandardMaterial;
  private glassMat: THREE.MeshStandardMaterial;
  private doorMat: THREE.MeshStandardMaterial;
  private byId = new Map<string, THREE.Mesh[]>();
  private boxHelper: THREE.Box3Helper;
  private planes = Array.from({ length: 6 }, () => new THREE.Plane());
  private frame = 0;
  private rebuildPending = false;
  private first = true;
  bounds = new THREE.Box3(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 1, 1));
  opts = { xray: false, upToActive: false, section: false, grids: true };
  /** Section box extents as fractions of the model bounds (x, elevation, y). */
  section = { x: [0, 1], y: [0, 1], z: [0, 1] } as Record<'x' | 'y' | 'z', [number, number]>;
  onPick: (id: string | null, additive: boolean) => void = () => {};

  constructor(private container: HTMLElement, private store: Store) {
    try {
      this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
      this.renderer.shadowMap.enabled = true;
      this.renderer.shadowMap.type = THREE.PCFShadowMap;
      this.renderer.localClippingEnabled = true;
      this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
      this.renderer.toneMappingExposure = 1.05;
      container.appendChild(this.renderer.domElement);
    } catch {
      // No WebGL (old GPU/driver or disabled): keep the app usable without 3D.
      this.renderer = null;
      const msg = document.createElement('div');
      msg.className = 'no-webgl';
      msg.textContent = '3D view unavailable: this computer could not start WebGL graphics. The floor plan, schedules and exports still work. Updating your graphics driver usually fixes this.';
      container.appendChild(msg);
    }

    this.camera = new THREE.PerspectiveCamera(45, 1, 0.1, 2000);
    this.camera.position.set(40, 30, 40);
    this.controls = new OrbitControls(this.camera, this.renderer?.domElement ?? container);
    this.controls.addEventListener('change', () => this.requestRender());
    this.controls.screenSpacePanning = true;

    this.scene.add(new THREE.HemisphereLight(0xdfe9ff, 0x4a4036, 1.4));
    this.sun = new THREE.DirectionalLight(0xffffff, 2.2);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.bias = -0.0005;
    this.scene.add(this.sun, this.sun.target);

    this.ground = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShadowMaterial({ opacity: 0.22 }));
    this.ground.rotation.x = -Math.PI / 2;
    this.ground.receiveShadow = true;
    this.scene.add(this.ground, this.model, this.helpers);

    this.selMat = this.material({ color: 0x4c9bff, emissive: 0x1b4fb0, emissiveIntensity: 0.6, roughness: 0.5 });
    this.glassMat = this.material({ color: 0x9cc9ea, roughness: 0.05, metalness: 0.1, transparent: true, opacity: 0.35, depthWrite: false });
    this.doorMat = this.material({ color: 0x8a5a33, roughness: 0.7 });
    this.boxHelper = new THREE.Box3Helper(new THREE.Box3(), 0xe3a33d);
    this.boxHelper.visible = false;
    this.scene.add(this.boxHelper);

    new ResizeObserver(() => this.resize()).observe(container);
    this.installPicking();
    store.on('model', () => this.requestRebuild());
    store.on('selection', () => {
      this.applySelection();
      this.requestRender();
    });
    store.on('view', () => {
      this.applyTheme();
      this.applyVisibility();
      this.requestRender();
    });
    this.applyTheme();
    this.rebuild();
  }

  private material(p: THREE.MeshStandardMaterialParameters): THREE.MeshStandardMaterial {
    const m = new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, ...p });
    this.allMats.push(m);
    return m;
  }

  private matFor(id: string, project: Project): THREE.MeshStandardMaterial {
    const def = project.materials[id];
    const key = `${id}:${def?.color ?? ''}`;
    let m = this.mats.get(key);
    if (!m) {
      const glass = id === 'glass';
      m = this.material({
        color: new THREE.Color(def?.color ?? '#aaaaaa'),
        roughness: glass ? 0.1 : id === 'steel' ? 0.45 : 0.85,
        metalness: id === 'steel' ? 0.6 : 0,
        transparent: glass,
        opacity: glass ? 0.45 : 1,
      });
      m.userData.baseOpacity = m.opacity;
      m.userData.baseTransparent = m.transparent;
      this.mats.set(key, m);
    }
    return m;
  }

  private colorMat(color: string, metalness = 0): THREE.MeshStandardMaterial {
    const key = `color:${color}:${metalness}`;
    let m = this.mats.get(key);
    if (!m) {
      m = this.material({ color: new THREE.Color(color), roughness: 0.5, metalness });
      m.userData.baseOpacity = 1;
      m.userData.baseTransparent = false;
      this.mats.set(key, m);
    }
    return m;
  }

  /** 4D playback: element id → 'done' | 'active'; elements not in the map are hidden. null shows everything. */
  phase: Map<string, 'done' | 'active'> | null = null;
  private activeMat: THREE.MeshStandardMaterial | null = null;

  setPhase(phase: Map<string, 'done' | 'active'> | null): void {
    this.phase = phase;
    this.applySelection();
    this.applyVisibility();
    this.requestRender();
  }

  // ---------- scene construction ----------

  requestRebuild(): void {
    if (this.rebuildPending) return;
    this.rebuildPending = true;
    requestAnimationFrame(() => {
      this.rebuildPending = false;
      this.rebuild();
    });
  }

  rebuild(): void {
    const P = this.store.project;
    for (const child of [...this.model.children, ...this.helpers.children]) {
      child.traverse((o) => {
        if ((o as THREE.Mesh).geometry) (o as THREE.Mesh).geometry.dispose();
      });
    }
    this.model.clear();
    this.helpers.clear();
    this.byId.clear();

    for (const el of P.elements) {
      const obj = this.build(el, P);
      if (!obj) continue;
      obj.userData.id = el.id;
      obj.userData.elev = levelElevation(P, el.levelId);
      obj.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.userData.id ??= el.id;
        mesh.userData.base = mesh.material;
        const list = this.byId.get(mesh.userData.id) ?? [];
        list.push(mesh);
        this.byId.set(mesh.userData.id, list);
      });
      this.model.add(obj);
    }
    if (this.opts.grids) this.buildGrids(P);
    const hasTerrain = this.buildTerrain(P);

    const box = new THREE.Box3().setFromObject(this.model);
    if (box.isEmpty()) box.set(new THREE.Vector3(-10, 0, -10), new THREE.Vector3(10, 3, 10));
    this.bounds = box;
    const size = box.getSize(new THREE.Vector3());
    const c = box.getCenter(new THREE.Vector3());
    const r = Math.max(size.x, size.y, size.z, 10);
    this.ground.scale.set(r * 6, r * 6, 1);
    this.ground.position.set(c.x, box.min.y - 0.001, c.z);
    this.ground.visible = !hasTerrain;
    this.sun.position.set(c.x + r * 0.8, c.y + r * 1.4, c.z + r * 0.6);
    this.sun.target.position.copy(c);
    const sc = this.sun.shadow.camera;
    sc.left = sc.bottom = -r;
    sc.right = sc.top = r;
    sc.near = 0.1;
    sc.far = r * 5;
    sc.updateProjectionMatrix();
    if (this.gridHelper) {
      this.scene.remove(this.gridHelper);
      this.gridHelper.dispose();
    }
    const gsize = Math.ceil((r * 3) / 10) * 10;
    this.gridHelper = new THREE.GridHelper(gsize, gsize, 0x888888, 0x888888);
    (this.gridHelper.material as THREE.Material).opacity = 0.12;
    (this.gridHelper.material as THREE.Material).transparent = true;
    this.gridHelper.position.set(Math.round(c.x), box.min.y - 0.002, Math.round(c.z));
    this.scene.add(this.gridHelper);

    this.applySelection();
    this.applyVisibility();
    this.applySection();
    if (this.first) {
      this.first = false;
      this.home();
    }
    this.requestRender();
  }

  private build(el: Element, P: Project): THREE.Object3D | null {
    const elev = levelElevation(P, el.levelId);
    switch (el.kind) {
      case 'wall':
        return this.buildWall(el, P, elev);
      case 'column': {
        const geo = el.shape === 'round' ? new THREE.CylinderGeometry(el.width / 2, el.width / 2, el.height, 24) : new THREE.BoxGeometry(el.width, el.height, el.depth);
        const m = new THREE.Mesh(geo, this.matFor(el.material, P));
        m.position.copy(T(el.pos.x, el.pos.y, elev + el.height / 2));
        m.rotation.y = (el.rotation * Math.PI) / 180;
        return m;
      }
      case 'beam': {
        const L = wallLength(el);
        if (L < 1e-4) return null;
        const g = new THREE.Group();
        g.position.copy(T(el.a.x, el.a.y, elev));
        g.rotation.y = Math.atan2(el.b.y - el.a.y, el.b.x - el.a.x);
        const m = new THREE.Mesh(new THREE.BoxGeometry(L, el.depth, el.width), this.matFor(el.material, P));
        m.position.set(L / 2, el.topOffset - el.depth / 2, 0);
        g.add(m);
        return g;
      }
      case 'mep': {
        const L = wallLength(el);
        if (L < 1e-4) return null;
        const g = new THREE.Group();
        g.position.copy(T(el.a.x, el.a.y, elev + el.offset));
        g.rotation.y = Math.atan2(el.b.y - el.a.y, el.b.x - el.a.x);
        const geo = el.shape === 'round' ? new THREE.CylinderGeometry(el.width / 2, el.width / 2, L, 20).rotateZ(Math.PI / 2) : new THREE.BoxGeometry(L, el.height, el.width);
        const m = new THREE.Mesh(geo, this.colorMat(systemColor(el.system), el.service === 'duct' ? 0.35 : 0.5));
        m.position.set(L / 2, 0, 0);
        g.add(m);
        return g;
      }
      case 'slab': {
        if (el.points.length < 3) return null;
        const shape = new THREE.Shape(el.points.map((p) => new THREE.Vector2(p.x, p.y)));
        const geo = new THREE.ExtrudeGeometry(shape, { depth: el.thickness, bevelEnabled: false });
        geo.rotateX(-Math.PI / 2);
        const m = new THREE.Mesh(geo, this.matFor(el.material, P));
        m.position.y = elev + el.offset - el.thickness;
        return m;
      }
      default:
        return null; // doors/windows are built with their host; rooms and grids are not solids
    }
  }

  private buildWall(el: Wall, P: Project, elev: number): THREE.Object3D | null {
    const L = wallLength(el);
    if (L < 1e-4) return null;
    const g = new THREE.Group();
    g.position.copy(T(el.a.x, el.a.y, elev + el.baseOffset));
    g.rotation.y = Math.atan2(el.b.y - el.a.y, el.b.x - el.a.x);
    const mat = this.matFor(el.material, P);
    const ops = openingsOf(P, el.id);
    for (const pc of wallPieces(el, ops)) {
      const w = pc.s1 - pc.s0;
      const h = pc.z1 - pc.z0;
      if (w < 1e-4 || h < 1e-4) continue;
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, el.thickness), mat);
      m.position.set(pc.s0 + w / 2, pc.z0 + h / 2, 0);
      g.add(m);
    }
    for (const op of ops) {
      const c = op.t * L;
      const h = Math.min(op.height, el.height - op.sill);
      const fill =
        op.kind === 'door'
          ? new THREE.Mesh(new THREE.BoxGeometry(Math.max(0.01, op.width - 0.04), h, 0.045), op.familyId.includes('sliding') ? this.glassMat : this.doorMat)
          : new THREE.Mesh(new THREE.BoxGeometry(op.width, h, 0.025), this.glassMat);
      fill.position.set(c, op.sill + h / 2, 0);
      fill.userData.id = op.id;
      g.add(fill);
      if (op.kind === 'window') {
        // simple frame
        const frame = new THREE.Mesh(new THREE.BoxGeometry(op.width, 0.06, el.thickness * 0.6), this.doorMat);
        frame.position.set(c, op.sill + 0.03, 0);
        frame.userData.id = op.id;
        g.add(frame);
      }
    }
    return g;
  }

  /** Existing ground as a coloured TIN with contours, plus the building pad. */
  private buildTerrain(P: Project): boolean {
    const t = terrainOf(P);
    if (!t || !t.visible) return false;
    const tin = delaunay(t.points);
    if (!tin.tris.length) return false;
    const zs = tin.pts.map((p) => p.z);
    const lo = Math.min(...zs), hi = Math.max(...zs);
    const pos: number[] = [];
    const col: number[] = [];
    const cLo = new THREE.Color('#6d8f4e'), cHi = new THREE.Color('#b59a68'), c = new THREE.Color();
    for (const tri of tin.tris) {
      for (const i of tri) {
        const p = tin.pts[i];
        const v = T(p.x, p.y, p.z);
        pos.push(v.x, v.y, v.z);
        c.copy(cLo).lerp(cHi, hi > lo ? (p.z - lo) / (hi - lo) : 0);
        col.push(c.r, c.g, c.b);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, side: THREE.DoubleSide, transparent: true, opacity: 0.92, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }));
    mesh.receiveShadow = true;
    this.helpers.add(mesh);
    const lineMat = new THREE.LineBasicMaterial({ color: 0x3d4a2c, transparent: true, opacity: 0.55 });
    for (const ct of contours(tin, t.contourInterval)) {
      for (const line of ct.lines) {
        // The TIN is planar per triangle, so lifting by a few mm keeps lines visible.
        const g = new THREE.BufferGeometry().setFromPoints(line.map((p) => T(p.x, p.y, ct.z + 0.02)));
        this.helpers.add(new THREE.Line(g, lineMat));
      }
    }
    const pad = padPolygon(P, t.padMargin);
    if (pad) {
      const shape = new THREE.Shape(pad.map((p) => new THREE.Vector2(p.x, p.y)));
      const pg = new THREE.ShapeGeometry(shape);
      pg.rotateX(-Math.PI / 2);
      const pm = new THREE.Mesh(pg, new THREE.MeshStandardMaterial({ color: 0xcfc6b4, roughness: 1, transparent: true, opacity: 0.8, side: THREE.DoubleSide }));
      pm.position.y = t.padLevel;
      pm.receiveShadow = true;
      this.helpers.add(pm);
    }
    return true;
  }

  private buildGrids(P: Project): void {
    const z = Math.min(0, ...P.levels.map((l) => l.elevation)) + 0.01;
    const mat = new THREE.LineDashedMaterial({ color: 0xe3a33d, dashSize: 1.2, gapSize: 0.5, transparent: true, opacity: 0.8 });
    for (const el of P.elements) {
      if (el.kind !== 'grid') continue;
      const geo = new THREE.BufferGeometry().setFromPoints([T(el.a.x, el.a.y, z), T(el.b.x, el.b.y, z)]);
      const line = new THREE.Line(geo, mat);
      line.computeLineDistances();
      this.helpers.add(line);
      for (const end of [el.a, el.b]) {
        const s = this.labelSprite(el.label);
        s.position.copy(T(end.x, end.y, z + 0.6));
        this.helpers.add(s);
      }
    }
  }

  private labelSprite(text: string): THREE.Sprite {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d')!;
    g.fillStyle = '#ffffff';
    g.strokeStyle = '#e3a33d';
    g.lineWidth = 5;
    g.beginPath();
    g.arc(32, 32, 27, 0, Math.PI * 2);
    g.fill();
    g.stroke();
    g.fillStyle = '#7a4d00';
    g.font = 'bold 28px sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(text, 32, 34);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false }));
    s.scale.set(1.2, 1.2, 1.2);
    return s;
  }

  // ---------- display state ----------

  applySelection(): void {
    this.activeMat ??= this.material({ color: new THREE.Color('#f39c12'), roughness: 0.6, emissive: new THREE.Color('#6b3d00') });
    for (const [id, meshes] of this.byId) {
      const on = this.store.selection.has(id);
      const active = this.phase?.get(id) === 'active';
      for (const m of meshes) m.material = on ? this.selMat : active ? this.activeMat : m.userData.base;
    }
  }

  applyVisibility(): void {
    const limit = this.store.activeLevel?.elevation ?? Infinity;
    for (const child of this.model.children) {
      child.visible = !this.opts.upToActive || child.userData.elev <= limit + 1e-6;
    }
    for (const [id, meshes] of this.byId) for (const m of meshes) m.visible = !this.phase || this.phase.has(id);
    for (const m of this.mats.values()) {
      m.transparent = this.opts.xray || m.userData.baseTransparent;
      m.opacity = this.opts.xray ? Math.min(0.22, m.userData.baseOpacity) : m.userData.baseOpacity;
      m.depthWrite = !this.opts.xray && !m.userData.baseTransparent;
      m.needsUpdate = true;
    }
  }

  setOption(key: keyof Viewer3D['opts'], value: boolean): void {
    this.opts[key] = value;
    if (key === 'grids') this.rebuild();
    else if (key === 'section') this.applySection();
    else this.applyVisibility();
    this.requestRender();
  }

  applySection(): void {
    const b = this.bounds;
    const pad = 0.5;
    const lerp = (a: number, c: number, t: number) => a + (c - a) * t;
    const minX = lerp(b.min.x - pad, b.max.x + pad, this.section.x[0]);
    const maxX = lerp(b.min.x - pad, b.max.x + pad, this.section.x[1]);
    // plan y maps to -Z
    const minZ = lerp(b.min.z - pad, b.max.z + pad, 1 - this.section.y[1]);
    const maxZ = lerp(b.min.z - pad, b.max.z + pad, 1 - this.section.y[0]);
    const minY = lerp(b.min.y - pad, b.max.y + pad, this.section.z[0]);
    const maxY = lerp(b.min.y - pad, b.max.y + pad, this.section.z[1]);
    this.planes[0].set(new THREE.Vector3(1, 0, 0), -minX);
    this.planes[1].set(new THREE.Vector3(-1, 0, 0), maxX);
    this.planes[2].set(new THREE.Vector3(0, 1, 0), -minY);
    this.planes[3].set(new THREE.Vector3(0, -1, 0), maxY);
    this.planes[4].set(new THREE.Vector3(0, 0, 1), -minZ);
    this.planes[5].set(new THREE.Vector3(0, 0, -1), maxZ);
    const on = this.opts.section;
    for (const m of this.allMats) {
      const had = !!m.clippingPlanes?.length;
      m.clippingPlanes = on ? this.planes : null;
      m.clipShadows = true;
      if (had !== on) m.needsUpdate = true;
    }
    this.boxHelper.box.set(new THREE.Vector3(minX, minY, minZ), new THREE.Vector3(maxX, maxY, maxZ));
    this.boxHelper.visible = on;
    this.requestRender();
  }

  private applyTheme(): void {
    const bg = getComputedStyle(document.documentElement).getPropertyValue('--three-bg').trim() || '#1a1f26';
    this.scene.background = new THREE.Color(bg);
  }

  // ---------- camera ----------

  home(): void {
    const sphere = this.bounds.getBoundingSphere(new THREE.Sphere());
    const r = Math.max(sphere.radius, 5);
    const fov = (this.camera.fov * Math.PI) / 180;
    const fit = r / Math.sin(Math.min(fov, fov * this.camera.aspect) / 2);
    const dir = new THREE.Vector3(-0.85, 0.65, 1).normalize();
    this.controls.target.copy(sphere.center);
    this.camera.position.copy(sphere.center).addScaledVector(dir, fit * 1.05);
    this.camera.near = r / 200;
    this.camera.far = r * 60;
    this.camera.updateProjectionMatrix();
    this.controls.update();
    this.requestRender();
  }

  top(): void {
    const c = this.bounds.getCenter(new THREE.Vector3());
    const size = this.bounds.getSize(new THREE.Vector3());
    const r = Math.max(size.x, size.z, 8);
    this.controls.target.copy(c);
    this.camera.position.set(c.x, c.y + r * 1.6, c.z + 0.001);
    this.controls.update();
    this.requestRender();
  }

  focus(id: string): void {
    const meshes = this.byId.get(id);
    if (!meshes?.length) return;
    const box = new THREE.Box3();
    for (const m of meshes) box.expandByObject(m);
    const c = box.getCenter(new THREE.Vector3());
    const offset = this.camera.position.clone().sub(this.controls.target);
    const r = Math.max(box.getSize(new THREE.Vector3()).length(), 4);
    offset.setLength(r * 2.2);
    this.controls.target.copy(c);
    this.camera.position.copy(c).add(offset);
    this.controls.update();
    this.requestRender();
  }

  screenshot(): string {
    if (!this.renderer) return '';
    this.render();
    return this.renderer.domElement.toDataURL('image/png');
  }

  /**
   * Frames the given elements from the south-west, renders, and returns a PNG
   * plus the camera in IFC coordinates (x, y plan, z up) for BCF viewpoints.
   */
  capture(ids: string[]): { png: string; eye: [number, number, number]; dir: [number, number, number]; up: [number, number, number]; fov: number } | null {
    if (!this.renderer) return null;
    const box = new THREE.Box3();
    for (const id of ids) for (const m of this.byId.get(id) ?? []) box.expandByObject(m);
    if (box.isEmpty()) return null;
    const c = box.getCenter(new THREE.Vector3());
    const r = Math.max(box.getSize(new THREE.Vector3()).length(), 4);
    this.controls.target.copy(c);
    this.camera.position.copy(c).add(new THREE.Vector3(-0.6, 0.55, 0.6).setLength(r * 2.2));
    this.controls.update();
    this.render();
    const png = this.renderer.domElement.toDataURL('image/png');
    const ifc = (v: THREE.Vector3): [number, number, number] => [v.x, -v.z, v.y];
    const dir = this.camera.getWorldDirection(new THREE.Vector3());
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(this.camera.quaternion);
    return { png, eye: ifc(this.camera.position), dir: ifc(dir), up: ifc(up), fov: this.camera.fov };
  }

  /** Saves and restores the camera around a batch of captures. */
  saveCamera(): () => void {
    const pos = this.camera.position.clone();
    const target = this.controls.target.clone();
    return () => {
      this.camera.position.copy(pos);
      this.controls.target.copy(target);
      this.controls.update();
      this.requestRender();
    };
  }

  // ---------- picking ----------

  private installPicking(): void {
    if (!this.renderer) return;
    const el = this.renderer.domElement;
    let down: { x: number; y: number } | null = null;
    el.addEventListener('pointerdown', (e) => (down = { x: e.clientX, y: e.clientY }));
    el.addEventListener('pointerup', (e) => {
      if (!down || e.button !== 0 || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) return;
      const hit = this.pick(e);
      this.onPick(hit?.object.userData.id ?? null, e.shiftKey || e.ctrlKey || e.metaKey);
    });
    el.addEventListener('dblclick', (e) => {
      const hit = this.pick(e);
      if (hit) {
        this.controls.target.copy(hit.point);
        this.controls.update();
        this.requestRender();
      }
    });
  }

  private pick(e: MouseEvent): THREE.Intersection | null {
    if (!this.renderer) return null;
    const r = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.camera);
    const hits = ray.intersectObjects(this.model.children, true);
    for (const h of hits) {
      let o: THREE.Object3D | null = h.object;
      let visible = true;
      while (o) {
        if (!o.visible) visible = false;
        o = o.parent;
      }
      if (!visible) continue;
      if (this.opts.section && !this.planes.every((p) => p.distanceToPoint(h.point) >= -1e-4)) continue;
      return h;
    }
    return null;
  }

  // ---------- render loop ----------

  private resize(): void {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    if (!w || !h || !this.renderer) return;
    this.renderer.setSize(w, h);
    const firstSize = this.camera.aspect === 1;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (firstSize) this.home();
    this.render();
  }

  requestRender(): void {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.render();
    });
  }

  render(): void {
    if (!this.container.clientWidth || !this.renderer) return;
    this.renderer.render(this.scene, this.camera);
  }
}
