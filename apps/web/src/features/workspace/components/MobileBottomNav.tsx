import {
  ArrowsRightLeftIcon,
  ChatBubbleLeftRightIcon,
  ClockIcon,
  DocumentTextIcon,
} from '@heroicons/react/24/outline';
import { Icon } from '@astryxdesign/core/Icon';

export type MobileTab = 'article' | 'diff' | 'history' | 'chat';

export interface MobileBottomNavProps {
  activeTab: MobileTab;
  onSelectTab: (tab: MobileTab) => void;
}

export function MobileBottomNav({ activeTab, onSelectTab }: MobileBottomNavProps) {
  return (
    <nav className="deai-mobile-nav" aria-label="移动端主导航">
      <button
        type="button"
        className="deai-mobile-nav-btn"
        aria-current={activeTab === 'article' ? 'page' : undefined}
        onClick={() => onSelectTab('article')}
      >
        <Icon icon={DocumentTextIcon} size="sm" />
        <span>正文</span>
      </button>
      <button
        type="button"
        className="deai-mobile-nav-btn"
        aria-current={activeTab === 'diff' ? 'page' : undefined}
        onClick={() => onSelectTab('diff')}
      >
        <Icon icon={ArrowsRightLeftIcon} size="sm" />
        <span>对比</span>
      </button>
      <button
        type="button"
        className="deai-mobile-nav-btn"
        aria-current={activeTab === 'history' ? 'page' : undefined}
        onClick={() => onSelectTab('history')}
      >
        <Icon icon={ClockIcon} size="sm" />
        <span>历史</span>
      </button>
      <button
        type="button"
        className="deai-mobile-nav-btn"
        aria-current={activeTab === 'chat' ? 'page' : undefined}
        onClick={() => onSelectTab('chat')}
      >
        <Icon icon={ChatBubbleLeftRightIcon} size="sm" />
        <span>AI 对话</span>
      </button>
    </nav>
  );
}
