import {
  ArrowsRightLeftIcon,
  ChartBarIcon,
  ClockIcon,
  DocumentTextIcon,
} from '@heroicons/react/24/outline';
import { DropdownMenu } from '@astryxdesign/core/DropdownMenu';
import { Icon } from '@astryxdesign/core/Icon';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import type { WorkspaceSection } from '../../../app/shell-side-nav/WorkspaceSideNav';
import './WorkspaceViewSwitcher.css';

export interface WorkspaceViewSwitcherProps {
  activeSection: WorkspaceSection;
  onSelectSection: (section: WorkspaceSection) => void;
}

const VIEW_OPTIONS: Array<{
  id: WorkspaceSection;
  shortLabel: string;
  fullLabel: string;
  icon: typeof DocumentTextIcon;
}> = [
  { id: 'article', shortLabel: '正文', fullLabel: '正文与热力图', icon: DocumentTextIcon },
  { id: 'diff', shortLabel: '对比', fullLabel: '版本对比', icon: ArrowsRightLeftIcon },
  { id: 'history', shortLabel: '历史', fullLabel: '修改历史', icon: ClockIcon },
  { id: 'diagnostics', shortLabel: '趋势', fullLabel: '收敛趋势', icon: ChartBarIcon },
];

function isWorkspaceSection(value: string): value is WorkspaceSection {
  return value === 'article' || value === 'diff' || value === 'history' || value === 'diagnostics';
}

/**
 * Main workspace topbar view switcher (正文 / 对比 / 历史 / 趋势).
 * Renders a compact 4-segment control on normal/wide topbars and adapts via `@container topbar`
 * into a single dropdown button when the center pane is narrow.
 */
export function WorkspaceViewSwitcher({
  activeSection,
  onSelectSection,
}: WorkspaceViewSwitcherProps) {
  const activeOption = VIEW_OPTIONS.find((v) => v.id === activeSection) ?? VIEW_OPTIONS[0]!;

  return (
    <div className="inkwash-view-switcher">
      <div className="inkwash-view-switcher-seg">
        <SegmentedControl
          label="当前文稿视图"
          size="sm"
          value={activeSection}
          onChange={(next) => {
            if (isWorkspaceSection(next)) onSelectSection(next);
          }}
        >
          {VIEW_OPTIONS.map((v) => (
            <SegmentedControlItem key={v.id} value={v.id} label={v.shortLabel} />
          ))}
        </SegmentedControl>
      </div>

      <div className="inkwash-view-switcher-menu">
        <DropdownMenu
          alignment="start"
          button={{
            label: activeOption.shortLabel,
            tooltip: `当前视图：${activeOption.fullLabel}（点击切换）`,
            size: 'sm',
            variant: 'secondary',
            icon: <Icon icon={activeOption.icon} size="sm" />,
          }}
          items={VIEW_OPTIONS.map((v) => ({
            id: v.id,
            label: v.fullLabel,
            icon: <Icon icon={v.icon} size="sm" />,
            onClick: () => onSelectSection(v.id),
          }))}
        />
      </div>
    </div>
  );
}
