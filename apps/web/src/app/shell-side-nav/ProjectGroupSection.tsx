import { useId, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { ChevronRightIcon, PlusIcon } from '@heroicons/react/24/outline';
import { ContextMenu } from '@astryxdesign/core/ContextMenu';
import type { DropdownMenuOption } from '@astryxdesign/core/DropdownMenu';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { MoreMenu } from '@astryxdesign/core/MoreMenu';
import { useSideNavCollapse } from '@astryxdesign/core/SideNav';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import type { ProjectMeta } from '@inkwash/core';
import type { ProjectGroup } from '../../infra/storage/db';
import {
  GROUP_DEFAULT_VISIBLE_LIMIT,
  sliceGroupMembers,
  type GroupDropPosition,
} from './projectGroupOps';

export interface ProjectGroupSectionProps {
  group: ProjectGroup;
  groupIndex: number;
  totalGroups: number;
  members: ProjectMeta[];
  activeProjectId: string;
  isSearching: boolean;
  isDraggingThisGroup: boolean;
  isDraggingProject: boolean;
  isProjectDropActive: boolean;
  groupReorderDropPosition: GroupDropPosition | null;
  onToggle: () => void;
  onNewSession: () => void;
  onRename: () => void;
  onMove: (delta: -1 | 1) => void;
  onDelete: () => void;
  onDragStartGroup: (groupId: string) => void;
  onDragEnd: () => void;
  onGroupDragOver: (e: DragEvent<HTMLDivElement>, groupId: string) => void;
  onGroupDragLeave: (e: DragEvent<HTMLDivElement>, groupId: string) => void;
  onGroupDrop: (e: DragEvent<HTMLDivElement>, groupId: string) => void;
  renderProject: (project: ProjectMeta) => ReactNode;
}

/**
 * Collapsible Manual Project node inside 「项目」:
 * - Custom name, holds multiple independent sessions (文稿/会话) underneath
 * - Hover reveals [+] (instant new session) and [...] menu
 * - Auto-folds beyond 5 sessions with an inline "展开更多" disclosure
 */
export function ProjectGroupSection({
  group,
  groupIndex,
  totalGroups,
  members,
  activeProjectId,
  isSearching,
  isDraggingThisGroup,
  isDraggingProject,
  isProjectDropActive,
  groupReorderDropPosition,
  onToggle,
  onNewSession,
  onRename,
  onMove,
  onDelete,
  onDragStartGroup,
  onDragEnd,
  onGroupDragOver,
  onGroupDragLeave,
  onGroupDrop,
  renderProject,
}: ProjectGroupSectionProps) {
  const { isCollapsed: isRailCollapsed } = useSideNavCollapse();
  const childrenId = useId();
  const toggleRef = useRef<HTMLButtonElement | null>(null);
  const [isMoreMenuOpen, setIsMoreMenuOpen] = useState(false);
  const [isContextMenuOpen, setIsContextMenuOpen] = useState(false);
  const [isShowingAll, setIsShowingAll] = useState(false);

  const isExpanded = isSearching || !group.isCollapsed;
  const isAnyMenuOpen = isMoreMenuOpen || isContextMenuOpen;
  const menuLabel = `手动项目「${group.name}」操作`;

  const menuItems = useMemo<DropdownMenuOption[]>(
    () => [
      {
        label: '新建会话',
        icon: <Icon icon={PlusIcon} size="sm" />,
        onClick: onNewSession,
      },
      { type: 'divider' },
      { label: '重命名项目', onClick: onRename },
      { label: '上移', isDisabled: groupIndex === 0, onClick: () => onMove(-1) },
      { label: '下移', isDisabled: groupIndex === totalGroups - 1, onClick: () => onMove(1) },
      { type: 'divider' },
      { label: '删除项目', variant: 'destructive', onClick: onDelete },
    ],
    [groupIndex, onDelete, onMove, onNewSession, onRename, totalGroups],
  );

  if (isRailCollapsed) {
    return <>{members.map(renderProject)}</>;
  }

  const handleHeaderDragStart = (e: DragEvent<HTMLDivElement>) => {
    e.stopPropagation();
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('application/x-inkwash-group', group.id);
    e.dataTransfer.setData('text/plain', group.name);
    onDragStartGroup(group.id);
  };

  const handleHeaderDragEnd = (e: DragEvent<HTMLDivElement>) => {
    e.stopPropagation();
    onDragEnd();
  };

  const { visible: visibleMembers, hiddenCount } = sliceGroupMembers(
    members,
    activeProjectId,
    isSearching || isShowingAll,
    GROUP_DEFAULT_VISIBLE_LIMIT,
  );

  return (
    <div
      className="inkwash-group"
      data-dragging={isDraggingThisGroup || undefined}
      data-drop-project={isProjectDropActive || undefined}
      data-drop-position={groupReorderDropPosition ?? undefined}
      onDragOver={(e) => onGroupDragOver(e, group.id)}
      onDragLeave={(e) => onGroupDragLeave(e, group.id)}
      onDrop={(e) => onGroupDrop(e, group.id)}
    >
      <ContextMenu
        items={menuItems}
        size="sm"
        label={menuLabel}
        onOpenChange={setIsContextMenuOpen}
      >
        <div
          className="inkwash-group-header"
          draggable={!isAnyMenuOpen && !isSearching}
          data-menu-open={isMoreMenuOpen || undefined}
          data-context-open={isContextMenuOpen || undefined}
          onDragStart={handleHeaderDragStart}
          onDragEnd={handleHeaderDragEnd}
        >
          <button
            ref={toggleRef}
            type="button"
            className="inkwash-group-toggle"
            aria-expanded={isExpanded}
            aria-controls={childrenId}
            onClick={onToggle}
          >
            <ChevronRightIcon
              className="inkwash-group-chevron"
              data-expanded={isExpanded || undefined}
              aria-hidden="true"
            />
            <span className="inkwash-group-name">{group.name}</span>
          </button>

          <div className="inkwash-nav-row-actions">
            <IconButton
              size="sm"
              variant="ghost"
              label={`在「${group.name}」新建会话`}
              tooltip="新建会话"
              icon={<Icon icon={PlusIcon} size="sm" />}
              onClick={onNewSession}
            />
            <MoreMenu
              size="sm"
              label={menuLabel}
              items={menuItems}
              onOpenChange={setIsMoreMenuOpen}
            />
          </div>
        </div>
      </ContextMenu>

      <Tooltip
        anchorRef={toggleRef}
        content={`手动项目：${group.name} · ${members.length} 个会话`}
        placement="end"
        delay={500}
        isEnabled={!isDraggingThisGroup && !isDraggingProject && !isAnyMenuOpen}
      />

      {isExpanded && (
        <div
          id={childrenId}
          role="group"
          aria-label={group.name}
          className="inkwash-group-children"
          data-drop-project={isProjectDropActive || undefined}
        >
          {visibleMembers.length > 0 ? (
            <>
              {visibleMembers.map(renderProject)}
              {hiddenCount > 0 ? (
                <button
                  type="button"
                  className="inkwash-group-more"
                  onClick={() => setIsShowingAll(true)}
                >
                  展开更多（还有 {hiddenCount} 个会话）
                </button>
              ) : !isSearching && isShowingAll && members.length > GROUP_DEFAULT_VISIBLE_LIMIT ? (
                <button
                  type="button"
                  className="inkwash-group-more"
                  onClick={() => setIsShowingAll(false)}
                >
                  收起
                </button>
              ) : null}
            </>
          ) : (
            <button
              type="button"
              className="inkwash-group-empty"
              data-drag-inviting={isDraggingProject || undefined}
              data-drop-active={isProjectDropActive || undefined}
              onClick={onNewSession}
            >
              <span className="inkwash-group-empty-label">暂无会话 · 点此新建</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
