// 数字孪生模拟数据源。真实项目把此类替换为 WebSocket / SSE / REST 轮询实现即可,
// 页面只依赖 extensions.ts 中的 InteriorTwinDataSource 契约。

import type { InteriorModel, TwinDevice } from './interiorData';
import { DEVICE_META } from './interiorData';
import type {
  InteriorTwinDataSource, TelemetrySnapshot, TwinAlert, TwinStats,
} from './extensions';

function clamp(v: number, min: number, max: number) {
  return Math.max(min, Math.min(max, v));
}

function jitter() {
  return (Math.random() - 0.5) * 2;
}

function baseOccupancy(type: string) {
  if (type === 'workspace' || type === 'lab') return 8 + Math.floor(Math.random() * 12);
  if (type === 'meeting') return Math.floor(Math.random() * 12);
  if (type === 'bedroom') return 1 + Math.floor(Math.random() * 3);
  if (type === 'dining' || type === 'fitness') return 4 + Math.floor(Math.random() * 16);
  if (type === 'server' || type === 'utility') return Math.floor(Math.random() * 2);
  return 1 + Math.floor(Math.random() * 5);
}

function nowText() {
  return new Date().toLocaleTimeString('zh-CN', { hour12: false });
}

export class SimulatedTwinSource implements InteriorTwinDataSource {
  snapshot(model: InteriorModel): TelemetrySnapshot {
    const data: TelemetrySnapshot = {};
    const stamp = nowText();
    for (const floor of model.floors) {
      for (const room of floor.rooms) {
        data[room.id] = {
          roomId: room.id,
          devices: room.devices.map((d) => ({ ...d, metrics: { ...d.metrics } })),
          occupancy: baseOccupancy(room.type),
          updatedAt: stamp,
        };
      }
    }
    return data;
  }

  subscribe(model: InteriorModel, onUpdate: (data: TelemetrySnapshot) => void, intervalMs = 4000) {
    this.snapshotCache = this.snapshot(model);
    onUpdate(this.snapshotCache);
    const timer = window.setInterval(() => {
      // 每次更新都在上一份快照上做小幅波动, 模拟传感器数据
      onUpdate(this.tick());
    }, intervalMs);
    return () => window.clearInterval(timer);
  }

  /** 由调用方保存最新快照后驱动一次数据波动 */
  tick(_version = 0, previous?: TelemetrySnapshot): TelemetrySnapshot {
    const base = previous ?? this.snapshotCache ?? {};
    const next: TelemetrySnapshot = {};
    for (const [roomId, room] of Object.entries(base)) {
      next[roomId] = {
        ...room,
        devices: room.devices.map((d) => {
          const metrics = { ...d.metrics };
          if (metrics.temperature !== undefined) metrics.temperature = Math.round(clamp(metrics.temperature + jitter() * 0.4, 18, 32) * 10) / 10;
          if (metrics.humidity !== undefined) metrics.humidity = Math.round(clamp(metrics.humidity + jitter(), 30, 70) * 10) / 10;
          if (metrics.powerKw !== undefined) metrics.powerKw = Math.round(clamp(metrics.powerKw + jitter() * 0.08, 0, 8) * 100) / 100;
          if (metrics.brightness !== undefined) metrics.brightness = Math.round(clamp(metrics.brightness + jitter() * 3, 20, 100));
          if (metrics.pm25 !== undefined) metrics.pm25 = Math.round(clamp(metrics.pm25 + jitter() * 2, 2, 90));
          // 低概率状态翻转, 让告警列表有真实变化
          let status = d.status;
          const r = Math.random();
          if (status === 'normal' && r > 0.997) status = 'warning';
          else if (status === 'warning' && r > 0.6) status = 'normal';
          return { ...d, metrics, status };
        }),
        occupancy: Math.max(0, room.occupancy + (Math.random() > 0.6 ? (Math.random() > 0.5 ? 1 : -1) : 0)),
        updatedAt: nowText(),
      };
    }
    this.snapshotCache = next;
    return next;
  }

  private snapshotCache?: TelemetrySnapshot;

  alerts(model: InteriorModel, data: TelemetrySnapshot): TwinAlert[] {
    const result: TwinAlert[] = [];
    for (const floor of model.floors) {
      for (const room of floor.rooms) {
        const rt = data[room.id];
        if (!rt) continue;
        for (const device of rt.devices) {
          if (device.status === 'normal') continue;
          const meta = DEVICE_META[device.type];
          const m = device.metrics;
          const detail: Record<string, string> = {
            camera: '视频信号异常',
            ac: `温度 ${m.temperature ?? '--'}℃ / 功率 ${m.powerKw ?? '--'}kW 异常`,
            smoke: `烟雾浓度 ${m.smoke ?? '--'}% 偏高`,
            light: `亮度 ${m.brightness ?? '--'}% 异常`,
            sensor: `PM2.5 ${m.pm25 ?? '--'} 超标`,
            access: '通行记录异常',
          };
          result.push({
            id: `${room.id}-${device.id}`,
            room,
            device,
            level: device.status === 'offline' ? 'offline' : 'warning',
            text: device.status === 'offline'
              ? `${meta.label}「${device.name}」离线`
              : `${meta.label}「${device.name}」${detail[device.type] ?? '告警'}`,
            time: rt.updatedAt,
          });
        }
      }
    }
    return result.sort((a, b) => a.level === b.level ? 0 : a.level === 'warning' ? -1 : 1).slice(0, 30);
  }

  stats(model: InteriorModel, data: TelemetrySnapshot): TwinStats {
    const s: TwinStats = {
      deviceTotal: 0, normal: 0, warning: 0, offline: 0,
      occupancy: 0, avgTemperature: 0, powerKw: 0,
    };
    let tempSum = 0, tempCount = 0;
    for (const floor of model.floors) {
      for (const room of floor.rooms) {
        const rt = data[room.id];
        if (!rt) continue;
        s.occupancy += rt.occupancy;
        for (const d of rt.devices) {
          s.deviceTotal += 1;
          if (d.status === 'normal') s.normal += 1;
          else if (d.status === 'warning') s.warning += 1;
          else s.offline += 1;
          const t = d.metrics.temperature;
          if (typeof t === 'number') { tempSum += t; tempCount += 1; }
          const p = d.metrics.powerKw;
          if (typeof p === 'number') s.powerKw += p;
        }
      }
    }
    s.avgTemperature = tempCount ? Math.round((tempSum / tempCount) * 10) / 10 : 0;
    s.powerKw = Math.round(s.powerKw * 10) / 10;
    return s;
  }
}

export const twinSource = new SimulatedTwinSource();
