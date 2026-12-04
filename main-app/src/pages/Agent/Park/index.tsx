import { useEffect, useMemo, useRef, useState } from 'react';
import type { Building } from './data/parkData';
import { BUILDING_TYPE_META, createParkModel } from './data/parkData';
import { STAGES } from './data/extensions';
import { ParkScene, type LayerKey, type ViewPreset } from './three/ParkScene';
import GisPanel from './gis/GisPanel';
import InteriorView from './InteriorView';
import './index.less';

const LAYERS: Array<{ key: LayerKey; label: string }> = [
  { key: 'buildings', label: '建筑白模' },
  { key: 'roads', label: '道路' },
  { key: 'green', label: '绿化' },
  { key: 'water', label: '水系' },
  { key: 'labels', label: '名称标签' },
  { key: 'ambient', label: '背景楼群' },
  { key: 'grid', label: '地面网格' },
];

const VIEWS: Array<{ key: ViewPreset; label: string }> = [
  { key: 'overview', label: '全景' },
  { key: 'top', label: '俯视' },
  { key: 'street', label: '街景' },
];

export default function Park() {
  const model = useMemo(() => createParkModel(), []);
  const hostRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<ParkScene | null>(null);
  const [selected, setSelected] = useState<Building | null>(null);
  const [layers, setLayers] = useState<Record<LayerKey, boolean>>({
    buildings: true, roads: true, green: true, water: true, labels: true, grid: true, ambient: true,
  });
  const [activeView, setActiveView] = useState<ViewPreset>('overview');
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [error, setError] = useState('');
  const [interiorBuilding, setInteriorBuilding] = useState<Building | null>(null);

  // 场景挂载: 严格模式下会挂载两次, dispose 保证资源释放
  useEffect(() => {
    // 进入室内时宿主节点被卸载, 返回后需重新挂载场景
    if (!hostRef.current || interiorBuilding) return;
    try {
      const scene = new ParkScene({
        container: hostRef.current,
        model,
        onSelect: (b) => setSelected(b),
        onEnter: (b) => enterBuilding(b),
      });
      sceneRef.current = scene;
      setError('');
      return () => { scene.dispose(); sceneRef.current = null; };
    } catch (e) {
      setError(e instanceof Error ? e.message : '三维场景初始化失败');
    }
  }, [model, interiorBuilding]);

  function selectBuilding(b: Building | null) {
    setSelected(b);
    sceneRef.current?.highlight(b?.id ?? null);
    if (b) sceneRef.current?.focusBuilding(b.id);
  }

  function enterBuilding(b: Building) {
    setSelected(b);
    setInteriorBuilding(b);
  }

  function toggleLayer(key: LayerKey) {
    setLayers((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      sceneRef.current?.setLayerVisible(key, next[key]);
      return next;
    });
  }

  function switchView(v: ViewPreset) {
    setActiveView(v);
    sceneRef.current?.setView(v);
  }

  const filtered = typeFilter === 'all' ? model.buildings : model.buildings.filter((b) => b.type === typeFilter);
  const typeOptions = useMemo(() => {
    const set = new Set(model.buildings.map((b) => b.type));
    return ['all', ...Array.from(set)];
  }, [model]);

  if (interiorBuilding) {
    return <InteriorView building={interiorBuilding} onBack={() => setInteriorBuilding(null)} />;
  }

  return (
    <div className="park-page">
      {/* 顶部: 阶段路线 */}
      <div className="park-stagebar">
        <div className="park-stagebar-title">
          <span className="park-stagebar-logo">◈</span>
          <div>
            <strong>智慧园区 · 数字孪生</strong>
            <small>白模 → 精模 → 数字孪生全链路 · WebGIS + three.js</small>
          </div>
        </div>
        <div className="park-stages">
          {STAGES.map((s, i) => (
            <div className={`park-stage ${s.done ? 'done' : ''}`} key={s.key}>
              <span className="park-stage-dot">{s.done ? '✓' : i + 1}</span>
              <span className="park-stage-label">{s.label}</span>
              {i < STAGES.length - 1 && <span className="park-stage-line" />}
            </div>
          ))}
        </div>
        <div className="park-stat">
          <span><b>{model.buildings.length}</b> 建筑</span>
          <span><b>{model.roads.length}</b> 道路</span>
          <span><b>GCJ-02</b> 坐标系</span>
        </div>
      </div>

      <div className="park-main">
        {/* 左侧: 图层 / 视角 / 建筑列表 */}
        <aside className="park-sidebar">
          <section className="park-panel">
            <h4>视图控制</h4>
            <div className="park-view-btns">
              {VIEWS.map((v) => (
                <button
                  type="button"
                  key={v.key}
                  className={activeView === v.key ? 'active' : ''}
                  onClick={() => switchView(v.key)}
                >{v.label}</button>
              ))}
            </div>
            <div className="park-layers">
              {LAYERS.map((l) => (
                <label key={l.key} className="park-layer">
                  <input type="checkbox" checked={layers[l.key]} onChange={() => toggleLayer(l.key)} />
                  <span>{l.label}</span>
                </label>
              ))}
            </div>
          </section>

          <section className="park-panel park-panel-grow">
            <h4>建筑列表</h4>
            <div className="park-filter">
              <select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}>
                {typeOptions.map((t) => (
                  <option value={t} key={t}>{t === 'all' ? '全部类型' : BUILDING_TYPE_META[t as keyof typeof BUILDING_TYPE_META]?.label ?? t}</option>
                ))}
              </select>
            </div>
            <div className="park-building-list">
              {filtered.map((b) => (
                <button
                  type="button"
                  key={b.id}
                  className={`park-building-item ${selected?.id === b.id ? 'active' : ''}`}
                  onClick={() => selectBuilding(b)}
                >
                  <span className="park-building-dot" style={{ background: `#${BUILDING_TYPE_META[b.type].color.toString(16).padStart(6, '0')}` }} />
                  <span className="park-building-name">{b.name}</span>
                  <span className="park-building-code">{b.code}</span>
                </button>
              ))}
            </div>
          </section>
        </aside>

        {/* 中间: 三维白模主视图 */}
        <section className="park-viewport">
          <div className="park-canvas" ref={hostRef} />
          {error && <div className="park-error">三维场景初始化失败：{error}</div>}
          <div className="park-hint">拖拽旋转 · 滚轮缩放 · 单击查看详情 · 双击进入建筑</div>
          <div className="park-compass">N ↑</div>
        </section>

        {/* 右侧: 信息卡 + GIS 面板 */}
        <aside className="park-inspector">
          <section className="park-panel park-info">
            <h4>建筑详情</h4>
            {selected ? (
              <div className="park-info-body">
                <div className="park-info-head">
                  <span className="park-info-badge" style={{ background: BUILDING_TYPE_META[selected.type].gisColor }}>
                    {BUILDING_TYPE_META[selected.type].label}
                  </span>
                  <strong>{selected.name}</strong>
                  <span className={`park-status ${selected.status}`}>
                    {selected.status === 'normal' ? '正常' : selected.status === 'warning' ? '告警' : '离线'}
                  </span>
                </div>
                <p className="park-info-desc">{selected.description}</p>
                <dl className="park-info-grid">
                  <div><dt>编号</dt><dd>{selected.code}</dd></div>
                  <div><dt>高度</dt><dd>{selected.height} m</dd></div>
                  <div><dt>层数</dt><dd>{selected.floors} 层</dd></div>
                  <div><dt>建筑面积</dt><dd>{selected.area.toLocaleString()} m²</dd></div>
                </dl>
                <button type="button" className="park-enter-btn" onClick={() => enterBuilding(selected)}>
                  🚪 进入建筑 · 逐层逐间看房
                </button>
              </div>
            ) : (
              <div className="park-info-empty">点击三维场景或列表中的建筑查看详情</div>
            )}
          </section>
          <GisPanel model={model} selectedId={selected?.id ?? null} onSelect={selectBuilding} />
        </aside>
      </div>
    </div>
  );
}
