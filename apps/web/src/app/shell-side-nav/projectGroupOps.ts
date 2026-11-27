import type { ProjectGroup } from '../../infra/storage/db';

export type GroupDropPosition = 'before' | 'after';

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
