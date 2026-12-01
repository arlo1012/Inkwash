import { useMemo, useRef, useState, type DragEvent } from 'react';
import {
  BookmarkIcon,
  BookmarkSlashIcon,
  DocumentArrowUpIcon,
  DocumentTextIcon,
  FolderIcon,
  FolderOpenIcon,
} from '@heroicons/react/24/outline';
import { BookmarkIcon as BookmarkSolidIcon } from '@heroicons/react/24/solid';
import { useImperativeAlertDialog } from '@astryxdesign/core/AlertDialog';
import { ContextMenu } from '@astryxdesign/core/ContextMenu';
import type { DropdownMenuItemData, DropdownMenuOption } from '@astryxdesign/core/DropdownMenu';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { MoreMenu } from '@astryxdesign/core/MoreMenu';
import { SideNavItem, useSideNavCollapse } from '@astryxdesign/core/SideNav';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import type { ProjectMeta } from '@inkwash/core';
import type { ProjectGroup } from '../../infra/storage/db';
import { formatRelativeTime } from './projectGroupOps';

const SOURCE_META: Record<
  ProjectMeta['sourceType'],
  { icon: typeof DocumentTextIcon; label: string }
> = {
  manual: { icon: DocumentTextIcon, label: '会话文稿' },
  file: { icon: DocumentArrowUpIcon, label: '关联文件' },
  folder: { icon: FolderOpenIcon, label: '关联文件夹' },
};

export interface ProjectNavItemProps {
  project: ProjectMeta;
  isSelected: boolean;
  isPinned: boolean;
  /** Top-level formal project row under 「项目」 (linked file or linked folder). */
  isWorkspaceNode?: boolean;
  /** Optional manual project name shown in tooltip when surfaced in Pinned. */
  groupNameHint?: string | null;
  groups: ProjectGroup[];
  groupId: string | null;
  isDragging?: boolean;
  nowMs: number;
  onSelect: () => void;
  onRename: () => void;
  onDelete: () => void;
  onTogglePin: () => void;
  onMoveToGroup: (groupId: string | null) => void;
  onMoveToNewGroup: () => void;
  onDragStartProject?: (projectId: string, fromGroupId: string | null) => void;
  onDragEndProject?: () => void;
}

/**
 * Clean minimal sidebar style sidebar item:
 * - Linked files & folders under 「项目」 show crisp source icons; manual sessions stay icon-free
 * - Trailing relative timestamp swaps smoothly to [Pin][...] on hover / focus / open menu
 * - Supports drag-and-drop between manual projects and 「更多」, plus right-click ContextMenu
 */
export function ProjectNavItem({
  project,
  isSelected,
  isPinned,
  isWorkspaceNode = false,
  groupNameHint = null,
  groups,
  groupId,
  isDragging = false,
  nowMs,
  onSelect,
  onRename,
  onDelete,
  onTogglePin,
  onMoveToGroup,
  onMoveToNewGroup,
  onDragStartProject,
  onDragEndProject,
}: ProjectNavItemProps) {
  const { isCollapsed } = useSideNavCollapse();
  const confirm = useImperativeAlertDialog();
  const primaryRef = useRef<HTMLButtonElement | null>(null);
  const [isMoreMenuOpen, setIsMoreMenuOpen] = useState(false);
  const [isContextMenuOpen, setIsContextMenuOpen] = useState(false);

  const source = SOURCE_META[project.sourceType];
  const isAnyMenuOpen = isMoreMenuOpen || isContextMenuOpen;
  const menuLabel = `「${project.title}」操作`;
  const relativeTime = formatRelativeTime(project.updatedAt, nowMs);
  const canAssignToManualProject = project.sourceType === 'manual';

  const menuItems = useMemo<DropdownMenuOption[]>(() => {
    const moveItems: DropdownMenuItemData[] = canAssignToManualProject
      ? [
          ...groups
            .filter((g) => g.id !== groupId)
            .map((g) => ({
              id: `mv-${g.id}`,
              label: `移到「${g.name}」`,
              onClick: () => onMoveToGroup(g.id),
            })),
          ...(groupId
            ? [
                {
                  id: 'mv-none',
                  label: '移回「更多」（按日期归档）',
                  onClick: () => onMoveToGroup(null),
                },
              ]
            : []),
          { id: 'mv-new', label: '新建手动项目并移入…', onClick: onMoveToNewGroup },
        ]
      : [];

    return [
      {
        label: isPinned ? '取消置顶' : '置顶',
        icon: <Icon icon={isPinned ? BookmarkSlashIcon : BookmarkIcon} size="sm" />,
        onClick: onTogglePin,
      },
      { label: '重命名', onClick: onRename },
      ...(moveItems.length > 0
        ? [{ type: 'section' as const, title: '所属手动项目', items: moveItems }]
        : []),
      { type: 'divider' },
      {
        label: project.sourceType === 'manual' ? '移除会话' : '移除项目',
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
    ];
  }, [
    canAssignToManualProject,
    confirm,
    groupId,
    groups,
    isPinned,
    onDelete,
    onMoveToGroup,
    onMoveToNewGroup,
    onRename,
    onTogglePin,
    project,
  ]);

  if (isCollapsed) {
    return (
      <SideNavItem
        label={`${project.title}（${source.label}）`}
        icon={source.icon}
        size="sm"
        isSelected={isSelected}
        onClick={onSelect}
      />
    );
  }

  const handleDragStart = (e: DragEvent<HTMLDivElement>) => {
    if (!canAssignToManualProject) return;
    e.stopPropagation();
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('application/x-inkwash-project', project.id);
    e.dataTransfer.setData('text/plain', project.title);
    onDragStartProject?.(project.id, groupId);
  };

  const handleDragEnd = (e: DragEvent<HTMLDivElement>) => {
    e.stopPropagation();
    onDragEndProject?.();
  };

  const LeadingIcon =
    project.sourceType === 'folder'
      ? isSelected
        ? FolderOpenIcon
        : FolderIcon
      : project.sourceType === 'file'
        ? DocumentArrowUpIcon
        : null;

  const tooltipText = [
    project.title,
    source.label,
    groupNameHint ? `项目：${groupNameHint}` : null,
    relativeTime ? `更新于 ${relativeTime}` : null,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <>
      <ContextMenu
        items={menuItems}
        size="sm"
        label={menuLabel}
        onOpenChange={setIsContextMenuOpen}
      >
        <div
          className="inkwash-project-row"
          draggable={canAssignToManualProject && !isAnyMenuOpen}
          data-selected={isSelected || undefined}
          data-workspace={isWorkspaceNode || undefined}
          data-dragging={isDragging || undefined}
          data-menu-open={isMoreMenuOpen || undefined}
          data-context-open={isContextMenuOpen || undefined}
          onDragStart={handleDragStart}
          onDragEnd={handleDragEnd}
        >
          <button
            ref={primaryRef}
            type="button"
            className="inkwash-item-btn"
            aria-current={isSelected ? 'page' : undefined}
            onClick={onSelect}
          >
            {LeadingIcon && (
              <LeadingIcon
                className="inkwash-item-icon"
                data-kind={project.sourceType}
                aria-hidden="true"
              />
            )}
            <span className="inkwash-item-title">{project.title}</span>
          </button>

          <div className="inkwash-row-trailing">
            {relativeTime && (
              <time className="inkwash-item-time" dateTime={project.updatedAt}>
                {relativeTime}
              </time>
            )}
            <div className="inkwash-nav-row-actions">
              <IconButton
                size="sm"
                variant="ghost"
                label={isPinned ? `取消置顶「${project.title}」` : `置顶「${project.title}」`}
                tooltip={isPinned ? '取消置顶' : '置顶'}
                icon={
                  <Icon
                    icon={isPinned ? BookmarkSolidIcon : BookmarkIcon}
                    size="sm"
                    color={isPinned ? 'accent' : 'secondary'}
                  />
                }
                onClick={onTogglePin}
              />
              <MoreMenu
                size="sm"
                label={menuLabel}
                items={menuItems}
                onOpenChange={setIsMoreMenuOpen}
              />
            </div>
          </div>
        </div>
      </ContextMenu>
      <Tooltip
        anchorRef={primaryRef}
        content={tooltipText}
        placement="end"
        delay={500}
        isEnabled={!isDragging && !isAnyMenuOpen}
      />
      {confirm.element}
    </>
  );
}
