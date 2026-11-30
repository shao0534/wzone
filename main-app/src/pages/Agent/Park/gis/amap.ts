// 高德地图 JS API 2.0 加载器(按需加载, 复用同一实例)。
// 合规: key 仅从环境变量 VITE_AMAP_KEY 读取, 源码中不嵌入任何真实 key。
// 使用前请到高德开放平台(https://console.amap.com)申请 Web端(JS API) Key,
// 在本地 .env 中填入 VITE_AMAP_KEY, 并在控制台配置 Referer 域名白名单。
const AMAP_KEY = import.meta.env.VITE_AMAP_KEY || '请在高德开放平台申请Key并替换VITE_AMAP_KEY';
let promise: Promise<any> | null = null;

export function loadAMap(): Promise<any> {
  const w = window as any;
  if (w.AMap) return Promise.resolve(w.AMap);
  if (promise) return promise;

  promise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = `https://webapi.amap.com/maps?v=2.0&key=${encodeURIComponent(AMAP_KEY)}`;
    script.onload = () => {
      // 脚本加载成功但 key 无效时 window.AMap 仍可能为 undefined
      if (w.AMap) resolve(w.AMap);
      else { promise = null; reject(new Error('高德地图加载失败，请检查 VITE_AMAP_KEY 是否有效')); }
    };
    script.onerror = () => { promise = null; reject(new Error('高德地图脚本加载失败，请检查网络')); };
    document.head.appendChild(script);
  });
  return promise;
}

export function hasAmapKey(): boolean {
  const key = import.meta.env.VITE_AMAP_KEY;
  return Boolean(key) && !/^x+$/i.test(key!) && !key!.includes('申请');
}
