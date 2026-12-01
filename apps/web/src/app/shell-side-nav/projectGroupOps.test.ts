import { describe, expect, it } from 'vitest';
import { createProjectMeta } from '@deai-studio/core';
import type { ProjectGroup } from '../../infra/storage/db';
import {
  filterProjectsByQuery,
  formatArchiveDateLabel,
  formatRelativeTime,
  groupProjectsByDate,
  moveProjectInGroupMap,
  reorderProjectGroups,
  resolveGroupDropPosition,
  sliceGroupMembers,
  sortProjectsByRecent,
} from './projectGroupOps';

const SAMPLE_GROUPS: ProjectGroup[] = [
  { id: 'g1', name: '长篇' },
  { id: 'g2', name: '短篇' },
  { id: 'g3', name: '草稿', isCollapsed: true },
];

describe('reorderProjectGroups', () => {
  it('moves a group before an earlier target group', () => {
    const next = reorderProjectGroups(SAMPLE_GROUPS, 'g3', 'g1', 'before');
    expect(next.map((g) => g.id)).toEqual(['g3', 'g1', 'g2']);
  });

  it('moves a group after a later target group', () => {
    const next = reorderProjectGroups(SAMPLE_GROUPS, 'g1', 'g2', 'after');
    expect(next.map((g) => g.id)).toEqual(['g2', 'g1', 'g3']);
  });

  it('moves a middle group before the first group', () => {
    const next = reorderProjectGroups(SAMPLE_GROUPS, 'g2', 'g1', 'before');
    expect(next.map((g) => g.id)).toEqual(['g2', 'g1', 'g3']);
  });

  it('returns the same array reference on no-op moves', () => {
    expect(reorderProjectGroups(SAMPLE_GROUPS, 'g1', 'g2', 'before')).toBe(SAMPLE_GROUPS);
    expect(reorderProjectGroups(SAMPLE_GROUPS, 'g1', 'g1', 'after')).toBe(SAMPLE_GROUPS);
    expect(reorderProjectGroups(SAMPLE_GROUPS, 'missing', 'g1', 'before')).toBe(SAMPLE_GROUPS);
  });
});

describe('resolveGroupDropPosition', () => {
  it('snaps directly adjacent targets to the effective non-no-op side', () => {
    expect(resolveGroupDropPosition(SAMPLE_GROUPS, 'g1', 'g2', 0.1)).toBe('after');
    expect(resolveGroupDropPosition(SAMPLE_GROUPS, 'g2', 'g1', 0.9)).toBe('before');
  });

  it('uses pointer midpoint for non-adjacent groups', () => {
    expect(resolveGroupDropPosition(SAMPLE_GROUPS, 'g1', 'g3', 0.25)).toBe('before');
    expect(resolveGroupDropPosition(SAMPLE_GROUPS, 'g1', 'g3', 0.75)).toBe('after');
  });

  it('returns null when source and target match or do not exist', () => {
    expect(resolveGroupDropPosition(SAMPLE_GROUPS, 'g2', 'g2', 0.5)).toBeNull();
    expect(resolveGroupDropPosition(SAMPLE_GROUPS, 'x', 'g2', 0.5)).toBeNull();
  });
});

describe('moveProjectInGroupMap', () => {
  it('moves a project into a collapsed group and auto-expands that group', () => {
    const result = moveProjectInGroupMap(SAMPLE_GROUPS, {}, 'p1', 'g3');
    expect(result.map).toEqual({ p1: 'g3' });
    expect(result.groups.find((g) => g.id === 'g3')?.isCollapsed).toBe(false);
  });

  it('keeps groups reference untouched when moving into an already expanded group', () => {
    const result = moveProjectInGroupMap(SAMPLE_GROUPS, {}, 'p1', 'g1');
    expect(result.map).toEqual({ p1: 'g1' });
    expect(result.groups).toBe(SAMPLE_GROUPS);
  });

  it('removes the group mapping when moving a project to ungrouped', () => {
    const result = moveProjectInGroupMap(SAMPLE_GROUPS, { p1: 'g1', p2: 'g2' }, 'p1', null);
    expect(result.map).toEqual({ p2: 'g2' });
    expect(result.groups).toBe(SAMPLE_GROUPS);
  });
});

describe('formatRelativeTime', () => {
  const now = Date.parse('2026-11-28T12:00:00.000Z');

  it('formats minutes, hours, yesterday, days, and dates compactly', () => {
    expect(formatRelativeTime('2026-11-28T11:59:40.000Z', now)).toBe('刚刚');
    expect(formatRelativeTime('2026-11-28T11:55:00.000Z', now)).toBe('5m');
    expect(formatRelativeTime('2026-11-28T09:00:00.000Z', now)).toBe('3h');
    expect(formatRelativeTime('2026-11-27T10:00:00.000Z', now)).toBe('昨天');
    expect(formatRelativeTime('2026-11-24T12:00:00.000Z', now)).toBe('4d');
    expect(formatRelativeTime('2026-10-05T12:00:00.000Z', now)).toBe('10/5');
    expect(formatRelativeTime('2025-08-01T12:00:00.000Z', now)).toBe('25/8');
  });
});

describe('formatArchiveDateLabel & groupProjectsByDate', () => {
  const now = new Date(2026, 10, 28, 15, 0, 0).getTime();

  it('formats today, yesterday, current year, and previous year labels', () => {
    expect(formatArchiveDateLabel('2026-11-28', now)).toBe('今天');
    expect(formatArchiveDateLabel('2026-11-27', now)).toBe('昨天');
    expect(formatArchiveDateLabel('2026-11-20', now)).toBe('11月20日');
    expect(formatArchiveDateLabel('2025-12-03', now)).toBe('2025年12月3日');
  });

  it('archives temporary items by creation date newest first', () => {
    const a = {
      ...createProjectMeta({ title: '今天早些', sourceType: 'manual' }),
      createdAt: new Date(2026, 10, 28, 9, 0, 0).toISOString(),
      updatedAt: new Date(2026, 10, 28, 9, 30, 0).toISOString(),
    };
    const b = {
      ...createProjectMeta({ title: '今天最新', sourceType: 'manual' }),
      createdAt: new Date(2026, 10, 28, 14, 0, 0).toISOString(),
      updatedAt: new Date(2026, 10, 28, 14, 30, 0).toISOString(),
    };
    const c = {
      ...createProjectMeta({ title: '昨天临时', sourceType: 'manual' }),
      createdAt: new Date(2026, 10, 27, 18, 0, 0).toISOString(),
      updatedAt: new Date(2026, 10, 27, 18, 0, 0).toISOString(),
    };

    const grouped = groupProjectsByDate([c, a, b], now);
    expect(grouped.map((g) => g.label)).toEqual(['今天', '昨天']);
    expect(grouped[0]!.items.map((p) => p.title)).toEqual(['今天最新', '今天早些']);
    expect(grouped[1]!.items.map((p) => p.title)).toEqual(['昨天临时']);
  });
});

describe('sortProjectsByRecent & filterProjectsByQuery', () => {
  const p1 = {
    ...createProjectMeta({ title: '旧文稿', sourceType: 'manual' }),
    updatedAt: '2026-11-01T00:00:00.000Z',
  };
  const p2 = {
    ...createProjectMeta({ title: '小说目录', sourceType: 'folder', sourceLabel: 'my-novel' }),
    updatedAt: '2026-11-28T01:00:00.000Z',
  };
  const p3 = {
    ...createProjectMeta({ title: '近期草稿', sourceType: 'manual' }),
    updatedAt: '2026-11-20T00:00:00.000Z',
  };

  it('sorts most recently updated projects first', () => {
    expect(sortProjectsByRecent([p1, p2, p3]).map((p) => p.title)).toEqual([
      '小说目录',
      '近期草稿',
      '旧文稿',
    ]);
  });

  it('matches query against title and sourceLabel case-insensitively', () => {
    expect(filterProjectsByQuery([p1, p2, p3], 'MY-NOVEL').map((p) => p.title)).toEqual([
      '小说目录',
    ]);
    expect(filterProjectsByQuery([p1, p2, p3], '草稿').map((p) => p.title)).toEqual(['近期草稿']);
  });
});

describe('sliceGroupMembers', () => {
  const items = Array.from({ length: 7 }, (_, i) =>
    createProjectMeta({ title: `文稿 ${i + 1}`, sourceType: 'manual' }),
  );

  it('limits visible items to 5 by default and keeps active item visible if past the fold', () => {
    const res1 = sliceGroupMembers(items, items[0]!.id, false, 5);
    expect(res1.visible).toHaveLength(5);
    expect(res1.hiddenCount).toBe(2);

    const active = items[6]!;
    const res2 = sliceGroupMembers(items, active.id, false, 5);
    expect(res2.visible).toHaveLength(5);
    expect(res2.visible.some((p) => p.id === active.id)).toBe(true);
    expect(res2.hiddenCount).toBe(2);
  });

  it('returns all items when showAll is true', () => {
    const res = sliceGroupMembers(items, items[0]!.id, true, 5);
    expect(res.visible).toHaveLength(7);
    expect(res.hiddenCount).toBe(0);
  });
});
