// 博客 -> 知识库同步服务
// 每篇博客用 source = blog://<id> 作为幂等键; 内容或标题变化才递增版本并重建分块索引。
// 同步范围: 新增/修改博客自动联动; 删除博客时删除对应知识库文档及其索引; 也提供全量同步入口。

const pool = require('../config/db');
const kbIndex = require('./kbIndex');

const SOURCE_PREFIX = 'blog://';
const CATEGORY = '我的博客';

function pad(n) { return String(n).padStart(2, '0'); }

/** mysql2 默认把 DATETIME 读成 Date; 这里统一成 YYYY-MM-DD HH:mm(本地时区) */
function formatDate(value) {
  if (!value) return '';
  if (value instanceof Date) {
    return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())} `
      + `${pad(value.getHours())}:${pad(value.getMinutes())}`;
  }
  return String(value).slice(0, 16);
}

/** 把博客正文包装成带标题和发布时间的 Markdown, 便于分块和引用 */
function buildContent(row) {
  const title = String(row.title || '').trim();
  const date = formatDate(row.dateTime);
  const body = String(row.context || '');
  return [`# ${title}`, date ? `> 发布时间：${date}` : '', body].filter((line, i) => i !== 1 || line).join('\n\n');
}

/** 删除指定知识库文档及其索引 */
async function removeDocument(documentId, client = pool) {
  await client.query('DELETE FROM kb_chunk WHERE document_id = ?', [documentId]);
  await client.query('DELETE FROM kb_document WHERE id = ?', [documentId]);
}

/**  upsert 单篇博客, 返回 { documentId, changed } */
async function upsertRow(row, client = pool) {
  const source = `${SOURCE_PREFIX}${row.id}`;
  const title = String(row.title || '').trim();
  const content = buildContent(row);
  const [existing] = await client.query(
    'SELECT id, title, content_md FROM kb_document WHERE source = ?',
    [source]
  );

  let documentId;
  let changed = true;
  if (existing.length) {
    documentId = existing[0].id;
    if (existing[0].title === title && existing[0].content_md === content) {
      changed = false;
    } else {
      await client.query(
        `UPDATE kb_document
         SET title = ?, category = ?, content_md = ?, visible_role = 2, version = version + 1,
             owner = 'system', updatedAt = NOW()
         WHERE id = ?`,
        [title, CATEGORY, content, documentId]
      );
    }
  } else {
    const [r] = await client.query(
      `INSERT INTO kb_document (title, category, source, content_md, version, visible_role, owner)
       VALUES (?, ?, ?, ?, 1, 2, 'system')`,
      [title, CATEGORY, source, content]
    );
    documentId = r.insertId;
  }

  if (changed) await kbIndex.reindexDocument(documentId, client);
  return { documentId, changed };
}

/** 按 id 同步一篇博客(供博客新增/修改后调用) */
async function syncOne(id) {
  const [rows] = await pool.query('SELECT id, title, context, dateTime FROM blog WHERE id = ?', [id]);
  if (!rows.length) return removeOne(id);
  return upsertRow(rows[0]);
}

/** 按 id 删除博客对应的知识库文档(供博客删除后调用) */
async function removeOne(id) {
  const source = `${SOURCE_PREFIX}${id}`;
  const [rows] = await pool.query('SELECT id FROM kb_document WHERE source = ?', [source]);
  for (const row of rows) await removeDocument(row.id);
  return { removed: rows.length };
}

/**
 * 全量同步博客到知识库, 并清理已不存在的博客文档。
 * @returns {Promise<{total:number, updated:number, removed:number, chunks:number}>}
 */
async function syncAll() {
  const conn = await pool.getConnection();
  let chunks = 0;
  try {
    await conn.beginTransaction();
    const [blogs] = await conn.query('SELECT id, title, context, dateTime FROM blog ORDER BY id');

    let updated = 0;
    for (const row of blogs) {
      const result = await upsertRow(row, conn);
      if (result.changed) {
        updated++;
        // reindexDocument 返回该文档当前分块数; 全量结果只统计本次变更的文档
        const [count] = await conn.query('SELECT COUNT(*) AS n FROM kb_chunk WHERE document_id = ?', [result.documentId]);
        chunks += Number(count[0]?.n || 0);
      }
    }

    // 清理博客已删除但知识库仍残留的文档
    const [orphans] = await conn.query(
      `SELECT id FROM kb_document WHERE source LIKE ? AND source NOT IN (${blogs.map(() => '?').join(',') || "''"})`,
      [`${SOURCE_PREFIX}%`, ...blogs.map((b) => `${SOURCE_PREFIX}${b.id}`)]
    );
    for (const row of orphans) await removeDocument(row.id, conn);

    await conn.commit();
    return { total: blogs.length, updated, removed: orphans.length, chunks };
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
}

module.exports = { SOURCE_PREFIX, CATEGORY, buildContent, syncOne, removeOne, syncAll };
