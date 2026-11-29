import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  listDocuments, getDocument, createDocument, updateDocument,
  deleteDocument, rebuildIndex, importDocument, syncBlog,
  type KbDocument, type KbPayload,
} from '../../../api/kb';
import { useAuthStore } from '../../../store/authStore';
import { renderMarkdown, formatDateTime, cleanSection } from '../../../utils/markdown';
import ChatPanel, { type ChatMsg } from './ChatPanel';
import HistoryModal from './HistoryModal';
import './index.less';

type Mode = 'view' | 'create' | 'edit';
type Notice = { type: 'success' | 'error'; text: string } | null;
type JumpRequest = { documentId: number; section: string; token: number } | null;

const EMPTY: KbPayload = { title: '', category: '通用', source: '', content_md: '', visible_role: 2 };

function visibleLabel(role: number) {
  return role === 1 ? '仅管理员' : role === 0 ? '仅普通用户' : '所有角色';
}

export default function TreehouseKB() {
  const user = useAuthStore((s) => s.user);
  const isAdmin = Number(user?.role) === 1;
  const queryClient = useQueryClient();

  const [view, setView] = useState<'doc' | 'chat'>('doc');
  const [mode, setMode] = useState<Mode>('view');
  const [activeId, setActiveId] = useState<number | null>(null);
  const [draft, setDraft] = useState<KbPayload>(EMPTY);
  const [notice, setNotice] = useState<Notice>(null);
  const [deleteTarget, setDeleteTarget] = useState<KbDocument | null>(null);
  const [jump, setJump] = useState<JumpRequest>(null);
  const [chatMessages, setChatMessages] = useState<ChatMsg[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  // 编辑模式下 active 会被算成 undefined, 单独记住正在编辑的文档 ID
  const [editingId, setEditingId] = useState<number | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const articleRef = useRef<HTMLDivElement>(null);

  const { data: list = [], isLoading } = useQuery({ queryKey: ['kb-documents'], queryFn: listDocuments });
  const active = mode === 'view' ? (list.find((d) => d.id === activeId) ?? list[0]) : undefined;
  const { data: detail } = useQuery({
    queryKey: ['kb-document', active?.id ?? 0],
    queryFn: () => getDocument(active!.id),
    enabled: !!active && mode === 'view',
  });

  const html = useMemo(() => renderMarkdown(detail?.content_md || ''), [detail?.content_md]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 4000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    if (!isAdmin && mode !== 'view') setMode('view');
  }, [isAdmin, mode]);

  // 从问答引用跳转: 切回文档视图后定位到对应章节标题
  useEffect(() => {
    if (!jump || view !== 'doc' || mode !== 'view') return;
    const timer = window.setTimeout(() => {
      const root = articleRef.current;
      const headings = Array.from(root?.querySelectorAll('h1,h2,h3,h4,h5,h6') || []);
      const parts = String(jump.section || '').split('>').map((s) => cleanSection(s)).filter(Boolean);
      const target = parts[parts.length - 1] || '';
      const el = headings.find((h) => target && (h.textContent || '').includes(target));
      (el || root)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 80);
    return () => window.clearTimeout(timer);
  }, [jump, view, mode, active?.id]);

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ['kb-documents'] });
    await queryClient.invalidateQueries({ queryKey: ['kb-document'] });
  };

  const saveMutation = useMutation({
    mutationFn: (vars: { op: 'create' | 'edit'; id?: number; payload: KbPayload }) =>
      vars.op === 'create' ? createDocument(vars.payload) : updateDocument(vars.id!, vars.payload),
    onSuccess: async (saved, vars) => {
      await refresh();
      setActiveId(saved.id);
      setMode('view');
      setNotice({ type: 'success', text: vars.op === 'create' ? '文档已创建并重建索引' : '文档已更新并重建索引' });
    },
    onError: (e: Error) => setNotice({ type: 'error', text: e.message }),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: number) => deleteDocument(id),
    onSuccess: async () => {
      await refresh();
      setDeleteTarget(null);
      setActiveId(null);
      setNotice({ type: 'success', text: '文档已删除' });
    },
    onError: (e: Error) => setNotice({ type: 'error', text: e.message }),
  });

  const reindexMutation = useMutation({
    mutationFn: rebuildIndex,
    onSuccess: (data) => setNotice({ type: 'success', text: `索引已重建，共 ${data.chunks} 个分块` }),
    onError: (e: Error) => setNotice({ type: 'error', text: e.message }),
  });

  const importMutation = useMutation({
    mutationFn: importDocument,
    onSuccess: async (saved) => {
      await refresh();
      setActiveId(saved.id);
      setMode('view');
      setView('doc');
      const hint = saved.warnings?.length ? `；提示：${saved.warnings.slice(0, 2).join('；')}` : '';
      setNotice({
        type: 'success',
        text: `《${saved.title}》已导入，生成 ${saved.chunkCount ?? 0} 个分块${hint}`,
      });
    },
    onError: (e: Error) => setNotice({ type: 'error', text: e.message }),
  });

  const syncMutation = useMutation({
    mutationFn: syncBlog,
    onSuccess: async (data) => {
      await refresh();
      setNotice({
        type: 'success',
        text: `博客同步完成：共 ${data.total} 篇，更新 ${data.updated} 篇，涉及 ${data.chunks} 个分块`,
      });
    },
    onError: (e: Error) => setNotice({ type: 'error', text: e.message }),
  });

  function enterEdit(next: 'create' | 'edit', seed?: KbPayload) {
    if (!isAdmin) return;
    setDraft(seed ? { ...seed } : { ...EMPTY });
    setEditingId(next === 'edit' ? (active?.id ?? null) : null);
    setMode(next);
    setView('doc');
    setNotice(null);
  }

  function save() {
    if (!draft.title.trim()) return setNotice({ type: 'error', text: '标题不能为空' });
    if (!draft.content_md.trim()) return setNotice({ type: 'error', text: '正文不能为空' });
    if (mode === 'edit' && !editingId) {
      return setNotice({ type: 'error', text: '未找到要编辑的文档，请返回文档视图后重新点击编辑' });
    }
    saveMutation.mutate({
      op: mode === 'create' ? 'create' : 'edit',
      id: editingId ?? undefined,
      payload: { ...draft, title: draft.title.trim(), category: draft.category.trim() || '通用' },
    });
  }

  function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !isAdmin) return;
    importMutation.mutate(file);
  }

  function jumpToDocument(documentId: number, section: string) {
    setHistoryOpen(false);
    setActiveId(documentId);
    setMode('view');
    setView('doc');
    setJump({ documentId, section, token: Date.now() });
  }

  return (
    <div className="kb-page">
      <aside className="kb-sidebar">
        <div className="kb-sidebar-head">
          <h2>文档 <span className="kb-count">{list.length}</span></h2>
          <div className="kb-actions">
            {isAdmin ? (
              <>
                <button type="button" className="kb-btn primary" onClick={() => enterEdit('create')}>+ 新建</button>
                <button
                  type="button"
                  className="kb-btn"
                  disabled={importMutation.isPending}
                  onClick={() => fileRef.current?.click()}
                  title="支持 Word(.docx)、Excel(.xlsx/.xls)、PDF、Markdown、文本"
                >
                  {importMutation.isPending ? '解析中…' : '导入文件'}
                </button>
                <input
                  ref={fileRef}
                  type="file"
                  accept=".md,.markdown,.txt,.docx,.xlsx,.xls,.pdf,text/markdown,text/plain"
                  hidden
                  onChange={handleFileChange}
                />
                <button
                  type="button"
                  className="kb-btn"
                  disabled={syncMutation.isPending}
                  onClick={() => syncMutation.mutate()}
                  title="把我的博客文章同步到知识库"
                >
                  {syncMutation.isPending ? '同步中…' : '同步博客'}
                </button>
                <button
                  type="button"
                  className="kb-btn"
                  disabled={reindexMutation.isPending}
                  onClick={() => reindexMutation.mutate()}
                >
                  {reindexMutation.isPending ? '重建中…' : '重建索引'}
                </button>
              </>
            ) : (
              <div className="kb-readonly">只读模式 · 仅可查看与问答</div>
            )}
            <button type="button" className="kb-btn" onClick={() => setHistoryOpen(true)}>问答记录</button>
          </div>
        </div>

        <ul className="kb-list">
          {isLoading && <li className="kb-tip">加载中…</li>}
          {!isLoading && list.length === 0 && <li className="kb-tip">暂无文档，请导入或新建</li>}
          {list.map((d) => (
            <li
              key={d.id}
              className={active?.id === d.id && mode === 'view' ? 'kb-item active' : 'kb-item'}
              onClick={() => { setActiveId(d.id); setMode('view'); setView('doc'); }}
            >
              <span className="kb-item-title">{d.title}</span>
              <span className="kb-item-meta">{d.category} · {visibleLabel(d.visible_role)}</span>
            </li>
          ))}
        </ul>
      </aside>

      <section className="kb-main">
        <div className="kb-view-switch">
          <button type="button" className={view === 'doc' ? 'active' : ''} onClick={() => setView('doc')}>文档视图</button>
          <button type="button" className={view === 'chat' ? 'active' : ''} onClick={() => setView('chat')}>智能问答</button>
        </div>

        <div className="kb-chat-wrap" style={{ display: view === 'chat' ? 'flex' : 'none' }}>
          <ChatPanel
            messages={chatMessages}
            setMessages={setChatMessages}
            onJump={jumpToDocument}
            onOpenHistory={() => setHistoryOpen(true)}
          />
        </div>

        {view === 'doc' && (mode !== 'view' ? (
          <div className="kb-editor">
            <div className="kb-editor-head">
              <strong>{mode === 'create' ? '新建文档' : '编辑文档'}</strong>
              <span>支持 Markdown；保存后自动重建索引</span>
            </div>
            <label htmlFor="kb-title">标题</label>
            <input id="kb-title" value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
            <div className="kb-editor-row">
              <div>
                <label htmlFor="kb-category">分类</label>
                <input id="kb-category" value={draft.category} onChange={(e) => setDraft({ ...draft, category: e.target.value })} />
              </div>
              <div>
                <label htmlFor="kb-visible">可见角色</label>
                <select
                  id="kb-visible"
                  value={draft.visible_role}
                  onChange={(e) => setDraft({ ...draft, visible_role: Number(e.target.value) })}
                >
                  <option value={2}>所有角色</option>
                  <option value={1}>仅管理员</option>
                  <option value={0}>仅普通用户</option>
                </select>
              </div>
            </div>
            <label htmlFor="kb-source">来源标识（可选）</label>
            <input id="kb-source" value={draft.source || ''} placeholder="留空自动生成" onChange={(e) => setDraft({ ...draft, source: e.target.value })} />
            <label htmlFor="kb-content">正文（Markdown）</label>
            <textarea
              id="kb-content"
              value={draft.content_md}
              spellCheck={false}
              onChange={(e) => setDraft({ ...draft, content_md: e.target.value })}
            />
            <div className="kb-editor-actions">
              <button type="button" className="kb-btn primary" disabled={saveMutation.isPending} onClick={save}>
                {saveMutation.isPending ? '保存中…' : '保存'}
              </button>
              <button type="button" className="kb-btn" onClick={() => setMode('view')}>取消</button>
            </div>
          </div>
        ) : active ? (
          <section className="kb-document">
            <div className="kb-doc-head">
              <div>
                <h1>{active.title}</h1>
                <div className="kb-doc-meta">
                  {active.category} · {visibleLabel(active.visible_role)} · 更新于 {formatDateTime(active.updatedAt)} · v{active.version}
                </div>
              </div>
              {isAdmin && (
                <div className="kb-doc-actions">
                  <button type="button" className="kb-btn" onClick={() => enterEdit('edit', {
                    title: active.title, category: active.category, source: active.source,
                    content_md: detail?.content_md || '', visible_role: active.visible_role,
                  })}>编辑</button>
                  <button type="button" className="kb-btn danger" onClick={() => setDeleteTarget(active)}>删除</button>
                </div>
              )}
            </div>
            <div className="kb-article" ref={articleRef} dangerouslySetInnerHTML={{ __html: html }} />
          </section>
        ) : (
          <div className="kb-empty">请选择左侧文档，或切换到「智能问答」</div>
        ))}
      </section>

      {notice && (
        <div className={`kb-notice ${notice.type}`} role="status">
          <span>{notice.text}</span>
          <button type="button" aria-label="关闭" onClick={() => setNotice(null)}>×</button>
        </div>
      )}

      {historyOpen && (
        <HistoryModal
          isAdmin={isAdmin}
          onClose={() => setHistoryOpen(false)}
          onJump={jumpToDocument}
        />
      )}

      {deleteTarget && (
        <div className="kb-confirm-mask" onClick={() => setDeleteTarget(null)}>
          <div className="kb-confirm" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            <h3>确认删除</h3>
            <p>即将删除《{deleteTarget.title}》及其索引，删除后不可恢复。</p>
            <div>
              <button type="button" className="kb-btn" onClick={() => setDeleteTarget(null)}>取消</button>
              <button
                type="button"
                className="kb-btn danger"
                disabled={deleteMutation.isPending}
                onClick={() => deleteMutation.mutate(deleteTarget.id)}
              >
                {deleteMutation.isPending ? '删除中…' : '确认删除'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
