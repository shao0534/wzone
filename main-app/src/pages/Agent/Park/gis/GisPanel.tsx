import { useEffect, useRef, useState } from 'react';
import type { Building, ParkModel } from '../data/parkData';
import { BUILDING_TYPE_META, localToLngLat, PARK_ORIGIN } from '../data/parkData';
import { hasAmapKey, loadAMap } from './amap';

interface Props {
  model: ParkModel;
  selectedId: string | null;
  onSelect: (building: Building | null) => void;
}

/**
 * 高德 GIS 联动面板: 用真实底图展示园区位置, 并把建筑轮廓叠加到地图上。
 * 与三维视图共享同一份 ParkModel, 点击地图建筑会回调选中, 实现二维/三维联动。
 * 无 key 或加载失败时降级为提示卡, 不影响三维白模主视图。
 */
export default function GisPanel({ model, selectedId, onSelect }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<any>(null);
  const polyRef = useRef<Record<string, any>>({});
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const [status, setStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!hasAmapKey()) { setStatus('error'); setError('未配置 VITE_AMAP_KEY，GIS 底图不可用（三维白模不受影响）'); return; }
    let cancelled = false;
    let map: any = null;
    setStatus('loading');

    loadAMap().then((AMap) => {
      if (cancelled || !hostRef.current) return;
      map = new AMap.Map(hostRef.current, {
        zoom: 15.5,
        center: [PARK_ORIGIN.lng, PARK_ORIGIN.lat],
        viewMode: '2D',
      });
      mapRef.current = map;

      for (const b of model.buildings) {
        const path = b.footprint.map(([x, z]) => {
          const { lng, lat } = localToLngLat(x, z);
          return new AMap.LngLat(lng, lat);
        });
        const meta = BUILDING_TYPE_META[b.type];
        const polygon = new AMap.Polygon({
          path,
          fillColor: meta.gisColor,
          fillOpacity: 0.55,
          strokeColor: '#ffffff',
          strokeWeight: 1.5,
          cursor: 'pointer',
          bubble: true,
        });
        polygon.on('click', () => onSelectRef.current(b));
        map.add(polygon);
        polyRef.current[b.id] = polygon;
      }
      setStatus('ready');
    }).catch((e: Error) => {
      if (cancelled) return;
      setStatus('error');
      setError(e.message);
    });

    return () => {
      cancelled = true;
      if (map) { map.destroy(); map = null; }
      mapRef.current = null;
      polyRef.current = {};
    };
  }, [model]);

  // 选中态同步到地图面: 加粗描边
  useEffect(() => {
    for (const [id, poly] of Object.entries(polyRef.current)) {
      poly.setOptions({
        strokeWeight: id === selectedId ? 4 : 1.5,
        strokeColor: id === selectedId ? '#1668dc' : '#ffffff',
        fillOpacity: id === selectedId ? 0.85 : 0.55,
      });
    }
    const building = model.buildings.find((b) => b.id === selectedId);
    if (building && mapRef.current) {
      const { lng, lat } = localToLngLat(
        building.footprint.reduce((s, p) => s + p[0], 0) / building.footprint.length,
        building.footprint.reduce((s, p) => s + p[1], 0) / building.footprint.length,
      );
      mapRef.current.panTo([lng, lat]);
    }
  }, [selectedId, model]);

  return (
    <div className="park-gis">
      <div className="park-gis-head">
        <span className="park-gis-title">GIS 底图 · 园区位置</span>
        {status === 'ready' && <span className="park-gis-badge ok">已加载</span>}
        {status === 'loading' && <span className="park-gis-badge">加载中…</span>}
      </div>
      <div className="park-gis-canvas" ref={hostRef} />
      {status === 'error' && (
        <div className="park-gis-fallback">
          <div className="park-gis-fallback-icon">◎</div>
          <p>GIS 底图未启用</p>
          <small>{error}</small>
          <small>配置高德 Key 后自动启用二维 / 三维联动</small>
        </div>
      )}
    </div>
  );
}
