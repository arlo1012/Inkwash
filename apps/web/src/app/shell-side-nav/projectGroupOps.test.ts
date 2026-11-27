import { describe, expect, it } from 'vitest';
import type { ProjectGroup } from '../../infra/storage/db';
import {
  moveProjectInGroupMap,
  reorderProjectGroups,
  resolveGroupDropPosition,
} from './projectGroupOps';

const SAMPLE_GROUPS: ProjectGroup[] = [
  { id: 'g1', name: '论文' },
  { id: 'g2', name: '小说', isCollapsed: true },
  { id: 'g3', name: '技术专栏' },
];

describe('reorderProjectGroups', () => {
  it('moves an earlier group after a later group', () => {
    const next = reorderProjectGroups(SAMPLE_GROUPS, 'g1', 'g2', 'after');
    expect(next.map((g) => g.id)).toEqual(['g2', 'g1', 'g3']);
    // Original array is never mutated.
    expect(SAMPLE_GROUPS.map((g) => g.id)).toEqual(['g1', 'g2', 'g3']);
  });

  it('moves a later group before an earlier group', () => {
    const next = reorderProjectGroups(SAMPLE_GROUPS, 'g3', 'g1', 'before');
    expect(next.map((g) => g.id)).toEqual(['g3', 'g1', 'g2']);
  });

  it('moves first group to the very end', () => {
    const next = reorderProjectGroups(SAMPLE_GROUPS, 'g1', 'g3', 'after');
    expect(next.map((g) => g.id)).toEqual(['g2', 'g3', 'g1']);
  });

  it('returns the same array reference for no-op or invalid moves', () => {
    expect(reorderProjectGroups(SAMPLE_GROUPS, 'g1', 'g1', 'before')).toBe(SAMPLE_GROUPS);
    expect(reorderProjectGroups(SAMPLE_GROUPS, 'g1', 'g2', 'before')).toBe(SAMPLE_GROUPS);
    expect(reorderProjectGroups(SAMPLE_GROUPS, 'g2', 'g1', 'after')).toBe(SAMPLE_GROUPS);
    expect(reorderProjectGroups(SAMPLE_GROUPS, 'missing', 'g1', 'before')).toBe(SAMPLE_GROUPS);
    expect(reorderProjectGroups(SAMPLE_GROUPS, 'g1', 'missing', 'after')).toBe(SAMPLE_GROUPS);
  });
});

describe('resolveGroupDropPosition', () => {
  it('snaps directly adjacent targets to the effective side', () => {
    // g1 is right above g2: dragging g1 onto g2 always targets after g2.
    expect(resolveGroupDropPosition(SAMPLE_GROUPS, 'g1', 'g2', 0.1)).toBe('after');
    expect(resolveGroupDropPosition(SAMPLE_GROUPS, 'g1', 'g2', 0.9)).toBe('after');
    // g2 is right below g1: dragging g2 onto g1 always targets before g1.
    expect(resolveGroupDropPosition(SAMPLE_GROUPS, 'g2', 'g1', 0.1)).toBe('before');
    expect(resolveGroupDropPosition(SAMPLE_GROUPS, 'g2', 'g1', 0.9)).toBe('before');
  });

  it('uses vertical midpoint for non-adjacent groups', () => {
    expect(resolveGroupDropPosition(SAMPLE_GROUPS, 'g1', 'g3', 0.25)).toBe('before');
    expect(resolveGroupDropPosition(SAMPLE_GROUPS, 'g1', 'g3', 0.75)).toBe('after');
    expect(resolveGroupDropPosition(SAMPLE_GROUPS, 'g3', 'g1', 0.49)).toBe('before');
    expect(resolveGroupDropPosition(SAMPLE_GROUPS, 'g3', 'g1', 0.5)).toBe('after');
  });

  it('returns null for self or missing group ids', () => {
    expect(resolveGroupDropPosition(SAMPLE_GROUPS, 'g2', 'g2', 0.5)).toBeNull();
    expect(resolveGroupDropPosition(SAMPLE_GROUPS, 'unknown', 'g2', 0.5)).toBeNull();
  });
});

describe('moveProjectInGroupMap', () => {
  it('moves a project into an expanded group without changing group state', () => {
    const result = moveProjectInGroupMap(SAMPLE_GROUPS, {}, 'p1', 'g1');
    expect(result.map).toEqual({ p1: 'g1' });
    expect(result.groups).toBe(SAMPLE_GROUPS);
  });

  it('auto-expands a collapsed target group when a project is moved into it', () => {
    const result = moveProjectInGroupMap(SAMPLE_GROUPS, { p1: 'g1' }, 'p1', 'g2');
    expect(result.map).toEqual({ p1: 'g2' });
    expect(result.groups.find((g) => g.id === 'g2')?.isCollapsed).toBe(false);
    // Original groups untouched.
    expect(SAMPLE_GROUPS.find((g) => g.id === 'g2')?.isCollapsed).toBe(true);
  });

  it('removes the mapping when moving a project to ungrouped (null) or unknown group', () => {
    const ungrouped = moveProjectInGroupMap(SAMPLE_GROUPS, { p1: 'g1', p2: 'g3' }, 'p1', null);
    expect(ungrouped.map).toEqual({ p2: 'g3' });
    expect(ungrouped.groups).toBe(SAMPLE_GROUPS);

    const unknown = moveProjectInGroupMap(SAMPLE_GROUPS, { p1: 'g1' }, 'p1', 'nonexistent');
    expect(unknown.map).toEqual({});
  });
});
