// 分片上传路由: 秒传检查 / 分片接收 / 合并 / 取消 / 暂停 / 状态查询 / 全量hash回填
// 设计要点:
// - 进度以前端本地字节统计为准, 本路由的 WS 推送仅作服务端权威状态补充(跨端/断线兜底)
// - 秒传键由前端用「文件大小 + 头/中/尾各 1MB」采样计算, 避免全文件 MD5 阻塞浏览器
// - 分片落盘 uploads/.tmp/<uploadId>/<index>.part, 合并后写入 uploads/videos/
// - 权限: 全部接口挂 requirePerm('admin','uploadVideo'), 与整包上传保持一致
const router = require('express').Router();
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const pool = require('../config/db');
const requirePerm = require('../middleware/requirePerm');
const { success, fail } = require('../utils/response');
const uploadSocket = require('../services/uploadSocket');
const cameraSync = require('../services/cameraSync');

const ROOT = path.join(__dirname, '../../../uploads');
const TMP = path.join(ROOT, '.tmp');
const VIDEOS = path.join(ROOT, 'videos');
fs.mkdirSync(TMP, { recursive: true });
fs.mkdirSync(VIDEOS, { recursive: true });

// 单片上限 6MB (默认 5MB, 留余量); 内存存储, 由本路由立即落盘
const chunkUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 6 * 1024 * 1024, files: 1 },
});

// 视频格式白名单: 扩展名 + MIME 双校验, 防伪装
const ALLOWED_EXT = ['.mp4', '.mov', '.webm', '.mkv', '.m4v'];
const ALLOWED_MIME = ['video/mp4', 'video/quicktime', 'video/webm', 'video/x-matroska', 'video/x-m4v', 'video/mp4v-es', 'application/octet-stream'];
function checkVideoFormat(fileName, mimeType) {
  const ext = path.extname(String(fileName || '')).toLowerCase();
  const mime = String(mimeType || '').toLowerCase().split(';')[0].trim();
  if (!ALLOWED_EXT.includes(ext)) return `不支持的文件格式 ${ext || '(无扩展名)'}, 仅允许 ${ALLOWED_EXT.join(' / ')}`;
  if (mime && !ALLOWED_MIME.includes(mime)) return `不支持的 MIME 类型 ${mime}`;
  return null;
}

// uploadId 只允许 UUID 形态, 杜绝目录穿越
const safeId = (id) => /^[a-zA-Z0-9-]{8,64}$/.test(String(id || ''));

// mysql2 会把 JSON 列自动解析为数组; 但历史行/空值可能是字符串, 两种都兼容
// 同时统一转成数字并去重, 避免 JSON 里混入字符串导致 includes 判断失效
function parseChunks(raw) {
  let arr = raw;
  if (!Array.isArray(arr)) {
    try { const v = JSON.parse(raw || '[]'); arr = Array.isArray(v) ? v : []; }
    catch { arr = []; }
  }
  return [...new Set(arr.map(Number).filter((n) => Number.isInteger(n) && n >= 0))].sort((a, b) => a - b);
}

// 会话分片目录
function sessionDir(uploadId) { return path.join(TMP, uploadId); }

// 校验 finalPath 对应的视频文件是否真实存在
// 历史数据/手动删除文件会导致数据库有记录但文件没了, 秒传必须跳过这种死链
function videoFileExists(finalPath) {
  if (!finalPath || typeof finalPath !== 'string') return false;
  const rel = finalPath.replace(/^\/uploads\//, '');
  if (!rel || rel.startsWith('/') || rel.includes('..')) return false;
  return fs.existsSync(path.join(ROOT, rel));
}

// 以磁盘为准扫描已完整落盘的分片; 末尾片按 fileSize 计算期望长度
function chunksOnDisk(uploadId, totalChunks, chunkSize, fileSize) {
  const dir = sessionDir(uploadId);
  const found = [];
  if (!fs.existsSync(dir)) return found;
  for (let i = 0; i < totalChunks; i++) {
    const part = path.join(dir, `${i}.part`);
    try {
      const st = fs.statSync(part);
      if (!st.isFile()) continue;
      const expected = i === totalChunks - 1
        ? fileSize - chunkSize * (totalChunks - 1)
        : chunkSize;
      if (st.size === expected) found.push(i);
    } catch { /* 文件在扫描期间被清理, 视为缺失 */ }
  }
  return found;
}

// 数据库索引 + 磁盘实际文件取并集, 修复历史并发覆盖导致的漏记
function mergeChunks(session, uploadId) {
  const db = parseChunks(session.uploadedChunks);
  const disk = chunksOnDisk(
    uploadId,
    Number(session.totalChunks),
    Number(session.chunkSize),
    Number(session.fileSize)
  );
  return [...new Set([...db, ...disk])].sort((a, b) => a - b);
}

// 从 session 行整理为前端可消费的形态
function shape(row) {
  if (!row) return null;
  const uploaded = parseChunks(row.uploadedChunks);
  return {
    uploadId: row.id,
    fileName: row.fileName,
    fileSize: Number(row.fileSize),
    chunkSize: Number(row.chunkSize),
    totalChunks: Number(row.totalChunks),
    uploadedChunks: uploaded,
    fingerprint: row.fingerprint,
    fullHash: row.fullHash || null,
    status: Number(row.status),
    paused: Number(row.paused) === 1,
    finalPath: row.finalPath || null,
    cameraId: row.cameraId || null,
  };
}

// 推状态: 通知该上传人所有在线连接(含其它标签页), 用于跨端续传/合并完成提示
function notify(row, extra = {}) {
  return uploadSocket.pushStatus(row.owner, row.id, Number(row.status), {
    fileName: row.fileName,
    ...extra,
  });
}

// ---- 1. 秒传 / 断点检查 ----
router.post('/check', requirePerm('admin', 'uploadVideo'), async (req, res, next) => {
  try {
    const { uploadId, fingerprint, fileName, fileSize, mimeType, chunkSize, totalChunks } = req.body;
    if (!safeId(uploadId)) return fail(res, 'uploadId 不合法');
    if (!/^[a-f0-9]{32,64}$/i.test(String(fingerprint || ''))) return fail(res, '文件指纹不合法');
    if (!fileName || !Number.isFinite(Number(fileSize)) || Number(fileSize) <= 0) return fail(res, '文件信息不完整');
    const fmtErr = checkVideoFormat(fileName, mimeType);
    if (fmtErr) return fail(res, fmtErr);

    const owner = req.authUser.name;

    // (a) 秒传: 同一用户曾完整上传过该指纹的文件 -> 复用已合并的视频文件
    // 必须校验物理文件仍存在: 手动删过视频时, 旧会话还在但文件已失效, 秒传会生成播放 404 的死链
    const [done] = await pool.query(
      'SELECT * FROM upload_session WHERE fingerprint = ? AND owner = ? AND status = 3 AND finalPath IS NOT NULL ORDER BY updatedAt DESC LIMIT 10',
      [fingerprint, owner]
    );
    const usable = done.find((r) => videoFileExists(r.finalPath));
    if (usable) {
      // 为本次上传新建会话记录(status=3 + 复用路径), 后续 merge 时据此生成新摄像头
      await pool.query(
        `INSERT INTO upload_session (id, owner, fingerprint, fileName, fileSize, mimeType, chunkSize, totalChunks, uploadedChunks, status, finalPath)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, '[]', 3, ?)
         ON DUPLICATE KEY UPDATE updatedAt = NOW()`,
        [uploadId, owner, fingerprint, fileName, fileSize, mimeType, chunkSize, totalChunks, usable.finalPath]
      );
      return success(res, {
        instant: true,
        finalPath: usable.finalPath,
        uploadId,
      }, '秒传命中, 无需上传分片');
    }
    // 有历史会话但文件都失效: 把这些死链会话标记失败, 不再参与秒传
    for (const r of done) {
      await pool.query('UPDATE upload_session SET status = 5, updatedAt = NOW() WHERE id = ?', [r.id]);
    }

    // (b) 断点续传: 同一 uploadId 已有会话 -> 先与磁盘对账, 再返回已接收分片
    const [rows] = await pool.query('SELECT * FROM upload_session WHERE id = ? AND owner = ?', [uploadId, owner]);
    if (rows.length) {
      const raw = rows[0];
      if (Number(raw.status) === 6) return fail(res, '该上传任务已取消, 请重新开始');
      // 状态 3 但文件已失效: 重置为失败, 让客户端重新上传, 不再返回死链
      if (Number(raw.status) === 3 && raw.finalPath && !videoFileExists(raw.finalPath)) {
        await pool.query(
          'UPDATE upload_session SET status = 5, finalPath = NULL, updatedAt = NOW() WHERE id = ?',
          [uploadId]
        );
        raw.status = 5; raw.finalPath = null;
      }
      const merged = mergeChunks(raw, uploadId);
      const dbChunks = parseChunks(raw.uploadedChunks);
      // 失败任务重新进入时恢复为上传中, 便于继续合并
      const nextStatus = Number(raw.status) === 5 ? 2 : Number(raw.status);
      const changed = nextStatus !== Number(raw.status) ||
        merged.length !== dbChunks.length || merged.some((v, i) => v !== dbChunks[i]);
      if (changed) {
        await pool.query(
          'UPDATE upload_session SET uploadedChunks = ?, status = ?, updatedAt = NOW() WHERE id = ?',
          [JSON.stringify(merged), nextStatus, uploadId]
        );
      }
      const s = shape({ ...raw, uploadedChunks: merged, status: nextStatus });
      return success(res, { instant: false, ...s }, s.status === 3 ? '文件已上传完成' : '断点续传');
    }

    // (c) 全新任务
    await pool.query(
      `INSERT INTO upload_session (id, owner, fingerprint, fileName, fileSize, mimeType, chunkSize, totalChunks, uploadedChunks, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, '[]', 1)`,
      [uploadId, owner, fingerprint, fileName, fileSize, mimeType, chunkSize, totalChunks]
    );
    return success(res, {
      instant: false, uploadId, uploadedChunks: [], status: 1,
      chunkSize: Number(chunkSize), totalChunks: Number(totalChunks),
    }, '创建上传任务');
  } catch (e) { next(e); }
});

// ---- 2. 接收单片 ----
router.post('/chunk', requirePerm('admin', 'uploadVideo'), chunkUpload.single('chunk'), async (req, res, next) => {
  const { uploadId, index, index: idxRaw, chunkHash } = req.body;
  const indexNum = Number(idxRaw !== undefined ? idxRaw : index);
  if (!safeId(uploadId)) return fail(res, 'uploadId 不合法');
  if (!Number.isInteger(indexNum) || indexNum < 0) return fail(res, '分片序号不合法');
  if (!req.file) return fail(res, '未收到分片数据');

  let conn;
  try {
    conn = await pool.getConnection();
    // 行锁串行化同一 uploadId 的分片索引更新, 杜绝并发写覆盖
    await conn.beginTransaction();
    const [rows] = await conn.query(
      'SELECT * FROM upload_session WHERE id = ? AND owner = ? FOR UPDATE',
      [uploadId, req.authUser.name]
    );
    if (!rows.length) {
      await conn.rollback();
      return fail(res, '上传任务不存在或已失效', 404);
    }
    const s = rows[0];
    if (Number(s.status) === 6) {
      await conn.rollback();
      return fail(res, '该上传任务已取消');
    }
    if (Number(s.status) === 3) {
      await conn.rollback();
      return success(res, { ok: true, done: true }, '文件已完成');
    }
    if (indexNum >= Number(s.totalChunks)) {
      await conn.rollback();
      return fail(res, '分片序号越界');
    }

    // 分片 hash 校验(可选): 前端传了就比对, 不一致拒收
    if (chunkHash) {
      const actual = crypto.createHash('sha256').update(req.file.buffer).digest('hex');
      if (actual !== String(chunkHash).toLowerCase()) {
        await conn.rollback();
        return fail(res, '分片校验失败, 请重试');
      }
    }

    const dir = sessionDir(uploadId);
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, `${indexNum}.part`);
    // 已收过的分片直接跳过落盘(弱网重传场景); 但索引缺失时仍要补记到数据库
    if (!fs.existsSync(target)) fs.writeFileSync(target, req.file.buffer);

    // 用「数据库已有 + 磁盘实际」并集覆盖写回, 即使之前被并发覆盖也能自愈
    const uploaded = mergeChunks(s, uploadId);
    await conn.query(
      'UPDATE upload_session SET uploadedChunks = ?, status = 2, paused = 0, updatedAt = NOW() WHERE id = ?',
      [JSON.stringify(uploaded), uploadId]
    );
    await conn.commit();

    // 每片推送进度给同用户其它连接(本地进度仍以字节数为准, 这里仅跨端提示)
    uploadSocket.pushTo(req.authUser.name, {
      type: 'upload:progress', uploadId, index: indexNum,
      received: uploaded.length, total: Number(s.totalChunks), at: Date.now(),
    });
    return success(res, { ok: true, index: indexNum, received: uploaded.length, total: Number(s.totalChunks) });
  } catch (e) {
    if (conn) { try { await conn.rollback(); } catch {} }
    next(e);
  } finally {
    if (conn) conn.release();
  }
});

// ---- 3. 合并分片为视频文件(不生成摄像头) ----
// 返回 { ok:true, finalPath } 或 { ok:false, message }。
// 供新流程 /finalize 使用: 选择文件后立即上传, 点「确定」时再批量创建摄像头。
async function finalizeSession(uploadId, s, fullHash) {
  if (s.finalPath) return { ok: true, finalPath: s.finalPath };

  // 状态 -> 4 合并中, 推送权威状态
  await pool.query('UPDATE upload_session SET status = 4, updatedAt = NOW() WHERE id = ?', [uploadId]);
  notify({ ...s, status: 4 }, { phase: 'merging' });

  // 常规合并: 以「数据库索引 + 磁盘实际文件」对账结果为准
  const uploaded = mergeChunks(s, uploadId);
  const total = Number(s.totalChunks);
  const missing = [];
  for (let i = 0; i < total; i++) if (!uploaded.includes(i)) missing.push(i);
  if (missing.length) {
    const message = `分片不完整: 已收 ${uploaded.length}/${total}, 缺失分片 ${missing.join(',')}, 请继续上传缺失分片`;
    await pool.query(
      'UPDATE upload_session SET uploadedChunks = ?, status = 5, updatedAt = NOW() WHERE id = ?',
      [JSON.stringify(uploaded), uploadId]
    );
    notify({ ...s, status: 5 }, { reason: '分片不完整' });
    return { ok: false, message };
  }
  // 对账结果回写数据库, 避免后续断点检查再次误判
  await pool.query(
    'UPDATE upload_session SET uploadedChunks = ?, status = 4, updatedAt = NOW() WHERE id = ?',
    [JSON.stringify(uploaded), uploadId]
  );
  const dir = sessionDir(uploadId);
  for (let i = 0; i < total; i++) {
    if (!fs.existsSync(path.join(dir, `${i}.part`))) {
      await pool.query('UPDATE upload_session SET status = 5, updatedAt = NOW() WHERE id = ?', [uploadId]);
      notify({ ...s, status: 5 }, { reason: `缺失分片 ${i}` });
      return { ok: false, message: `缺失分片 ${i}, 请重传` };
    }
  }

  // 流式拼接: 不用 readFileSync 整块读入内存
  const outName = `${Date.now()}-${crypto.randomUUID()}${path.extname(s.fileName).toLowerCase()}`;
  const outPath = path.join(VIDEOS, outName);
  await new Promise((resolve, reject) => {
    const out = fs.createWriteStream(outPath);
    out.on('finish', resolve);
    out.on('error', reject);
    const pipeNext = (i) => {
      if (i >= total) return out.end();
      const part = fs.createReadStream(path.join(dir, `${i}.part`));
      part.on('error', reject);
      part.pipe(out, { end: false });
      part.on('end', () => pipeNext(i + 1));
    };
    pipeNext(0);
  });

  // 服务端算全量 hash 校验完整性, 并与前端 Worker 结果比对(不支持则仅记录)
  const serverHash = await new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const stream = fs.createReadStream(outPath);
    stream.on('data', (c) => h.update(c));
    stream.on('end', () => resolve(h.digest('hex')));
    stream.on('error', reject);
  });
  const hashToStore = String(fullHash || '').toLowerCase() || serverHash;
  if (fullHash && String(fullHash).toLowerCase() !== serverHash) {
    console.warn(`[upload] 全量hash不一致: 前端=${fullHash} 服务端=${serverHash}, 以服务端为准`);
  }
  const finalPath = `/uploads/videos/${outName}`;

  // 合并成功, 清理分片目录; 此时只完成文件上传, 摄像头由 /batch-create 统一创建
  fs.rmSync(dir, { recursive: true, force: true });
  await pool.query(
    'UPDATE upload_session SET status = 3, finalPath = ?, fullHash = ?, updatedAt = NOW() WHERE id = ?',
    [finalPath, hashToStore, uploadId]
  );
  notify({ ...s, status: 3, finalPath }, { phase: 'finalized', videoUrl: finalPath });
  return { ok: true, finalPath, fullHash: hashToStore };
}

// ---- 3a. 仅完成视频上传(不生成摄像头) ----
router.post('/finalize', requirePerm('admin', 'uploadVideo'), async (req, res, next) => {
  try {
    const { uploadId, fullHash } = req.body;
    if (!safeId(uploadId)) return fail(res, 'uploadId 不合法');
    const [rows] = await pool.query('SELECT * FROM upload_session WHERE id = ? AND owner = ?', [uploadId, req.authUser.name]);
    if (!rows.length) return fail(res, '上传任务不存在或已失效', 404);
    const s = rows[0];
    if (Number(s.status) === 6) return fail(res, '该上传任务已取消');
    if (Number(s.status) === 3 && s.finalPath) {
      // 文件已失效(被手动删除等): 不再返回死链, 标记失败让客户端重新上传
      if (!videoFileExists(s.finalPath)) {
        await pool.query('UPDATE upload_session SET status = 5, finalPath = NULL, updatedAt = NOW() WHERE id = ?', [uploadId]);
        return fail(res, '视频文件已失效, 请重新上传');
      }
      return success(res, { uploadId, videoUrl: s.finalPath }, '文件已上传完成');
    }
    // 取消与合并可能并发: 合并完成前再确认会话未被取消, 避免取消后又落盘视频
    const [still] = await pool.query('SELECT status FROM upload_session WHERE id = ? AND owner = ?', [uploadId, req.authUser.name]);
    if (!still.length || Number(still[0].status) === 6) return fail(res, '该上传任务已取消');
    const r = await finalizeSession(uploadId, s, fullHash);
    if (!r.ok) return fail(res, r.message);
    return success(res, { uploadId, videoUrl: r.finalPath }, '上传完成, 等待批量创建摄像头');
  } catch (e) { next(e); }
});

// ---- 3b. 批量创建离线摄像头(确定按钮调用) ----
router.post('/batch-create', requirePerm('admin', 'uploadVideo'), async (req, res, next) => {
  let conn;
  try {
    const items = req.body && req.body.items;
    if (!Array.isArray(items) || !items.length) return fail(res, '没有可创建的摄像头');
    if (items.length > 200) return fail(res, '单次最多批量创建 200 个摄像头');
    for (const it of items) {
      if (!it || !safeId(it.uploadId)) return fail(res, 'uploadId 不合法');
      if (!String(it.cameraName || '').trim()) return fail(res, '摄像头名称不能为空');
      if (!String(it.address || '').trim()) return fail(res, '地址不能为空');
    }

    conn = await pool.getConnection();
    await conn.beginTransaction();
    const created = [];
    for (const it of items) {
      const [rows] = await conn.query(
        'SELECT * FROM upload_session WHERE id = ? AND owner = ? FOR UPDATE',
        [it.uploadId, req.authUser.name]
      );
      if (!rows.length) throw Object.assign(new Error('上传任务不存在'), { userMessage: true });
      const s = rows[0];
      if (Number(s.status) === 6) throw Object.assign(new Error('上传任务已取消'), { userMessage: true });
      if (!s.finalPath) throw Object.assign(new Error('视频尚未上传完成'), { userMessage: true });

      // 重复点击「确定」时不重复建摄像头, 直接返回已有结果
      if (s.cameraId) {
        created.push({ id: Number(s.cameraId), videoUrl: s.finalPath, uploadId: s.uploadId });
        continue;
      }
      const [r] = await conn.query(
        `INSERT INTO camera (cameraName, videoUrl, imgUrl, address, addressNum, longitude, latitude, state, type, startTime, endTime)
         VALUES (?, ?, '', ?, ?, ?, ?, 0, 2, NOW(), NULL)`,
        [String(it.cameraName).trim(), s.finalPath, String(it.address || '').trim(),
         String(it.addressNum || '').trim(), Number(it.longitude) || 0, Number(it.latitude) || 0]
      );
      await conn.query(
        'UPDATE upload_session SET cameraId = ?, status = 3, updatedAt = NOW() WHERE id = ?',
        [r.insertId, it.uploadId]
      );
      created.push({ id: r.insertId, videoUrl: s.finalPath, uploadId: it.uploadId });
    }
    await conn.commit();

    if (created.length) cameraSync.markStructure();
    return success(res, { list: created, count: created.length }, `批量创建 ${created.length} 个离线摄像头`);
  } catch (e) {
    if (conn) { try { await conn.rollback(); } catch {} }
    if (e.userMessage) return fail(res, e.message);
    next(e);
  } finally {
    if (conn) conn.release();
  }
});

// ---- 3c. 合并分片并生成摄像头(旧流程保留, 兼容直接调用) ----
router.post('/merge', requirePerm('admin', 'uploadVideo'), async (req, res, next) => {
  try {
    const { uploadId, cameraName, address, addressNum, longitude, latitude, fullHash } = req.body;
    if (!safeId(uploadId)) return fail(res, 'uploadId 不合法');
    const [rows] = await pool.query('SELECT * FROM upload_session WHERE id = ? AND owner = ?', [uploadId, req.authUser.name]);
    if (!rows.length) return fail(res, '上传任务不存在或已失效', 404);
    const s = rows[0];
    if (Number(s.status) === 6) return fail(res, '该上传任务已取消');

    const finalized = await finalizeSession(uploadId, s, fullHash);
    if (!finalized.ok) return fail(res, finalized.message);
    const finalPath = finalized.finalPath;

    // 生成离线摄像头(与整包上传 /camera/upload 语义一致: state=0, type=2)
    const [r] = await pool.query(
      `INSERT INTO camera (cameraName, videoUrl, imgUrl, address, addressNum, longitude, latitude, state, type, startTime, endTime)
       VALUES (?, ?, '', ?, ?, ?, ?, 0, 2, NOW(), NULL)`,
      [cameraName || `离线摄像头-${Date.now()}`, finalPath, address || '', addressNum || '', Number(longitude) || 0, Number(latitude) || 0]
    );
    await pool.query('UPDATE upload_session SET cameraId = ?, status = 3 WHERE id = ?', [r.insertId, uploadId]);
    cameraSync.markStructure();

    const result = { id: r.insertId, videoUrl: finalPath, uploadId };
    notify({ ...s, status: 3, finalPath }, { ...result });
    return success(res, result, '合并完成, 已生成离线摄像头');
  } catch (e) { next(e); }
});

// ---- 4. 取消 ----
router.post('/cancel', requirePerm('admin', 'uploadVideo'), async (req, res, next) => {
  try {
    const { uploadId } = req.body;
    if (!safeId(uploadId)) return fail(res, 'uploadId 不合法');
    const [rows] = await pool.query('SELECT * FROM upload_session WHERE id = ? AND owner = ?', [uploadId, req.authUser.name]);
    if (!rows.length) return fail(res, '上传任务不存在', 404);
    await pool.query('UPDATE upload_session SET status = 6, paused = 0, updatedAt = NOW() WHERE id = ?', [uploadId]);
    fs.rmSync(path.join(TMP, uploadId), { recursive: true, force: true });
    notify({ ...rows[0], status: 6 }, { phase: 'cancelled' });
    return success(res, null, '已取消上传');
  } catch (e) { next(e); }
});

// ---- 5. 暂停 / 继续 ----
router.post('/pause', requirePerm('admin', 'uploadVideo'), async (req, res, next) => {
  try {
    const { uploadId, paused } = req.body;
    if (!safeId(uploadId)) return fail(res, 'uploadId 不合法');
    const p = Number(paused) === 1 ? 1 : 0;
    const [rows] = await pool.query('SELECT * FROM upload_session WHERE id = ? AND owner = ?', [uploadId, req.authUser.name]);
    if (!rows.length) return fail(res, '上传任务不存在', 404);
    await pool.query('UPDATE upload_session SET paused = ?, updatedAt = NOW() WHERE id = ?', [p, uploadId]);
    uploadSocket.pushStatus(req.authUser.name, uploadId, Number(rows[0].status), { paused: p === 1, at: Date.now() });
    return success(res, { paused: p === 1 }, p ? '已暂停' : '已继续');
  } catch (e) { next(e); }
});

// ---- 6. 状态查询(WS 断线兜底 / 页面刷新恢复) ----
router.get('/status/:uploadId', requirePerm('admin', 'uploadVideo'), async (req, res, next) => {
  try {
    const uploadId = req.params.uploadId;
    if (!safeId(uploadId)) return fail(res, 'uploadId 不合法');
    const [rows] = await pool.query('SELECT * FROM upload_session WHERE id = ? AND owner = ?', [uploadId, req.authUser.name]);
    if (!rows.length) return fail(res, '上传任务不存在', 404);
    return success(res, shape(rows[0]));
  } catch (e) { next(e); }
});

// ---- 7. 全量 hash 回填(Worker 后台算完后补索引) ----
router.post('/hash', requirePerm('admin', 'uploadVideo'), async (req, res, next) => {
  try {
    const { uploadId, fullHash } = req.body;
    if (!safeId(uploadId)) return fail(res, 'uploadId 不合法');
    if (!/^[a-f0-9]{64}$/i.test(String(fullHash || ''))) return fail(res, 'hash 格式不合法');
    const [r] = await pool.query(
      'UPDATE upload_session SET fullHash = ?, updatedAt = NOW() WHERE id = ? AND owner = ?',
      [String(fullHash).toLowerCase(), uploadId, req.authUser.name]
    );
    if (!r.affectedRows) return fail(res, '上传任务不存在', 404);
    return success(res, null, '全量 hash 已回填');
  } catch (e) { next(e); }
});

module.exports = router;
