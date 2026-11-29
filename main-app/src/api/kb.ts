import request from './request';

export interface KbDocument {
  id: number;
  title: string;
  category: string;
  source: string;
  version: number;
  visible_role: number;
  owner: string;
  createdAt: string;
  updatedAt: string;
  content_md?: string;
  chunkCount?: number;
}

export interface KbPayload {
  title: string;
  category: string;
  source?: string;
  content_md: string;
  visible_role: number;
}

export interface Citation {
  index: number;
  documentId: number;
  title: string;
  source: string;
  section: string;
  chunkIndex: number;
}

export function listDocuments() {
  return request.get<any, KbDocument[]>('/kb/documents');
}

export function getDocument(id: number) {
  return request.get<any, KbDocument>(`/kb/documents/${id}`);
}

export function createDocument(payload: KbPayload) {
  return request.post<any, KbDocument>('/kb/documents', payload);
}

export function updateDocument(id: number, payload: KbPayload) {
  return request.put<any, KbDocument>(`/kb/documents/${id}`, payload);
}

export function deleteDocument(id: number) {
  return request.delete<any, null>(`/kb/documents/${id}`);
}

export function rebuildIndex() {
  return request.post<any, { chunks: number }>('/kb/reindex');
}

export interface ImportResult extends KbDocument {
  warnings?: string[];
}

/** 上传 Word/Excel/PDF/Markdown 文件, 服务端解析后直接入库并重建索引 */
export function importDocument(file: File) {
  const form = new FormData();
  form.append('file', file);
  // 不手写 Content-Type: 让浏览器自动带 multipart boundary
  return request.post<any, ImportResult>('/kb/import', form, { timeout: 120000 });
}

export interface BlogSyncResult {
  total: number;
  updated: number;
  removed: number;
  chunks: number;
}

/** 把我的博客全量同步到知识库 */
export function syncBlog() {
  return request.post<any, BlogSyncResult>('/kb/sync-blog');
}

export interface HistoryItem {
  id: number;
  user: string;
  question: string;
  preview: string;
  createdAt: string;
}

export interface HistoryDetail extends Omit<HistoryItem, 'preview'> {
  answer: string;
  citations: Citation[];
}

/** 问答历史列表: 管理员可传 all=true 查看全部用户 */
export function listHistory(all = false) {
  return request.get<any, HistoryItem[]>('/kb/history', { params: all ? { all: 1, limit: 200 } : { limit: 200 } });
}

export function getHistory(id: number) {
  return request.get<any, HistoryDetail>(`/kb/history/${id}`);
}

export interface AskHandlers {
  onMeta?: (data: { citations: Citation[]; role: number }) => void;
  onDelta?: (text: string) => void;
  onDone?: (data: { messageId: number }) => void;
  onError?: (message: string) => void;
}

export interface AskSession {
  done: Promise<void>;
  abort: () => void;
}

// 问答用 fetch 读取 SSE: EventSource 无法携带 Authorization 请求头。
function parseSseBlock(block: string, handlers: AskHandlers) {
  let event = 'message';
  let data = '';
  for (const line of block.split('\n')) {
    if (line.startsWith('event:')) event = line.slice(6).trim();
    else if (line.startsWith('data:')) data += line.slice(5).trim();
    else if (line.startsWith(':')) continue;
  }
  if (!data) return;
  let payload: any;
  try { payload = JSON.parse(data); } catch { return; }
  if (event === 'meta') handlers.onMeta?.(payload);
  else if (event === 'delta') handlers.onDelta?.(String(payload.text || ''));
  else if (event === 'done') handlers.onDone?.(payload);
  else if (event === 'error') handlers.onError?.(String(payload.message || '问答失败'));
}

/** 提问并流式接收答案; 返回 abort 供停止生成 */
export function askQuestion(question: string, handlers: AskHandlers): AskSession {
  const controller = new AbortController();
  const token = localStorage.getItem('shuwu.auth.token');
  const done = (async () => {
    const res = await fetch('/api/kb/ask', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ question }),
      signal: controller.signal,
    });
    if (!res.ok || !res.body) {
      let message = `请求失败(${res.status})`;
      try {
        const json = await res.json();
        message = json.message || message;
      } catch { /* 非 JSON 错误体 */ }
      throw new Error(message);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    while (true) {
      const { value, done: readDone } = await reader.read();
      if (readDone) break;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
      let pos: number;
      while ((pos = buffer.indexOf('\n\n')) >= 0) {
        parseSseBlock(buffer.slice(0, pos), handlers);
        buffer = buffer.slice(pos + 2);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) parseSseBlock(buffer.trim(), handlers);
  })();
  return { done, abort: () => controller.abort() };
}
