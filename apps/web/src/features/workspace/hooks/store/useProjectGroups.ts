import { useCallback, useRef, useState } from 'react';
import type { ProjectGroup } from '../../../../infra/storage/db';
import {
  moveProjectInGroupMap,
  reorderProjectGroups,
  type GroupDropPosition,
} from '../../../../app/shell-side-nav/projectGroupOps';
import type { AppPreferencesPatch } from './types';

export function useProjectGroups(
  persistPreferences: (patch: AppPreferencesPatch) => void,
  initial?: {
    projectGroups: ProjectGroup[];
    projectGroupMap: Record<string, string>;
    pinnedProjectIds: string[];
  },
) {
  const [projectGroups, setProjectGroups] = useState<ProjectGroup[]>(
    () => initial?.projectGroups ?? [],
  );
  const [projectGroupMap, setProjectGroupMap] = useState<Record<string, string>>(
    () => initial?.projectGroupMap ?? {},
  );
  const groupsRef = useRef<{ groups: ProjectGroup[]; map: Record<string, string> }>({
    groups: initial?.projectGroups ?? [],
    map: initial?.projectGroupMap ?? {},
  });
  const [pinnedProjectIds, setPinnedProjectIds] = useState<string[]>(
    () => initial?.pinnedProjectIds ?? [],
  );
  const pinnedRef = useRef<string[]>(initial?.pinnedProjectIds ?? []);

  const hydrateGroups = useCallback(
    (prefs: {
      projectGroups?: ProjectGroup[];
      projectGroupMap?: Record<string, string>;
      pinnedProjectIds?: string[];
    }) => {
      groupsRef.current = {
        groups: prefs.projectGroups ?? [],
        map: prefs.projectGroupMap ?? {},
      };
      setProjectGroups(groupsRef.current.groups);
      setProjectGroupMap(groupsRef.current.map);
      pinnedRef.current = prefs.pinnedProjectIds ?? [];
      setPinnedProjectIds(pinnedRef.current);
    },
    [],
  );

  const commitGroups = useCallback(
    (groups: ProjectGroup[], map: Record<string, string>) => {
      groupsRef.current = { groups, map };
      setProjectGroups(groups);
      setProjectGroupMap(map);
      persistPreferences({ projectGroups: groups, projectGroupMap: map });
    },
    [persistPreferences],
  );

  const createProjectGroup = useCallback(
    (name: string, moveProjectId?: string): string | null => {
      const clean = name.trim().slice(0, 40);
      if (!clean) return null;
      const id = `grp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const { groups, map } = groupsRef.current;
      commitGroups(
        [...groups, { id, name: clean }],
        moveProjectId ? { ...map, [moveProjectId]: id } : map,
      );
      return id;
    },
    [commitGroups],
  );

  const renameProjectGroup = useCallback(
    (groupId: string, name: string) => {
      const clean = name.trim().slice(0, 40);
      if (!clean) return;
      const { groups, map } = groupsRef.current;
      commitGroups(
        groups.map((g) => (g.id === groupId ? { ...g, name: clean } : g)),
        map,
      );
    },
    [commitGroups],
  );

  /** Deletes a group; its projects become ungrouped (never deleted). */
  const deleteProjectGroup = useCallback(
    (groupId: string) => {
      const { groups, map } = groupsRef.current;
      const nextMap = Object.fromEntries(Object.entries(map).filter(([, g]) => g !== groupId));
      commitGroups(
        groups.filter((g) => g.id !== groupId),
        nextMap,
      );
    },
    [commitGroups],
  );

  const moveProjectToGroup = useCallback(
    (projectId: string, groupId: string | null) => {
      const { groups, map } = groupsRef.current;
      const next = moveProjectInGroupMap(groups, map, projectId, groupId);
      commitGroups(next.groups, next.map);
    },
    [commitGroups],
  );

  const moveProjectGroup = useCallback(
    (groupId: string, delta: -1 | 1) => {
      const { groups, map } = groupsRef.current;
      const i = groups.findIndex((g) => g.id === groupId);
      const j = i + delta;
      if (i < 0 || j < 0 || j >= groups.length) return;
      const next = [...groups];
      [next[i], next[j]] = [next[j]!, next[i]!];
      commitGroups(next, map);
    },
    [commitGroups],
  );

  const reorderProjectGroup = useCallback(
    (sourceGroupId: string, targetGroupId: string, position: GroupDropPosition) => {
      const { groups, map } = groupsRef.current;
      const next = reorderProjectGroups(groups, sourceGroupId, targetGroupId, position);
      if (next === groups) return;
      commitGroups(next, map);
    },
    [commitGroups],
  );

  const togglePinProject = useCallback(
    (projectId: string) => {
      const prev = pinnedRef.current;
      const next = prev.includes(projectId)
        ? prev.filter((id) => id !== projectId)
        : [projectId, ...prev];
      pinnedRef.current = next;
      setPinnedProjectIds(next);
      persistPreferences({ pinnedProjectIds: next });
    },
    [persistPreferences],
  );

  const toggleProjectGroupCollapsed = useCallback(
    (groupId: string) => {
      const { groups, map } = groupsRef.current;
      commitGroups(
        groups.map((g) => (g.id === groupId ? { ...g, isCollapsed: !g.isCollapsed } : g)),
        map,
      );
    },
    [commitGroups],
  );

  const removeProjectFromGroupsAndPins = useCallback(
    (projectId: string) => {
      if (pinnedRef.current.includes(projectId)) {
        const nextPinned = pinnedRef.current.filter((id) => id !== projectId);
        pinnedRef.current = nextPinned;
        setPinnedProjectIds(nextPinned);
        persistPreferences({ pinnedProjectIds: nextPinned });
      }
      if (groupsRef.current.map[projectId]) {
        const nextMap = { ...groupsRef.current.map };
        delete nextMap[projectId];
        groupsRef.current = { ...groupsRef.current, map: nextMap };
        setProjectGroupMap(nextMap);
        persistPreferences({ projectGroupMap: nextMap });
      }
    },
    [persistPreferences],
  );

  return {
    projectGroups,
    projectGroupMap,
    pinnedProjectIds,
    hydrateGroups,
    removeProjectFromGroupsAndPins,
    togglePinProject,
    createProjectGroup,
    renameProjectGroup,
    deleteProjectGroup,
    moveProjectToGroup,
    moveProjectGroup,
    reorderProjectGroup,
    toggleProjectGroupCollapsed,
  };
}
