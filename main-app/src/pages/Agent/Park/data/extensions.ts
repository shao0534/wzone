// 精模 / 数字孪生扩展契约。
import type { Building } from './parkData';
import type { InteriorModel, Room, TwinDevice } from './interiorData';

/** 建筑实时状态(数字孪生阶段由后端推送或轮询写入) */
export interface BuildingTelemetry {
  buildingId: string;
  status: 'normal' | 'warning' | 'offline';
  occupancy?: number;     // 当前人数
  temperature?: number;   // 室内温度 ℃
  powerKw?: number;       // 实时功率 kW
  updatedAt?: string;
}

/**
 * 孪生数据适配层: 接入真实数据源时实现该接口并在 Park 容器中注入即可,
 * 视图层与信息卡无需改动。
 */
export interface TwinDataSource {
  listTelemetry(): Promise<BuildingTelemetry[]>;
  getTelemetry(buildingId: string): Promise<BuildingTelemetry | null>;
}

export const staticTwinSource: TwinDataSource = {
  async listTelemetry() { return []; },
  async getTelemetry(_buildingId: string) { return null; },
};

/** 房间级遥测快照(精模室内阶段使用) */
export interface RoomTelemetry {
  roomId: string;
  devices: TwinDevice[];
  occupancy: number;
  updatedAt: string;
}

export type TelemetrySnapshot = Record<string, RoomTelemetry>;

export interface TwinAlert {
  id: string;
  room: Room;
  device: TwinDevice;
  level: 'warning' | 'offline';
  text: string;
  time: string;
}

export interface TwinStats {
  deviceTotal: number;
  normal: number;
  warning: number;
  offline: number;
  occupancy: number;
  avgTemperature: number;
  powerKw: number;
}

/** 室内数字孪生数据源: 真实项目可替换为 WebSocket / SSE / REST 轮询实现 */
export interface InteriorTwinDataSource {
  snapshot(model: InteriorModel): TelemetrySnapshot;
  subscribe(model: InteriorModel, onUpdate: (data: TelemetrySnapshot) => void, intervalMs?: number): () => void;
  alerts(model: InteriorModel, data: TelemetrySnapshot): TwinAlert[];
  stats(model: InteriorModel, data: TelemetrySnapshot): TwinStats;
}

/**
 * 精模加载契约: 为建筑提供 GLB/GLTF 模型地址替换程序化体块。
 * 当前室内精模由 interiorData 程序化生成, 有真实模型时可按此注册。
 */
export interface FineModelDescriptor {
  buildingId: string;
  url: string;
  scale?: number;
  rotationY?: number;
}

export type FineModelRegistry = Record<string, FineModelDescriptor>;
export const emptyFineModels: FineModelRegistry = {};

/** 阶段路线, 供 UI 展示进度 */
export const STAGES = [
  { key: 'white', label: '白模', done: true, desc: '轮廓体块 + 相机漫游 + 拾取交互' },
  { key: 'fine', label: '精模', done: true, desc: '玻璃幕墙 + 楼层/房间室内装修 + 逐间看房' },
  { key: 'twin', label: '数字孪生', done: true, desc: '设备 / 告警 / 能耗空间联动' },
] as const;
