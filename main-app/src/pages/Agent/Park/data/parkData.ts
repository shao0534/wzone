// 智慧园区示例数据模型。
// 约定: 局部坐标以园区中心为原点, x 向东(米), z 向南(米), y 由 three.js 表示高度。
// 同时保留一个地理原点, 通过 localToLngLat 换算成 GCJ-02 经纬度供高德 GIS 面板使用。
// 后续接入真实数据时, 只需替换 createParkModel() 的返回值, 视图层无需改动。

export type BuildingType = 'office' | 'lab' | 'dorm' | 'canteen' | 'gym' | 'utility';

export type BuildingStatus = 'normal' | 'warning' | 'offline';

export interface Building {
  id: string;
  name: string;
  type: BuildingType;
  code: string;
  /** 局部平面轮廓 [x, z][]，顺时针 */
  footprint: Array<[number, number]>;
  /** 建筑高度(米) */
  height: number;
  floors: number;
  area: number;
  description: string;
  /** 数字孪生阶段接入的实时状态, 当前为静态示例值 */
  status: BuildingStatus;
}

export interface Road {
  id: string;
  name: string;
  /** 局部坐标起点/终点 [x, z] */
  from: [number, number];
  to: [number, number];
  width: number;
}

export interface GreenArea {
  id: string;
  name: string;
  center: [number, number];
  size: [number, number];
}

/** 园区地理原点(GCJ-02)。示例取中关村附近, 可替换为真实园区坐标。 */
export const PARK_ORIGIN = { lng: 116.3075, lat: 39.9841 };

/** 局部米制坐标 → GCJ-02 经纬度(原点附近的小范围近似, 足够园区级精度) */
export function localToLngLat(x: number, z: number): { lng: number; lat: number } {
  const lat = PARK_ORIGIN.lat - z / 111320;
  const lng = PARK_ORIGIN.lng + x / (111320 * Math.cos((PARK_ORIGIN.lat * Math.PI) / 180));
  return { lng, lat };
}

export const BUILDING_TYPE_META: Record<BuildingType, { label: string; color: number; gisColor: string }> = {
  office: { label: '办公', color: 0x4c8dff, gisColor: '#4c8dff' },
  lab: { label: '研发', color: 0x36cfc9, gisColor: '#36cfc9' },
  dorm: { label: '宿舍', color: 0xf5a623, gisColor: '#f5a623' },
  canteen: { label: '配套', color: 0xff85b8, gisColor: '#ff85b8' },
  gym: { label: '文体', color: 0x9254de, gisColor: '#9254de' },
  utility: { label: '设施', color: 0x8c8c8c, gisColor: '#8c8c8c' },
};

function rect(x: number, z: number, w: number, d: number): Array<[number, number]> {
  return [
    [x - w / 2, z - d / 2],
    [x + w / 2, z - d / 2],
    [x + w / 2, z + d / 2],
    [x - w / 2, z + d / 2],
  ];
}

export interface ParkModel {
  origin: typeof PARK_ORIGIN;
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  buildings: Building[];
  roads: Road[];
  greens: GreenArea[];
  trees: Array<[number, number]>;
  water: { center: [number, number]; radius: number };
}

/** 程序生成示例园区。约 500m × 400m，14 栋建筑 + 路网 + 绿化 + 景观湖。 */
export function createParkModel(): ParkModel {
  const buildings: Building[] = [
    { id: 'B01', name: '总部研发大厦', type: 'office', code: 'A-01', footprint: rect(-20, -130, 72, 46), height: 78, floors: 20, area: 33120, description: '园区地标建筑，集办公与研发于一体', status: 'normal' },
    { id: 'B02', name: '研发中心 A', type: 'lab', code: 'A-02', footprint: rect(-150, -125, 62, 42), height: 46, floors: 12, area: 26040, description: '核心研发实验室', status: 'normal' },
    { id: 'B03', name: '研发中心 B', type: 'lab', code: 'A-03', footprint: rect(-75, -125, 56, 42), height: 40, floors: 10, area: 23520, description: '产品研发与测试', status: 'normal' },
    { id: 'B04', name: '数据中心', type: 'utility', code: 'A-04', footprint: rect(85, -122, 54, 40), height: 26, floors: 5, area: 10800, description: '机房与算力中心', status: 'warning' },
    { id: 'B05', name: '测试中心', type: 'lab', code: 'A-05', footprint: rect(165, -115, 50, 44), height: 30, floors: 7, area: 15400, description: '产品可靠性测试', status: 'normal' },
    { id: 'B06', name: '员工食堂', type: 'canteen', code: 'B-01', footprint: rect(-165, -18, 52, 36), height: 16, floors: 3, area: 5616, description: '员工餐厅与休闲区', status: 'normal' },
    { id: 'B07', name: '创新实验室', type: 'lab', code: 'B-02', footprint: rect(-85, -18, 60, 40), height: 28, floors: 7, area: 16800, description: '前沿技术孵化', status: 'normal' },
    { id: 'B08', name: '会议中心', type: 'office', code: 'B-03', footprint: rect(10, -18, 46, 34), height: 20, floors: 4, area: 6256, description: '会议与接待', status: 'normal' },
    { id: 'B09', name: '文体中心', type: 'gym', code: 'B-04', footprint: rect(115, -18, 68, 48), height: 22, floors: 4, area: 13056, description: '体育馆与活动中心', status: 'normal' },
    { id: 'B10', name: '人才公寓 1', type: 'dorm', code: 'C-01', footprint: rect(-165, 92, 46, 30), height: 38, floors: 12, area: 16560, description: '员工宿舍', status: 'normal' },
    { id: 'B11', name: '人才公寓 2', type: 'dorm', code: 'C-02', footprint: rect(-95, 92, 46, 30), height: 38, floors: 12, area: 16560, description: '员工宿舍', status: 'normal' },
    { id: 'B12', name: '产品展示中心', type: 'office', code: 'C-03', footprint: rect(0, 92, 52, 36), height: 18, floors: 3, area: 5616, description: '产品展厅与参观接待', status: 'normal' },
    { id: 'B13', name: '动力站', type: 'utility', code: 'C-04', footprint: rect(100, 92, 40, 28), height: 12, floors: 2, area: 2240, description: '供电供热基础设施', status: 'offline' },
    { id: 'B14', name: '园区门楼', type: 'office', code: 'D-01', footprint: rect(0, 180, 22, 12), height: 8, floors: 2, area: 528, description: '主入口与访客登记', status: 'normal' },
  ];

  const roads: Road[] = [
    { id: 'R1', name: '科创大道', from: [-240, -65], to: [240, -65], width: 16 },
    { id: 'R2', name: '园区环路', from: [-240, 55], to: [240, 55], width: 14 },
    { id: 'R3', name: '中轴路', from: [-30, -210], to: [-30, 210], width: 12 },
    { id: 'R4', name: '东侧路', from: [155, -210], to: [155, 210], width: 10 },
    { id: 'R5', name: '西侧路', from: [-205, -210], to: [-205, 210], width: 10 },
  ];

  const greens: GreenArea[] = [
    { id: 'G1', name: '中心广场绿地', center: [-30, 5], size: [70, 34] },
    { id: 'G2', name: '南侧景观带', center: [55, 145], size: [90, 30] },
    { id: 'G3', name: '西侧绿地', center: [-215, 20], size: [26, 60] },
    { id: 'G4', name: '东侧绿地', center: [215, 60], size: [30, 70] },
  ];

  // 用确定性伪随机散布树木, 避免每次渲染位置跳变
  const trees: Array<[number, number]> = [];
  let seed = 20261130;
  const rand = () => {
    seed = (seed * 9301 + 49297) % 233280;
    return seed / 233280;
  };
  for (const g of greens) {
    for (let i = 0; i < 10; i += 1) {
      trees.push([
        g.center[0] + (rand() - 0.5) * g.size[0] * 0.85,
        g.center[1] + (rand() - 0.5) * g.size[1] * 0.85,
      ]);
    }
  }

  return {
    origin: PARK_ORIGIN,
    bounds: { minX: -250, maxX: 250, minZ: -210, maxZ: 210 },
    buildings,
    roads,
    greens,
    trees,
    water: { center: [75, 145], radius: 22 },
  };
}
