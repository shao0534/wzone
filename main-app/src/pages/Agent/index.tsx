import { useSearchParams } from 'react-router-dom';
import TreehouseKB from './TreehouseKB';
import Park from './Park';
import './index.less';

// 我的智能体: 两个项目 tab, 完全由 URL 驱动(?tab=kb|park), 刷新不丢位置。
// 智慧园区仅保留入口, 后续开发。
const TABS = [
  { key: 'kb', label: '树屋知识库' },
  { key: 'park', label: '智慧园区' },
] as const;

type TabKey = (typeof TABS)[number]['key'];

function parseTab(raw: string | null): TabKey {
  return raw === 'park' ? 'park' : 'kb';
}

export default function Agent() {
  const [searchParams, setSearchParams] = useSearchParams();
  const active = parseTab(searchParams.get('tab'));

  const switchTab = (key: TabKey) => {
    setSearchParams(key === 'kb' ? {} : { tab: key }, { replace: true });
  };

  return (
    <div className="agent-page">
      <nav className="agent-nav">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            className={active === t.key ? 'agent-tab active' : 'agent-tab'}
            onClick={() => switchTab(t.key)}
          >
            {t.label}
          </button>
        ))}
      </nav>
      <div className="agent-body">
        {active === 'kb' ? <TreehouseKB /> : <Park />}
      </div>
    </div>
  );
}
