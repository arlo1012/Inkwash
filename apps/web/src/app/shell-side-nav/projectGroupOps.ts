import type { ProjectMeta } from '@deai-studio/core';
import type { ProjectGroup } from '../../infra/storage/db';

export type GroupDropPosition = 'before' | 'after';

export const GROUP_DEFAULT_VISIBLE_LIMIT = 5;

export interface DateArchiveBucket {
  /** Local calendar date key `YYYY-MM-DD`. */
  dateKey: string;
  /** Human-readable Chinese date heading (`今天`, `昨天`, `11月26日`, `2025年11月26日`). */
  label: string;
  items: ProjectMeta[];
}

/**
 * Reorders `groups` by moving `sourceGroupId` immediately before or after `targetGroupId`.
 * Returns the original array reference when the move is invalid or a no-op.
 */
export function reorderProjectGroups(
  groups: ProjectGroup[],
  sourceGroupId: string,
  targetGroupId: string,
  position: GroupDropPosition,
): ProjectGroup[] {
  if (sourceGroupId === targetGroupId) return groups;
  const sourceIndex = groups.findIndex((g) => g.id === sourceGroupId);
  const targetIndex = groups.findIndex((g) => g.id === targetGroupId);
  if (sourceIndex < 0 || targetIndex < 0) return groups;

  const next = [...groups];
  const [moved] = next.splice(sourceIndex, 1);
  if (!moved) return groups;

  const updatedTargetIndex = next.findIndex((g) => g.id === targetGroupId);
  const insertIndex = position === 'before' ? updatedTargetIndex : updatedTargetIndex + 1;
  next.splice(insertIndex, 0, moved);

  const unchanged = next.every((g, index) => g.id === groups[index]?.id);
  return unchanged ? groups : next;
}

/**
 * Resolves the insertion side (`'before'` or `'after'`) when dragging one group over another.
 * Directly adjacent targets snap to the non-no-op side so short headers have no dead half.
 */
export function resolveGroupDropPosition(
  groups: ProjectGroup[],
  sourceGroupId: string,
  targetGroupId: string,
  pointerRatioY: number,
): GroupDropPosition | null {
  if (sourceGroupId === targetGroupId) return null;
  const sourceIndex = groups.findIndex((g) => g.id === sourceGroupId);
  const targetIndex = groups.findIndex((g) => g.id === targetGroupId);
  if (sourceIndex < 0 || targetIndex < 0) return null;

  if (sourceIndex + 1 === targetIndex) return 'after';
  if (sourceIndex - 1 === targetIndex) return 'before';
  return pointerRatioY < 0.5 ? 'before' : 'after';
}

/**
 * Moves a project into `groupId` (or ungrouped when `null`).
 * Automatically expands a collapsed target group so the landed project stays visible.
 */
export function moveProjectInGroupMap(
  groups: ProjectGroup[],
  map: Record<string, string>,
  projectId: string,
  groupId: string | null,
): { groups: ProjectGroup[]; map: Record<string, string> } {
  const nextMap = { ...map };
  let nextGroups = groups;
  const targetGroup = groupId ? groups.find((g) => g.id === groupId) : undefined;

  if (targetGroup) {
    nextMap[projectId] = targetGroup.id;
    if (targetGroup.isCollapsed) {
      nextGroups = groups.map((g) => (g.id === targetGroup.id ? { ...g, isCollapsed: false } : g));
    }
  } else {
    delete nextMap[projectId];
  }

  return { groups: nextGroups, map: nextMap };
}

/**
 * Formats an ISO timestamp into a terse relative label (`刚刚`, `2m`, `3h`,
 * `昨天`, `4d`, `11/25`, or `25/11`).
 */
export function formatRelativeTime(iso: string, nowMs: number = Date.now()): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';

  const diffMs = Math.max(0, nowMs - ts);
  const diffMin = Math.floor(diffMs / 60_000);
  if (diffMin < 1) return '刚刚';
  if (diffMin < 60) return `${diffMin}m`;

  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours}h`;

  const diffDays = Math.floor(diffHours / 24);
  if (diffDays === 1) return '昨天';
  if (diffDays < 7) return `${diffDays}d`;

  const d = new Date(ts);
  const now = new Date(nowMs);
  if (d.getFullYear() === now.getFullYear()) {
    return `${d.getMonth() + 1}/${d.getDate()}`;
  }
  return `${String(d.getFullYear()).slice(-2)}/${d.getMonth() + 1}`;
}

function toLocalDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Formats a `YYYY-MM-DD` local date key into a friendly Chinese archive label. */
export function formatArchiveDateLabel(dateKey: string, nowMs: number = Date.now()): string {
  const now = new Date(nowMs);
  const todayKey = toLocalDateKey(now);
  if (dateKey === todayKey) return '今天';

  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (dateKey === toLocalDateKey(yesterday)) return '昨天';

  const parts = dateKey.split('-');
  if (parts.length !== 3) return dateKey;
  const year = Number(parts[0]);
  const month = Number(parts[1]);
  const day = Number(parts[2]);
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return dateKey;

  if (year === now.getFullYear()) {
    return `${month}月${day}日`;
  }
  return `${year}年${month}月${day}日`;
}

/**
 * Groups temporary de-AI items into date-archived buckets by creation date (`createdAt`),
 * ordered newest date first and newest item first inside each date.
 */
export function groupProjectsByDate(
  projects: ProjectMeta[],
  nowMs: number = Date.now(),
): DateArchiveBucket[] {
  const buckets = new Map<string, ProjectMeta[]>();

  for (const project of projects) {
    const ts = Date.parse(project.createdAt) || Date.parse(project.updatedAt) || nowMs;
    const key = toLocalDateKey(new Date(ts));
    const list = buckets.get(key);
    if (list) list.push(project);
    else buckets.set(key, [project]);
  }

  return [...buckets.entries()]
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([dateKey, items]) => ({
      dateKey,
      label: formatArchiveDateLabel(dateKey, nowMs),
      items: sortProjectsByRecent(items),
    }));
}

/** Sorts projects by most recently updated first, falling back to title order. */
export function sortProjectsByRecent(projects: ProjectMeta[]): ProjectMeta[] {
  return [...projects].sort((a, b) => {
    const ta = Date.parse(a.updatedAt) || 0;
    const tb = Date.parse(b.updatedAt) || 0;
    if (tb !== ta) return tb - ta;
    return a.title.localeCompare(b.title, 'zh-CN', { numeric: true });
  });
}

/** Filters projects by substring match on title or local source label. */
export function filterProjectsByQuery(projects: ProjectMeta[], rawQuery: string): ProjectMeta[] {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return projects;
  return projects.filter(
    (p) => p.title.toLowerCase().includes(q) || (p.sourceLabel?.toLowerCase().includes(q) ?? false),
  );
}

/**
 * Slices a group's member list to `limit` items while guaranteeing the active project stays
 * visible when it would otherwise fall past the fold.
 */
export function sliceGroupMembers(
  members: ProjectMeta[],
  activeProjectId: string,
  showAll: boolean,
  limit: number = GROUP_DEFAULT_VISIBLE_LIMIT,
): { visible: ProjectMeta[]; hiddenCount: number } {
  if (showAll || members.length <= limit) {
    return { visible: members, hiddenCount: 0 };
  }
  const head = members.slice(0, limit);
  const activeInTail = members.slice(limit).find((m) => m.id === activeProjectId);
  if (activeInTail) {
    const visible = [...head.slice(0, Math.max(0, limit - 1)), activeInTail];
    return { visible, hiddenCount: members.length - visible.length };
  }
  return { visible: head, hiddenCount: members.length - head.length };
}
