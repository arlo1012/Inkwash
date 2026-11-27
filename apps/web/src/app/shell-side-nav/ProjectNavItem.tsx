import { useState } from 'react';
import { DocumentArrowUpIcon, DocumentTextIcon, FolderOpenIcon } from '@heroicons/react/24/outline';
import { useImperativeAlertDialog } from '@astryxdesign/core/AlertDialog';
import type { DropdownMenuItemData } from '@astryxdesign/core/DropdownMenu';
import { Icon } from '@astryxdesign/core/Icon';
import { MoreMenu } from '@astryxdesign/core/MoreMenu';
import { StatusDot, type StatusDotVariant } from '@astryxdesign/core/StatusDot';
import type { ProjectMeta } from '@deai-studio/core';
import type { ProjectGroup } from '../../infra/storage/db';

const SOURCE_ICON = {
  manual: DocumentTextIcon,
  file: DocumentArrowUpIcon,
  folder: FolderOpenIcon,
} as const;

const SOURCE_STATUS: Record<
  ProjectMeta['sourceType'],
  { variant: StatusDotVariant; label: string }
> = {
  manual: { variant: 'neutral', label: '手动文稿' },
  file: { variant: 'accent', label: '关联文件' },
  folder: { variant: 'success', label: '关联目录' },
};

export interface ProjectNavItemProps {
  project: ProjectMeta;
  isSelected: boolean;
  groups: ProjectGroup[];
  groupId: string | null;
  onSelect: () => void;
  onRename: () => void;
  onDelete: () => void;
  onMoveToGroup: (groupId: string | null) => void;
  onMoveToNewGroup: () => void;
}

/**
 * One project row. The title truncates with an ellipsis and the actions menu never shrinks,
 * so long names can always be renamed, regrouped or removed.
 */
export function ProjectNavItem({
  project,
  isSelected,
  groups,
  groupId,
  onSelect,
  onRename,
  onDelete,
  onMoveToGroup,
  onMoveToNewGroup,
}: ProjectNavItemProps) {
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const confirm = useImperativeAlertDialog();
  const status = SOURCE_STATUS[project.sourceType];

  const moveItems: DropdownMenuItemData[] = [
    ...groups
      .filter((g) => g.id !== groupId)
      .map((g) => ({
        id: `mv-${g.id}`,
        label: `移到「${g.name}」`,
        onClick: () => onMoveToGroup(g.id),
      })),
    ...(groupId ? [{ id: 'mv-none', label: '移出分组', onClick: () => onMoveToGroup(null) }] : []),
    { id: 'mv-new', label: '新建分组并移入…', onClick: onMoveToNewGroup },
  ];

  return (
    <div
      className="deai-project-row"
      data-selected={isSelected ? 'true' : 'false'}
      data-menu-open={isMenuOpen ? 'true' : 'false'}
    >
      <button
        type="button"
        className="deai-project-row-main"
        aria-current={isSelected ? 'page' : undefined}
        title={project.title}
        onClick={onSelect}
      >
        <Icon icon={SOURCE_ICON[project.sourceType]} size="sm" color="secondary" />
        <span className="deai-project-row-title">{project.title}</span>
        <StatusDot variant={status.variant} label={status.label} />
      </button>
      <span className="deai-project-row-actions">
        <MoreMenu
          size="sm"
          label={`项目「${project.title}」操作`}
          onOpenChange={setIsMenuOpen}
          items={[
            { label: '重命名', onClick: onRename },
            { type: 'section', title: '分组', items: moveItems },
            { type: 'divider' },
            {
              label: '移除项目',
              variant: 'destructive',
              onClick: () =>
                confirm.show({
                  title: `移除「${project.title}」？`,
                  description:
                    project.sourceType === 'manual'
                      ? '将从本机浏览器移除该文稿及其版本树与对话记录，操作不可撤销。'
                      : '仅从工作台移除关联与浏览器缓存，绝不会删除你本地磁盘上的原文件。',
                  actionLabel: '确认移除',
                  onAction: () => {
                    confirm.hide();
                    onDelete();
                  },
                }),
            },
          ]}
        />
      </span>
      {confirm.element}
    </div>
  );
}
