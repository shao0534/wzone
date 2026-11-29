import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { getHistory, listHistory, type HistoryDetail } from '../../../api/kb';
import { renderMarkdown, formatDateTime, cleanSection } from '../../../utils/markdown';
import './HistoryModal.less';

type Props = {
  isAdmin: boolean;
  onClose: () => void;
  onJump: (documentId: number, section: string) => void;
};

export default function HistoryModal({ isAdmin, onClose, onJump }: Props) {
  const [allUsers, setAllUsers] = useState(false);
  const [selected, setSelected] = useState<HistoryDetail | null>(null);
  const [detailError, setDetailError] = useState('');

  const { data: list = [], isLoading, error } = useQuery({
    queryKey: ['kb-history', allUsers],
    queryFn: () => listHistory(allUsers),
  });
  const autoPickedRef = useRef('');

  // 打开弹窗或切换查看范围后, 默认选中最新一条记录(接口已按时间倒序返回)
  useEffect(() => {
    if (isLoading || !list.length) return;
    const scope = allUsers ? 'all' : 'mine';
    if (autoPickedRef.current === scope) return;
    autoPickedRef.current = scope;
    setDetailError('');
    getHistory(list[0].id)
      .then(setSelected)
      .catch((e: any) => setDetailError(e?.message || '记录加载失败'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLoading, list, allUsers]);

  async function openItem(id: number) {
    setDetailError('');
    try {
      setSelected(await getHistory(id));
    } catch (e: any) {
      setDetailError(e?.message || '记录加载失败');
    }
  }

  return (
    <div className="kb-history-mask" onClick={onClose}>
      <div className="kb-history-modal" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <div className="kb-history-head">
          <h3>智能问答记录</h3>
          {isAdmin && (
            <label className="kb-history-check">
              <input
                type="checkbox"
                checked={allUsers}
                onChange={(e) => { setAllUsers(e.target.checked); setSelected(null); }}
              />
              查看全部用户
            </label>
          )}
          <button type="button" className="kb-history-close" aria-label="关闭" onClick={onClose}>×</button>
        </div>

        <div className="kb-history-body">
          <div className="kb-history-list">
            {isLoading && <div className="kb-history-tip">加载中…</div>}
            {!!error && <div className="kb-history-tip error">{(error as Error).message}</div>}
            {!isLoading && !error && list.length === 0 && <div className="kb-history-tip">暂无问答记录</div>}
            {list.map((item) => (
              <button
                type="button"
                key={item.id}
                className={`kb-history-item${selected?.id === item.id ? ' active' : ''}`}
                onClick={() => void openItem(item.id)}
              >
                <span className="kb-history-q">{item.question}</span>
                <span className="kb-history-meta">
                  {item.user} · {formatDateTime(item.createdAt)}
                </span>
              </button>
            ))}
          </div>

          <div className="kb-history-detail">
            {!selected && !detailError && <div className="kb-history-tip">选择左侧记录查看详情</div>}
            {!!detailError && <div className="kb-history-tip error">{detailError}</div>}
            {selected && (
              <>
                <div className="kb-history-detail-head">
                  <strong>{selected.question}</strong>
                  <span>{selected.user} · {formatDateTime(selected.createdAt)}</span>
                </div>
                <div
                  className="kb-history-answer"
                  dangerouslySetInnerHTML={{ __html: renderMarkdown(selected.answer || '') }}
                />
                {selected.citations.length > 0 && (
                  <div className="kb-history-citations">
                    {selected.citations.map((c) => (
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
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
