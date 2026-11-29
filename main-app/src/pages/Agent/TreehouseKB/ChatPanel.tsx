import { useEffect, useRef, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { askQuestion, type AskSession, type Citation } from '../../../api/kb';
import { renderMarkdown, cleanSection } from '../../../utils/markdown';
import { useAuthStore } from '../../../store/authStore';
import './ChatPanel.less';

export type ChatMsg = {
  id: number;
  role: 'user' | 'assistant';
  text: string;
  citations: Citation[];
  streaming: boolean;
  error?: boolean;
  messageId?: number;
};

type StoredTurn = {
  question: string;
  answer: string;
  citations: Citation[];
  messageId?: number;
};

type Props = {
  messages: ChatMsg[];
  setMessages: Dispatch<SetStateAction<ChatMsg[]>>;
  onJump: (documentId: number, section: string) => void;
  onOpenHistory: () => void;
};

const MAX_TURNS = 5;

export default function ChatPanel({ messages, setMessages, onJump, onOpenHistory }: Props) {
  const user = useAuthStore((s) => s.user);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const sessionRef = useRef<AskSession | null>(null);
  const seqRef = useRef(0);
  const persistedRef = useRef<Set<number>>(new Set());
  const bottomRef = useRef<HTMLDivElement>(null);
  const storageKey = `shuwu.kb.chat.${user?.name || 'anon'}`;

  function loadTurns(): StoredTurn[] {
    try {
      const value = JSON.parse(localStorage.getItem(storageKey) || '[]');
      return Array.isArray(value) ? value.slice(-MAX_TURNS) : [];
    } catch {
      return [];
    }
  }

  function persistTurn(turn: StoredTurn) {
    const turns = [...loadTurns(), turn].slice(-MAX_TURNS);
    localStorage.setItem(storageKey, JSON.stringify(turns));
  }

  // 视图切换时父组件保持本组件挂载; localStorage 进一步保证刷新后仍保留最近 5 轮
  useEffect(() => {
    if (messages.length) return;
    const restored = loadTurns().flatMap((turn, i) => ([
      { id: -(i * 2 + 1), role: 'user' as const, text: turn.question, citations: [], streaming: false },
      {
        id: -(i * 2 + 2),
        role: 'assistant' as const,
        text: turn.answer,
        citations: turn.citations || [],
        streaming: false,
        messageId: turn.messageId,
      },
    ]));
    if (restored.length) setMessages(restored);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storageKey]);

  // 完成的问答写入 localStorage 并只保留最近 5 轮; 避免在 setState 回调里做副作用
  useEffect(() => {
    messages.forEach((m, i) => {
      if (m.role !== 'assistant' || m.streaming || m.error || m.id <= 0 || !m.text) return;
      if (persistedRef.current.has(m.id)) return;
      const question = messages[i - 1];
      if (question?.role !== 'user') return;
      persistedRef.current.add(m.id);
      persistTurn({
        question: question.text,
        answer: m.text,
        citations: m.citations,
        messageId: m.messageId,
      });
    });
    if (messages.length > MAX_TURNS * 2) {
      setMessages((prev) => prev.slice(-MAX_TURNS * 2));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages, storageKey]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages]);

  useEffect(() => () => sessionRef.current?.abort(), []);

  function patch(id: number, next: Partial<ChatMsg>) {
    setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, ...next } : m)));
  }

  async function send() {
    const question = input.trim();
    if (!question || busy) return;
    const userId = ++seqRef.current;
    const assistantId = ++seqRef.current;
    setMessages((prev) => [
      ...prev,
      { id: userId, role: 'user', text: question, citations: [], streaming: false },
      { id: assistantId, role: 'assistant', text: '', citations: [], streaming: true },
    ]);
    setInput('');
    setBusy(true);

    const session = askQuestion(question, {
      onMeta: ({ citations }) => patch(assistantId, { citations }),
      onDelta: (text) => setMessages((prev) => prev.map((m) => (
        m.id === assistantId ? { ...m, text: m.text + text } : m
      ))),
      onDone: ({ messageId }) => patch(assistantId, { streaming: false, messageId }),
      onError: (message) => patch(assistantId, { text: message, error: true, streaming: false }),
    });
    sessionRef.current = session;

    try {
      await session.done;
    } catch (e: any) {
      if (e?.name === 'AbortError') patch(assistantId, { streaming: false });
      else patch(assistantId, { text: e?.message || '请求失败', error: true, streaming: false });
    } finally {
      sessionRef.current = null;
      setBusy(false);
    }
  }

  function stop() {
    sessionRef.current?.abort();
    setBusy(false);
  }

  function clearChat() {
    sessionRef.current?.abort();
    setMessages([]);
    localStorage.removeItem(storageKey);
    setBusy(false);
  }

  return (
    <div className="kb-chat">
      <div className="chat-header">
        <span>对话上下文：最近 {MAX_TURNS} 轮</span>
        <div>
          <button type="button" className="chat-btn" onClick={onOpenHistory}>问答记录</button>
          <button type="button" className="chat-btn" onClick={clearChat}>清空</button>
        </div>
      </div>

      <div className="chat-messages">
        {messages.length === 0 && (
          <div className="chat-empty">
            <h3>树屋知识库问答</h3>
            <p>基于已入库的文档作答，回答会标注来源。</p>
            <p className="chat-hint">例如：如何部署前端？上传视频的接口是什么？</p>
          </div>
        )}
        {messages.map((m) => (
          <div key={m.id} className={`chat-msg ${m.role}${m.error ? ' error' : ''}`}>
            <div className="msg-role">{m.role === 'user' ? '我' : '知识库'}</div>
            <div className="msg-body">
              {m.role === 'assistant' ? (
                <div className="chat-markdown" dangerouslySetInnerHTML={{ __html: renderMarkdown(m.text) }} />
              ) : (
                <div className="chat-plain">{m.text}</div>
              )}
              {m.streaming && <span className="chat-caret" />}
              {m.citations.length > 0 && (
                <div className="chat-citations">
                  {m.citations.map((c) => (
                    <button
                      type="button"
                      key={`${c.index}-${c.documentId}-${c.chunkIndex}`}
                      className="citation-btn"
                      title={`${c.source} # ${cleanSection(c.section)}`}
                      onClick={() => onJump(c.documentId, c.section)}
                    >
                      [{c.index}] {cleanSection(c.title)} · {cleanSection(c.section)}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        ))}
        <div ref={bottomRef} />
      </div>

      <div className="chat-input">
        <textarea
          value={input}
          placeholder="输入问题，Enter 发送，Shift+Enter 换行"
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <div className="chat-actions">
          <span className="chat-tip">回答仅依据知识库内容，可能不完整</span>
          {busy && <button type="button" className="chat-btn" onClick={stop}>停止</button>}
          <button
            type="button"
            className="chat-btn primary"
            disabled={busy || !input.trim()}
            onClick={() => void send()}
          >
            {busy ? '生成中…' : '发送'}
          </button>
        </div>
      </div>
    </div>
  );
}
