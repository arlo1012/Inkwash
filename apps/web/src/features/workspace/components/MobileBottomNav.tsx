import {
  ArrowsRightLeftIcon,
  ChatBubbleLeftRightIcon,
  ClockIcon,
  DocumentTextIcon,
} from '@heroicons/react/24/outline';
import { Icon } from '@astryxdesign/core/Icon';
import { Tab, TabList } from '@astryxdesign/core/TabList';
import './MobileBottomNav.css';

export type MobileTab = 'article' | 'diff' | 'history' | 'chat';

const TABS: Array<{ value: MobileTab; label: string; icon: typeof DocumentTextIcon }> = [
  { value: 'article', label: '正文', icon: DocumentTextIcon },
  { value: 'diff', label: '对比', icon: ArrowsRightLeftIcon },
  { value: 'history', label: '历史', icon: ClockIcon },
  { value: 'chat', label: '助手', icon: ChatBubbleLeftRightIcon },
];

export interface MobileBottomNavProps {
  activeTab: MobileTab;
  onSelectTab: (tab: MobileTab) => void;
}

/** Phone-width bottom navigation (hidden on wider layouts by .inkwash-mobile-nav). */
export function MobileBottomNav({ activeTab, onSelectTab }: MobileBottomNavProps) {
  return (
    <nav className="inkwash-mobile-nav" aria-label="移动端主导航">
      <TabList
        value={activeTab}
        onChange={(v) => onSelectTab(v as MobileTab)}
        layout="fill"
        overflow="visible"
      >
        {TABS.map((t) => (
          <Tab
            key={t.value}
            value={t.value}
            label={t.label}
            icon={<Icon icon={t.icon} size="sm" />}
          />
        ))}
      </TabList>
    </nav>
  );
}
