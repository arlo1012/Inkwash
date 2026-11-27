import { useMemo, useRef, useState, type DragEvent } from 'react';
import { BookOpenIcon, DocumentArrowUpIcon, DocumentTextIcon } from '@heroicons/react/24/outline';
import { useImperativeAlertDialog } from '@astryxdesign/core/AlertDialog';
import { ContextMenu } from '@astryxdesign/core/ContextMenu';
import type { DropdownMenuItemData, DropdownMenuOption } from '@astryxdesign/core/DropdownMenu';
import { MoreMenu } from '@astryxdesign/core/MoreMenu';
import { SideNavItem, useSideNavCollapse } from '@astryxdesign/core/SideNav';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import type { ProjectMeta } from '@deai-studio/core';
import type { ProjectGroup } from '../../infra/storage/db';

const SOURCE_META: Record<
  ProjectMeta['sourceType'],
  { icon: typeof DocumentTextIcon; label: string }
> = {
  manual: { icon: DocumentTextIcon, label: '手动文稿' },
  file: { icon: DocumentArrowUpIcon, label: '关联文件' },
  folder: { icon: BookOpenIcon, label: '关联目录' },
};

export interface ProjectNavItemProps {
  project: ProjectMeta;
  isSelected: boolean;
  groups: ProjectGroup[];
  groupId: string | null;
  isDragging?: boolean;
  onSelect: () => void;
  onRename: () => void;
  onDelete: () => void;
  onMoveToGroup: (groupId: string | null) => void;
  onMoveToNewGroup: () => void;
  onDragStartProject?: (projectId: string, fromGroupId: string | null) => void;
  onDragEndProject?: () => void;
}

/**
 * One project row. Uses distinct source icons (`DocumentText` / `DocumentArrowUp` / `BookOpen`)
 * with hover/focus source tooltips, hover-revealed overflow actions, right-click context menu,
 * and HTML5 drag-and-drop into groups or back to ungrouped.
 */
export function ProjectNavItem({
  project,
  isSelected,
  groups,
  groupId,
  isDragging = false,
  onSelect,
  onRename,
  onDelete,
  onMoveToGroup,
  onMoveToNewGroup,
  onDragStartProject,
  onDragEndProject,
}: ProjectNavItemProps) {
  const { isCollapsed } = useSideNavCollapse();
  const confirm = useImperativeAlertDialog();
  const primaryRef = useRef<HTMLElement | null>(null);
  const [isMoreMenuOpen, setIsMoreMenuOpen] = useState(false);
  const [isContextMenuOpen, setIsContextMenuOpen] = useState(false);

  const source = SOURCE_META[project.sourceType];
  const isAnyMenuOpen = isMoreMenuOpen || isContextMenuOpen;
  const menuLabel = `项目「${project.title}」操作`;

  const menuItems = useMemo<DropdownMenuOption[]>(() => {
    const moveItems: DropdownMenuItemData[] = [
      ...groups
        .filter((g) => g.id !== groupId)
        .map((g) => ({
          id: `mv-${g.id}`,
          label: `移到「${g.name}」`,
          onClick: () => onMoveToGroup(g.id),
        })),
      ...(groupId
        ? [{ id: 'mv-none', label: '移出分组', onClick: () => onMoveToGroup(null) }]
        : []),
      { id: 'mv-new', label: '新建分组并移入…', onClick: onMoveToNewGroup },
    ];

    return [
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
    ];
  }, [confirm, groupId, groups, onDelete, onMoveToGroup, onMoveToNewGroup, onRename, project]);

  // In collapsed icon-only rail mode, render the bare Astryx rail item so native icon centering,
  // focus management, and rail tooltips work identically to top-level navigation items.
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
    e.stopPropagation();
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('application/x-deai-project', project.id);
    e.dataTransfer.setData('text/plain', project.title);
    onDragStartProject?.(project.id, groupId);
  };

  const handleDragEnd = (e: DragEvent<HTMLDivElement>) => {
    e.stopPropagation();
    onDragEndProject?.();
  };

  return (
    <>
      <div
        className="deai-project-row"
        draggable={!isAnyMenuOpen}
        data-dragging={isDragging || undefined}
        data-menu-open={isMoreMenuOpen || undefined}
        data-context-open={isContextMenuOpen || undefined}
        onDragStart={handleDragStart}
        onDragEnd={handleDragEnd}
      >
        <ContextMenu
          items={menuItems}
          size="sm"
          label={menuLabel}
          onOpenChange={setIsContextMenuOpen}
        >
          <SideNavItem
            ref={primaryRef}
            label={project.title}
            icon={source.icon}
            size="sm"
            isSelected={isSelected}
            onClick={onSelect}
            actions={
              <div className="deai-nav-row-actions">
                <MoreMenu
                  size="sm"
                  label={menuLabel}
                  items={menuItems}
                  onOpenChange={setIsMoreMenuOpen}
                />
              </div>
            }
          />
        </ContextMenu>
      </div>
      <Tooltip
        anchorRef={primaryRef}
        content={`${project.title} · ${source.label}`}
        placement="end"
        delay={450}
        isEnabled={!isDragging && !isAnyMenuOpen}
      />
      {confirm.element}
    </>
  );
}
