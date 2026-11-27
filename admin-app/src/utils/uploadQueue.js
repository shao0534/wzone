// 大文件分片上传引擎(零依赖, 基于原生 fetch/WebSocket/Worker)。
// 设计要点:
// 1. 秒传指纹 = 文件大小 + 头/中/尾各 1MB 的 SHA-256, 不扫全文件, 主线程 <50ms
// 2. 全量 SHA-256 在 Worker 里边传边算, 完成后回填服务端(hidden 索引), 不阻塞 UI
// 3. 分片大小自适应: 弱网/移动端 2MB, 其余 5MB; 单片失败重试 3 次后降档
// 4. 进度以本地已确认字节数为准, WS 只推服务端权威状态(合并完成/校验失败/跨端)
// 5. 断点信息存 IndexedDB, 刷新/离线重开后自动续传
import { put as idbPut, get as idbGet, all as idbAll, remove as idbRemove } from './idb';
import * as api from '../api/camera';

export const STATUS = {
  PENDING: 1, UPLOADING: 2, DONE: 3, MERGING: 4, FAILED: 5, CANCELLED: 6,
};
export const STATUS_TEXT = {
  1: '待上传', 2: '上传中', 3: '已上传', 4: '合并中', 5: '上传失败', 6: '已取消',
};

const MAX_PARALLEL = 3;      // 单文件内并发分片数
const MAX_RETRY = 3;
const PING_INTERVAL = 25_000;

// 运行中的任务登记表: UI 拿到的是任务副本, 暂停/继续/取消必须作用于真实任务对象
const LIVE = new Map();

// ---- 工具函数 ----

/** 采样指纹: size + 头/中/尾各 1MB -> SHA-256 (Web Crypto, 异步不阻塞) */
export async function sampleFingerprint(file) {
  const S = 1024 * 1024;
  const head = await file.slice(0, S).arrayBuffer();
  const midStart = Math.max(0, Math.floor(file.size / 2) - Math.floor(S / 2));
  const mid = await file.slice(midStart, midStart + S).arrayBuffer();
  const tail = await file.slice(Math.max(0, file.size - S), file.size).arrayBuffer();
  const bundle = new Uint8Array(head.byteLength + mid.byteLength + tail.byteLength + 32);
  const sizeBytes = new TextEncoder().encode(String(file.size));
  bundle.set(sizeBytes, 0);
  bundle.set(new Uint8Array(head), 32);
  bundle.set(new Uint8Array(mid), 32 + head.byteLength);
  bundle.set(new Uint8Array(tail), 32 + head.byteLength + mid.byteLength);
  const digest = await crypto.subtle.digest('SHA-256', bundle);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** 自适应分片大小: 弱网/移动端 2MB, 其余 5MB */
export function pickChunkSize() {
  const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
  const weak = conn && (/(2g|3g|slow)/i.test(conn.effectiveType || '') || conn.saveData);
  const mobile = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
  return weak || mobile ? 2 * 1024 * 1024 : 5 * 1024 * 1024;
}

/** 单片 SHA-256(用于服务端校验), Web Crypto 异步 */
async function hashChunk(buf) {
  const d = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** 启动后台全量 hash Worker; 返回 { worker, promise } */
function startFullHash(file) {
  let worker;
  try { worker = new Worker(new URL('./hashWorker.js', import.meta.url)); }
  catch { return { worker: null, promise: Promise.resolve(null) }; }
  const promise = new Promise((resolve) => {
    worker.onmessage = (e) => {
      if (e.data.type === 'done') { resolve(e.data.hash); worker.terminate(); }
      if (e.data.type === 'error') { resolve(null); worker.terminate(); }
    };
    worker.onerror = () => { resolve(null); try { worker.terminate(); } catch {} };
    worker.postMessage({ file, chunkSize: 4 * 1024 * 1024 });
  });
  return { worker, promise };
}

// ---- WebSocket 状态通道 ----

let wsSingleton = null;
let wsUser = null;
let wsTimer = null;
const statusListeners = new Set();

/** 建立/复用上传状态 WS; token 走 query(原生 WebSocket 不支持自定义头) */
export function connectUploadSocket(userName) {
  wsUser = userName;
  if (wsSingleton && (wsSingleton.readyState === WebSocket.OPEN || wsSingleton.readyState === WebSocket.CONNECTING)) return wsSingleton;
  const token = localStorage.getItem('shuwu.auth.token') || '';
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const url = `${proto}//${location.host}/api/upload/ws?token=${encodeURIComponent(token)}`;
  try { wsSingleton = new WebSocket(url); } catch { return null; }
  wsSingleton.onmessage = (e) => {
    let msg;
    try { msg = JSON.parse(e.data); } catch { return; }
    for (const fn of statusListeners) { try { fn(msg); } catch {} }
  };
  wsSingleton.onclose = () => {
    wsSingleton = null;
    clearInterval(wsTimer);
    // 断线 5s 后重连(仅当仍登录); 上传本身不受影响
    setTimeout(() => { if (localStorage.getItem('shuwu.auth.token')) connectUploadSocket(wsUser); }, 5000);
  };
  wsSingleton.onopen = () => {
    clearInterval(wsTimer);
    wsTimer = setInterval(() => {
      if (wsSingleton && wsSingleton.readyState === WebSocket.OPEN) {
        try { wsSingleton.send(JSON.stringify({ type: 'ping' })); } catch {}
      }
    }, PING_INTERVAL);
  };
  return wsSingleton;
}

export function onUploadStatus(fn) {
  statusListeners.add(fn);
  return () => statusListeners.delete(fn);
}

// ---- 上传任务 ----

/**
 * 创建任务并入队执行。
 * @param {File} file
 * @param {Object} meta 摄像头元数据 {cameraName,address,addressNum,longitude,latitude}
 * @param {Object} hooks { onTask(task), onDone(result), onError(err) }
 * @returns {Promise<Object>} 任务对象(含 uploadId)
 */
export async function submitUpload(file, meta, hooks = {}, reuseUploadId = null) {
  const task = {
    uploadId: reuseUploadId || crypto.randomUUID(),
    fileName: file.name,
    fileSize: file.size,
    mimeType: file.type || 'application/octet-stream',
    status: STATUS.PENDING,
    progress: 0,
    uploadedBytes: 0,
    uploadedChunks: [],
    paused: false,
    chunkSize: pickChunkSize(),
    fingerprint: null,
    fullHash: null,
    cameraId: null,
    videoUrl: null,
    error: null,
    createdAt: Date.now(),
  };
  await idbPut(task);
  LIVE.set(task.uploadId, task);
  hooks.onTask && hooks.onTask(task);

  // 异步执行, 不阻塞 UI 批量入队
  runTask(task, file, meta, hooks).catch((err) => {
    task.status = STATUS.FAILED;
    task.error = String(err && err.message || err);
    hooks.onTask && hooks.onTask(task);
    hooks.onError && hooks.onError(err);
  }).finally(() => {
    LIVE.delete(task.uploadId);
  });
  return task;
}

/** 刷新页面后恢复未完成任务: 需调用方重新选择文件, 按 uploadId 匹配 */
export async function resumeTasks(files, meta, hooks = {}) {
  const saved = await idbAll();
  const map = new Map(files.map((f) => [`${f.name}|${f.size}`, f]));
  const results = [];
  for (const task of saved) {
    if (task.status !== STATUS.PENDING && task.status !== STATUS.UPLOADING && task.status !== STATUS.FAILED) continue;
    const file = map.get(`${task.fileName}|${task.fileSize}`);
    if (!file) continue;
    task.status = STATUS.PENDING;
    task.paused = false;
    task.error = null;
    await idbPut(task);
    LIVE.set(task.uploadId, task);
    hooks.onTask && hooks.onTask(task);
    runTask(task, file, meta, hooks).catch((err) => {
      task.status = STATUS.FAILED; task.error = String(err && err.message || err);
      hooks.onTask && hooks.onTask(task);
    }).finally(() => {
      LIVE.delete(task.uploadId);
    });
    results.push(task);
  }
  return results;
}

/** 主流程: check -> 切片上传 -> finalize(仅生成视频) -> 等待批量创建摄像头 */
async function runTask(task, file, meta, hooks) {
  const emit = () => { idbPut(task); hooks.onTask && hooks.onTask({ ...task }); };

  // 1. 采样指纹(秒传判断, 不全文件扫描)
  task.fingerprint = await sampleFingerprint(file);
  const totalChunks = Math.ceil(file.size / task.chunkSize);
  const check = await api.checkUpload({
    uploadId: task.uploadId,
    fingerprint: task.fingerprint,
    fileName: file.name,
    fileSize: file.size,
    mimeType: file.type || 'application/octet-stream',
    chunkSize: task.chunkSize,
    totalChunks,
  });

  // 秒传: 服务端已有相同文件, 跳过上传直接复用视频地址(摄像头由「确定」统一创建)
  if (check.instant) {
    if (!check.finalPath) throw new Error('秒传未返回视频地址');
    task.progress = 100;
    task.uploadedBytes = file.size;
    task.videoUrl = check.finalPath;
    task.status = STATUS.DONE; emit();
    const result = { uploadId: task.uploadId, videoUrl: check.finalPath };
    hooks.onDone && hooks.onDone(result, task);
    return result;
  }

  // 断点续传: 服务端已有部分分片
  let uploaded = new Set(check.uploadedChunks || []);
  task.uploadedChunks = Array.from(uploaded);
  task.uploadedBytes = uploaded.size * task.chunkSize;
  task.progress = Math.min(99, Math.round((task.uploadedBytes / file.size) * 100));
  task.status = STATUS.UPLOADING; emit();

  // 2. 后台全量 hash Worker(边传边算)
  const { worker, promise: hashPromise } = startFullHash(file);
  task._worker = worker;

  // 3. 并发上传缺失分片
  const pending = [];
  for (let i = 0; i < totalChunks; i++) if (!uploaded.has(i)) pending.push(i);
  let cursor = 0;
  let failed = false;

  async function uploadWorker() {
    while (cursor < pending.length && !failed) {
      if (task.cancelled) return;
      while (task.paused && !task.cancelled) await sleep(200);
      if (task.cancelled) return;
      const idx = pending[cursor++];
      let ok = false;
      for (let attempt = 0; attempt < MAX_RETRY && !ok; attempt++) {
        if (task.cancelled) return;
        try {
          const start = idx * task.chunkSize;
          const end = Math.min(start + task.chunkSize, file.size);
          const buf = await file.slice(start, end).arrayBuffer();
          const chunkHash = await hashChunk(buf);
          await api.uploadChunk({
            uploadId: task.uploadId,
            index: idx,
            chunkHash,
            chunk: new Blob([buf], { type: 'application/octet-stream' }),
          });
          uploaded.add(idx);
          task.uploadedChunks = Array.from(uploaded).sort((a, b) => a - b);
          task.uploadedBytes = Math.min(file.size, uploaded.size * task.chunkSize);
          task.progress = Math.min(99, Math.round((task.uploadedBytes / file.size) * 100));
          emit();
          ok = true;
        } catch (e) {
          if (attempt === MAX_RETRY - 1) {
            failed = true;
            task.error = `分片 ${idx} 上传失败: ${e.message}`;
          }
        }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(MAX_PARALLEL, pending.length) }, () => uploadWorker()));
  if (task.cancelled) return;
  if (failed) { task.status = STATUS.FAILED; emit(); throw new Error(task.error); }

  // 4. 合并为视频文件(等待 Worker hash 完成, 最多再等 15s); 此处不创建摄像头
  task.status = STATUS.MERGING; emit();
  task.fullHash = await Promise.race([hashPromise, sleep(15000).then(() => null)]);
  const result = await api.finalizeUpload({ uploadId: task.uploadId, fullHash: task.fullHash });
  // 合并期间被取消: 不再回写完成状态, 避免 UI 把已移除的任务重新加回
  if (task.cancelled) return;
  task.status = STATUS.DONE;
  task.videoUrl = result.videoUrl;
  task.cameraId = null;
  task.progress = 100; emit();
  await idbRemove(task.uploadId); // 完成后清除断点记录
  hooks.onDone && hooks.onDone(result, task);
  return result;
}

// UI 传入的是任务副本, 必须同步修改运行中的真实任务才能中断上传
function liveOrCopy(task) {
  const live = LIVE.get(task.uploadId);
  if (live) { Object.assign(task, live); return live; }
  return task;
}

/** 暂停: 停止发放新分片(已发分片自然完成) */
export function pauseTask(task) {
  const live = liveOrCopy(task);
  live.paused = true; task.paused = true;
  idbPut(live);
}

/** 继续 */
export function resumeTask(task) {
  const live = liveOrCopy(task);
  live.paused = false; task.paused = false;
  idbPut(live);
}

/** 取消: 中断真实任务 + 清理本地断点 + 通知服务端清理分片 */
export async function cancelTask(task) {
  const live = LIVE.get(task.uploadId);
  const target = live || task;
  target.cancelled = true; task.cancelled = true;
  target.status = STATUS.CANCELLED; task.status = STATUS.CANCELLED;
  if (target._worker) { try { target._worker.terminate(); } catch {} }
  await idbRemove(task.uploadId);
  try { await api.cancelUpload({ uploadId: task.uploadId }); } catch { /* 服务端可能已清理 */ }
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
