import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { Building, ParkModel } from '../data/parkData';
import { BUILDING_TYPE_META } from '../data/parkData';

/** 可切换的图层 */
export type LayerKey = 'buildings' | 'roads' | 'green' | 'water' | 'labels' | 'grid';
/** 相机预设视角 */
export type ViewPreset = 'overview' | 'top' | 'street';

interface ParkSceneOptions {
  container: HTMLElement;
  model: ParkModel;
  onSelect?: (building: Building | null) => void;
  /** 双击建筑进入室内(精模/孪生阶段) */
  onEnter?: (building: Building) => void;
}

interface CameraGoal {
  fromPos: THREE.Vector3;
  toPos: THREE.Vector3;
  fromTarget: THREE.Vector3;
  toTarget: THREE.Vector3;
  start: number;
  duration: number;
}

const VIEWS: Record<ViewPreset, { pos: [number, number, number]; target: [number, number, number] }> = {
  overview: { pos: [280, 230, 320], target: [0, 20, 0] },
  top: { pos: [0, 820, 0.1], target: [0, 0, 0] },
  street: { pos: [20, 46, 230], target: [-20, 28, -60] },
};

/**
 * three.js 三维场景封装(命令式, 由 React 组件在 useEffect 中挂载/销毁)。
 * 只依赖 ParkModel, 与 UI 层通过 onSelect 回调通信, 便于后续接入精模与孪生数据。
 */
export class ParkScene {
  private container: HTMLElement;
  private model: ParkModel;
  private onSelect?: (building: Building | null) => void;
  private onEnter?: (building: Building) => void;

  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private groups: Record<LayerKey, THREE.Group>;
  private buildingMeshes: THREE.Mesh[] = [];
  private raycaster = new THREE.Raycaster();
  private pointer = new THREE.Vector2();
  private resizeObserver: ResizeObserver;
  private frame = 0;
  private goal: CameraGoal | null = null;
  private downAt = { x: 0, y: 0 };
  private disposed = false;
  private selectedId: string | null = null;

  constructor(opts: ParkSceneOptions) {
    this.container = opts.container;
    this.model = opts.model;
    this.onSelect = opts.onSelect;
    this.onEnter = opts.onEnter;

    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(width, height);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.domElement.style.display = 'block';
    this.container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xeaf1f8);
    this.scene.fog = new THREE.Fog(0xeaf1f8, 700, 1600);

    this.camera = new THREE.PerspectiveCamera(50, width / height, 1, 3000);
    this.camera.position.set(...VIEWS.overview.pos);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.target.set(...VIEWS.overview.target);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxPolarAngle = Math.PI / 2 - 0.04;
    this.controls.minDistance = 60;
    this.controls.maxDistance = 1300;
    this.controls.update();

    this.groups = {
      buildings: new THREE.Group(),
      roads: new THREE.Group(),
      green: new THREE.Group(),
      water: new THREE.Group(),
      labels: new THREE.Group(),
      grid: new THREE.Group(),
    };
    Object.values(this.groups).forEach((g) => this.scene.add(g));

    this.buildLights();
    this.buildGround();
    this.buildRoads();
    this.buildGreen();
    this.buildWater();
    this.buildBuildings();
    this.buildTrees();

    this.renderer.domElement.addEventListener('pointerdown', this.handlePointerDown);
    this.renderer.domElement.addEventListener('pointerup', this.handlePointerUp);
    this.renderer.domElement.addEventListener('dblclick', this.handleDblClick);
    this.controls.addEventListener('start', this.handleControlStart);

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(this.container);

    this.animate();
  }

  // ---------- 场景构建 ----------

  private buildLights() {
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0xc9d6e8, 1.15));
    const sun = new THREE.DirectionalLight(0xffffff, 1.5);
    sun.position.set(180, 260, 140);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    const c = sun.shadow.camera;
    c.left = -340; c.right = 340; c.top = 340; c.bottom = -340; c.near = 10; c.far = 900;
    sun.shadow.bias = -0.0005;
    this.scene.add(sun);
  }

  private buildGround() {
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(700, 620),
      new THREE.MeshStandardMaterial({ color: 0xf4f7fb, roughness: 1, metalness: 0 }),
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -0.12;
    ground.receiveShadow = true;
    this.groups.grid.add(ground);

    const grid = new THREE.GridHelper(620, 31, 0xb9c9dd, 0xdde6f1);
    grid.position.y = 0.01;
    (grid.material as THREE.Material).transparent = true;
    (grid.material as THREE.Material).opacity = 0.55;
    this.groups.grid.add(grid);
  }

  private buildRoads() {
    const mat = new THREE.MeshStandardMaterial({ color: 0x5c6a7a, roughness: 0.9 });
    for (const road of this.model.roads) {
      const dx = road.to[0] - road.from[0];
      const dz = road.to[1] - road.from[1];
      const len = Math.hypot(dx, dz);
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(len, 0.25, road.width), mat);
      mesh.position.set((road.from[0] + road.to[0]) / 2, 0.06, (road.from[1] + road.to[1]) / 2);
      mesh.rotation.y = -Math.atan2(dz, dx);
      mesh.receiveShadow = true;
      this.groups.roads.add(mesh);
    }
  }

  private buildGreen() {
    const mat = new THREE.MeshStandardMaterial({ color: 0x86c96a, roughness: 1 });
    for (const g of this.model.greens) {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(g.size[0], 0.18, g.size[1]), mat);
      mesh.position.set(g.center[0], 0.05, g.center[1]);
      mesh.receiveShadow = true;
      this.groups.green.add(mesh);
    }
  }

  private buildWater() {
    const { center, radius } = this.model.water;
    const mesh = new THREE.Mesh(
      new THREE.CircleGeometry(radius, 48),
      new THREE.MeshStandardMaterial({ color: 0x6fc3e8, roughness: 0.25, metalness: 0.15, transparent: true, opacity: 0.9 }),
    );
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(center[0], 0.09, center[1]);
    this.groups.water.add(mesh);
  }

  /** 由 footprint 轮廓拉伸出建筑白模, 并加边线 + 名称标签 */
  private buildBuildings() {
    for (const b of this.model.buildings) {
      const shape = new THREE.Shape();
      b.footprint.forEach(([x, z], i) => {
        if (i === 0) shape.moveTo(x, -z);
        else shape.lineTo(x, -z);
      });
      shape.closePath();

      const geometry = new THREE.ExtrudeGeometry(shape, { depth: b.height, bevelEnabled: false });
      geometry.rotateX(-Math.PI / 2);
      const meta = BUILDING_TYPE_META[b.type];
      const material = new THREE.MeshStandardMaterial({
        color: meta.color,
        roughness: b.type === 'utility' ? 0.68 : 0.26,
        metalness: b.type === 'utility' ? 0.12 : 0.46,
        transparent: b.type !== 'utility',
        opacity: b.type === 'utility' ? 1 : 0.9,
        emissive: 0x000000,
      });
      const mesh = new THREE.Mesh(geometry, material);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.userData.building = b;
      this.groups.buildings.add(mesh);
      this.buildingMeshes.push(mesh);
      this.buildFineDetails(b);

      const edges = new THREE.LineSegments(
        new THREE.EdgesGeometry(geometry, 12),
        new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.45 }),
      );
      this.groups.buildings.add(edges);

      const label = this.makeLabel(b);
      this.groups.labels.add(label);
    }
  }

  /** 精模细节: 楼层分隔线、玻璃幕墙竖挺、基座、屋顶设备与入口雨棚 */
  private buildFineDetails(b: Building) {
    const xs = b.footprint.map((p) => p[0]);
    const zs = b.footprint.map((p) => p[1]);
    const minX = Math.min(...xs), maxX = Math.max(...xs);
    const minZ = Math.min(...zs), maxZ = Math.max(...zs);
    const cx = (minX + maxX) / 2, cz = (minZ + maxZ) / 2;
    const w = maxX - minX, d = maxZ - minZ;
    const floorH = b.height / b.floors;

    // 楼层环线 + 幕墙竖挺, 合并成一个 LineSegments 降低 draw call
    const pts: number[] = [];
    for (let f = 1; f <= b.floors; f += 1) {
      const y = Math.min(b.height - 0.15, floorH * f);
      for (let i = 0; i < b.footprint.length; i += 1) {
        const a = b.footprint[i], c = b.footprint[(i + 1) % b.footprint.length];
        pts.push(a[0], y, a[1], c[0], y, c[1]);
      }
    }
    for (let i = 0; i < b.footprint.length; i += 1) {
      const a = b.footprint[i], c = b.footprint[(i + 1) % b.footprint.length];
      const len = Math.hypot(c[0] - a[0], c[1] - a[1]);
      const n = Math.max(2, Math.round(len / 6));
      for (let k = 1; k < n; k += 1) {
        const t = k / n;
        const x = a[0] + (c[0] - a[0]) * t;
        const z = a[1] + (c[1] - a[1]) * t;
        pts.push(x, 0.6, z, x, b.height - 0.5, z);
      }
    }
    const lineGeo = new THREE.BufferGeometry();
    lineGeo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    this.groups.buildings.add(new THREE.LineSegments(
      lineGeo,
      new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.4 }),
    ));

    const base = new THREE.Mesh(
      new THREE.BoxGeometry(w + 1.2, 1.6, d + 1.2),
      new THREE.MeshStandardMaterial({ color: 0x9fb2c9, roughness: 0.85 }),
    );
    base.position.set(cx, 0.8, cz);
    base.receiveShadow = true;
    this.groups.buildings.add(base);

    const roofMat = new THREE.MeshStandardMaterial({ color: 0xb9c7d8, roughness: 0.6, metalness: 0.3 });
    const unit = new THREE.Mesh(new THREE.BoxGeometry(Math.min(w * 0.22, 10), 2.2, Math.min(d * 0.3, 8)), roofMat);
    unit.position.set(cx - w * 0.18, b.height + 1.1, cz);
    unit.castShadow = true;
    this.groups.buildings.add(unit);
    const tank = new THREE.Mesh(new THREE.CylinderGeometry(1.6, 1.6, 2.4, 10), roofMat);
    tank.position.set(cx + w * 0.2, b.height + 1.2, cz + d * 0.15);
    this.groups.buildings.add(tank);

    const canopy = new THREE.Mesh(
      new THREE.BoxGeometry(Math.min(w * 0.3, 12), 0.5, 3.2),
      new THREE.MeshStandardMaterial({ color: 0x4c8dff, roughness: 0.4, metalness: 0.2 }),
    );
    canopy.position.set(cx, 4.2, minZ - 1.8);
    canopy.castShadow = true;
    this.groups.buildings.add(canopy);
  }

  private makeLabel(b: Building): THREE.Sprite {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 76;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = 'rgba(12, 32, 58, 0.78)';
    ctx.beginPath();
    ctx.roundRect(2, 2, 316, 72, 14);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.font = '600 30px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(b.name, 160, 38);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false }));
    const cx = b.footprint.reduce((s, p) => s + p[0], 0) / b.footprint.length;
    const cz = b.footprint.reduce((s, p) => s + p[1], 0) / b.footprint.length;
    sprite.position.set(cx, b.height + 16, cz);
    sprite.scale.set(58, 13.8, 1);
    sprite.renderOrder = 999;
    return sprite;
  }

  private buildTrees() {
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x8b6b4a, roughness: 1 });
    const crownMat = new THREE.MeshStandardMaterial({ color: 0x3f9e5a, roughness: 1 });
    const trunkGeo = new THREE.CylinderGeometry(0.5, 0.6, 2.4, 5);
    const crownGeo = new THREE.ConeGeometry(2.6, 7, 6);
    for (const [x, z] of this.model.trees) {
      const trunk = new THREE.Mesh(trunkGeo, trunkMat);
      trunk.position.set(x, 1.2, z);
      const crown = new THREE.Mesh(crownGeo, crownMat);
      crown.position.set(x, 5.6, z);
      crown.castShadow = true;
      this.groups.green.add(trunk, crown);
    }
  }

  // ---------- 交互 ----------

  private handlePointerDown = (e: PointerEvent) => {
    this.downAt = { x: e.clientX, y: e.clientY };
  };

  private handlePointerUp = (e: PointerEvent) => {
    if (Math.hypot(e.clientX - this.downAt.x, e.clientY - this.downAt.y) > 5) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.set(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hit = this.raycaster.intersectObjects(this.buildingMeshes, false)[0];
    const building = (hit?.object.userData.building as Building | undefined) ?? null;
    this.highlight(building?.id ?? null);
    this.onSelect?.(building);
  };

  private handleDblClick = (e: MouseEvent) => {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.set(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hit = this.raycaster.intersectObjects(this.buildingMeshes, false)[0];
    const building = hit?.object.userData.building as Building | undefined;
    if (building) this.onEnter?.(building);
  };

  private handleControlStart = () => { this.goal = null; };

  private resize() {
    if (this.disposed) return;
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
  }

  // ---------- 对外 API ----------

  setLayerVisible(key: LayerKey, visible: boolean) {
    this.groups[key].visible = visible;
  }

  setView(preset: ViewPreset) {
    const v = VIEWS[preset];
    this.animateTo(new THREE.Vector3(...v.pos), new THREE.Vector3(...v.target));
  }

  focusBuilding(id: string) {
    const mesh = this.buildingMeshes.find((m) => (m.userData.building as Building).id === id);
    if (!mesh) return;
    const b = mesh.userData.building as Building;
    const cx = b.footprint.reduce((s, p) => s + p[0], 0) / b.footprint.length;
    const cz = b.footprint.reduce((s, p) => s + p[1], 0) / b.footprint.length;
    const target = new THREE.Vector3(cx, b.height / 2, cz);
    this.animateTo(target.clone().add(new THREE.Vector3(110, 95, 125)), target);
    this.highlight(id);
  }

  highlight(id: string | null) {
    this.selectedId = id;
    for (const mesh of this.buildingMeshes) {
      const b = mesh.userData.building as Building;
      const mat = mesh.material as THREE.MeshStandardMaterial;
      mat.emissive.setHex(b.id === id ? 0x1668dc : 0x000000);
      mat.emissiveIntensity = b.id === id ? 0.55 : 0;
    }
  }

  getSelectedId() { return this.selectedId; }

  private animateTo(toPos: THREE.Vector3, toTarget: THREE.Vector3) {
    this.goal = {
      fromPos: this.camera.position.clone(),
      toPos,
      fromTarget: this.controls.target.clone(),
      toTarget,
      start: performance.now(),
      duration: 650,
    };
  }

  private animate = () => {
    if (this.disposed) return;
    this.frame = requestAnimationFrame(this.animate);
    if (this.goal) {
      const t = Math.min(1, (performance.now() - this.goal.start) / this.goal.duration);
      const k = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      this.camera.position.lerpVectors(this.goal.fromPos, this.goal.toPos, k);
      this.controls.target.lerpVectors(this.goal.fromTarget, this.goal.toTarget, k);
      if (t >= 1) this.goal = null;
    }
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  };

  /** 释放全部 GPU 资源与事件监听, 供 React StrictMode 双重挂载时安全清理 */
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.frame);
    this.resizeObserver.disconnect();
    this.renderer.domElement.removeEventListener('pointerdown', this.handlePointerDown);
    this.renderer.domElement.removeEventListener('pointerup', this.handlePointerUp);
    this.renderer.domElement.removeEventListener('dblclick', this.handleDblClick);
    this.controls.removeEventListener('start', this.handleControlStart);
    this.controls.dispose();
    this.scene.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
      const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
      else if (mat) {
        const spriteMat = mat as THREE.SpriteMaterial;
        if (spriteMat.map) spriteMat.map.dispose();
        mat.dispose();
      }
    });
    this.renderer.dispose();
    if (this.renderer.domElement.parentElement === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
