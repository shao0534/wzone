import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { Building, ParkModel } from '../data/parkData';
import { BUILDING_TYPE_META } from '../data/parkData';

/** 可切换的图层 */
export type LayerKey = 'buildings' | 'roads' | 'green' | 'water' | 'labels' | 'grid' | 'ambient';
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

/** 各建筑类型的墙面基色(统一浅色调, 用微小色相差异区分类型) */
const WALL_COLORS: Record<Building['type'], number> = {
  office: 0xdfe2e6,
  lab: 0xdfe6e3,
  dorm: 0xeae3d5,
  canteen: 0xeee2de,
  gym: 0xe4e3ea,
  utility: 0xd6d8da,
};

const GLASS_COLORS: Record<Building['type'], number> = {
  office: 0x2f4560,
  lab: 0x2f4560,
  dorm: 0x46586a,
  canteen: 0x39506b,
  gym: 0x39506b,
  utility: 0x50585f,
};

/** 园区外圈半透明背景楼群的确定性伪随机种子 */
const AMBIENT_SEED = 8888;

/**
 * three.js 三维场景封装(命令式, 由 React 组件在 useEffect 中挂载/销毁)。
 * 视觉风格对齐 webgl3d.cn 园区 demo: 浅灰白窗格楼体、深灰沥青道路+标线+斑马线、
 * 球冠行道树、草绿地面、暖色渐变天空与园区外圈半透明背景楼群。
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
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.domElement.style.display = 'block';
    this.container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.buildSky();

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
      ambient: new THREE.Group(),
    };
    Object.values(this.groups).forEach((g) => this.scene.add(g));

    this.buildLights();
    this.buildGround();
    this.buildRoads();
    this.buildGreen();
    this.buildWater();
    this.buildBuildings();
    this.buildTrees();
    this.buildRoadsideTrees();
    this.buildAmbientCity();

    this.renderer.domElement.addEventListener('pointerdown', this.handlePointerDown);
    this.renderer.domElement.addEventListener('pointerup', this.handlePointerUp);
    this.renderer.domElement.addEventListener('dblclick', this.handleDblClick);
    this.controls.addEventListener('start', this.handleControlStart);

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(this.container);

    this.animate();
  }

  // ---------- 场景构建 ----------

  /** 渐变天空(顶部偏蓝 → 地平线暖色), 雾色与地平线衔接 */
  private buildSky() {
    const canvas = document.createElement('canvas');
    canvas.width = 16;
    canvas.height = 256;
    const ctx = canvas.getContext('2d')!;
    const grad = ctx.createLinearGradient(0, 0, 0, 256);
    grad.addColorStop(0, '#7aa7dd');
    grad.addColorStop(0.55, '#b9d0ea');
    grad.addColorStop(1, '#f3e2cd');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 16, 256);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    this.scene.background = texture;
    this.scene.fog = new THREE.Fog(0xe2e2e4, 620, 1500);
  }

  private buildLights() {
    this.scene.add(new THREE.HemisphereLight(0xcfe0f5, 0x9fb88a, 0.9));
    const sun = new THREE.DirectionalLight(0xfff0d8, 2.1);
    sun.position.set(260, 320, 180);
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
      new THREE.MeshStandardMaterial({ color: 0x93c36f, roughness: 1, metalness: 0 }),
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -0.12;
    ground.receiveShadow = true;
    this.groups.grid.add(ground);

    const grid = new THREE.GridHelper(620, 31, 0xffffff, 0xffffff);
    grid.position.y = 0.01;
    (grid.material as THREE.Material).transparent = true;
    (grid.material as THREE.Material).opacity = 0.12;
    this.groups.grid.add(grid);
  }

  private buildRoads() {
    const mat = new THREE.MeshStandardMaterial({ color: 0x3a4048, roughness: 0.95, metalness: 0 });
    const yellowMat = new THREE.MeshStandardMaterial({ color: 0xe8c23a, roughness: 0.7 });
    const whiteMat = new THREE.MeshStandardMaterial({ color: 0xf2f4f6, roughness: 0.7 });

    for (const road of this.model.roads) {
      const dx = road.to[0] - road.from[0];
      const dz = road.to[1] - road.from[1];
      const len = Math.hypot(dx, dz);
      const angle = -Math.atan2(dz, dx);
      const midX = (road.from[0] + road.to[0]) / 2;
      const midZ = (road.from[1] + road.to[1]) / 2;
      const horizontal = Math.abs(dx) >= Math.abs(dz);

      const mesh = new THREE.Mesh(new THREE.BoxGeometry(len, 0.25, road.width), mat);
      mesh.position.set(midX, 0.06, midZ);
      mesh.rotation.y = angle;
      mesh.receiveShadow = true;
      this.groups.roads.add(mesh);

      // 局部坐标 → 世界坐标: 沿路轴偏移 u, 垂直路轴偏移 v
      const put = (u: number, v: number, w: number, l: number, m: THREE.Material, y = 0.2) => {
        const strip = new THREE.Mesh(new THREE.BoxGeometry(l, 0.03, w), m);
        const ux = dx / len, uz = dz / len;
        strip.position.set(midX + ux * u - uz * v, y, midZ + uz * u + ux * v);
        strip.rotation.y = angle;
        this.groups.roads.add(strip);
        return strip;
      };

      // 中央双黄线(两端留出路口净空)
      const laneLen = len - 18;
      if (laneLen > 10) {
        put(0, -0.6, 0.35, laneLen, yellowMat);
        put(0, 0.6, 0.35, laneLen, yellowMat);
        // 两侧白色虚线
        const dashes = Math.floor(laneLen / 9);
        for (let i = 0; i < dashes; i += 1) {
          const u = -laneLen / 2 + 4.5 + i * 9;
          put(u, -(road.width / 2 - 1.8), 0.3, 3.6, whiteMat);
          put(u, road.width / 2 - 1.8, 0.3, 3.6, whiteMat);
        }
      }
    }

    this.buildCrosswalks(whiteMat);
  }

  /** 路口斑马线: 横纵道路求交, 在路口四侧铺白色条纹 */
  private buildCrosswalks(whiteMat: THREE.Material) {
    const horizontal = this.model.roads.filter((r) => Math.abs(r.to[0] - r.from[0]) >= Math.abs(r.to[1] - r.from[1]));
    const vertical = this.model.roads.filter((r) => Math.abs(r.to[0] - r.from[0]) < Math.abs(r.to[1] - r.from[1]));

    const stripe = (x: number, z: number, alongX: boolean) => {
      // 单条斑马线: 沿行车方向拉长, 垂直方向并排铺开
      const geo = alongX ? new THREE.BoxGeometry(3.4, 0.03, 1.1) : new THREE.BoxGeometry(1.1, 0.03, 3.4);
      const mesh = new THREE.Mesh(geo, whiteMat);
      mesh.position.set(x, 0.21, z);
      this.groups.roads.add(mesh);
    };

    for (const h of horizontal) {
      const hz = (h.from[1] + h.to[1]) / 2;
      for (const v of vertical) {
        const vx = (v.from[0] + v.to[0]) / 2;
        // 横路上: 斑马线在竖路两侧, 条纹沿 x 拉长
        for (const side of [-1, 1]) {
          const x = vx + side * (v.width / 2 + 2.6);
          const n = Math.floor((h.width - 2) / 2.2);
          for (let i = 0; i < n; i += 1) {
            stripe(x, hz - (h.width - 2) / 2 + 1.4 + i * 2.2, true);
          }
        }
        // 竖路上: 斑马线在横路两侧, 条纹沿 z 拉长
        for (const side of [-1, 1]) {
          const z = hz + side * (h.width / 2 + 2.6);
          const n = Math.floor((v.width - 2) / 2.2);
          for (let i = 0; i < n; i += 1) {
            stripe(vx - (v.width - 2) / 2 + 1.4 + i * 2.2, z, false);
          }
        }
      }
    }
  }

  private buildGreen() {
    const mat = new THREE.MeshStandardMaterial({ color: 0x7dbb5e, roughness: 1 });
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
      new THREE.MeshStandardMaterial({ color: 0x5fb7e0, roughness: 0.25, metalness: 0.15, transparent: true, opacity: 0.9 }),
    );
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(center[0], 0.09, center[1]);
    this.groups.water.add(mesh);
  }

  /**
   * 生成一张"一扇窗 × 一层楼"的外墙纹理: 浅色墙面 + 深色玻璃窗。
   * 通过 repeat 实现整栋楼的窗洞网格, 避免逐窗建面片。
   */
  private makeFacadeTexture(wallHex: number, glassHex: number): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext('2d')!;
    const wall = new THREE.Color(wallHex);
    const glass = new THREE.Color(glassHex);
    ctx.fillStyle = `#${wall.getHexString()}`;
    ctx.fillRect(0, 0, 64, 64);
    // 窗框(略深于墙面)
    const frame = wall.clone().multiplyScalar(0.88);
    ctx.fillStyle = `#${frame.getHexString()}`;
    ctx.fillRect(7, 8, 50, 40);
    // 玻璃: 上浅下深, 模拟天空反射
    const g1 = glass.clone().lerp(new THREE.Color(0xdfe9f2), 0.35);
    ctx.fillStyle = `#${g1.getHexString()}`;
    ctx.fillRect(9, 10, 46, 17);
    ctx.fillStyle = `#${glass.getHexString()}`;
    ctx.fillRect(9, 27, 46, 19);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.anisotropy = 4;
    return texture;
  }

  /** 楼体侧面材质: 一个纹理单元 = 一开间 × 一层 */
  private facadeMaterial(type: Building['type'], bays: number, floors: number): THREE.MeshStandardMaterial {
    const texture = this.makeFacadeTexture(WALL_COLORS[type], GLASS_COLORS[type]);
    texture.repeat.set(bays, floors);
    return new THREE.MeshStandardMaterial({ map: texture, roughness: 0.82, metalness: 0.06 });
  }

  /** 由 footprint 包围盒生成带窗格外观的楼体, 附边线 + 名称标签 */
  private buildBuildings() {
    for (const b of this.model.buildings) {
      const xs = b.footprint.map((p) => p[0]);
      const zs = b.footprint.map((p) => p[1]);
      const minX = Math.min(...xs), maxX = Math.max(...xs);
      const minZ = Math.min(...zs), maxZ = Math.max(...zs);
      const cx = (minX + maxX) / 2, cz = (minZ + maxZ) / 2;
      const w = maxX - minX, d = maxZ - minZ;

      const roofMat = new THREE.MeshStandardMaterial({ color: 0xc9ced6, roughness: 0.85, metalness: 0.05 });
      const bottomMat = new THREE.MeshStandardMaterial({ color: 0x9aa0a6 });
      // BoxGeometry 材质顺序: [px, nx, py, ny, pz, nz]; px/nx 面宽为 d, pz/nz 面宽为 w
      const baysW = Math.max(2, Math.round(w / 4.2));
      const baysD = Math.max(2, Math.round(d / 4.2));
      const matPxNx = this.facadeMaterial(b.type, baysD, b.floors);
      const matPzNz = this.facadeMaterial(b.type, baysW, b.floors);
      const materials = [matPxNx, matPxNx, roofMat, bottomMat, matPzNz, matPzNz];

      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, b.height, d), materials);
      mesh.position.set(cx, b.height / 2, cz);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.userData.building = b;
      this.groups.buildings.add(mesh);
      this.buildingMeshes.push(mesh);
      this.buildFineDetails(b, cx, cz, w, d, minZ);

      const label = this.makeLabel(b);
      this.groups.labels.add(label);
    }
  }

  /** 精模细节: 入口广场基座、高层裙楼、屋顶设备与入口雨棚 */
  private buildFineDetails(b: Building, cx: number, cz: number, w: number, d: number, minZ: number) {
    // 楼前浅色铺装广场
    const plaza = new THREE.Mesh(
      new THREE.BoxGeometry(w + 10, 0.14, d + 10),
      new THREE.MeshStandardMaterial({ color: 0xcfd4d9, roughness: 0.95 }),
    );
    plaza.position.set(cx, 0.1, cz);
    plaza.receiveShadow = true;
    this.groups.buildings.add(plaza);

    // 高层塔楼配多层裙楼(参考 demo 的主楼+裙房组合)
    if (b.floors >= 15) {
      const podiumMat = this.facadeMaterial(b.type, Math.max(2, Math.round(w * 0.5 / 4.2)), 3);
      const podium = new THREE.Mesh(new THREE.BoxGeometry(w * 0.5, 12, 15), podiumMat);
      podium.position.set(cx, 6, cz + d / 2 + 7.5);
      podium.castShadow = true;
      podium.receiveShadow = true;
      this.groups.buildings.add(podium);
    }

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

  /** 园区绿化树: 树干 + 双球低模树冠, 冠色与尺寸做确定性抖动 */
  private buildTrees() {
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x8a6a4c, roughness: 1 });
    const crownColors = [0x4d9e4b, 0x3f8f45, 0x66b357, 0x5aa84f];
    const crownMats = crownColors.map(
      (c) => new THREE.MeshStandardMaterial({ color: c, roughness: 1, flatShading: true }),
    );
    const trunkGeo = new THREE.CylinderGeometry(0.45, 0.6, 3, 6);
    const crownGeo = new THREE.IcosahedronGeometry(2.9, 1);
    const crownGeo2 = new THREE.IcosahedronGeometry(2.1, 1);

    let seed = 777;
    const rand = () => {
      seed = (seed * 9301 + 49297) % 233280;
      return seed / 233280;
    };

    for (const [x, z] of this.model.trees) {
      const s = 0.85 + rand() * 0.5;
      const mat = crownMats[Math.floor(rand() * crownMats.length)];
      const trunk = new THREE.Mesh(trunkGeo, trunkMat);
      trunk.position.set(x, 1.5 * s, z);
      trunk.scale.setScalar(s);
      const crown = new THREE.Mesh(crownGeo, mat);
      crown.position.set(x, 5.4 * s, z);
      crown.scale.setScalar(s);
      crown.castShadow = true;
      const crown2 = new THREE.Mesh(crownGeo2, mat);
      crown2.position.set(x + (rand() - 0.5) * 1.4, 7.3 * s, z + (rand() - 0.5) * 1.4);
      crown2.scale.setScalar(s);
      crown2.castShadow = true;
      this.groups.green.add(trunk, crown, crown2);
    }
  }

  /** 行道树: 沿每条道路两侧等距布置, 路口净空内跳过 */
  private buildRoadsideTrees() {
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x8a6a4c, roughness: 1 });
    const crownMat = new THREE.MeshStandardMaterial({ color: 0x4d9e4b, roughness: 1, flatShading: true });
    const trunkGeo = new THREE.CylinderGeometry(0.45, 0.6, 3, 6);
    const crownGeo = new THREE.IcosahedronGeometry(2.9, 1);

    // 路口中心集合, 用于净空判断
    const horizontal = this.model.roads.filter((r) => Math.abs(r.to[0] - r.from[0]) >= Math.abs(r.to[1] - r.from[1]));
    const vertical = this.model.roads.filter((r) => Math.abs(r.to[0] - r.from[0]) < Math.abs(r.to[1] - r.from[1]));
    const crossings: Array<[number, number]> = [];
    for (const h of horizontal) {
      const hz = (h.from[1] + h.to[1]) / 2;
      for (const v of vertical) {
        crossings.push([(v.from[0] + v.to[0]) / 2, hz]);
      }
    }

    for (const road of this.model.roads) {
      const dx = road.to[0] - road.from[0];
      const dz = road.to[1] - road.from[1];
      const len = Math.hypot(dx, dz);
      const ux = dx / len, uz = dz / len;
      // 垂直方向(指向路外侧)
      const nx = -uz, nz = ux;
      const offset = road.width / 2 + 4.5;
      for (let u = 10; u < len - 10; u += 20) {
        for (const side of [-1, 1]) {
          const x = road.from[0] + ux * u + nx * offset * side;
          const z = road.from[1] + uz * u + nz * offset * side;
          if (crossings.some(([cx, cz]) => Math.hypot(x - cx, z - cz) < 18)) continue;
          if (Math.abs(x) > 245 || Math.abs(z) > 205) continue;
          const trunk = new THREE.Mesh(trunkGeo, trunkMat);
          trunk.position.set(x, 1.5, z);
          const crown = new THREE.Mesh(crownGeo, crownMat);
          crown.position.set(x, 5.4, z);
          crown.castShadow = true;
          this.groups.green.add(trunk, crown);
        }
      }
    }
  }

  /** 园区外圈半透明背景楼群(参考 demo 的城市背景体块), 不参与拾取与投影 */
  private buildAmbientCity() {
    let seed = AMBIENT_SEED;
    const rand = () => {
      seed = (seed * 9301 + 49297) % 233280;
      return seed / 233280;
    };
    const mat = new THREE.MeshStandardMaterial({
      color: 0xf2f5f9,
      roughness: 0.9,
      metalness: 0,
      transparent: true,
      opacity: 0.5,
      depthWrite: false,
    });

    const { minX, maxX, minZ, maxZ } = this.model.bounds;
    const margin = 55;
    const bands: Array<{ axis: 'x' | 'z'; fixed: number }> = [
      { axis: 'x', fixed: minZ - margin },
      { axis: 'x', fixed: maxZ + margin },
      { axis: 'z', fixed: minX - margin },
      { axis: 'z', fixed: maxX + margin },
    ];

    for (const band of bands) {
      for (let t = -240; t <= 240; t += 48) {
        if (rand() < 0.22) continue;
        const jitter = (rand() - 0.5) * 26;
        const h = 22 + rand() * 78;
        const w = 20 + rand() * 26;
        const d = 20 + rand() * 26;
        const x = band.axis === 'x' ? t + jitter : band.fixed + (rand() - 0.5) * 30;
        const z = band.axis === 'x' ? band.fixed + (rand() - 0.5) * 30 : t + jitter;
        const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
        mesh.position.set(x, h / 2, z);
        this.groups.ambient.add(mesh);
      }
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
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const mat of mats) {
        const std = mat as THREE.MeshStandardMaterial;
        std.emissive.setHex(b.id === id ? 0x1668dc : 0x000000);
        std.emissiveIntensity = b.id === id ? 0.55 : 0;
      }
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
      if (Array.isArray(mat)) {
        mat.forEach((m) => {
          const std = m as THREE.MeshStandardMaterial;
          if (std.map) std.map.dispose();
          m.dispose();
        });
      } else if (mat) {
        const spriteMat = mat as THREE.SpriteMaterial;
        if (spriteMat.map) spriteMat.map.dispose();
        mat.dispose();
      }
    });
    if (this.scene.background instanceof THREE.Texture) this.scene.background.dispose();
    this.renderer.dispose();
    if (this.renderer.domElement.parentElement === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
