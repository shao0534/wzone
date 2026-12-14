import { useEffect, useMemo, useRef, useState } from 'react';
import type { Building } from './data/parkData';
import { BUILDING_TYPE_META } from './data/parkData';
import { createInteriorModel, DEVICE_META, ROOM_META, type Room, type TwinDevice } from './data/interiorData';
import { twinSource } from './data/twinData';
import type { PickTarget } from './three/InteriorScene';
import { InteriorScene } from './three/InteriorScene';
import './InteriorView.less';

const METRIC_META: Record<string, { label: string; unit: string; color?: string }> = {
  temperature: { label: '温度', unit: '℃' },
  humidity: { label: '湿度', unit: '%' },
  powerKw: { label: '功率', unit: 'kW' },
  brightness: { label: '亮度', unit: '%' },
  pm25: { label: 'PM2.5', unit: 'μg/m³' },
  smoke: { label: '烟雾', unit: '%' },
  accessCount: { label: '通行', unit: '次' },
  online: { label: '在线', unit: '' },
};

interface Props {
  building: Building;
  onBack: () => void;
}

export default function InteriorView({ building, onBack }: Props) {
  const model = useMemo(() => createInteriorModel(building), [building]);
  const hostRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<InteriorScene | null>(null);
  const [room, setRoom] = useState<Room>(model.floors[0].rooms[0]);
  const [floorNo, setFloorNo] = useState(1);
  const [location, setLocation] = useState('1F · 首层');
  const [pick, setPick] = useState<PickTarget>({ kind: 'empty' });
  const [touring, setTouring] = useState(false);
  const [walkMode, setWalkMode] = useState(false);
  const [error, setError] = useState('');
  const [telemetry, setTelemetry] = useState(() => twinSource.snapshot(model));

  const floor = model.floors.find((f) => f.index === floorNo) ?? model.floors[0];
  const stats = useMemo(() => twinSource.stats(model, telemetry), [model, telemetry]);
  const alerts = useMemo(() => twinSource.alerts(model, telemetry), [model, telemetry]);
  const currentTelemetry = telemetry[room.id];
  const devices: TwinDevice[] = currentTelemetry?.devices ?? room.devices;

  // 场景挂载
  useEffect(() => {
    if (!hostRef.current) return;
    try {
      const scene = new InteriorScene({
        container: hostRef.current,
        building,
        model,
        onRoomChange: (r) => { setRoom(r); setPick({ kind: 'empty' }); },
        onLocationChange: (text) => setLocation(text),
        onFloorChange: (f) => setFloorNo(f),
        onPick: (p) => setPick(p),
      });
      sceneRef.current = scene;
      setError('');
      return () => { scene.dispose(); sceneRef.current = null; };
    } catch (e) {
      setError(e instanceof Error ? e.message : '室内场景初始化失败');
    }
  }, [building, model]);

  // 数字孪生数据订阅 + 场景设备状态同步
  useEffect(() => twinSource.subscribe(model, setTelemetry), [model]);

  useEffect(() => {
    sceneRef.current?.applyTelemetry(devices);
  }, [devices]);

  function chooseRoom(floorIndex: number, roomIndex: number) {
    sceneRef.current?.setRoom(floorIndex, roomIndex);
    sceneRef.current?.stopTour();
    setTouring(false);
  }

  function toggleTour() {
    const scene = sceneRef.current;
    if (!scene) return;
    if (scene.isTouring()) {
      scene.stopTour();
      setTouring(false);
    } else {
      scene.startTour();
      setTouring(true);
    }
  }

  function step(delta: 1 | -1) {
    sceneRef.current?.stopTour();
    setTouring(false);
    if (delta > 0) sceneRef.current?.nextRoom();
    else sceneRef.current?.prevRoom();
  }

  function toggleWalk() {
    const next = !walkMode;
    setWalkMode(next);
    sceneRef.current?.setWalkMode(next);
    if (next) {
      sceneRef.current?.stopTour();
      setTouring(false);
    }
  }

  // 楼层平面示意图(米制坐标 → SVG)
  const plan = useMemo(() => {
    const xs = building.footprint.map((p) => p[0]);
    const zs = building.footprint.map((p) => p[1]);
    const minX = Math.min(...xs), maxX = Math.max(...xs);
    const minZ = Math.min(...zs), maxZ = Math.max(...zs);
    // 房间中心采用相对建筑中心的局部坐标, viewBox 也必须用局部范围
    const w = maxX - minX, d = maxZ - minZ;
    return { minX: -w / 2 - 2, maxX: w / 2 + 2, minZ: -d / 2 - 2, maxZ: d / 2 + 2, w: w + 4, d: d + 4 };
  }, [building]);

  const pickedDevice = pick.kind === 'device' ? devices.find((d) => d.id === pick.item.id) ?? pick.item : null;
  const pickedFurniture = pick.kind === 'furniture' ? pick.item : null;

  return (
    <div className="interior-page">
      <div className="interior-topbar">
        <button type="button" className="interior-back" onClick={onBack}>← 返回园区</button>
        <div className="interior-crumb">
          <span className="interior-badge" style={{ background: BUILDING_TYPE_META[building.type].gisColor }}>
            {BUILDING_TYPE_META[building.type].label}
          </span>
          <strong>{building.name}</strong>
          <span className="interior-sep">/</span>
          <span className="interior-current">{location}</span>
        </div>
        <div className="interior-controls">
          <button type="button" onClick={() => step(-1)} title="上一间">◀ 上一间</button>
          <button type="button" className={touring ? 'active' : ''} onClick={toggleTour}>
            {touring ? '⏸ 暂停导览' : '▶ 自动导览'}
          </button>
          <button type="button" onClick={() => step(1)} title="下一间">下一间 ▶</button>
          <button type="button" onClick={() => { sceneRef.current?.setOverview(true); setWalkMode(false); setTouring(false); }}>
            整层鸟瞰
          </button>
          <button type="button" className={walkMode ? 'active' : ''} onClick={toggleWalk}>
            {walkMode ? '漫游中' : '进入漫游'}
          </button>
        </div>
      </div>

      <div className="interior-body">
        {/* 左: 楼层 + 房间 + 平面示意 */}
        <aside className="interior-side">
          <section className="interior-panel">
            <h4>楼层导航 <small>{model.floors.length} 层</small></h4>
            <div className="interior-floors">
              {[...model.floors].reverse().map((f) => (
                <button
                  type="button"
                  key={f.index}
                  className={f.index === floorNo ? 'active' : ''}
                  onClick={() => chooseRoom(f.index, 0)}
                >{f.name.split(' · ')[0]}</button>
              ))}
            </div>
          </section>

          <section className="interior-panel">
            <h4>楼层平面 <small>点击房间进入</small></h4>
            <svg className="interior-plan" viewBox={`${plan.minX - 2} ${plan.minZ - 2} ${plan.w + 4} ${plan.d + 4}`} preserveAspectRatio="xMidYMid meet">
              <rect
                x={floor.corridor.minX} y={-floor.corridor.width / 2}
                width={floor.corridor.maxX - floor.corridor.minX} height={floor.corridor.width}
                fill="#dbe6f2" stroke="#9db6d1" strokeWidth={0.25}
              />
              <rect
                x={floor.stairwell.center[0] - floor.stairwell.size[0] / 2}
                y={floor.stairwell.center[1] - floor.stairwell.size[1] / 2}
                width={floor.stairwell.size[0]} height={floor.stairwell.size[1]}
                fill={floor.stairwell.kind === 'elevator' ? '#cfe0ff' : '#bfe6cd'}
                stroke={floor.stairwell.kind === 'elevator' ? '#4c8dff' : '#39a866'}
                strokeWidth={0.35}
              />
              <text
                x={floor.stairwell.center[0]} y={floor.stairwell.center[1] + 0.9}
                textAnchor="middle" fontSize={2.1}
                fill={floor.stairwell.kind === 'elevator' ? '#2159b8' : '#1d7a45'}
              >{floor.stairwell.kind === 'elevator' ? '电梯' : '楼梯'}</text>
              {floor.rooms.map((r, idx) => (
                <g key={r.id} onClick={() => chooseRoom(floor.index, idx)} className="interior-plan-room">
                  <rect
                    x={r.center[0] - r.size[0] / 2}
                    y={r.center[1] - r.size[1] / 2}
                    width={r.size[0]}
                    height={r.size[1]}
                    rx={0.6}
                    fill={r.id === room.id ? '#1668dc' : `#${ROOM_META[r.type].floorColor.toString(16).padStart(6, '0')}`}
                    opacity={r.id === room.id ? 0.95 : 0.78}
                    stroke={r.id === room.id ? '#0b4bab' : '#ffffff'}
                    strokeWidth={r.id === room.id ? 0.7 : 0.3}
                  />
                  <text x={r.center[0]} y={r.center[1] + 1} textAnchor="middle" fontSize={2.6} fill={r.id === room.id ? '#fff' : '#334155'}>
                    {r.index}
                  </text>
                </g>
              ))}
            </svg>
          </section>

          <section className="interior-panel interior-panel-grow">
            <h4>房间列表 <small>{floor.rooms.length} 间</small></h4>
            <div className="interior-room-list">
              {floor.rooms.map((r, idx) => (
                <button
                  type="button"
                  key={r.id}
                  className={`interior-room-item ${r.id === room.id ? 'active' : ''}`}
                  onClick={() => chooseRoom(floor.index, idx)}
                >
                  <span className="interior-room-no">{String(r.index).padStart(2, '0')}</span>
                  <span className="interior-room-name">{r.name}</span>
                  <span className="interior-room-area">{r.area} m²</span>
                </button>
              ))}
            </div>
          </section>
        </aside>

        {/* 中: 室内三维视图 */}
        <section className="interior-viewport">
          <div className="interior-canvas" ref={hostRef} />
          {error && <div className="interior-error">室内场景初始化失败：{error}</div>}
          <div className="interior-room-tag">
            <span>{room.name}</span>
            <small>{ROOM_META[room.type].desc}</small>
          </div>
          <div className="interior-hint">
            {walkMode
              ? floor.stairwell.kind === 'elevator'
                ? 'W/A/S/D 走动 · 拖拽转向 · 进入电梯后按 E/W 上行、S 下行 · 再次点击「漫游中」退出'
                : 'W/A/S/D 走动 · 拖拽转向 · 沿楼梯向北上楼/向南下楼 · 再次点击「漫游中」退出'
              : '可从房门走进走廊前往其他房间 · 落地窗通高采光 · 拖拽旋转 · 滚轮缩放 · 点击家具或设备查看详情'}
          </div>
          <div className="interior-progress">
            {location} · {floor.rooms.length} 间房
          </div>
        </section>

        {/* 右: 房间详情 + 孪生数据 */}
        <aside className="interior-inspector">
          <section className="interior-panel">
            <h4>房间概览</h4>
            <div className="interior-summary">
              <div><span>面积</span><b>{room.area} m²</b></div>
              <div><span>家具</span><b>{room.furniture.length} 件</b></div>
              <div><span>设备</span><b>{devices.length} 个</b></div>
              <div><span>实时人数</span><b className="accent">{currentTelemetry?.occupancy ?? 0} 人</b></div>
            </div>
          </section>

          {pickedDevice && (
            <section className="interior-panel interior-pick">
              <h4>设备详情 <button type="button" className="interior-close" onClick={() => setPick({ kind: 'empty' })}>×</button></h4>
              <div className="interior-device-head">
                <span className="interior-device-dot" style={{ background: `#${DEVICE_META[pickedDevice.type].color.toString(16).padStart(6, '0')}` }} />
                <strong>{pickedDevice.name}</strong>
                <span className={`interior-status ${pickedDevice.status}`}>
                  {pickedDevice.status === 'normal' ? '正常' : pickedDevice.status === 'warning' ? '告警' : '离线'}
                </span>
              </div>
              <div className="interior-metrics">
                {Object.entries(pickedDevice.metrics).map(([key, value]) => {
                  const m = METRIC_META[key] ?? { label: key, unit: '' };
                  return (
                    <div key={key}>
                      <span>{m.label}</span>
                      <b>{typeof value === 'number' ? value.toFixed(key === 'temperature' || key === 'humidity' || key === 'powerKw' ? 1 : 0) : value} {m.unit}</b>
                    </div>
                  );
                })}
              </div>
              <small className="interior-updated">更新于 {currentTelemetry?.updatedAt ?? '--'}</small>
            </section>
          )}

          {pickedFurniture && (
            <section className="interior-panel interior-pick">
              <h4>装饰详情 <button type="button" className="interior-close" onClick={() => setPick({ kind: 'empty' })}>×</button></h4>
              <div className="interior-furniture">
                <strong>{pickedFurniture.name}</strong>
                <span>类型：{pickedFurniture.type}</span>
                <span>尺寸：{pickedFurniture.size[0]} × {pickedFurniture.size[2]} m</span>
                <span>位置：({pickedFurniture.position[0]}, {pickedFurniture.position[1]})</span>
              </div>
            </section>
          )}

          <section className="interior-panel interior-panel-grow">
            <h4>孪生总览 <small>全楼</small></h4>
            <div className="interior-stats">
              <div><span>设备总数</span><b>{stats.deviceTotal}</b></div>
              <div><span>在线</span><b className="ok">{stats.normal}</b></div>
              <div><span>告警</span><b className="warn">{stats.warning}</b></div>
              <div><span>离线</span><b className="off">{stats.offline}</b></div>
              <div><span>平均温度</span><b>{stats.avgTemperature} ℃</b></div>
              <div><span>实时功率</span><b>{stats.powerKw} kW</b></div>
            </div>
            <h4 className="interior-alert-title">实时告警 <small>{alerts.length} 条</small></h4>
            <div className="interior-alerts">
              {alerts.length === 0 ? (
                <div className="interior-empty-alert">✓ 当前无告警</div>
              ) : alerts.slice(0, 12).map((a) => (
                <button
                  type="button"
                  key={a.id}
                  className={`interior-alert-item ${a.level}`}
                  onClick={() => chooseRoom(a.room.floor, model.floors.find((f) => f.index === a.room.floor)?.rooms.indexOf(a.room) ?? 0)}
                >
                  <span>{a.level === 'warning' ? '⚠' : '●'}</span>
                  <span className="interior-alert-text">{a.text}</span>
                  <small>{a.room.floor}F</small>
                </button>
              ))}
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
}
