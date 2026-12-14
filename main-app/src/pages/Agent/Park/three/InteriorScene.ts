import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { Building } from '../data/parkData';
import type { FurnitureItem, InteriorModel, Opening, Room, Stairwell, TwinDevice } from '../data/interiorData';
import { DEVICE_META, INTERIOR_WALL_H, ROOM_META } from '../data/interiorData';

export type PickTarget =
  | { kind: 'furniture'; item: FurnitureItem; room: Room }
  | { kind: 'device'; item: TwinDevice; room: Room }
  | { kind: 'empty' };

interface InteriorSceneOptions {
  container: HTMLElement;
  building: Building;
  model: InteriorModel;
  onPick?: (target: PickTarget) => void;
  onRoomChange?: (room: Room) => void;
  onLocationChange?: (text: string) => void;
  onFloorChange?: (floor: number) => void;
}

interface CameraGoal {
  from: THREE.Vector3;
  to: THREE.Vector3;
  fromTarget: THREE.Vector3;
  toTarget: THREE.Vector3;
  start: number;
  duration: number;
}

interface Collider {
  minX: number; maxX: number; minZ: number; maxZ: number;
}

const WALL_H = INTERIOR_WALL_H;
const WALL_T = 0.16;
const EYE_H = 1.62;
const PLAYER_R = 0.28;

/**
 * 室内精模场景: 整层渲染(房间 + 走廊 + 避险楼梯), 第一人称碰撞漫游。
 * - 门洞连通房间与走廊, 房间 A/B/C 可自由穿行
 * - 楼梯间沿 z 上升, 走到顶部/底部自动切换楼层
 * - 非漫游模式保留轨道看房与自动导览(沿真实路径逐间飞行)
 */
export class InteriorScene {
  private container: HTMLElement;
  private building: Building;
  private model: InteriorModel;
  private onPick?: (target: PickTarget) => void;
  private onRoomChange?: (room: Room) => void;
  private onLocationChange?: (text: string) => void;
  private onFloorChange?: (floor: number) => void;

  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private floorGroup = new THREE.Group();
  private ceiling: THREE.Mesh | null = null;
  private overview = false;
  private pickables: THREE.Object3D[] = [];
  private deviceMeshes = new Map<string, THREE.Mesh>();
  private deviceStatus = new Map<string, string>();
  private colliders: Collider[] = [];
  private raycaster = new THREE.Raycaster();
  private pointer = new THREE.Vector2();
  private resizeObserver: ResizeObserver;
  private frame = 0;
  private disposed = false;
  private goal: CameraGoal | null = null;
  private tourGoals: Array<{ pos: THREE.Vector3; target: THREE.Vector3; room?: Room; dwell?: number }> = [];
  private tourTimer: number | null = null;
  private downAt = { x: 0, y: 0 };
  private dragging = false;
  private lastPointer = { x: 0, y: 0 };
  private floorIndex = 1;
  private roomIndex = 0;
  private yaw = 0;
  private pitch = 0;
  private walking = false;
  private keys = new Set<string>();
  private baseY = 0;
  private lastTime = 0;
  private lastLocation = '';
  private floorCooldownUntil = 0;

  constructor(opts: InteriorSceneOptions) {
    this.container = opts.container;
    this.building = opts.building;
    this.model = opts.model;
    this.onPick = opts.onPick;
    this.onRoomChange = opts.onRoomChange;
    this.onLocationChange = opts.onLocationChange;
    this.onFloorChange = opts.onFloorChange;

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
    // 仅开发模式暴露实例, 供自动化验证漫游/换层; 生产构建会被 tree-shake 移除
    if (import.meta.env.DEV) {
      (this.renderer.domElement as unknown as { __scene?: InteriorScene }).__scene = this;
    }

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xe9eef4);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0xb9c6d4, 1.55));
    const sun = new THREE.DirectionalLight(0xffffff, 0.95);
    sun.position.set(8, 14, 6);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    this.scene.add(sun);

    this.camera = new THREE.PerspectiveCamera(62, width / height, 0.05, 150);
    this.camera.rotation.order = 'YXZ';
    // 初始为整层鸟瞰视角, 可直接看到全部房间、贯通走廊与西侧避险楼梯
    const fb = this.model.floors[0].bounds;
    this.camera.position.set((fb.minX + fb.maxX) / 2, 46, (fb.minZ + fb.maxZ) / 2 + 20);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.09;
    this.controls.minDistance = 1.2;
    this.controls.maxDistance = 130;
    this.controls.maxPolarAngle = Math.PI / 2 - 0.06;
    this.controls.minPolarAngle = 0.08;
    this.controls.target.set((fb.minX + fb.maxX) / 2, 0, (fb.minZ + fb.maxZ) / 2);
    this.controls.update();

    this.scene.add(this.floorGroup);
    this.overview = true;
    this.buildFloor();

    this.renderer.domElement.addEventListener('pointerdown', this.handlePointerDown);
    this.renderer.domElement.addEventListener('pointermove', this.handlePointerMove);
    window.addEventListener('pointerup', this.handlePointerUp);
    this.controls.addEventListener('start', this.handleControlStart);
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(this.container);
    this.lastTime = performance.now();
    this.animate();
  }

  // ---------- 楼层构建 ----------

  private currentFloor() {
    return this.model.floors.find((f) => f.index === this.floorIndex) ?? this.model.floors[0];
  }

  private currentRoom(): Room {
    const floor = this.currentFloor();
    return floor.rooms[Math.min(this.roomIndex, floor.rooms.length - 1)];
  }

  private clearFloor() {
    this.floorGroup.traverse((obj) => {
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
    this.floorGroup.clear();
    this.pickables = [];
    this.deviceMeshes.clear();
    this.deviceStatus.clear();
    this.colliders = [];
  }

  private addCollider(cx: number, cz: number, w: number, d: number) {
    this.colliders.push({
      minX: cx - w / 2, maxX: cx + w / 2,
      minZ: cz - d / 2, maxZ: cz + d / 2,
    });
  }

  /** 构建整层: 楼板 + 走廊 + 楼梯间 + 全部房间(门窗) */
  private buildFloor() {
    this.clearFloor();
    const floor = this.currentFloor();
    const { bounds, corridor, stairwell } = floor;
    const fw = bounds.maxX - bounds.minX;
    const fd = bounds.maxZ - bounds.minZ;
    const cx = (bounds.minX + bounds.maxX) / 2;
    const cz = (bounds.minZ + bounds.maxZ) / 2;

    // 楼板 / 天花
    const slab = new THREE.Mesh(
      new THREE.PlaneGeometry(fw, fd),
      new THREE.MeshStandardMaterial({ color: 0xd9dee4, roughness: 0.95 }),
    );
    slab.rotation.x = -Math.PI / 2;
    slab.position.set(cx, -0.02, cz);
    slab.receiveShadow = true;
    this.floorGroup.add(slab);
    const ceiling = new THREE.Mesh(
      new THREE.PlaneGeometry(fw, fd),
      new THREE.MeshStandardMaterial({ color: 0xf4f7fa, roughness: 1, side: THREE.DoubleSide }),
    );
    ceiling.rotation.x = Math.PI / 2;
    ceiling.position.set(cx, WALL_H, cz);
    this.floorGroup.add(ceiling);
    this.ceiling = ceiling;
    ceiling.visible = !this.overview;

    // 走廊地面 + 导向灯带 + 灯
    const corridorLen = corridor.maxX - corridor.minX;
    const corridorCx = (corridor.minX + corridor.maxX) / 2;
    const corridorFloor = new THREE.Mesh(
      new THREE.PlaneGeometry(corridorLen, corridor.width),
      new THREE.MeshStandardMaterial({ color: 0xbfcbd8, roughness: 0.85 }),
    );
    corridorFloor.rotation.x = -Math.PI / 2;
    corridorFloor.position.set(corridorCx, 0.01, 0);
    corridorFloor.receiveShadow = true;
    this.floorGroup.add(corridorFloor);
    const line = new THREE.Mesh(
      new THREE.BoxGeometry(corridorLen, 0.01, 0.08),
      new THREE.MeshBasicMaterial({ color: 0x5b9bff }),
    );
    line.position.set(corridorCx, 0.02, 0);
    this.floorGroup.add(line);
    for (let x = corridor.minX + 3; x < corridor.maxX; x += 7) {
      const light = new THREE.PointLight(0xfff0d0, 0.75, 13, 1.7);
      light.position.set(x, WALL_H - 0.3, 0);
      this.floorGroup.add(light);
      const panel = new THREE.Mesh(
        new THREE.BoxGeometry(1.1, 0.06, 0.3),
        new THREE.MeshBasicMaterial({ color: 0xfff6df }),
      );
      panel.position.copy(light.position);
      this.floorGroup.add(panel);
    }

    // 房间墙体: 南北隔墙 + 分隔墙(门洞/窗洞), 每间房自带灯与家具
    for (const room of floor.rooms) {
      this.buildRoomShell(room);
    }

    // 外边界墙(东西两端)
    const wallMat = new THREE.MeshStandardMaterial({ color: 0xe7edf3, roughness: 0.95 });
    const wallZ = (x: number) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(WALL_T, WALL_H, fd), wallMat);
      m.position.set(x, WALL_H / 2, cz);
      m.receiveShadow = true;
      this.floorGroup.add(m);
      this.addCollider(x, cz, WALL_T, fd);
    };
    wallZ(bounds.minX);
    wallZ(bounds.maxX);

    // 垂直交通: >5 层为电梯井, ≤5 层为紧凑型避险楼梯
    if (floor.stairwell.kind === 'elevator') this.buildElevator(floor.stairwell);
    else this.buildStairwell(floor.stairwell);

    this.onFloorChange?.(this.floorIndex);
    const first = this.currentRoom();
    this.onRoomChange?.(first);
  }

  /** 房间: 地板/天花/四面墙(带门洞与窗洞)/门框/窗框/灯/家具/设备 */
  private buildRoomShell(room: Room) {
    const [w, d] = room.size;
    const [cx, cz] = room.center;
    const meta = ROOM_META[room.type];
    const floorMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(w, d),
      new THREE.MeshStandardMaterial({ color: meta.floorColor, roughness: 0.9 }),
    );
    floorMesh.rotation.x = -Math.PI / 2;
    floorMesh.position.set(cx, 0.012, cz);
    floorMesh.receiveShadow = true;
    this.floorGroup.add(floorMesh);

    const wallMat = new THREE.MeshStandardMaterial({ color: meta.wallColor, roughness: 0.95 });

    // 沿 x 走向的墙(南北), 可能带门或窗; 沿 z 走向的墙(东西)为隔墙
    const wallX = (z: number, openings: Opening[]) => {
      const segments = this.wallSegments(cx - w / 2, cx + w / 2, openings);
      for (const [a, b, y0, y1] of segments) {
        const m = new THREE.Mesh(new THREE.BoxGeometry(b - a, y1 - y0, WALL_T), wallMat);
        m.position.set((a + b) / 2, (y0 + y1) / 2, z);
        m.receiveShadow = true;
        this.floorGroup.add(m);
        // 墙顶压边: 鸟瞰时能清晰分辨房间分隔
        if (y1 > WALL_H - 0.1) {
          const cap = new THREE.Mesh(
            new THREE.BoxGeometry(b - a, 0.06, WALL_T + 0.08),
            new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.8 }),
          );
          cap.position.set((a + b) / 2, WALL_H + 0.02, z);
          this.floorGroup.add(cap);
        }
        // 只有落地墙体(y0 接近地面)参与碰撞; 窗台矮墙与门楣不挡 1.62m 高的玩家
        if (y0 < 0.1) this.addCollider((a + b) / 2, z, b - a, WALL_T);
      }
    };
    const wallZ = (x: number) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(WALL_T, WALL_H, d), wallMat);
      m.position.set(x, WALL_H / 2, cz);
      m.receiveShadow = true;
      this.floorGroup.add(m);
      const cap = new THREE.Mesh(
        new THREE.BoxGeometry(WALL_T + 0.08, 0.06, d),
        new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.8 }),
      );
      cap.position.set(x, WALL_H + 0.02, cz);
      this.floorGroup.add(cap);
      this.addCollider(x, cz, WALL_T, d);
    };

    const isNorth = room.door.wall === 'south'; // 北排房间的门在南墙
    const doorWallZ = cz + (isNorth ? d / 2 : -d / 2);
    const windowWallZ = cz + (isNorth ? -d / 2 : d / 2);
    wallX(doorWallZ, [room.door]);
    wallX(windowWallZ, [room.window]);
    wallZ(cx - w / 2);
    wallZ(cx + w / 2);

    // 门框 + 单侧平开门扇: 门扇铰接在门洞左侧, 沿墙贴边敞开, 不占通行宽度
    const doorMat = new THREE.MeshStandardMaterial({ color: 0x8a6b4f, roughness: 0.7 });
    const frameTop = new THREE.Mesh(
      new THREE.BoxGeometry(room.door.width + 0.16, 0.12, WALL_T + 0.06), doorMat,
    );
    frameTop.position.set(room.door.center, room.door.height + 0.06, doorWallZ);
    this.floorGroup.add(frameTop);
    const hingeX = room.door.center - room.door.width / 2;
    const doorLeaf = new THREE.Mesh(
      new THREE.BoxGeometry(room.door.width - 0.12, room.door.height - 0.1, 0.05),
      new THREE.MeshStandardMaterial({ color: 0xb08b63, roughness: 0.75 }),
    );
    // 门扇绕左侧门轴贴墙打开 90°: 位于门框外侧的实墙边, 不遮挡门洞
    doorLeaf.position.set(hingeX - (room.door.width - 0.12) / 2, room.door.height / 2, doorWallZ);
    doorLeaf.rotation.y = Math.PI / 2;
    this.floorGroup.add(doorLeaf);
    const handle = new THREE.Mesh(
      new THREE.SphereGeometry(0.045, 8, 6),
      new THREE.MeshStandardMaterial({ color: 0xd6c08a, metalness: 0.7, roughness: 0.3 }),
    );
    handle.position.set(hingeX - room.door.width * 0.8, 1.05, doorWallZ + (isNorth ? -0.06 : 0.06));
    this.floorGroup.add(handle);

    // 全屏落地窗: 从地面到接近天花, 玻璃通高; 竖梃分格, 无窗台矮墙遮挡
    const glass = new THREE.Mesh(
      new THREE.PlaneGeometry(room.window.width, room.window.height),
      new THREE.MeshPhysicalMaterial({
        color: 0xc7e7f7, transparent: true, opacity: 0.26, roughness: 0.05,
        metalness: 0, transmission: 0.35, side: THREE.DoubleSide,
      }),
    );
    const glassY = 0.04 + room.window.height / 2;
    glass.position.set(room.window.center, glassY, windowWallZ);
    this.floorGroup.add(glass);
    const frameMat = new THREE.MeshStandardMaterial({ color: 0x6d7f90, roughness: 0.45, metalness: 0.5 });
    // 两侧竖框 + 中间两道竖梃 + 上下横框
    const mullions = [-0.5, -1 / 6, 1 / 6, 0.5];
    for (const t of mullions) {
      const bar = new THREE.Mesh(new THREE.BoxGeometry(0.055, room.window.height, 0.07), frameMat);
      bar.position.set(room.window.center + t * room.window.width, glassY, windowWallZ);
      this.floorGroup.add(bar);
    }
    for (const y of [0.05, 0.04 + room.window.height]) {
      const bar = new THREE.Mesh(new THREE.BoxGeometry(room.window.width + 0.06, 0.06, 0.08), frameMat);
      bar.position.set(room.window.center, y, windowWallZ);
      this.floorGroup.add(bar);
    }

    // 室内主灯
    const lamp = new THREE.PointLight(0xffe8c2, 1.15, 14, 1.7);
    lamp.position.set(cx, WALL_H - 0.3, cz);
    this.floorGroup.add(lamp);
    const lampMesh = new THREE.Mesh(
      new THREE.BoxGeometry(0.9, 0.06, 0.3),
      new THREE.MeshBasicMaterial({ color: 0xfff2d6 }),
    );
    lampMesh.position.copy(lamp.position);
    this.floorGroup.add(lampMesh);

    // 家具(避开门口与窗前的通行带)
    for (const item of room.furniture) {
      const fx = cx + item.position[0];
      const fz = cz + item.position[1];
      const nearDoor = Math.abs(fx - room.door.center) < room.door.width / 2 + 0.5
        && Math.abs(fz - doorWallZ) < 1.1;
      if (nearDoor) continue;
      const mesh = this.makeFurniture(item);
      mesh.position.set(fx, 0, fz);
      mesh.rotation.y = item.rotation;
      mesh.userData.pick = { kind: 'furniture', item, room } satisfies PickTarget;
      this.floorGroup.add(mesh);
      mesh.traverse((o) => this.pickables.push(o));
      // 仅对大件家具生成碰撞
      if (item.size[0] > 0.7 && item.size[2] > 0.5) {
        this.addCollider(fx, fz, item.size[0] * 0.8, item.size[2] * 0.8);
      }
    }

    // 设备点位
    for (const device of room.devices) {
      const dm = DEVICE_META[device.type];
      const mesh = new THREE.Mesh(
        new THREE.SphereGeometry(0.14, 12, 10),
        new THREE.MeshStandardMaterial({ color: dm.color, emissive: dm.color, emissiveIntensity: 0.5 }),
      );
      mesh.position.set(cx + device.position[0], WALL_H - 0.3, cz + device.position[1]);
      mesh.userData.pick = { kind: 'device', item: device, room } satisfies PickTarget;
      this.floorGroup.add(mesh);
      this.pickables.push(mesh);
      this.deviceMeshes.set(device.id, mesh);
      this.deviceStatus.set(device.id, device.status);
    }
  }

  /** 把一段墙按洞口切成实体段: [起点,终点,底高,顶高] */
  private wallSegments(from: number, to: number, openings: Opening[]): Array<[number, number, number, number]> {
    const sorted = [...openings].sort((a, b) => a.center - b.center);
    const segs: Array<[number, number, number, number]> = [];
    let cursor = from;
    for (const op of sorted) {
      const a = Math.max(from, op.center - op.width / 2);
      const b = Math.min(to, op.center + op.width / 2);
      if (b <= a) continue;
      if (a > cursor) segs.push([cursor, a, 0, WALL_H]);
      // 门与全屏落地窗都落地全通(kind 明确标注); 仅普通窗保留窗台矮墙
      const floorToCeiling = op.kind === 'door' || op.height >= WALL_H - 0.4;
      const sill = floorToCeiling ? 0 : Math.min(0.9, op.height * 0.6);
      if (sill > 0) segs.push([a, b, 0, sill]);
      if (sill + op.height < WALL_H) segs.push([a, b, sill + op.height, WALL_H]);
      cursor = Math.max(cursor, b);
    }
    if (cursor < to) segs.push([cursor, to, 0, WALL_H]);
    return segs;
  }

  /** 电梯井(>5 层): 围护墙 + 双扇轿门 + 金属轿厢 + 楼层操作提示 */
  private buildElevator(stair: Stairwell) {
    const [sw, sd] = stair.size;
    const [scx, scz] = stair.center;
    const minX = scx - sw / 2, maxX = scx + sw / 2;
    const minZ = scz - sd / 2, maxZ = scz + sd / 2;
    const wallMat = new THREE.MeshStandardMaterial({ color: 0xd7e3ec, roughness: 0.9 });
    const metal = new THREE.MeshStandardMaterial({ color: 0x9aa5b1, roughness: 0.35, metalness: 0.65 });
    const addWall = (w: number, d: number, x: number, z: number, h = WALL_H, base = 0) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), wallMat);
      m.position.set(x, base + h / 2, z);
      m.receiveShadow = true;
      this.floorGroup.add(m);
      if (base < 1) this.addCollider(x, z, w, d);
    };

    // 围护墙: 三面实体, 东面留 1.5m 门洞通向走廊
    addWall(WALL_T, sd, minX, scz);
    addWall(sw, WALL_T, scx, minZ);
    addWall(sw, WALL_T, scx, maxZ);
    const doorW = 1.5, doorH = 2.3;
    addWall(WALL_T, (sd - doorW) / 2, maxX, (minZ - doorW / 2) / 2);
    addWall(WALL_T, (sd - doorW) / 2, maxX, (doorW / 2 + maxZ) / 2);
    addWall(WALL_T, doorW, maxX, scz, WALL_H - doorH, doorH);

    // 轿厢: 金属轿壁 + 地板 + 顶灯, 位于井道中央
    const carW = sw - 0.5, carD = sd - 0.5;
    const carFloor = new THREE.Mesh(
      new THREE.BoxGeometry(carW, 0.04, carD),
      new THREE.MeshStandardMaterial({ color: 0xb8c2cc, roughness: 0.5, metalness: 0.3 }),
    );
    carFloor.position.set(scx, 0.04, scz);
    this.floorGroup.add(carFloor);
    for (const x of [scx - carW / 2, scx + carW / 2]) {
      const panel = new THREE.Mesh(new THREE.BoxGeometry(0.05, 2.7, carD), metal);
      panel.position.set(x, 1.37, scz);
      panel.rotation.y = Math.PI / 2;
      this.floorGroup.add(panel);
    }
    const back = new THREE.Mesh(new THREE.BoxGeometry(carW, 2.7, 0.05), metal);
    back.position.set(scx - carW / 2, 1.37, scz);
    this.floorGroup.add(back);
    const carLight = new THREE.PointLight(0xffffff, 1.1, 8, 1.6);
    carLight.position.set(scx, 2.75, scz);
    this.floorGroup.add(carLight);
    const carLamp = new THREE.Mesh(
      new THREE.BoxGeometry(1.1, 0.05, 0.4),
      new THREE.MeshBasicMaterial({ color: 0xffffff }),
    );
    carLamp.position.copy(carLight.position);
    this.floorGroup.add(carLamp);

    // 双扇轿门: 向两侧滑开贴墙, 门洞全程畅通
    for (const s of [-1, 1]) {
      const leaf = new THREE.Mesh(new THREE.BoxGeometry(0.06, doorH - 0.1, doorW / 2 - 0.04), metal);
      leaf.position.set(maxX - 0.1, doorH / 2, scz + s * (doorW / 2 + doorW / 4 - 0.04));
      this.floorGroup.add(leaf);
    }
    const frame = new THREE.Mesh(
      new THREE.BoxGeometry(0.12, 0.14, doorW + 0.2), metal,
    );
    frame.position.set(maxX - 0.1, doorH + 0.07, scz);
    this.floorGroup.add(frame);

    // 楼层指示牌: 轿门上方绿底白字
    const canvas = document.createElement('canvas');
    canvas.width = 256; canvas.height = 64;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#1668dc';
    ctx.fillRect(0, 0, 256, 64);
    ctx.fillStyle = '#ffffff';
    ctx.font = '600 30px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(`电梯 ${this.floorIndex}F`, 128, 34);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    const sign = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false }));
    sign.position.set(maxX - 0.2, doorH + 0.55, scz);
    sign.scale.set(2.2, 0.55, 1);
    this.floorGroup.add(sign);

    // 操作提示: 轿厢内西壁
    const hint = document.createElement('canvas');
    hint.width = 320; hint.height = 96;
    const hctx = hint.getContext('2d')!;
    hctx.fillStyle = 'rgba(18, 32, 48, 0.88)';
    hctx.fillRect(0, 0, 320, 96);
    hctx.fillStyle = '#ffffff';
    hctx.font = '600 26px "PingFang SC", "Microsoft YaHei", sans-serif';
    hctx.textAlign = 'center';
    hctx.textBaseline = 'middle';
    hctx.fillText('E / W 上行 · S 下行', 160, 48);
    const htex = new THREE.CanvasTexture(hint);
    htex.colorSpace = THREE.SRGBColorSpace;
    const board = new THREE.Sprite(new THREE.SpriteMaterial({ map: htex, transparent: true, depthTest: false }));
    board.position.set(scx - carW / 2 + 0.25, 1.7, scz);
    board.scale.set(2.6, 0.78, 1);
    this.floorGroup.add(board);
  }

  /** 紧凑避险楼梯间(≤5 层): 围护墙 + 东门 + 阶梯 + 安全出口标识 + 应急灯 */
  private buildStairwell(stair: Stairwell) {
    const [sw, sd] = stair.size;
    const [scx, scz] = stair.center;
    const floorH = stair.floorHeight;
    const minX = scx - sw / 2, maxX = scx + sw / 2;
    const minZ = scz - sd / 2, maxZ = scz + sd / 2;
    const mat = new THREE.MeshStandardMaterial({ color: 0xd7e3ec, roughness: 0.9 });
    const stepMat = new THREE.MeshStandardMaterial({ color: 0x9fb0c0, roughness: 0.85 });
    const addWall = (w: number, d: number, x: number, z: number, h = WALL_H, base = 0) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
      m.position.set(x, base + h / 2, z);
      m.receiveShadow = true;
      this.floorGroup.add(m);
      if (base < 1) this.addCollider(x, z, w, d);
    };

    // 西/北/南墙实体; 东墙留 1.5m 门洞通向走廊, 门洞上方补门楣
    addWall(WALL_T, sd, minX, scz);
    addWall(sw, WALL_T, scx, minZ);
    addWall(sw, WALL_T, scx, maxZ);
    const doorZ = 0;
    const doorW = 1.5;
    const doorH = 2.2;
    addWall(WALL_T, (sd - doorW) / 2, maxX, (minZ + doorZ - doorW / 2) / 2);
    addWall(WALL_T, (sd - doorW) / 2, maxX, (doorZ + doorW / 2 + maxZ) / 2);
    addWall(WALL_T, doorW, maxX, doorZ, WALL_H - doorH, doorH);

    // 阶梯沿 z 从南(-z)向北(+z)上升, 每级高 floorH/steps
    const run = sd - 2.4;
    const runStart = scz - run / 2;
    const stepW = sw - 1.2;
    const stepDepth = run / stair.steps;
    for (let i = 0; i < stair.steps; i += 1) {
      const top = (i + 1) * (floorH / stair.steps);
      const step = new THREE.Mesh(new THREE.BoxGeometry(stepW, top, stepDepth), stepMat);
      step.position.set(scx, top / 2, runStart + (i + 0.5) * stepDepth);
      step.castShadow = true;
      step.receiveShadow = true;
      this.floorGroup.add(step);
    }
    // 扶手: 沿楼梯坡度倾斜的两条栏杆
    const railMat = new THREE.MeshStandardMaterial({ color: 0x4b5b6b, roughness: 0.5, metalness: 0.4 });
    for (const sx of [-1, 1]) {
      const rail = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.09, run + 0.6), railMat);
      rail.position.set(scx + sx * (stepW / 2 - 0.1), floorH / 2 + EYE_H * 0.72, scz);
      rail.rotation.x = -Math.atan2(floorH, run);
      this.floorGroup.add(rail);
    }

    // 安全出口标识 + 应急灯
    const sign = new THREE.Mesh(
      new THREE.BoxGeometry(1.5, 0.42, 0.05),
      new THREE.MeshStandardMaterial({ color: 0x1f9d55, emissive: 0x0d6b38, emissiveIntensity: 0.6 }),
    );
    sign.position.set(maxX - 0.12, 2.6, doorZ);
    sign.rotation.y = Math.PI / 2;
    this.floorGroup.add(sign);
    const emergency = new THREE.PointLight(0x7dffa8, 0.8, 9, 1.8);
    emergency.position.set(scx, WALL_H - 0.25, maxZ - 0.7);
    this.floorGroup.add(emergency);
  }

  /** 程序化家具 */
  private makeFurniture(item: FurnitureItem): THREE.Group {
    const g = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial({ color: item.color, roughness: 0.72, metalness: 0.05 });
    const [w, h, d] = item.size;
    const box = (bw: number, bh: number, bd: number, x: number, y: number, z: number, m = mat) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(bw, bh, bd), m);
      mesh.position.set(x, y, z);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      g.add(mesh);
      return mesh;
    };
    const metal = new THREE.MeshStandardMaterial({ color: 0x8b98a4, roughness: 0.4, metalness: 0.6 });
    const dark = new THREE.MeshStandardMaterial({ color: 0x27313c, roughness: 0.5, metalness: 0.2 });

    switch (item.type) {
      case 'desk': case 'meetingTable': case 'diningTable': case 'labBench': {
        box(w, 0.1, d, 0, h, 0);
        box(0.12, h, 0.12, -w / 2 + 0.15, h / 2, -d / 2 + 0.15, metal);
        box(0.12, h, 0.12, w / 2 - 0.15, h / 2, -d / 2 + 0.15, metal);
        box(0.12, h, 0.12, -w / 2 + 0.15, h / 2, d / 2 - 0.15, metal);
        box(0.12, h, 0.12, w / 2 - 0.15, h / 2, d / 2 - 0.15, metal);
        break;
      }
      case 'chair': case 'stool': {
        box(w, 0.1, d, 0, h * 0.55, 0);
        box(w, h * 0.45, 0.08, 0, h * 0.78, -d / 2 + 0.05);
        box(0.07, h * 0.55, 0.07, -w / 2 + 0.08, h * 0.27, 0, metal);
        box(0.07, h * 0.55, 0.07, w / 2 - 0.08, h * 0.27, 0, metal);
        break;
      }
      case 'sofa': {
        box(w, 0.32, d, 0, 0.42, 0);
        box(w, 0.5, 0.16, 0, 0.78, -d / 2 + 0.08);
        box(0.16, 0.38, d, -w / 2 + 0.08, 0.62, 0);
        box(0.16, 0.38, d, w / 2 - 0.08, 0.62, 0);
        break;
      }
      case 'bed': {
        box(w, 0.25, d, 0, 0.38, 0);
        box(w, 0.5, 0.15, 0, 0.65, -d / 2 + 0.08);
        box(w * 0.42, 0.14, 0.42, -w * 0.22, 0.58, -d * 0.25, new THREE.MeshStandardMaterial({ color: 0xf4f1ea }));
        break;
      }
      case 'cabinet': case 'shelf': case 'rack': case 'fridge': {
        box(w, h, d, 0, h / 2, 0);
        if (item.type === 'rack' || item.type === 'shelf') {
          for (let i = 1; i < 4; i += 1) box(w * 0.94, 0.03, d * 0.94, 0, (h / 4) * i, 0, dark);
        }
        break;
      }
      case 'plant': {
        const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.16, 0.38, 10), new THREE.MeshStandardMaterial({ color: 0x9b7050 }));
        pot.position.y = 0.19; pot.castShadow = true; g.add(pot);
        const crown = new THREE.Mesh(new THREE.SphereGeometry(0.48, 10, 8), mat);
        crown.position.y = 0.95; crown.scale.set(1, 1.3, 1); crown.castShadow = true; g.add(crown);
        break;
      }
      case 'lamp': {
        box(0.06, h, 0.06, 0, h / 2, 0, metal);
        const shade = new THREE.Mesh(new THREE.ConeGeometry(0.28, 0.34, 12), new THREE.MeshStandardMaterial({ color: 0xffe8b8, emissive: 0xffd98a, emissiveIntensity: 0.35 }));
        shade.position.y = h; g.add(shade);
        break;
      }
      case 'screen': case 'tv': case 'picture': {
        box(w, h, d, 0, h / 2 + 0.9, 0, item.type === 'picture' ? mat : dark);
        break;
      }
      case 'rug': { box(w, h, d, 0, 0.02, 0); break; }
    }
    return g;
  }

  // ---------- 视角 / 房间切换 ----------

  /** 房间门内侧的安全落点(避开家具, 保证一定能走向门) */
  private roomSafeSpot(room: Room): { pos: THREE.Vector3; look: THREE.Vector3 } {
    const [cx, cz] = room.center;
    const south = room.door.wall === 'south';
    const doorZ = cz + (south ? room.size[1] / 2 : -room.size[1] / 2);
    // 门内侧 1.6m 处为落点; 若该点被家具占用则沿墙横移寻找空位
    const innerZ = doorZ + (south ? -1.6 : 1.6);
    let x = room.door.center;
    for (const offset of [0, 1.2, -1.2, 2.4, -2.4]) {
      const testX = THREE.MathUtils.clamp(room.door.center + offset, cx - room.size[0] / 2 + 0.6, cx + room.size[0] / 2 - 0.6);
      if (!this.blocked(testX, innerZ)) { x = testX; break; }
    }
    return {
      pos: new THREE.Vector3(x, this.baseY + EYE_H, innerZ),
      look: new THREE.Vector3(room.door.center, this.baseY + 1.3, doorZ + (south ? 1.5 : -1.5)),
    };
  }

  /** 传送到指定房间(看房模式) */
  setRoom(floorIndex: number, roomIndex: number, instant = false) {
    const floor = this.model.floors.find((f) => f.index === floorIndex);
    if (!floor || !floor.rooms[roomIndex]) return;
    this.stopTour();
    this.tourGoals = [];
    this.overview = false;
    if (this.ceiling) this.ceiling.visible = true;
    const floorChanged = floorIndex !== this.floorIndex;
    this.floorIndex = floorIndex;
    this.roomIndex = roomIndex;
    if (floorChanged) {
      this.baseY = 0;
      this.buildFloor();
    }
    const room = this.currentRoom();
    const [cx, cz] = room.center;
    const pos = new THREE.Vector3(cx, this.baseY + 2.25, cz + room.size[1] * 0.28);
    const target = new THREE.Vector3(cx, this.baseY + 1.25, cz - room.size[1] * 0.1);
    if (instant) {
      this.setWalkMode(false);
      this.camera.position.copy(pos);
      this.controls.target.copy(target);
      this.controls.update();
    } else {
      this.animateTo(pos, target, 800);
    }
    this.onRoomChange?.(room);
    this.reportLocation();
  }

  nextRoom() {
    const floor = this.currentFloor();
    if (this.roomIndex + 1 < floor.rooms.length) {
      this.setRoom(this.floorIndex, this.roomIndex + 1);
      return true;
    }
    const nextFloor = this.model.floors.find((f) => f.index === this.floorIndex + 1);
    if (nextFloor) { this.setRoom(nextFloor.index, 0); return true; }
    return false;
  }

  prevRoom() {
    if (this.roomIndex > 0) { this.setRoom(this.floorIndex, this.roomIndex - 1); return true; }
    const prevFloor = [...this.model.floors].reverse().find((f) => f.index === this.floorIndex - 1);
    if (prevFloor) { this.setRoom(prevFloor.index, prevFloor.rooms.length - 1); return true; }
    return false;
  }

  /** 切换整层鸟瞰 / 回到当前房间近景 */
  setOverview(on: boolean) {
    this.stopTour();
    this.setWalkMode(false);
    this.overview = on;
    if (this.ceiling) this.ceiling.visible = !on;
    const floor = this.currentFloor();
    if (on) {
      const b = floor.bounds;
      this.animateTo(
        new THREE.Vector3((b.minX + b.maxX) / 2, 46, (b.minZ + b.maxZ) / 2 + 20),
        new THREE.Vector3((b.minX + b.maxX) / 2, 0, (b.minZ + b.maxZ) / 2),
        700,
      );
    } else {
      this.setRoom(this.floorIndex, this.roomIndex);
    }
  }

  /** 自动导览: 沿 房门 → 走廊 → 下一房间门 → 房间中心 的真实路径飞行 */
  startTour() {
    this.stopTour();
    this.setWalkMode(false);
    this.overview = false;
    if (this.ceiling) this.ceiling.visible = true;
    const floor = this.currentFloor();
    let order = [...floor.rooms];
    const start = this.roomIndex;
    order = [...order.slice(start), ...order.slice(0, start)];
    this.tourGoals = [];
    let lastPos = this.camera.position.clone();
    for (const room of order) {
      const [cx, cz] = room.center;
      const doorZ = cz + (room.door.wall === 'south' ? room.size[1] / 2 : -room.size[1] / 2);
      const inRoom = new THREE.Vector3(cx, this.baseY + 1.65, cz + (room.door.wall === 'south' ? -1 : 1));
      const doorPos = new THREE.Vector3(room.door.center, this.baseY + 1.65, doorZ);
      const aim = new THREE.Vector3(cx, this.baseY + 1.4, cz);
      this.tourGoals.push({ pos: doorPos.clone().setY(this.baseY + 1.65), target: aim.clone(), room });
      this.tourGoals.push({ pos: inRoom, target: aim.clone(), room, dwell: 2600 });
      lastPos = inRoom;
    }
    void lastPos;
    this.advanceTourGoal();
  }

  private advanceTourGoal() {
    const next = this.tourGoals.shift();
    if (!next) {
      this.tourTimer = null;
      return;
    }
    this.animateTo(next.pos, next.target, next.dwell ? 1400 : 900);
    if (next.room) {
      this.roomIndex = this.currentFloor().rooms.indexOf(next.room);
      this.onRoomChange?.(next.room);
      this.reportLocation();
    }
    if (next.dwell) {
      this.tourTimer = window.setTimeout(() => this.advanceTourGoal(), next.dwell);
    } else {
      this.tourTimer = window.setTimeout(() => this.advanceTourGoal(), 950);
    }
  }

  stopTour() {
    if (this.tourTimer !== null) {
      window.clearTimeout(this.tourTimer);
      this.tourTimer = null;
    }
    this.tourGoals = [];
  }

  isTouring() { return this.tourTimer !== null; }

  // ---------- 第一人称漫游 ----------

  setWalkMode(on: boolean) {
    if (this.walking === on) return;
    this.walking = on;
    this.stopTour();
    if (on) {
      this.overview = false;
      if (this.ceiling) this.ceiling.visible = true;
    }
    this.controls.enabled = !on;
    if (on) {
      // 若当前视点被家具占据, 移到当前房间门内侧的安全落点
      if (this.blocked(this.camera.position.x, this.camera.position.z)) {
        const safe = this.roomSafeSpot(this.currentRoom());
        this.camera.position.copy(safe.pos);
        this.controls.target.copy(safe.look);
      }
      const dir = new THREE.Vector3();
      this.camera.getWorldDirection(dir);
      this.yaw = Math.atan2(-dir.x, -dir.z);
      this.pitch = 0;
      this.camera.position.y = this.baseY + EYE_H + this.stairHeightAt(this.camera.position.x, this.camera.position.z);
      this.applyLook();
    }
    this.reportLocation(true);
  }

  private applyLook() {
    this.camera.rotation.set(this.pitch, this.yaw, 0);
  }

  private handlePointerDown = (e: PointerEvent) => {
    this.downAt = { x: e.clientX, y: e.clientY };
    this.lastPointer = { x: e.clientX, y: e.clientY };
    if (this.walking) this.dragging = true;
  };

  private handlePointerMove = (e: PointerEvent) => {
    if (!this.walking || !this.dragging) return;
    const dx = e.clientX - this.lastPointer.x;
    const dy = e.clientY - this.lastPointer.y;
    this.lastPointer = { x: e.clientX, y: e.clientY };
    this.yaw -= dx * 0.0032;
    this.pitch = THREE.MathUtils.clamp(this.pitch - dy * 0.0028, -1.2, 1.2);
    this.applyLook();
  };

  private handlePointerUp = (e: PointerEvent) => {
    if (this.walking) {
      const moved = Math.hypot(e.clientX - this.downAt.x, e.clientY - this.downAt.y);
      this.dragging = false;
      if (moved > 5) return;
    }
    if (Math.hypot(e.clientX - this.downAt.x, e.clientY - this.downAt.y) > 5) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.set(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hits = this.raycaster.intersectObjects(this.pickables, true);
    let obj: THREE.Object3D | null = hits[0]?.object ?? null;
    while (obj && !obj.userData.pick) obj = obj.parent;
    this.onPick?.((obj?.userData.pick as PickTarget | undefined) ?? { kind: 'empty' });
  };

  private handleKeyDown = (e: KeyboardEvent) => {
    if (!this.walking || this.disposed) return;
    const k = e.key.toLowerCase();
    if (['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(k)) {
      this.keys.add(k);
      this.stopTour();
    }
    // 电梯内: E 或 W 上行一层, S 下行一层(与走廊行走的 W/S 不冲突, 仅在电梯井内生效)
    if (this.inVerticalShaft() && performance.now() >= this.floorCooldownUntil) {
      if (k === 'e' || (k === 'w' && !e.repeat)) this.changeFloor(1);
      else if (k === 's' && !e.repeat) this.changeFloor(-1);
    }
  };

  private handleKeyUp = (e: KeyboardEvent) => { this.keys.delete(e.key.toLowerCase()); };

  /** 玩家是否位于电梯井/楼梯间范围内 */
  private inVerticalShaft(): boolean {
    const p = this.camera.position;
    const stair = this.currentFloor().stairwell;
    return Math.abs(p.x - stair.center[0]) < stair.size[0] / 2
      && Math.abs(p.z - stair.center[1]) < stair.size[1] / 2;
  }

  /** 当前点相对楼梯的高度(0..floorH), 电梯井或楼梯外返回 0 */
  private stairHeightAt(x: number, z: number): number {
    const floor = this.currentFloor();
    const stair = floor.stairwell;
    if (stair.kind !== 'stair') return 0;
    const run = stair.size[1] - 2.4;
    const runStart = stair.center[1] - run / 2;
    if (x < stair.center[0] - stair.size[0] / 2 + 0.4 || x > stair.center[0] + stair.size[0] / 2 - 0.4) return 0;
    if (z < runStart - 0.2 || z > runStart + run + 0.2) return 0;
    const t = THREE.MathUtils.clamp((z - runStart) / run, 0, 1);
    return t * (stair.floorHeight || 3.2);
  }

  private blocked(x: number, z: number): boolean {
    const floor = this.currentFloor();
    if (x < floor.bounds.minX + PLAYER_R || x > floor.bounds.maxX - PLAYER_R) return true;
    if (z < floor.bounds.minZ + PLAYER_R || z > floor.bounds.maxZ - PLAYER_R) return true;
    // 电梯井/楼梯井内不检测台阶碰撞
    const stair = floor.stairwell;
    if (x > stair.center[0] - stair.size[0] / 2 && x < stair.center[0] + stair.size[0] / 2
      && z > stair.center[1] - stair.size[1] / 2 && z < stair.center[1] + stair.size[1] / 2) return false;
    for (const c of this.colliders) {
      if (x + PLAYER_R > c.minX && x - PLAYER_R < c.maxX && z + PLAYER_R > c.minZ && z - PLAYER_R < c.maxZ) return true;
    }
    return false;
  }

  private changeFloor(delta: 1 | -1) {
    const next = this.floorIndex + delta;
    const target = this.model.floors.find((f) => f.index === next);
    if (!target || performance.now() < this.floorCooldownUntil) return;
    this.floorIndex = next;
    this.baseY = 0;
    this.buildFloor();
    const stair = target.stairwell;
    if (stair.kind === 'elevator') {
      // 电梯换层后位于轿厢中央, 面向东门(走廊方向)
      this.camera.position.set(stair.center[0], this.baseY + EYE_H, stair.center[1]);
      this.yaw = -Math.PI / 2;
    } else {
      const run = stair.size[1] - 2.4;
      this.camera.position.set(
        stair.center[0],
        this.baseY + EYE_H,
        delta > 0 ? stair.center[1] - run / 2 + 0.6 : stair.center[1] + run / 2 - 0.6,
      );
      // 上楼后位于楼梯南端, 面向 +z 继续上行; 下楼后位于北端, 面向 -z
      this.yaw = delta > 0 ? Math.PI : 0;
    }
    this.pitch = 0;
    this.applyLook();
    this.floorCooldownUntil = performance.now() + 900;
    this.onFloorChange?.(this.floorIndex);
    this.reportLocation(true);
  }

  private updateWalk(dt: number) {
    if (!this.walking) return;

    let forward = 0, strafe = 0;
    if (this.keys.has('w') || this.keys.has('arrowup')) forward += 1;
    if (this.keys.has('s') || this.keys.has('arrowdown')) forward -= 1;
    if (this.keys.has('d') || this.keys.has('arrowright')) strafe += 1;
    if (this.keys.has('a') || this.keys.has('arrowleft')) strafe -= 1;
    if (forward === 0 && strafe === 0) { this.reportLocation(); return; }

    const len = Math.hypot(forward, strafe) || 1;
    const speed = 3.4 * dt / len;
    const sin = Math.sin(this.yaw), cos = Math.cos(this.yaw);
    const dx = (-sin * forward + cos * strafe) * speed;
    const dz = (-cos * forward - sin * strafe) * speed;

    const p = this.camera.position;
    const nextX = p.x + dx;
    const nextZ = p.z + dz;
    if (!this.blocked(nextX, p.z)) p.x = nextX;
    if (!this.blocked(p.x, nextZ)) p.z = nextZ;

    const stair = this.currentFloor().stairwell;
    if (stair.kind === 'stair') {
      const run = stair.size[1] - 2.4;
      const runStart = stair.center[1] - run / 2;
      const inStair = p.x > stair.center[0] - stair.size[0] / 2 + 0.4
        && p.x < stair.center[0] + stair.size[0] / 2 - 0.4
        && p.z > runStart - 0.3 && p.z < runStart + run + 0.3;
      const rise = inStair ? THREE.MathUtils.clamp((p.z - runStart) / run, 0, 1) : 0;
      p.y = this.baseY + EYE_H + rise * (stair.floorHeight || 3.2);
      // 楼梯沿 +z 上升: 到北端顶部继续前行上楼, 到南端底部继续后退下楼
      if (inStair && rise > 0.97 && dz > 0) this.changeFloor(1);
      else if (inStair && rise < 0.03 && dz < 0) this.changeFloor(-1);
    } else {
      // 电梯内保持水平, 换层由 E/W/S 按键触发
      p.y = this.baseY + EYE_H;
    }

    this.reportLocation();
  }

  /** 位置播报: 楼梯间 / 走廊 / 房间名, 变化时回调 */
  private reportLocation(force = false) {
    const p = this.camera.position;
    const floor = this.currentFloor();
    const stair = floor.stairwell;
    const inStair = p.x > stair.center[0] - stair.size[0] / 2
      && p.x < stair.center[0] + stair.size[0] / 2
      && Math.abs(p.z - stair.center[1]) < stair.size[1] / 2;
    let text = '';
    if (inStair) {
      text = stair.kind === 'elevator'
        ? `电梯间 · ${this.floorIndex}F（E/W 上行 · S 下行）`
        : `避险楼梯间 · ${this.floorIndex}F`;
    } else if (Math.abs(p.z) <= floor.corridor.width / 2 + 0.3) {
      text = `走廊 · ${this.floorIndex}F`;
    } else {
      const room = floor.rooms.find((r) => Math.abs(p.x - r.center[0]) < r.size[0] / 2 + 0.1
        && Math.abs(p.z - r.center[1]) < r.size[1] / 2 + 0.1);
      text = room ? room.name : `${this.floorIndex}F 室内`;
      if (room && floor.rooms.indexOf(room) !== this.roomIndex) {
        this.roomIndex = floor.rooms.indexOf(room);
        this.onRoomChange?.(room);
      }
    }
    if (force || text !== this.lastLocation) {
      this.lastLocation = text;
      this.onLocationChange?.(text);
    }
  }

  /** 测试辅助: 把玩家放到指定楼层楼梯口的指定 z 比例处(0=南端底, 1=北端顶) */
  debugPlacePlayer(floor: number, progress: number) {
    const target = this.model.floors.find((f) => f.index === floor);
    if (!target) return;
    this.floorIndex = floor;
    this.baseY = 0;
    this.buildFloor();
    const stair = target.stairwell;
    if (stair.kind === 'elevator') {
      this.camera.position.set(stair.center[0], this.baseY + EYE_H, stair.center[1]);
    } else {
      const run = stair.size[1] - 2.4;
      this.camera.position.set(
        stair.center[0],
        this.baseY + EYE_H + progress * (stair.floorHeight || 3.2),
        stair.center[1] - run / 2 + progress * run,
      );
    }
    this.yaw = stair.kind === 'elevator' ? -Math.PI / 2 : Math.PI; // 电梯朝东门, 楼梯朝 +z 上行
    this.pitch = 0;
    this.applyLook();
    this.setWalkMode(true);
    this.floorCooldownUntil = 0;
    this.reportLocation(true);
  }

  /** 测试辅助: 读取当前玩家状态 */
  debugState() {
    return {
      floor: this.floorIndex,
      x: Math.round(this.camera.position.x * 100) / 100,
      z: Math.round(this.camera.position.z * 100) / 100,
      y: Math.round(this.camera.position.y * 100) / 100,
      walking: this.walking,
      location: this.lastLocation,
      colliders: this.colliders.length,
      devices: this.deviceMeshes.size,
    };
  }

  /** 用实时遥测更新设备状态色 */
  applyTelemetry(devices: TwinDevice[]) {
    for (const device of devices) {
      const mesh = this.deviceMeshes.get(device.id);
      if (!mesh) continue;
      this.deviceStatus.set(device.id, device.status);
      const mat = mesh.material as THREE.MeshStandardMaterial;
      const color = device.status === 'warning' ? 0xff4d4f : device.status === 'offline' ? 0x8c8c8c : DEVICE_META[device.type].color;
      mat.color.setHex(color);
      mat.emissive.setHex(color);
    }
  }

  // ---------- 生命周期 ----------

  private handleControlStart = () => { this.goal = null; };

  private animateTo(to: THREE.Vector3, toTarget: THREE.Vector3, duration = 800) {
    this.goal = {
      from: this.camera.position.clone(), to,
      fromTarget: this.controls.target.clone(), toTarget,
      start: performance.now(), duration,
    };
  }

  private resize() {
    if (this.disposed) return;
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
  }

  private animate = () => {
    if (this.disposed) return;
    this.frame = requestAnimationFrame(this.animate);
    const now = performance.now();
    const dt = Math.min(0.05, (now - this.lastTime) / 1000);
    this.lastTime = now;

    if (this.goal) {
      const t = Math.min(1, (now - this.goal.start) / this.goal.duration);
      const k = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      this.camera.position.lerpVectors(this.goal.from, this.goal.to, k);
      this.controls.target.lerpVectors(this.goal.fromTarget, this.goal.toTarget, k);
      if (t >= 1) this.goal = null;
    }

    this.updateWalk(dt);

    const pulse = 0.45 + Math.abs(Math.sin(now / 420)) * 0.5;
    this.deviceMeshes.forEach((mesh, id) => {
      if (this.deviceStatus.get(id) === 'warning') {
        (mesh.material as THREE.MeshStandardMaterial).emissiveIntensity = pulse;
      }
    });

    if (!this.walking) this.controls.update();
    this.renderer.render(this.scene, this.camera);
  };

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.stopTour();
    cancelAnimationFrame(this.frame);
    this.resizeObserver.disconnect();
    this.renderer.domElement.removeEventListener('pointerdown', this.handlePointerDown);
    this.renderer.domElement.removeEventListener('pointermove', this.handlePointerMove);
    window.removeEventListener('pointerup', this.handlePointerUp);
    this.controls.removeEventListener('start', this.handleControlStart);
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    this.controls.dispose();
    this.clearFloor();
    this.scene.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
      const mat = mesh.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
      else if (mat) mat.dispose();
    });
    this.renderer.dispose();
    if (this.renderer.domElement.parentElement === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
