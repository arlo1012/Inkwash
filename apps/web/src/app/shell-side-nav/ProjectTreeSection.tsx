import { useCallback, useEffect, useId, useMemo, useState, type DragEvent } from 'react';
import {
  ChevronRightIcon,
  MagnifyingGlassIcon,
  PencilSquareIcon,
  PlusIcon,
} from '@heroicons/react/24/outline';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { SideNavItem, SideNavSection, useSideNavCollapse } from '@astryxdesign/core/SideNav';
import { TextInput } from '@astryxdesign/core/TextInput';
import type { ProjectMeta } from '@inkwash/core';
import type { ProjectGroup } from '../../infra/storage/db';
import { ProjectGroupSection } from './ProjectGroupSection';
import { ProjectNavItem } from './ProjectNavItem';
import {
  filterProjectsByQuery,
  groupProjectsByDate,
  resolveGroupDropPosition,
  sortProjectsByRecent,
  type GroupDropPosition,
} from './projectGroupOps';

type ActiveDrag =
  | { kind: 'project'; projectId: string; fromGroupId: string | null }
  | { kind: 'group'; groupId: string };

type DropTarget =
  | { kind: 'group-drop-project'; groupId: string }
  | { kind: 'more-drop-project' }
  | { kind: 'group-reorder'; targetGroupId: string; position: GroupDropPosition };

const SECTION_COLLAPSE_STORAGE_KEY = 'inkwash:sidebar-parent-collapse:v1';

interface ParentCollapseState {
  projects: boolean;
  more: boolean;
}

function loadParentCollapseState(): ParentCollapseState {
  try {
    const raw = window.localStorage.getItem(SECTION_COLLAPSE_STORAGE_KEY);
    if (!raw) return { projects: false, more: false };
    const parsed = JSON.parse(raw) as Partial<ParentCollapseState>;
    return {
      projects: Boolean(parsed.projects),
      more: Boolean(parsed.more),
    };
  } catch {
    return { projects: false, more: false };
  }
}

export interface ProjectTreeSectionProps {
  projects: ProjectMeta[];
  activeProjectId: string;
  groups: ProjectGroup[];
  groupMap: Record<string, string>;
  pinnedProjectIds: string[];
  onNewProject: () => void;
  onNewQuickDoc: () => void;
  onNewSessionInGroup: (groupId: string) => void;
  onSwitchProject: (projectId: string) => void;
  onRenameProject: (project: ProjectMeta) => void;
  onDeleteProject: (projectId: string) => void;
  onTogglePinProject: (projectId: string) => void;
  onRequestNewManualProject: (moveProjectId?: string) => void;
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
 * Two-tier collapsible workspace sidebar:
 * - Top quick action ("新建") + instant search filter
 * - Optional "置顶" section when items are pinned
 * - Parent 1 「项目」 (collapsible, + opens NewProjectDialog):
 *     Manual projects (collapsible multi-session), linked files, and linked folders
 * - Parent 2 「更多」 (collapsible, + creates temporary doc):
 *     Temporary de-AI sessions automatically archived by creation date (今天 / 昨天 / M月D日)
 */
export function ProjectTreeSection({
  projects,
  activeProjectId,
  groups,
  groupMap,
  pinnedProjectIds,
  onNewProject,
  onNewQuickDoc,
  onNewSessionInGroup,
  onSwitchProject,
  onRenameProject,
  onDeleteProject,
  onTogglePinProject,
  onRequestNewManualProject,
  onRequestRenameGroup,
  onRequestDeleteGroup,
  onMoveGroup,
  onReorderGroup,
  onToggleGroup,
  onMoveProjectToGroup,
}: ProjectTreeSectionProps) {
  const { isCollapsed } = useSideNavCollapse();
  const projectsPanelId = useId();
  const morePanelId = useId();

  const [searchQuery, setSearchQuery] = useState('');
  const [parentCollapsed, setParentCollapsed] =
    useState<ParentCollapseState>(loadParentCollapseState);
  const [collapsedDateKeys, setCollapsedDateKeys] = useState<Record<string, boolean>>({});
  const [activeDrag, setActiveDrag] = useState<ActiveDrag | null>(null);
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const toggleParentSection = useCallback((key: keyof ParentCollapseState) => {
    setParentCollapsed((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      try {
        window.localStorage.setItem(SECTION_COLLAPSE_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore storage quota errors
      }
      return next;
    });
  }, []);

  const toggleDateBucket = useCallback((dateKey: string) => {
    setCollapsedDateKeys((prev) => ({ ...prev, [dateKey]: !prev[dateKey] }));
  }, []);

  const clearDrag = useCallback(() => {
    setActiveDrag(null);
    setDropTarget(null);
  }, []);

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

  const groupById = useMemo(() => new Map(groups.map((g) => [g.id, g])), [groups]);
  const groupOf = useCallback(
    (projectId: string): string | null => {
      const gid = groupMap[projectId];
      return gid && groupById.has(gid) ? gid : null;
    },
    [groupById, groupMap],
  );

  const trimmedQuery = searchQuery.trim();
  const isSearching = Boolean(trimmedQuery);

  const filteredSorted = useMemo(
    () => sortProjectsByRecent(filterProjectsByQuery(projects, trimmedQuery)),
    [projects, trimmedQuery],
  );

  const pinnedSet = useMemo(() => new Set(pinnedProjectIds), [pinnedProjectIds]);
  const pinnedProjects = useMemo(() => {
    const byId = new Map(filteredSorted.map((p) => [p.id, p]));
    const out: ProjectMeta[] = [];
    for (const id of pinnedProjectIds) {
      const p = byId.get(id);
      if (p) out.push(p);
    }
    return out;
  }, [filteredSorted, pinnedProjectIds]);

  const unpinned = useMemo(
    () => filteredSorted.filter((p) => !pinnedSet.has(p.id)),
    [filteredSorted, pinnedSet],
  );

  // Parent 1 「项目」: manual projects (ProjectGroup) + linked files + linked folders.
  const visibleManualProjects = useMemo(() => {
    const lowerQ = trimmedQuery.toLowerCase();
    return groups
      .map((group, groupIndex) => {
        const members = unpinned.filter((p) => groupOf(p.id) === group.id);
        return { group, groupIndex, members };
      })
      .filter(({ group, members }) => {
        if (!isSearching) return true;
        return members.length > 0 || group.name.toLowerCase().includes(lowerQ);
      });
  }, [groupOf, groups, isSearching, trimmedQuery, unpinned]);

  const linkedProjects = useMemo(
    () => unpinned.filter((p) => !groupOf(p.id) && p.sourceType !== 'manual'),
    [groupOf, unpinned],
  );

  // Parent 2 「更多」: standalone temporary manual de-AI sessions archived by creation date.
  const tempManualDocs = useMemo(
    () => unpinned.filter((p) => !groupOf(p.id) && p.sourceType === 'manual'),
    [groupOf, unpinned],
  );
  const dateBuckets = useMemo(
    () => groupProjectsByDate(tempManualDocs, nowMs),
    [nowMs, tempManualDocs],
  );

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
  const isMoreDropActive = dropTarget?.kind === 'more-drop-project';

  const handleMoreDragOver = useCallback(
    (e: DragEvent<HTMLDivElement>) => {
      if (!isDraggingGroupedProject) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'move';
      setDropTarget((prev) =>
        prev?.kind === 'more-drop-project' ? prev : { kind: 'more-drop-project' },
      );
    },
    [isDraggingGroupedProject],
  );

  const handleMoreDragLeave = useCallback((e: DragEvent<HTMLDivElement>) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setDropTarget((prev) => (prev?.kind === 'more-drop-project' ? null : prev));
  }, []);

  const handleMoreDrop = useCallback(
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

  const renderProject = (
    proj: ProjectMeta,
    opts?: { isWorkspaceNode?: boolean; showGroupHint?: boolean },
  ) => {
    const gid = groupOf(proj.id);
    const groupNameHint = opts?.showGroupHint && gid ? (groupById.get(gid)?.name ?? null) : null;
    return (
      <ProjectNavItem
        key={proj.id}
        project={proj}
        isSelected={proj.id === activeProjectId}
        isPinned={pinnedSet.has(proj.id)}
        isWorkspaceNode={opts?.isWorkspaceNode}
        groupNameHint={groupNameHint}
        groups={groups}
        groupId={gid}
        isDragging={activeDrag?.kind === 'project' && activeDrag.projectId === proj.id}
        nowMs={nowMs}
        onSelect={() => onSwitchProject(proj.id)}
        onRename={() => onRenameProject(proj)}
        onDelete={() => onDeleteProject(proj.id)}
        onTogglePin={() => onTogglePinProject(proj.id)}
        onMoveToGroup={(targetGid) => onMoveProjectToGroup(proj.id, targetGid)}
        onMoveToNewGroup={() => onRequestNewManualProject(proj.id)}
        onDragStartProject={handleDragStartProject}
        onDragEndProject={clearDrag}
      />
    );
  };

  if (isCollapsed) {
    const railProjects = [
      ...pinnedProjects,
      ...linkedProjects,
      ...groups.flatMap((g) => unpinned.filter((p) => groupOf(p.id) === g.id)),
      ...tempManualDocs,
    ];
    return (
      <>
        <SideNavSection title="快捷操作" isHeaderHidden>
          <SideNavItem label="新建" icon={PencilSquareIcon} onClick={onNewQuickDoc} />
          <SideNavItem label="新建项目" icon={PlusIcon} onClick={onNewProject} />
        </SideNavSection>
        <SideNavSection title="项目与更多" isHeaderHidden>
          {railProjects.map((p) => renderProject(p))}
        </SideNavSection>
      </>
    );
  }

  const isProjectsExpanded = isSearching || !parentCollapsed.projects;
  const isMoreExpanded = isSearching || !parentCollapsed.more;
  const hasAnyProjects = visibleManualProjects.length > 0 || linkedProjects.length > 0;
  const hasAnyResults = pinnedProjects.length > 0 || hasAnyProjects || dateBuckets.length > 0;

  return (
    <div
      className="inkwash-sidebar-nav"
      data-dragging-kind={activeDrag?.kind}
      onDragLeave={handleTreeDragLeave}
    >
      <div className="inkwash-sidebar-top">
        <button type="button" className="inkwash-nav-action-row" onClick={onNewQuickDoc}>
          <PencilSquareIcon className="inkwash-nav-action-icon" aria-hidden="true" />
          <span>新建</span>
        </button>

        <div className="inkwash-nav-search">
          <TextInput
            label="搜索项目与会话"
            isLabelHidden
            size="sm"
            width="100%"
            hasClear
            enterKeyHint="search"
            startIcon={MagnifyingGlassIcon}
            placeholder="搜索…"
            value={searchQuery}
            onChange={setSearchQuery}
          />
        </div>
      </div>

      {pinnedProjects.length > 0 && (
        <section className="inkwash-parent-section" aria-label="置顶">
          <div className="inkwash-parent-kicker">置顶</div>
          <div className="inkwash-project-list">
            {pinnedProjects.map((p) =>
              renderProject(p, {
                isWorkspaceNode: p.sourceType !== 'manual',
                showGroupHint: true,
              }),
            )}
          </div>
        </section>
      )}

      {/* Parent 1: 「项目」 (Manual Projects with multi-sessions, Linked Files, Linked Folders) */}
      <section className="inkwash-parent-section" aria-label="项目">
        <div className="inkwash-parent-header">
          <button
            type="button"
            className="inkwash-parent-toggle"
            aria-expanded={isProjectsExpanded}
            aria-controls={projectsPanelId}
            onClick={() => toggleParentSection('projects')}
          >
            <ChevronRightIcon
              className="inkwash-parent-chevron"
              data-expanded={isProjectsExpanded || undefined}
              aria-hidden="true"
            />
            <span className="inkwash-parent-title">项目</span>
          </button>
          <IconButton
            label="新建项目"
            tooltip="新建项目（手动项目 / 关联文件 / 关联文件夹）"
            size="sm"
            variant="ghost"
            icon={<Icon icon={PlusIcon} size="sm" />}
            onClick={onNewProject}
          />
        </div>

        {isProjectsExpanded && (
          <div id={projectsPanelId} className="inkwash-parent-body">
            {visibleManualProjects.map(({ group, groupIndex, members }) => {
              const isDraggingThisGroup =
                activeDrag?.kind === 'group' && activeDrag.groupId === group.id;
              const isProjectDropActive =
                dropTarget?.kind === 'group-drop-project' && dropTarget.groupId === group.id;
              const groupReorderDropPosition =
                dropTarget?.kind === 'group-reorder' && dropTarget.targetGroupId === group.id
                  ? dropTarget.position
                  : null;

              return (
                <ProjectGroupSection
                  key={group.id}
                  group={group}
                  groupIndex={groupIndex}
                  totalGroups={groups.length}
                  members={members}
                  activeProjectId={activeProjectId}
                  isSearching={isSearching}
                  isDraggingThisGroup={isDraggingThisGroup}
                  isDraggingProject={activeDrag?.kind === 'project'}
                  isProjectDropActive={isProjectDropActive}
                  groupReorderDropPosition={groupReorderDropPosition}
                  onToggle={() => onToggleGroup(group.id)}
                  onNewSession={() => onNewSessionInGroup(group.id)}
                  onRename={() => onRequestRenameGroup(group)}
                  onMove={(delta) => onMoveGroup(group.id, delta)}
                  onDelete={() => onRequestDeleteGroup(group)}
                  onDragStartGroup={handleDragStartGroup}
                  onDragEnd={clearDrag}
                  onGroupDragOver={handleGroupDragOver}
                  onGroupDragLeave={handleGroupDragLeave}
                  onGroupDrop={handleGroupDrop}
                  renderProject={(p) => renderProject(p)}
                />
              );
            })}

            {linkedProjects.map((p) => renderProject(p, { isWorkspaceNode: true }))}

            {!hasAnyProjects && !isSearching && (
              <button type="button" className="inkwash-section-empty-btn" onClick={onNewProject}>
                新建手动 / 文件 / 文件夹项目
              </button>
            )}
          </div>
        )}
      </section>

      {/* Parent 2: 「更多」 (Temporary de-AI sessions auto-archived by creation date) */}
      <section
        className="inkwash-parent-section"
        aria-label="更多"
        data-drop-active={isMoreDropActive || undefined}
        onDragOver={handleMoreDragOver}
        onDragLeave={handleMoreDragLeave}
        onDrop={handleMoreDrop}
      >
        <div className="inkwash-parent-header">
          <button
            type="button"
            className="inkwash-parent-toggle"
            aria-expanded={isMoreExpanded}
            aria-controls={morePanelId}
            onClick={() => toggleParentSection('more')}
          >
            <ChevronRightIcon
              className="inkwash-parent-chevron"
              data-expanded={isMoreExpanded || undefined}
              aria-hidden="true"
            />
            <span className="inkwash-parent-title">更多</span>
          </button>
          <IconButton
            label="新建"
            tooltip="新建文稿（按今天日期归档）"
            size="sm"
            variant="ghost"
            icon={<Icon icon={PlusIcon} size="sm" />}
            onClick={onNewQuickDoc}
          />
        </div>

        {isMoreExpanded && (
          <div id={morePanelId} className="inkwash-parent-body">
            {dateBuckets.map((bucket) => {
              const isDateExpanded = isSearching || !collapsedDateKeys[bucket.dateKey];
              return (
                <div key={bucket.dateKey} className="inkwash-date-bucket">
                  <button
                    type="button"
                    className="inkwash-date-toggle"
                    aria-expanded={isDateExpanded}
                    title={bucket.dateKey}
                    onClick={() => toggleDateBucket(bucket.dateKey)}
                  >
                    <span className="inkwash-date-toggle-main">
                      <ChevronRightIcon
                        className="inkwash-date-chevron"
                        data-expanded={isDateExpanded || undefined}
                        aria-hidden="true"
                      />
                      <span className="inkwash-date-label">{bucket.label}</span>
                    </span>
                    <span className="inkwash-date-count">{bucket.items.length}</span>
                  </button>
                  {isDateExpanded && (
                    <div className="inkwash-date-items">
                      {bucket.items.map((p) => renderProject(p))}
                    </div>
                  )}
                </div>
              );
            })}

            {dateBuckets.length === 0 && !isSearching && (
              <button type="button" className="inkwash-section-empty-btn" onClick={onNewQuickDoc}>
                {isDraggingGroupedProject ? '释放以归档回「更多」' : '暂无临时文稿 · 点此新建'}
              </button>
            )}
          </div>
        )}
      </section>

      {isSearching && !hasAnyResults && (
        <div className="inkwash-search-empty">
          <span>未找到「{trimmedQuery}」</span>
          <button type="button" className="inkwash-search-reset" onClick={() => setSearchQuery('')}>
            清除筛选
          </button>
        </div>
      )}
    </div>
  );
}
