import { useCallback, useEffect, useMemo, useState, type DragEvent } from 'react';
import { FolderPlusIcon } from '@heroicons/react/24/outline';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { SideNavSection, useSideNavCollapse } from '@astryxdesign/core/SideNav';
import type { ProjectMeta } from '@deai-studio/core';
import type { ProjectGroup } from '../../infra/storage/db';
import { ProjectGroupSection } from './ProjectGroupSection';
import { ProjectNavItem } from './ProjectNavItem';
import { resolveGroupDropPosition, type GroupDropPosition } from './projectGroupOps';

type ActiveDrag =
  | { kind: 'project'; projectId: string; fromGroupId: string | null }
  | { kind: 'group'; groupId: string };

type DropTarget =
  | { kind: 'group-drop-project'; groupId: string }
  | { kind: 'ungrouped-drop-project' }
  | { kind: 'group-reorder'; targetGroupId: string; position: GroupDropPosition };

export interface ProjectTreeSectionProps {
  projects: ProjectMeta[];
  activeProjectId: string;
  groups: ProjectGroup[];
  groupMap: Record<string, string>;
  onSwitchProject: (projectId: string) => void;
  onRenameProject: (project: ProjectMeta) => void;
  onDeleteProject: (projectId: string) => void;
  onRequestNewGroup: (moveProjectId?: string) => void;
  onRequestRenameGroup: (group: ProjectGroup) => void;
  onRequestDeleteGroup: (group: ProjectGroup) => void;
  onMoveGroup: (groupId: string, delta: -1 | 1) => void;
  onReorderGroup: (
    sourceGroupId: string,
    targetGroupId: string,
    position: GroupDropPosition,
  ) => void;
  onToggleGroup: (groupId: string) => void;
  onMoveProjectToGroup: (projectId: string, groupId: string | null) => void;
}

/**
 * Renders the "我的项目" sidebar section inside `<SideNav>` so it can read `useSideNavCollapse()`.
 * Coordinates drag-and-drop across groups, ungrouped items, and group reordering.
 */
export function ProjectTreeSection({
  projects,
  activeProjectId,
  groups,
  groupMap,
  onSwitchProject,
  onRenameProject,
  onDeleteProject,
  onRequestNewGroup,
  onRequestRenameGroup,
  onRequestDeleteGroup,
  onMoveGroup,
  onReorderGroup,
  onToggleGroup,
  onMoveProjectToGroup,
}: ProjectTreeSectionProps) {
  const { isCollapsed } = useSideNavCollapse();
  const [activeDrag, setActiveDrag] = useState<ActiveDrag | null>(null);
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);

  const clearDrag = useCallback(() => {
    setActiveDrag(null);
    setDropTarget(null);
  }, []);

  // Reset drag state if the sidebar collapses or the dragged entity disappears mid-drag.
  useEffect(() => {
    if (!activeDrag) return;
    if (isCollapsed) {
      clearDrag();
      return;
    }
    if (
      activeDrag.kind === 'project' &&
      !projects.some((project) => project.id === activeDrag.projectId)
    ) {
      clearDrag();
    } else if (
      activeDrag.kind === 'group' &&
      !groups.some((group) => group.id === activeDrag.groupId)
    ) {
      clearDrag();
    }
  }, [activeDrag, clearDrag, groups, isCollapsed, projects]);

  const groupIds = useMemo(() => new Set(groups.map((g) => g.id)), [groups]);
  const groupOf = useCallback(
    (projectId: string): string | null => {
      const gid = groupMap[projectId];
      return gid && groupIds.has(gid) ? gid : null;
    },
    [groupIds, groupMap],
  );

  const ungrouped = useMemo(() => projects.filter((p) => !groupOf(p.id)), [groupOf, projects]);

  const handleDragStartProject = useCallback((projectId: string, fromGroupId: string | null) => {
    setActiveDrag({ kind: 'project', projectId, fromGroupId });
    setDropTarget(null);
  }, []);

  const handleDragStartGroup = useCallback((groupId: string) => {
    setActiveDrag({ kind: 'group', groupId });
    setDropTarget(null);
  }, []);

  const handleGroupDragOver = useCallback(
    (e: DragEvent<HTMLDivElement>, groupId: string) => {
      if (!activeDrag) return;
      if (activeDrag.kind === 'project') {
        if (activeDrag.fromGroupId === groupId) return;
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = 'move';
        setDropTarget((prev) =>
          prev?.kind === 'group-drop-project' && prev.groupId === groupId
            ? prev
            : { kind: 'group-drop-project', groupId },
        );
        return;
      }

      if (activeDrag.groupId === groupId) return;
      const rect = e.currentTarget.getBoundingClientRect();
      const ratioY = rect.height > 0 ? (e.clientY - rect.top) / rect.height : 0.5;
      const position = resolveGroupDropPosition(groups, activeDrag.groupId, groupId, ratioY);
      if (!position) return;

      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'move';
      setDropTarget((prev) =>
        prev?.kind === 'group-reorder' &&
        prev.targetGroupId === groupId &&
        prev.position === position
          ? prev
          : { kind: 'group-reorder', targetGroupId: groupId, position },
      );
    },
    [activeDrag, groups],
  );

  const handleGroupDragLeave = useCallback((e: DragEvent<HTMLDivElement>, groupId: string) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setDropTarget((prev) => {
      if (!prev) return null;
      if (prev.kind === 'group-drop-project' && prev.groupId === groupId) return null;
      if (prev.kind === 'group-reorder' && prev.targetGroupId === groupId) return null;
      return prev;
    });
  }, []);

  const handleGroupDrop = useCallback(
    (e: DragEvent<HTMLDivElement>, groupId: string) => {
      if (!activeDrag) return;
      if (activeDrag.kind === 'project') {
        if (activeDrag.fromGroupId === groupId) {
          clearDrag();
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        onMoveProjectToGroup(activeDrag.projectId, groupId);
        clearDrag();
        return;
      }

      if (activeDrag.groupId === groupId) {
        clearDrag();
        return;
      }
      const rect = e.currentTarget.getBoundingClientRect();
      const ratioY = rect.height > 0 ? (e.clientY - rect.top) / rect.height : 0.5;
      const position = resolveGroupDropPosition(groups, activeDrag.groupId, groupId, ratioY);
      e.preventDefault();
      e.stopPropagation();
      if (position) {
        onReorderGroup(activeDrag.groupId, groupId, position);
      }
      clearDrag();
    },
    [activeDrag, clearDrag, groups, onMoveProjectToGroup, onReorderGroup],
  );

  const isDraggingGroupedProject =
    activeDrag?.kind === 'project' && activeDrag.fromGroupId !== null;
  const isUngroupedDropActive = dropTarget?.kind === 'ungrouped-drop-project';

  const handleUngroupedDragOver = useCallback(
    (e: DragEvent<HTMLDivElement>) => {
      if (!isDraggingGroupedProject) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'move';
      setDropTarget((prev) =>
        prev?.kind === 'ungrouped-drop-project' ? prev : { kind: 'ungrouped-drop-project' },
      );
    },
    [isDraggingGroupedProject],
  );

  const handleUngroupedDragLeave = useCallback((e: DragEvent<HTMLDivElement>) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setDropTarget((prev) => (prev?.kind === 'ungrouped-drop-project' ? null : prev));
  }, []);

  const handleUngroupedDrop = useCallback(
    (e: DragEvent<HTMLDivElement>) => {
      if (activeDrag?.kind !== 'project' || activeDrag.fromGroupId === null) return;
      e.preventDefault();
      e.stopPropagation();
      onMoveProjectToGroup(activeDrag.projectId, null);
      clearDrag();
    },
    [activeDrag, clearDrag, onMoveProjectToGroup],
  );

  const handleTreeDragLeave = useCallback((e: DragEvent<HTMLDivElement>) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setDropTarget(null);
  }, []);

  const renderProject = (proj: ProjectMeta) => (
    <ProjectNavItem
      key={proj.id}
      project={proj}
      isSelected={proj.id === activeProjectId}
      groups={groups}
      groupId={groupOf(proj.id)}
      isDragging={activeDrag?.kind === 'project' && activeDrag.projectId === proj.id}
      onSelect={() => onSwitchProject(proj.id)}
      onRename={() => onRenameProject(proj)}
      onDelete={() => onDeleteProject(proj.id)}
      onMoveToGroup={(gid) => onMoveProjectToGroup(proj.id, gid)}
      onMoveToNewGroup={() => onRequestNewGroup(proj.id)}
      onDragStartProject={handleDragStartProject}
      onDragEndProject={clearDrag}
    />
  );

  const groupElements = groups.map((g, gi) => {
    const members = projects.filter((p) => groupOf(p.id) === g.id);
    const isDraggingThisGroup = activeDrag?.kind === 'group' && activeDrag.groupId === g.id;
    const isProjectDropActive =
      dropTarget?.kind === 'group-drop-project' && dropTarget.groupId === g.id;
    const groupReorderDropPosition =
      dropTarget?.kind === 'group-reorder' && dropTarget.targetGroupId === g.id
        ? dropTarget.position
        : null;

    return (
      <ProjectGroupSection
        key={g.id}
        group={g}
        groupIndex={gi}
        totalGroups={groups.length}
        members={members}
        isDraggingThisGroup={isDraggingThisGroup}
        isDraggingProject={activeDrag?.kind === 'project'}
        isProjectDropActive={isProjectDropActive}
        groupReorderDropPosition={groupReorderDropPosition}
        onToggle={() => onToggleGroup(g.id)}
        onRename={() => onRequestRenameGroup(g)}
        onMove={(delta) => onMoveGroup(g.id, delta)}
        onDelete={() => onRequestDeleteGroup(g)}
        onDragStartGroup={handleDragStartGroup}
        onDragEnd={clearDrag}
        onGroupDragOver={handleGroupDragOver}
        onGroupDragLeave={handleGroupDragLeave}
        onGroupDrop={handleGroupDrop}
        renderProject={renderProject}
      />
    );
  });

  return (
    <SideNavSection
      title={`我的项目 (${projects.length})`}
      endContent={
        <IconButton
          label="新建分组"
          tooltip="新建分组"
          size="sm"
          variant="ghost"
          icon={<Icon icon={FolderPlusIcon} size="sm" />}
          onClick={() => onRequestNewGroup()}
        />
      }
    >
      {isCollapsed ? (
        <>
          {groupElements}
          {ungrouped.map(renderProject)}
        </>
      ) : (
        <div
          className="deai-project-tree"
          data-dragging-kind={activeDrag?.kind}
          onDragLeave={handleTreeDragLeave}
        >
          {groupElements}

          {groups.length === 0 ? (
            ungrouped.map(renderProject)
          ) : ungrouped.length > 0 ? (
            <div
              className="deai-ungrouped-zone"
              data-drop-active={isUngroupedDropActive || undefined}
              onDragOver={handleUngroupedDragOver}
              onDragLeave={handleUngroupedDragLeave}
              onDrop={handleUngroupedDrop}
            >
              <div className="deai-ungrouped-header">
                <span className="deai-ungrouped-label">未分组</span>
                <span className="deai-ungrouped-count">{ungrouped.length}</span>
              </div>
              <div className="deai-ungrouped-list">{ungrouped.map(renderProject)}</div>
            </div>
          ) : isDraggingGroupedProject ? (
            <div
              className="deai-ungrouped-drop-slot"
              data-drop-active={isUngroupedDropActive || undefined}
              onDragOver={handleUngroupedDragOver}
              onDragLeave={handleUngroupedDragLeave}
              onDrop={handleUngroupedDrop}
            >
              移出分组
            </div>
          ) : null}
        </div>
      )}
    </SideNavSection>
  );
}
