// Markdown 渲染: marked 生成 HTML, 再用浏览器 DOM 做白名单清洗
// 背景: 文章可由管理员导入任意 .md 文件, 必须防止 <script> / on* / javascript: 注入。
// 项目未安装 DOMPurify, 这里用原生 DOMParser 实现一个够用的清洗器, 不新增依赖。
import { marked } from 'marked';

marked.setOptions({ gfm: true, breaks: true });

const DANGEROUS_TAGS = [
  'script', 'style', 'iframe', 'object', 'embed', 'form', 'input',
  'button', 'textarea', 'select', 'option', 'link', 'meta', 'base',
  'svg', 'math', 'template',
];

/**
 * GFM 风格的标题 slug: 转小写、空白转连字符、仅保留 Unicode 字母/数字/连字符/下划线。
 * 文章目录里的锚点(如 `#一sql-通用基础`)即按此规则生成, 用于给标题补 id 使跳转命中。
 */
function headingSlug(text: string): string {
  return String(text || '')
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^\p{L}\p{N}_-]/gu, '')
    .replace(/^-+|-+$/g, '');
}

function sanitize(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');

  // 1) 整段移除可执行/可外链的标签
  doc.querySelectorAll(DANGEROUS_TAGS.join(',')).forEach((el) => el.remove());

  // 2) 清理剩余元素上的危险属性
  doc.querySelectorAll('*').forEach((el) => {
    Array.from(el.attributes).forEach((attr) => {
      const name = attr.name.toLowerCase();
      const value = attr.value.trim().toLowerCase();
      if (name.startsWith('on')) {
        el.removeAttribute(attr.name);
      } else if (
        (name === 'href' || name === 'src' || name === 'xlink:href') &&
        (value.startsWith('javascript:') || value.startsWith('data:') || value.startsWith('vbscript:'))
      ) {
        el.removeAttribute(attr.name);
      } else if (name === 'style' && /url\s*\(|expression\s*\(/i.test(attr.value)) {
        el.removeAttribute(attr.name);
      }
    });
  });

  // 为标题补 id: marked 默认不生成 id, 而文章目录使用 `#slug` 锚点, 缺 id 则无法跳转。
  // 用 textContent 计算 slug, 与目录锚点保持同一规则; 重复标题追加 -2/-3 保证唯一。
  const usedIds = new Set<string>();
  doc.querySelectorAll('h1, h2, h3, h4, h5, h6').forEach((el) => {
    const base = headingSlug(el.textContent || '');
    if (!base) return;
    let id = base;
    let n = 2;
    while (usedIds.has(id)) id = `${base}-${n++}`;
    usedIds.add(id);
    el.setAttribute('id', id);
  });

  // 页内锚点(# 开头)在当前页面滚动跳转; 外链才在新标签打开并隔离 opener。
  doc.querySelectorAll('a[href]').forEach((a) => {
    const href = (a.getAttribute('href') || '').trim();
    if (href.startsWith('#')) {
      a.removeAttribute('target');
      a.removeAttribute('rel');
    } else {
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener noreferrer');
    }
  });

  // 3) 去掉明显无效的图片地址(如 src="x"), 避免渲染出破图占位
  doc.querySelectorAll('img').forEach((img) => {
    const src = (img.getAttribute('src') || '').trim();
    const looksValid = /^(https?:\/\/|data:image\/|\/|\.{1,2}\/)/i.test(src)
      || src.includes('/')
      || /\.[a-z0-9]{2,5}$/i.test(src);
    if (!src || !looksValid) img.remove();
  });

  return doc.body.innerHTML;
}

/** 把 Markdown 源文本转成可安全插入的 HTML */
export function renderMarkdown(source: string): string {
  if (!source) return '';
  const html = marked.parse(source, { async: false }) as string;
  return sanitize(html);
}

/** 从 md 内容里提取首个一级标题, 作为导入文件的默认标题 */
export function extractTitle(source: string, fallback: string): string {
  const matched = source.match(/^\s*#\s+(.+?)\s*$/m);
  return (matched ? matched[1] : fallback).trim().slice(0, 255);
}

/** 清理章节/标题里的 HTML 锚点与 Markdown 转义, 用于引用展示和跳转匹配 */
export function cleanSection(value: string): string {
  return String(value || '')
    .replace(/<[^>]*>/g, '')
    .replace(/\\([\\`*_{}\[\]()#+\-.!>])/g, '$1')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/__(.*?)__/g, '$1')
    .replace(/^\s*[#>\s]+/, '')
    .trim();
}

/** 时间展示: 直接取数据库时间字符串, 避免 UTC/本地时区换算导致偏移 */
export function formatDateTime(value: string): string {
  const matched = String(value || '').match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/);
  return matched ? `${matched[1]} ${matched[2]}` : String(value || '');
}
