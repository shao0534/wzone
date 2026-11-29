// 知识库分块与检索服务
// 分块: 按 Markdown 标题层级切, 每块约 500 token, 块间保留 10% 重叠, 保留章节路径作为引用锚点。
// 检索: 当前采用关键词召回(中文二元组 + 英文单词)并按标题/章节加权, 结果交给 LLM 重排生成。
//       embedding 列已预留, 后续接入向量检索时无需改表结构。

const pool = require('../config/db');

const MAX_TOKENS = 500;
const OVERLAP_RATIO = 0.1;
const TOP_K = 5;

function estimateTokens(text) {
  return Math.max(1, Math.ceil(String(text || '').replace(/\s/g, '').length / 1.6));
}

/**
 * 清理标题里的 HTML 锚点与 Markdown 转义。
 * 部分 Word 转出的 Markdown 会把 `<a id="section-1"></a>__一、文档说明__` 当成标题,
 * 直接展示会出现原始标签, 也会让前端按章节名跳转失败。
 */
function cleanHeadingText(value) {
  return String(value || '')
    .replace(/<[^>]*>/g, '')
    .replace(/\\([\\`*_{}\[\]()#+\-.!>])/g, '$1')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/__(.*?)__/g, '$1')
    .replace(/^\s*[#>\s]+/, '')
    .trim();
}

/** 按标题切块; 每块带章节路径和块序号 */
function splitMarkdown(md) {
  const lines = String(md || '').split(/\r?\n/);
  const stack = [];
  const chunks = [];
  let buffer = [];
  let section = '';
  let index = 0;

  const flush = () => {
    const text = buffer.join('\n').trim();
    if (!text) return;
    chunks.push({
      content: text,
      sectionPath: section || '正文',
      chunkIndex: index++,
      tokenCount: estimateTokens(text),
    });
    // 保留尾部 10% 作为下一块的重叠上下文, 避免章节内语义被硬切断
    const overlapChars = Math.floor(text.length * OVERLAP_RATIO);
    buffer = overlapChars > 0 ? [text.slice(-overlapChars)] : [];
  };

  for (const line of lines) {
    const heading = line.match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      flush();
      const level = heading[1].length;
      stack[level - 1] = cleanHeadingText(heading[2]);
      stack.length = level;
      section = stack.filter(Boolean).join(' > ');
      buffer = [];
      continue;
    }
    buffer.push(line);
    if (estimateTokens(buffer.join('\n')) >= MAX_TOKENS) flush();
  }
  flush();

  return chunks;
}

async function insertChunks(conn, doc, chunks) {
  for (const c of chunks) {
    await conn.query(
      `INSERT INTO kb_chunk
       (document_id, doc_title, source, section_path, chunk_index, content, token_count)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [doc.id, cleanHeadingText(doc.title), doc.source, c.sectionPath, c.chunkIndex, c.content, c.tokenCount]
    );
  }
}

/** 重建单篇文档的索引(文档新增/编辑/删除后调用) */
async function reindexDocument(documentId, client = pool) {
  const [rows] = await client.query(
    'SELECT id, title, source, content_md FROM kb_document WHERE id = ?',
    [documentId]
  );
  if (!rows.length) return 0;
  const doc = rows[0];
  const chunks = splitMarkdown(doc.content_md);
  await client.query('DELETE FROM kb_chunk WHERE document_id = ?', [doc.id]);
  await insertChunks(client, doc, chunks);
  return chunks.length;
}

/** 全量重建索引(事务保证不会留下半截索引) */
async function reindexAll() {
  const conn = await pool.getConnection();
  let total = 0;
  try {
    await conn.beginTransaction();
    await conn.query('DELETE FROM kb_chunk');
    const [docs] = await conn.query('SELECT id, title, source, content_md FROM kb_document ORDER BY id');
    for (const doc of docs) {
      // 历史导入文档可能把 HTML 锚点当成标题, 重建索引时一并规范化
      const cleanTitle = cleanHeadingText(doc.title);
      if (cleanTitle && cleanTitle !== doc.title) {
        await conn.query('UPDATE kb_document SET title = ? WHERE id = ?', [cleanTitle, doc.id]);
        doc.title = cleanTitle;
      }
      const chunks = splitMarkdown(doc.content_md);
      await insertChunks(conn, doc, chunks);
      total += chunks.length;
    }
    await conn.commit();
    return total;
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
}

/** 提取检索词: 中文二元组 + 英文/数字单词 */
function extractTerms(query) {
  const text = String(query || '').toLowerCase();
  const en = text.match(/[a-z0-9]{2,}/g) || [];
  const cn = [];
  for (const seg of text.match(/[\u4e00-\u9fa5]+/g) || []) {
    if (seg.length === 1) cn.push(seg);
    else for (let i = 0; i < seg.length - 1; i++) cn.push(seg.slice(i, i + 2));
  }
  return [...new Set([...en, ...cn])].slice(0, 30);
}

function countHits(text, terms) {
  const lower = String(text || '').toLowerCase();
  let score = 0;
  for (const term of terms) {
    const hits = lower.split(term).length - 1;
    if (hits > 0) score += Math.min(hits, 5) * (term.length >= 2 ? 2 : 1);
  }
  return score;
}

/**
 * 关键词召回: 只检索当前角色可见的文档
 * @returns {Array<{documentId:number,title:string,source:string,section:string,chunkIndex:number,content:string,score:number}>}
 */
async function search(query, role) {
  const terms = extractTerms(query);
  if (!terms.length) return [];
  const [rows] = await pool.query(
    `SELECT c.document_id, c.doc_title, c.source, c.section_path, c.chunk_index, c.content
     FROM kb_chunk c
     JOIN kb_document d ON d.id = c.document_id
     WHERE d.visible_role = 2 OR d.visible_role = ?`,
    [Number(role) === 1 ? 1 : 0]
  );

  return rows
    .map((r) => ({
      documentId: r.document_id,
      title: r.doc_title,
      source: r.source,
      section: r.section_path,
      chunkIndex: r.chunk_index,
      content: r.content,
      score: countHits(r.content, terms)
        + countHits(r.section_path, terms) * 3
        + countHits(r.doc_title, terms) * 2,
    }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, TOP_K);
}

module.exports = { splitMarkdown, reindexDocument, reindexAll, search, estimateTokens, cleanHeadingText };
