// 树屋知识库接口: 文档 CRUD、索引重建、问答(SSE)
// 读接口只要求登录; 写接口复用 requirePerm('kb', 'kbManage') 校验角色按钮权限。
// 问答检索阶段就按文档 visible_role 过滤, 避免普通用户通过提问越权获取管理员文档。
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const router = require('express').Router();
const pool = require('../config/db');
const authService = require('../services/authService');
const requirePerm = require('../middleware/requirePerm');
const kbIndex = require('../services/kbIndex');
const kbImport = require('../services/kbImport');
const kbSync = require('../services/kbSync');
const llm = require('../services/llm');
const { success, fail } = require('../utils/response');

const KB_UPLOAD_DIR = path.join(__dirname, '../../../uploads/kb');
fs.mkdirSync(KB_UPLOAD_DIR, { recursive: true });
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024, files: 1 },
});

function uploadOne(req, res, next) {
  upload.single('file')(req, res, (err) => {
    if (err) {
      const message = err.code === 'LIMIT_FILE_SIZE' ? '文件超过 20MB，请拆分后再导入' : '文件上传失败';
      return fail(res, message, 400);
    }
    next();
  });
}

// busboy 按 latin1 解析 multipart 文件名, 中文文件名会乱码; 尝试还原成 UTF-8
function decodeFileName(name) {
  try {
    const decoded = Buffer.from(String(name || ''), 'latin1').toString('utf8');
    return decoded.includes('\uFFFD') ? String(name || '') : decoded;
  } catch {
    return String(name || '');
  }
}

async function requireLogin(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) return fail(res, '请先登录后再访问知识库', 401);
  try {
    const user = await authService.currentUser(token);
    if (!user) return fail(res, '登录状态已失效, 请重新登录', 401);
    req.authUser = user;
    next();
  } catch (e) { next(e); }
}

function roleOf(req) { return Number(req.authUser && req.authUser.role) === 1 ? 1 : 0; }

function parseCitations(raw) {
  try {
    const value = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

function writeEvent(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

// ---- 1. 文档列表 ----
router.get('/documents', requireLogin, async (req, res, next) => {
  try {
    const [rows] = await pool.query(
      `SELECT id, title, category, source, version, visible_role, owner, createdAt, updatedAt
       FROM kb_document
       WHERE visible_role = 2 OR visible_role = ?
       ORDER BY updatedAt DESC`,
      [roleOf(req)]
    );
    success(res, rows);
  } catch (e) { next(e); }
});

// ---- 2. 文档详情 ----
router.get('/documents/:id', requireLogin, async (req, res, next) => {
  try {
    const [rows] = await pool.query(
      'SELECT * FROM kb_document WHERE id = ? AND (visible_role = 2 OR visible_role = ?)',
      [req.params.id, roleOf(req)]
    );
    if (!rows.length) return fail(res, '文档不存在或无权查看', 404);
    success(res, rows[0]);
  } catch (e) { next(e); }
});

// ---- 3. 新增文档 ----
router.post('/documents', requirePerm('kb', 'kbManage'), async (req, res, next) => {
  try {
    const title = String(req.body.title || '').trim();
    const content = String(req.body.content_md || '');
    if (!title) return fail(res, '标题不能为空');
    if (!content.trim()) return fail(res, '正文不能为空');
    const category = String(req.body.category || '通用').trim().slice(0, 100);
    const source = String(req.body.source || '').trim() || `manual://${crypto.randomUUID()}`;
    const visibleRole = [0, 1, 2].includes(Number(req.body.visible_role))
      ? Number(req.body.visible_role) : 2;

    const [r] = await pool.query(
      `INSERT INTO kb_document (title, category, source, content_md, version, visible_role, owner)
       VALUES (?, ?, ?, ?, 1, ?, ?)`,
      [title, category, source, content, visibleRole, req.authUser.name]
    );
    const chunkCount = await kbIndex.reindexDocument(r.insertId);
    const [rows] = await pool.query('SELECT * FROM kb_document WHERE id = ?', [r.insertId]);
    success(res, { ...rows[0], chunkCount }, '文档已创建');
  } catch (e) { next(e); }
});

// ---- 4. 编辑文档 ----
router.put('/documents/:id', requirePerm('kb', 'kbManage'), async (req, res, next) => {
  try {
    const title = String(req.body.title || '').trim();
    const content = String(req.body.content_md || '');
    if (!title) return fail(res, '标题不能为空');
    if (!content.trim()) return fail(res, '正文不能为空');
    const category = String(req.body.category || '通用').trim().slice(0, 100);
    const visibleRole = [0, 1, 2].includes(Number(req.body.visible_role))
      ? Number(req.body.visible_role) : 2;

    const [r] = await pool.query(
      `UPDATE kb_document
       SET title = ?, category = ?, content_md = ?, visible_role = ?, owner = ?, version = version + 1
       WHERE id = ?`,
      [title, category, content, visibleRole, req.authUser.name, req.params.id]
    );
    if (!r.affectedRows) return fail(res, '文档不存在', 404);
    const chunkCount = await kbIndex.reindexDocument(req.params.id);
    const [rows] = await pool.query('SELECT * FROM kb_document WHERE id = ?', [req.params.id]);
    success(res, { ...rows[0], chunkCount }, '文档已更新, 索引已刷新');
  } catch (e) { next(e); }
});

// ---- 5. 删除文档 ----
router.delete('/documents/:id', requirePerm('kb', 'kbManage'), async (req, res, next) => {
  try {
    const [r] = await pool.query('DELETE FROM kb_document WHERE id = ?', [req.params.id]);
    if (!r.affectedRows) return fail(res, '文档不存在', 404);
    await pool.query('DELETE FROM kb_chunk WHERE document_id = ?', [req.params.id]);
    success(res, null, '文档已删除');
  } catch (e) { next(e); }
});

// ---- 6. 全量重建索引 ----
router.post('/reindex', requirePerm('kb', 'kbManage'), async (req, res, next) => {
  try {
    const count = await kbIndex.reindexAll();
    success(res, { chunks: count }, `索引已重建, 共 ${count} 个分块`);
  } catch (e) { next(e); }
});

// ---- 7. 导入文件(docx/xlsx/xls/pdf/md/txt) ----
router.post('/import', requirePerm('kb', 'kbManage'), uploadOne, async (req, res, next) => {
  if (!req.file) return fail(res, '请选择要导入的文件', 400);
  const originalName = decodeFileName(req.file.originalname);
  let savedPath = null;
  try {
    const parsed = await kbImport.parseFile(req.file.buffer, originalName);
    const ext = kbImport.extOf(originalName);
    const fileName = `${crypto.randomUUID()}.${ext}`;
    savedPath = path.join(KB_UPLOAD_DIR, fileName);
    fs.writeFileSync(savedPath, req.file.buffer);

    const [r] = await pool.query(
      `INSERT INTO kb_document (title, category, source, content_md, version, visible_role, owner)
       VALUES (?, '导入文档', ?, ?, 1, 2, ?)`,
      [parsed.title, `/uploads/kb/${fileName}`, parsed.content_md, req.authUser.name]
    );
    const chunkCount = await kbIndex.reindexDocument(r.insertId);
    const [rows] = await pool.query('SELECT * FROM kb_document WHERE id = ?', [r.insertId]);
    success(res, { ...rows[0], chunkCount, warnings: parsed.warnings }, `《${parsed.title}》已导入并完成索引`);
  } catch (e) {
    if (savedPath && fs.existsSync(savedPath)) fs.unlinkSync(savedPath);
    next(e);
  }
});

// ---- 8. 同步我的博客到知识库 ----
router.post('/sync-blog', requirePerm('kb', 'kbManage'), async (req, res, next) => {
  try {
    const result = await kbSync.syncAll();
    success(
      res,
      result,
      `博客同步完成：共 ${result.total} 篇，更新 ${result.updated} 篇，清理 ${result.removed} 篇，涉及 ${result.chunks} 个分块`
    );
  } catch (e) { next(e); }
});

// ---- 9. 问答历史列表 / 详情 ----
router.get('/history', requireLogin, async (req, res, next) => {
  try {
    // 普通用户只看自己的记录; 管理员传 all=1 可看全部用户的记录
    const all = roleOf(req) === 1 && String(req.query.all || '') === '1';
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 100));
    const params = all ? [limit] : [req.authUser.name, limit];
    const [rows] = await pool.query(
      `SELECT id, user, question, LEFT(answer, 160) AS preview, createdAt
       FROM qa_message
       ${all ? '' : 'WHERE user = ?'}
       ORDER BY createdAt DESC, id DESC
       LIMIT ?`,
      params
    );
    success(res, rows);
  } catch (e) { next(e); }
});

router.get('/history/:id', requireLogin, async (req, res, next) => {
  try {
    const [rows] = await pool.query('SELECT * FROM qa_message WHERE id = ?', [req.params.id]);
    if (!rows.length) return fail(res, '记录不存在', 404);
    if (roleOf(req) !== 1 && rows[0].user !== req.authUser.name) {
      return fail(res, '无权查看他人的问答记录', 403);
    }
    success(res, { ...rows[0], citations: parseCitations(rows[0].citations) });
  } catch (e) { next(e); }
});

// ---- 10. 智能问答(SSE 流式) ----
router.post('/ask', requireLogin, async (req, res, next) => {
  const question = String(req.body.question || '').trim();
  if (!question) return fail(res, '问题不能为空');

  try {
    const role = roleOf(req);
    const chunks = await kbIndex.search(question, role);
    const citations = chunks.map((c, i) => ({
      index: i + 1,
      documentId: c.documentId,
      title: c.title,
      source: c.source,
      section: c.section,
      chunkIndex: c.chunkIndex,
    }));

    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    writeEvent(res, 'meta', { citations, role });

    const controller = new AbortController();
    let finished = false;
    const onClose = () => { if (!finished) controller.abort(); };
    res.on('close', onClose);

    // 防止反向代理因长时间无数据而断开
    const heartbeat = setInterval(() => {
      if (!finished) res.write(': ping\n\n');
    }, 20_000);

    let answer = '';
    try {
      answer = await llm.askStream({
        question,
        chunks,
        onDelta: (text) => { if (!finished) writeEvent(res, 'delta', { text }); },
        signal: controller.signal,
      });
      finished = true;

      const [saved] = await pool.query(
        'INSERT INTO qa_message (user, question, answer, citations) VALUES (?, ?, ?, ?)',
        [req.authUser.name, question, answer, JSON.stringify(citations)]
      );
      writeEvent(res, 'done', { messageId: saved.insertId });
    } catch (e) {
      finished = true;
      writeEvent(res, 'error', { message: e.message || '问答服务异常' });
    } finally {
      clearInterval(heartbeat);
      res.off('close', onClose);
      res.end();
    }
  } catch (e) { next(e); }
});

module.exports = router;
