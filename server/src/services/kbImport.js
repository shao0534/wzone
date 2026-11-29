// 知识库文件解析服务: 把上传的 md/txt/docx/xlsx/xls/pdf 转成 Markdown 正文。
// 统一在服务端解析, 前端只负责上传和确认结果; 解析后的文本走原有 kbIndex 分块与问答链路。

const path = require('path');
const mammoth = require('mammoth');
const XLSX = require('xlsx');
const { cleanHeadingText } = require('./kbIndex');

// pdf-parse 内置的 pdf.js 会把字体兼容问题刷成大量 console 警告(不影响文字提取)。
// 它加载时会捕获 console 方法, 因此只在 require 期间临时静音, 不影响业务日志。
const consoleLog = console.log;
const consoleWarn = console.warn;
const consoleError = console.error;
let pdfParse;
try {
  console.log = console.warn = console.error = () => {};
  pdfParse = require('pdf-parse');
} finally {
  console.log = consoleLog;
  console.warn = consoleWarn;
  console.error = consoleError;
}

const SUPPORTED = new Set(['md', 'markdown', 'txt', 'docx', 'xlsx', 'xls', 'pdf']);
const MAX_ROWS = 500;
const MAX_COLS = 60;
const MAX_CELL_CHARS = 2000;
const MAX_CONTENT_BYTES = 8 * 1024 * 1024;

function extOf(name) {
  return String(name || '').split('.').pop().toLowerCase();
}

function safeBaseName(name) {
  return path.basename(String(name || '未命名'), path.extname(String(name || '')))
    .replace(/[\\/:*?"<>|]/g, '_')
    .trim()
    .slice(0, 255) || '未命名';
}

function titleFromMarkdown(md) {
  const matched = String(md).match(/^#\s+(.+?)\s*$/m);
  return matched ? matched[1].trim().slice(0, 255) : '';
}

/** 简单校验文件头, 避免把改扩展名的文件交给解析器产生难以理解的错误 */
function assertMagic(buffer, ext) {
  const head = buffer.subarray(0, 8);
  const hex = head.toString('hex').toLowerCase();
  if ((ext === 'docx' || ext === 'xlsx') && !hex.startsWith('504b0304')) {
    throw new Error('文件内容不是有效的 Office Open XML 文档（请确认文件未损坏）');
  }
  if (ext === 'xls' && !hex.startsWith('d0cf11e0')) {
    throw new Error('文件内容不是有效的 .xls 工作簿');
  }
  if (ext === 'pdf' && !head.toString('latin1').startsWith('%PDF-')) {
    throw new Error('文件内容不是有效的 PDF');
  }
}

function cellText(value) {
  if (value === null || value === undefined) return '';
  const text = value instanceof Date
    ? value.toISOString().slice(0, 10)
    : String(value);
  return text
    .replace(/\|/g, '\\|')
    .replace(/\r?\n/g, '<br>')
    .slice(0, MAX_CELL_CHARS);
}

/** 二维数组 -> Markdown 表格(首行为表头) */
function markdownTable(rows) {
  const width = Math.max(0, ...rows.map((r) => r.length));
  if (!width) return '';
  const normalized = rows.map((row) => Array.from({ length: width }, (_, i) => cellText(row[i])));
  const header = normalized[0].map((cell, i) => cell || `列${i + 1}`);
  const lines = [
    `| ${header.join(' | ')} |`,
    `| ${header.map(() => '---').join(' | ')} |`,
    ...normalized.slice(1).map((row) => `| ${row.join(' | ')} |`),
  ];
  return lines.join('\n');
}

async function parseDocx(buffer, warnings) {
  const result = await mammoth.convertToMarkdown({ buffer });
  for (const msg of result.messages || []) {
    if (msg.type === 'warning') warnings.push(msg.message);
  }
  return result.value || '';
}

async function parseWorkbook(buffer, warnings) {
  const workbook = XLSX.read(buffer, { type: 'buffer', cellDates: true });
  const parts = [];
  for (const name of workbook.SheetNames) {
    let rows = XLSX.utils.sheet_to_json(workbook.Sheets[name], {
      header: 1,
      defval: '',
      raw: false,
      blankrows: false,
    });
    if (rows.length > MAX_ROWS + 1) {
      warnings.push(`工作表「${name}」超过 ${MAX_ROWS} 行，仅导入前 ${MAX_ROWS} 行`);
      rows = rows.slice(0, MAX_ROWS + 1);
    }
    if (rows.some((r) => r.length > MAX_COLS)) {
      warnings.push(`工作表「${name}」超过 ${MAX_COLS} 列，超出部分已截断`);
      rows = rows.map((r) => r.slice(0, MAX_COLS));
    }
    const table = markdownTable(rows);
    if (table) parts.push(`## 工作表：${name}\n\n${table}`);
  }
  return parts.join('\n\n');
}

// pdf.js 仍可能在解析阶段直接写 console; 串行执行并临时静音, 避免并发请求互相影响日志
let pdfQueue = Promise.resolve();
async function runPdfParse(buffer) {
  const originals = [console.log, console.warn, console.error];
  console.log = console.warn = console.error = () => {};
  try {
    return await pdfParse(buffer);
  } finally {
    [console.log, console.warn, console.error] = originals;
  }
}

async function parsePdf(buffer, warnings) {
  const task = pdfQueue.then(() => runPdfParse(buffer));
  pdfQueue = task.catch(() => {});
  const result = await task;
  const text = String(result.text || '').replace(/\r\n/g, '\n').trim();
  if (!text) {
    throw new Error('PDF 未提取到文字，可能是扫描件，请先做 OCR 后再导入');
  }
  if (result.numpages) warnings.push(`PDF 共 ${result.numpages} 页，按文本顺序提取`);
  return text;
}

/**
 * 解析上传文件。
 * @returns {Promise<{title:string, content_md:string, warnings:string[]}>}
 */
async function parseFile(buffer, originalName) {
  const ext = extOf(originalName);
  if (ext === 'doc') {
    throw new Error('暂不支持老式 .doc，请先另存为 .docx 后重试');
  }
  if (!SUPPORTED.has(ext)) {
    throw new Error(`暂不支持 .${ext} 文件，请上传 Word(.docx)、Excel(.xlsx/.xls)、PDF 或 Markdown/文本`);
  }
  assertMagic(buffer, ext);

  const warnings = [];
  let content;
  if (['md', 'markdown', 'txt'].includes(ext)) {
    content = buffer.toString('utf8').replace(/^\uFEFF/, '');
    // 中文 Windows 记事本保存的 txt 可能是 GBK; UTF-8 解码出现替换字符时再尝试 GB18030
    if (content.includes('\uFFFD')) {
      try { content = new TextDecoder('gb18030').decode(buffer); } catch { /* 保留 UTF-8 结果 */ }
    }
  } else if (ext === 'docx') {
    content = await parseDocx(buffer, warnings);
  } else if (ext === 'xlsx' || ext === 'xls') {
    content = await parseWorkbook(buffer, warnings);
  } else {
    content = await parsePdf(buffer, warnings);
  }

  content = String(content || '').replace(/\r\n/g, '\n').trim();
  if (!content) throw new Error('文件未解析出可用文本');
  if (Buffer.byteLength(content, 'utf8') > MAX_CONTENT_BYTES) {
    throw new Error('解析后的文本超过 8MB，请拆分文件后再导入');
  }

  const title = cleanHeadingText(titleFromMarkdown(content) || safeBaseName(originalName));
  // 保证分块检索时第一段就有明确章节标题; 原文已有同名 H1 时不重复添加
  if (!content.startsWith(`# ${title}`)) content = `# ${title}\n\n${content}`;

  return { title, content_md: content, warnings };
}

module.exports = { SUPPORTED, extOf, parseFile, markdownTable };
