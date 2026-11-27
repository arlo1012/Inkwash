import { useId, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { ChevronRightIcon } from '@heroicons/react/24/outline';
import { ContextMenu } from '@astryxdesign/core/ContextMenu';
import type { DropdownMenuOption } from '@astryxdesign/core/DropdownMenu';
import { MoreMenu } from '@astryxdesign/core/MoreMenu';
import { useSideNavCollapse } from '@astryxdesign/core/SideNav';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import type { ProjectMeta } from '@deai-studio/core';
import type { ProjectGroup } from '../../infra/storage/db';
import type { GroupDropPosition } from './projectGroupOps';

export interface ProjectGroupSectionProps {
  group: ProjectGroup;
  groupIndex: number;
  totalGroups: number;
  members: ProjectMeta[];
  isDraggingThisGroup: boolean;
  isDraggingProject: boolean;
  isProjectDropActive: boolean;
  groupReorderDropPosition: GroupDropPosition | null;
  onToggle: () => void;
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
 * Lightweight collapsible project group header (left chevron + title + muted count) with indented
 * children and vertical hierarchy guide line. Never uses FolderIcon so groups cannot be confused
 * with linked-folder projects.
 */
export function ProjectGroupSection({
  group,
  groupIndex,
  totalGroups,
  members,
  isDraggingThisGroup,
  isDraggingProject,
  isProjectDropActive,
  groupReorderDropPosition,
  onToggle,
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

  const isExpanded = !group.isCollapsed;
  const isAnyMenuOpen = isMoreMenuOpen || isContextMenuOpen;
  const menuLabel = `分组「${group.name}」操作`;

  const menuItems = useMemo<DropdownMenuOption[]>(
    () => [
      { label: '重命名分组', onClick: onRename },
      { label: '上移', isDisabled: groupIndex === 0, onClick: () => onMove(-1) },
      { label: '下移', isDisabled: groupIndex === totalGroups - 1, onClick: () => onMove(1) },
      { type: 'divider' },
      { label: '删除分组', variant: 'destructive', onClick: onDelete },
    ],
    [groupIndex, onDelete, onMove, onRename, totalGroups],
  );

  // In collapsed icon-only rail mode, skip group headers and surface member projects directly
  // so every project remains one click away with its native rail icon tooltip.
  if (isRailCollapsed) {
    return <>{members.map(renderProject)}</>;
  }

  const handleHeaderDragStart = (e: DragEvent<HTMLDivElement>) => {
    e.stopPropagation();
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('application/x-deai-group', group.id);
    e.dataTransfer.setData('text/plain', group.name);
    onDragStartGroup(group.id);
  };

  const handleHeaderDragEnd = (e: DragEvent<HTMLDivElement>) => {
    e.stopPropagation();
    onDragEnd();
  };

  return (
    <div
      className="deai-group"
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
          className="deai-group-header"
          draggable={!isAnyMenuOpen}
          data-menu-open={isMoreMenuOpen || undefined}
          data-context-open={isContextMenuOpen || undefined}
          onDragStart={handleHeaderDragStart}
          onDragEnd={handleHeaderDragEnd}
        >
          <button
            ref={toggleRef}
            type="button"
            className="deai-group-toggle"
            aria-expanded={isExpanded}
            aria-controls={childrenId}
            onClick={onToggle}
          >
            <ChevronRightIcon
              className="deai-group-chevron"
              data-expanded={isExpanded || undefined}
              aria-hidden="true"
            />
            <span className="deai-group-name">{group.name}</span>
            <span className="deai-group-count">
              {members.length}
              <span className="deai-sr-only"> 个项目</span>
            </span>
          </button>
          <div className="deai-nav-row-actions">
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
        content={`${group.name} · ${members.length} 个项目`}
        placement="end"
        delay={500}
        isEnabled={!isDraggingThisGroup && !isDraggingProject && !isAnyMenuOpen}
      />

      {isExpanded && (
        <div
          id={childrenId}
          role="group"
          aria-label={group.name}
          className="deai-group-children"
          data-drop-project={isProjectDropActive || undefined}
        >
          {members.length > 0 ? (
            members.map(renderProject)
          ) : (
            <div
              className="deai-group-empty"
              data-drag-inviting={isDraggingProject || undefined}
              data-drop-active={isProjectDropActive || undefined}
            >
              拖入项目至此
            </div>
          )}
        </div>
      )}
    </div>
  );
}
