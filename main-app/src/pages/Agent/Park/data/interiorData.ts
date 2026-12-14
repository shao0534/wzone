// 精模 / 数字孪生阶段的建筑室内数据模型。
// 由建筑 footprint 程序化生成楼层 → 房间 → 家具装饰 → 设备点位,
// 替换真实数据时只需实现相同结构 (例如从 BIM / IFC / 户型 JSON 转换)。

import type { Building } from './parkData';

export type RoomType =
  | 'workspace' | 'meeting' | 'lab' | 'bedroom' | 'living' | 'dining'
  | 'kitchen' | 'lobby' | 'pantry' | 'restroom' | 'server' | 'fitness'
  | 'reception' | 'exhibit' | 'utility';

export type FurnitureType =
  | 'desk' | 'chair' | 'cabinet' | 'sofa' | 'bed' | 'meetingTable'
  | 'labBench' | 'diningTable' | 'plant' | 'lamp' | 'screen' | 'shelf'
  | 'rack' | 'fridge' | 'tv' | 'rug' | 'picture' | 'stool';

export type DeviceType = 'ac' | 'light' | 'smoke' | 'camera' | 'sensor' | 'access';

export interface FurnitureItem {
  id: string;
  type: FurnitureType;
  name: string;
  /** 房间内局部坐标(米), 房间中心为原点 */
  position: [number, number];
  rotation: number;
  /** 宽, 高, 深(米) */
  size: [number, number, number];
  color: number;
}

export interface TwinDevice {
  id: string;
  name: string;
  type: DeviceType;
  position: [number, number];
  status: 'normal' | 'warning' | 'offline';
  metrics: Record<string, number>;
}

/** 室内净高(米), 落地窗高度以此为基准 */
export const INTERIOR_WALL_H = 3.2;

/** 墙上的洞口(门 / 窗), wall 为房间四边之一, center 为沿该墙的中心坐标 */
export interface Opening {
  wall: 'north' | 'south' | 'east' | 'west';
  center: number;
  width: number;
  height: number;
  /** 门/窗类型, 决定墙体是否落地(窗不设窗台)与门扇开启方式 */
  kind: 'door' | 'window';
}

export interface Room {
  id: string;
  name: string;
  type: RoomType;
  floor: number;
  index: number;
  /** 房间净宽 x 净深(米) */
  size: [number, number];
  /** 房间中心相对楼层原点的局部坐标 */
  center: [number, number];
  area: number;
  description: string;
  /** 房门(朝走廊开)与外窗(朝外墙开) */
  door: Opening;
  window: Opening;
  furniture: FurnitureItem[];
  devices: TwinDevice[];
}

/** 贯通走廊 */
export interface Corridor {
  /** 沿 x 方向的可走区间 */
  minX: number;
  maxX: number;
  width: number;
}

/** 垂直交通井: 位于走廊西端。>5 层的建筑用电梯, ≤5 层用紧凑型避险楼梯 */
export interface Stairwell {
  /** 'elevator' 电梯井(按 E/W 上行、S 下行) / 'stair' 紧凑楼梯(沿 z 上行) */
  kind: 'elevator' | 'stair';
  center: [number, number];
  /** x 宽 x z 深(米) */
  size: [number, number];
  /** 楼梯口/电梯口(东门)中心 x */
  entryX: number;
  /** 每层踏步数(电梯忽略) */
  steps: number;
  floorHeight: number;
}

export interface Floor {
  index: number;
  name: string;
  rooms: Room[];
  corridor: Corridor;
  stairwell: Stairwell;
  /** 楼层净边界(局部坐标) */
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
}

export interface InteriorModel {
  buildingId: string;
  buildingName: string;
  floors: Floor[];
}

export const ROOM_META: Record<RoomType, { label: string; floorColor: number; wallColor: number; desc: string }> = {
  workspace: { label: '开放办公', floorColor: 0xd8c3a5, wallColor: 0xf5f1e8, desc: '员工工位区，配可升降办公桌与人体工学椅' },
  meeting: { label: '会议室', floorColor: 0xc9b79c, wallColor: 0xf1f3f5, desc: '视频会议室，支持远程协作与投屏' },
  lab: { label: '研发实验室', floorColor: 0xc7d3da, wallColor: 0xeef4f7, desc: '研发测试区，配置实验台与仪器机柜' },
  bedroom: { label: '卧室', floorColor: 0xdcc3a0, wallColor: 0xfaf3e8, desc: '员工宿舍卧室，配床、衣柜与书桌' },
  living: { label: '客厅', floorColor: 0xd6c4ab, wallColor: 0xfaf6ef, desc: '公共会客与休闲区' },
  dining: { label: '餐厅', floorColor: 0xcdb99b, wallColor: 0xfbf6ee, desc: '员工就餐区' },
  kitchen: { label: '厨房', floorColor: 0xd2d8d8, wallColor: 0xf2f6f7, desc: '后厨操作间' },
  lobby: { label: '大堂', floorColor: 0xc2c9cf, wallColor: 0xf7f9fb, desc: '入口大堂与访客等候区' },
  pantry: { label: '茶水间', floorColor: 0xd5c6b0, wallColor: 0xf8f4ec, desc: '茶水、咖啡与简餐区' },
  restroom: { label: '卫生间', floorColor: 0xcdd8dc, wallColor: 0xf4f8fa, desc: '公共卫生间' },
  server: { label: '机房', floorColor: 0xbcc4cc, wallColor: 0xe9eef3, desc: '服务器与网络设备区，恒温恒湿' },
  fitness: { label: '健身区', floorColor: 0xc8b8a0, wallColor: 0xf2f5f7, desc: '健身房与活动区' },
  reception: { label: '接待区', floorColor: 0xc6cdd3, wallColor: 0xf8fafc, desc: '访客接待与展示区' },
  exhibit: { label: '展厅', floorColor: 0xc4cbd2, wallColor: 0xf6f8fa, desc: '产品展示与参观接待区' },
  utility: { label: '设备间', floorColor: 0xbcc6cd, wallColor: 0xeef2f5, desc: '配电、空调与动力设备区' },
};

/** 不同建筑类型的房间序列(按楼层循环取用) */
const ROOM_PLAN: Record<Building['type'], RoomType[]> = {
  office: ['workspace', 'meeting', 'workspace', 'pantry', 'reception', 'restroom'],
  lab: ['lab', 'workspace', 'meeting', 'lab', 'server', 'pantry'],
  dorm: ['bedroom', 'bedroom', 'living', 'restroom', 'pantry'],
  canteen: ['dining', 'kitchen', 'dining', 'pantry', 'restroom'],
  gym: ['fitness', 'fitness', 'reception', 'restroom', 'pantry'],
  utility: ['server', 'utility', 'utility', 'meeting'],
};

function hashSeed(...parts: Array<string | number>) {
  let h = 2166136261;
  for (const ch of parts.join('|')) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function rng(seed: number) {
  let s = seed || 1;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

const R = (v: number) => Math.round(v * 100) / 100;

/** 按房间类型与尺寸生成家具装饰(相对房间中心的米制坐标) */
function makeFurniture(type: RoomType, w: number, d: number, seed: number): FurnitureItem[] {
  const rand = rng(seed);
  const items: FurnitureItem[] = [];
  let n = 0;
  const add = (f: Omit<FurnitureItem, 'id'>) => items.push({ ...f, id: `F${seed}-${n++}` });
  const halfW = w / 2, halfD = d / 2;

  // 通用: 靠墙矮柜 + 绿植 + 壁挂装饰
  add({ type: 'cabinet', name: '储物柜', position: [-halfW + 1.1, -halfD + 0.55], rotation: 0, size: [1.8, 1.1, 0.55], color: 0x9d7f5f });
  add({ type: 'plant', name: '绿植', position: [halfW - 1.2, halfD - 1.2], rotation: 0, size: [0.9, 1.6, 0.9], color: 0x4e9a5c });
  add({ type: 'picture', name: '装饰画', position: [0, -halfD + 0.08], rotation: 0, size: [2.2, 1.1, 0.06], color: 0x6a8fbf });

  switch (type) {
    case 'workspace': {
      const cols = Math.max(2, Math.floor(w / 3.4));
      const rows = Math.max(2, Math.floor(d / 3.2));
      for (let i = 0; i < cols; i += 1) {
        for (let j = 0; j < rows; j += 1) {
          const x = -halfW + (i + 0.6) * (w / cols);
          const z = -halfD + (j + 0.6) * (d / rows);
          add({ type: 'desk', name: '升降办公桌', position: [R(x), R(z)], rotation: 0, size: [1.6, 0.75, 0.8], color: 0xb99770 });
          add({ type: 'chair', name: '人体工学椅', position: [R(x), R(z + 0.85)], rotation: Math.PI, size: [0.6, 1.1, 0.6], color: 0x37424f });
          if (rand() > 0.4) add({ type: 'screen', name: '显示器', position: [R(x), R(z - 0.25)], rotation: 0, size: [0.7, 0.45, 0.06], color: 0x1d2733 });
        }
      }
      break;
    }
    case 'meeting': {
      add({ type: 'meetingTable', name: '会议长桌', position: [0, 0], rotation: 0, size: [Math.min(w * 0.55, 4.4), 0.76, Math.min(d * 0.4, 1.8)], color: 0x8c6d50 });
      const seats = Math.max(4, Math.min(10, Math.floor(w / 1.3)));
      for (let i = 0; i < seats; i += 1) {
        const t = i / seats;
        add({ type: 'chair', name: '会议椅', position: [R(-halfW * 0.5 + t * w * 0.5), R(-halfD * 0.42)], rotation: 0, size: [0.55, 1, 0.55], color: 0x3a4653 });
        add({ type: 'chair', name: '会议椅', position: [R(-halfW * 0.5 + t * w * 0.5), R(halfD * 0.42)], rotation: Math.PI, size: [0.55, 1, 0.55], color: 0x3a4653 });
      }
      add({ type: 'screen', name: '投屏电视', position: [0, -halfD + 0.1], rotation: 0, size: [2.4, 1.3, 0.08], color: 0x1a2330 });
      break;
    }
    case 'lab': {
      const cols = Math.max(2, Math.floor(w / 4));
      for (let i = 0; i < cols; i += 1) {
        const x = -halfW + (i + 0.7) * (w / cols);
        add({ type: 'labBench', name: '实验台', position: [R(x), 0], rotation: 0, size: [2.4, 0.92, 1.1], color: 0xd9e0e4 });
        add({ type: 'rack', name: '仪器机柜', position: [R(x), R(-halfD + 1)], rotation: 0, size: [0.9, 1.9, 0.7], color: 0x5a6b7a });
        add({ type: 'stool', name: '实验凳', position: [R(x), R(1.2)], rotation: 0, size: [0.45, 0.7, 0.45], color: 0x405264 });
      }
      break;
    }
    case 'bedroom': {
      add({ type: 'bed', name: '双人床', position: [-halfW * 0.45, 0], rotation: 0, size: [1.8, 0.55, 2.1], color: 0xa88872 });
      add({ type: 'shelf', name: '衣柜', position: [halfW - 0.6, -halfD + 1.2], rotation: 0, size: [1.2, 2.2, 0.6], color: 0x8d7157 });
      add({ type: 'desk', name: '书桌', position: [halfW - 1.2, halfD - 1.4], rotation: Math.PI, size: [1.4, 0.75, 0.7], color: 0xb99770 });
      add({ type: 'chair', name: '座椅', position: [halfW - 1.2, halfD - 2.1], rotation: 0, size: [0.55, 1, 0.55], color: 0x46525f });
      break;
    }
    case 'living': {
      add({ type: 'sofa', name: '三人沙发', position: [0, -halfD + 1.2], rotation: 0, size: [2.6, 0.9, 0.95], color: 0x6f7f8c });
      add({ type: 'rug', name: '地毯', position: [0, 0.6], rotation: 0, size: [3.2, 0.04, 2.2], color: 0xb98f74 });
      add({ type: 'tv', name: '电视柜', position: [0, halfD - 1], rotation: Math.PI, size: [2.2, 0.55, 0.5], color: 0x4d5a66 });
      add({ type: 'lamp', name: '落地灯', position: [-halfW + 1, halfD - 1], rotation: 0, size: [0.4, 1.7, 0.4], color: 0xe0c98f });
      break;
    }
    case 'dining': {
      const tables = Math.max(2, Math.floor(w / 4));
      for (let i = 0; i < tables; i += 1) {
        const x = -halfW + (i + 0.7) * (w / tables);
        add({ type: 'diningTable', name: '餐桌', position: [R(x), 0], rotation: 0, size: [1.8, 0.76, 1.1], color: 0xb08a63 });
        for (const dz of [-0.9, 0.9]) {
          add({ type: 'stool', name: '餐椅', position: [R(x), R(dz)], rotation: 0, size: [0.45, 0.85, 0.45], color: 0x4a5866 });
        }
      }
      break;
    }
    case 'kitchen': {
      add({ type: 'labBench', name: '操作台', position: [0, -halfD + 1], rotation: 0, size: [Math.min(w * 0.7, 4), 0.92, 1], color: 0xd8e0e3 });
      add({ type: 'fridge', name: '冷藏柜', position: [halfW - 0.8, halfD - 1], rotation: 0, size: [1, 1.9, 0.8], color: 0xc9d2d8 });
      add({ type: 'cabinet', name: '调料柜', position: [-halfW + 1, halfD - 1], rotation: 0, size: [1.6, 1.2, 0.6], color: 0xa38a6c });
      break;
    }
    case 'server':
    case 'utility': {
      const racks = Math.max(3, Math.floor(w / 2.2));
      for (let i = 0; i < racks; i += 1) {
        const x = -halfW + (i + 0.7) * (w / racks);
        add({ type: 'rack', name: type === 'server' ? '服务器机柜' : '配电柜', position: [R(x), R(-halfD + 1.2)], rotation: 0, size: [0.8, 2.1, 1], color: 0x4c5b69 });
      }
      break;
    }
    case 'fitness': {
      for (let i = 0; i < 3; i += 1) {
        const x = -halfW + (i + 1) * (w / 4);
        add({ type: 'labBench', name: '训练器械', position: [R(x), 0], rotation: 0, size: [1.4, 1.1, 1.4], color: 0x3f4e5c });
      }
      add({ type: 'rug', name: '瑜伽垫区', position: [0, halfD - 1.6], rotation: 0, size: [3, 0.04, 1.8], color: 0x8ba98a });
      break;
    }
    case 'lobby':
    case 'reception':
    case 'exhibit': {
      add({ type: 'cabinet', name: '接待台', position: [0, -halfD + 1.4], rotation: 0, size: [Math.min(w * 0.5, 3.6), 1.1, 0.8], color: 0x8c9aa6 });
      add({ type: 'sofa', name: '等候沙发', position: [-halfW * 0.5, halfD - 1.3], rotation: 0, size: [2.2, 0.85, 0.9], color: 0x6f7f8c });
      add({ type: 'sofa', name: '等候沙发', position: [halfW * 0.5, halfD - 1.3], rotation: 0, size: [2.2, 0.85, 0.9], color: 0x6f7f8c });
      add({ type: 'rug', name: '地毯', position: [0, 0], rotation: 0, size: [Math.min(w * 0.6, 5), 0.04, Math.min(d * 0.5, 3.5)], color: 0xb9a38a });
      break;
    }
    case 'pantry': {
      add({ type: 'cabinet', name: '茶水吧台', position: [0, -halfD + 0.9], rotation: 0, size: [2.4, 1, 0.6], color: 0xa98b68 });
      add({ type: 'fridge', name: '冰箱', position: [halfW - 0.8, -halfD + 0.9], rotation: 0, size: [0.8, 1.7, 0.7], color: 0xd2d9dd });
      add({ type: 'stool', name: '吧椅', position: [0, -halfD + 2], rotation: 0, size: [0.45, 0.8, 0.45], color: 0x4c5a67 });
      break;
    }
    case 'restroom': {
      for (let i = 0; i < 3; i += 1) {
        add({ type: 'cabinet', name: '洗手台', position: [R(-halfW + (i + 0.7) * (w / 3)), -halfD + 0.7], rotation: 0, size: [1.1, 0.85, 0.55], color: 0xdbe2e6 });
      }
      break;
    }
  }
  return items;
}

/** 按房间类型生成设备点位与孪生指标 */
function makeDevices(type: RoomType, w: number, d: number, seed: number): TwinDevice[] {
  const rand = rng(seed);
  const list: TwinDevice[] = [];
  const add = (t: DeviceType, name: string, x: number, z: number, metrics: Record<string, number>) => {
    const r = rand();
    list.push({
      id: `D${seed}-${list.length}`,
      name,
      type: t,
      position: [R(x), R(z)],
      status: r > 0.995 ? 'offline' : r > 0.985 ? 'warning' : 'normal',
      metrics,
    });
  };
  add('camera', '网络摄像头', -w / 2 + 0.35, -d / 2 + 0.35, { online: 1 });
  add('ac', '中央空调出风口', 0, -d / 2 + 0.4, {
    temperature: R(22 + rand() * 5),
    humidity: R(40 + rand() * 20),
    powerKw: R(0.4 + rand() * 1.8),
  });
  add('light', '智能照明', w / 2 - 0.4, -d / 2 + 0.4, { brightness: R(60 + rand() * 40), powerKw: R(0.05 + rand() * 0.15) });
  add('smoke', '烟感探测器', w / 2 - 0.4, d / 2 - 0.4, { smoke: R(rand() * 0.2) });
  add('sensor', '温湿度传感器', -w / 2 + 0.4, d / 2 - 0.4, {
    temperature: R(22 + rand() * 5),
    humidity: R(40 + rand() * 20),
    pm25: R(8 + rand() * 30),
  });
  if (type === 'server' || type === 'utility' || type === 'lab') {
    add('access', '门禁读卡器', 0, d / 2 - 0.3, { accessCount: Math.floor(rand() * 120) });
  }
  return list;
}

/** 为一栋建筑生成完整室内模型(所有楼层、贯通走廊、避险楼梯与房间) */
export function createInteriorModel(building: Building): InteriorModel {
  const xs = building.footprint.map((p) => p[0]);
  const zs = building.footprint.map((p) => p[1]);
  const bw = Math.max(...xs) - Math.min(...xs);
  const bd = Math.max(...zs) - Math.min(...zs);
  const plan = ROOM_PLAN[building.type];
  const floors: Floor[] = [];
  const floorH = building.height / building.floors;
  const wall = 0.3;
  const bounds = { minX: -bw / 2 + wall, maxX: bw / 2 - wall, minZ: -bd / 2 + wall, maxZ: bd / 2 - wall };

  // 走廊沿 x 贯穿(加宽至 3.6~4.2m); 北侧房间门朝南, 南侧房间门朝北
  const corridorWidth = bw > 45 ? 4.2 : 3.6;
  // 垂直交通: >5 层用电梯(紧凑井道), ≤5 层用缩小面积的避险楼梯
  const useElevator = building.floors > 5;
  const stairW = useElevator
    ? R(Math.min(4.4, Math.max(3.8, bw * 0.1)))
    : R(Math.min(5.2, Math.max(3.6, bw * 0.12)));
  const stairD = useElevator
    ? stairW
    : R(Math.min(bd - 1.6, Math.max(6.4, bd * 0.42)));
  const stairCenter: [number, number] = [R(bounds.minX + stairW / 2), 0];
  const stairwell: Stairwell = {
    kind: useElevator ? 'elevator' : 'stair',
    center: stairCenter,
    size: [stairW, stairD],
    entryX: R(stairCenter[0] + stairW / 2),
    steps: useElevator ? 0 : 12,
    floorHeight: R(floorH),
  };
  const corridor: Corridor = { minX: R(stairwell.entryX + 0.2), maxX: R(bounds.maxX - 0.2), width: corridorWidth };

  // 房间区域: x 为楼梯口以东, z 为走廊南北两侧
  const usableW = corridor.maxX - corridor.minX;
  const cols = bw > 62 ? 5 : bw > 44 ? 4 : bw > 30 ? 3 : 2;
  const cellW = usableW / cols;
  const sideDepth = R((bd - 1.2 - corridorWidth) / 2);
  const rowCenterZ = R(corridorWidth / 2 + sideDepth / 2);
  const roomW = R(cellW - 0.3);
  const roomD = R(sideDepth - 0.3);

  for (let f = 1; f <= building.floors; f += 1) {
    const rooms: Room[] = [];
    for (let side = 0; side < 2; side += 1) {
      const north = side === 0;
      for (let c = 0; c < cols; c += 1) {
        const idx = side * cols + c;
        const roomType = f === 1 && idx === 0
          ? (building.type === 'dorm' ? 'lobby' : 'reception')
          : plan[(idx + f) % plan.length];
        const meta = ROOM_META[roomType];
        const cx = R(corridor.minX + cellW * (c + 0.5));
        const cz = north ? -rowCenterZ : rowCenterZ;
        const seed = hashSeed(building.id, f, idx);
        const number = idx + 1;
        const doorWall: Opening['wall'] = north ? 'south' : 'north';
        const windowWall: Opening['wall'] = north ? 'north' : 'south';
        // 门窗避让: 去掉门洞正前方与落地窗前的家具, 保证门扇与窗不被遮挡
        const furniture = makeFurniture(roomType, roomW, roomD, seed).filter((item) => {
          const localZ = item.position[1];
          const windowSideZ = north ? -roomD / 2 : roomD / 2;
          const doorSideZ = north ? roomD / 2 : -roomD / 2;
          if (Math.abs(localZ - windowSideZ) < 1.1) return false;
          if (Math.abs(localZ - doorSideZ) < 1.2 && Math.abs(item.position[0]) < 1.3) return false;
          return true;
        });
        rooms.push({
          id: `${building.id}-F${f}-R${number}`,
          name: `${meta.label} ${String(number).padStart(2, '0')}`,
          type: roomType,
          floor: f,
          index: number,
          size: [roomW, roomD],
          center: [cx, cz],
          area: R(roomW * roomD),
          description: meta.desc,
          door: { wall: doorWall, center: R(cx), width: 1.5, height: 2.2, kind: 'door' },
          // 全屏落地窗: 宽近整面墙, 高近净高, 无窗台
          window: {
            wall: windowWall,
            center: R(cx),
            width: R(roomW - 0.6),
            height: R(INTERIOR_WALL_H - 0.24),
            kind: 'window',
          },
          furniture,
          devices: makeDevices(roomType, roomW, roomD, seed),
        });
      }
    }
    floors.push({
      index: f,
      name: f === 1 ? '1F · 首层' : `${f}F · ${f === building.floors ? '顶层' : '标准层'}`,
      rooms,
      corridor,
      stairwell,
      bounds,
    });
  }
  return { buildingId: building.id, buildingName: building.name, floors };
}

export const DEVICE_META: Record<DeviceType, { label: string; color: number; unit: string }> = {
  camera: { label: '摄像头', color: 0x4c8dff, unit: '路' },
  ac: { label: '空调', color: 0x36cfc9, unit: '台' },
  light: { label: '照明', color: 0xf5c542, unit: '盏' },
  smoke: { label: '烟感', color: 0xff7a45, unit: '个' },
  sensor: { label: '传感器', color: 0x9254de, unit: '个' },
  access: { label: '门禁', color: 0x52c41a, unit: '套' },
};
