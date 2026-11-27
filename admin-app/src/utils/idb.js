// IndexedDB 封装: 保存分片上传任务的断点信息(离线续传的关键)。
// 库名 wzone-upload / store tasks / keyPath uploadId。
// 无依赖, 原生 API 封装为 Promise。浏览器不支持 IndexedDB 时静默降级(内存 Map), 上传仍可用但刷新后无法续传。
const DB_NAME = 'wzone-upload';
const DB_VERSION = 1;
const STORE = 'tasks';
const memory = new Map();
let dbPromise = null;

function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') return resolve(null);
    let req;
    try { req = indexedDB.open(DB_NAME, DB_VERSION); } catch { return resolve(null); }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'uploadId' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
    req.onblocked = () => resolve(null);
  });
  return dbPromise;
}

function tx(db, mode, fn) {
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const store = t.objectStore(STORE);
    let result;
    try { result = fn(store); } catch (e) { reject(e); return; }
    t.oncomplete = () => resolve(result && result.result !== undefined ? result.result : result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

/** 保存/覆盖一个任务记录 */
async function put(task) {
  const db = await open();
  if (!db) { memory.set(task.uploadId, task); return; }
  try { await tx(db, 'readwrite', (s) => s.put({ ...task, updatedAt: Date.now() })); }
  catch { memory.set(task.uploadId, task); }
}

/** 按 uploadId 读取 */
async function get(uploadId) {
  const db = await open();
  if (!db) return memory.get(uploadId) || null;
  try {
    const r = await tx(db, 'readonly', (s) => s.get(uploadId));
    return r || null;
  } catch { return memory.get(uploadId) || null; }
}

/** 全部任务(按更新时间倒序) */
async function all() {
  const db = await open();
  if (!db) return Array.from(memory.values());
  try {
    const r = await tx(db, 'readonly', (s) => s.getAll());
    return (r || []).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  } catch { return Array.from(memory.values()); }
}

/** 删除一个任务记录 */
async function remove(uploadId) {
  const db = await open();
  memory.delete(uploadId);
  if (!db) return;
  try { await tx(db, 'readwrite', (s) => s.delete(uploadId)); } catch { /* 忽略 */ }
}

/** 清空全部(仅用于调试) */
async function clear() {
  const db = await open();
  memory.clear();
  if (!db) return;
  try { await tx(db, 'readwrite', (s) => s.clear()); } catch { /* 忽略 */ }
}

export { put, get, all, remove, clear };
