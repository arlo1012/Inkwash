import { describe, expect, it } from 'vitest';
import type { FsNode } from '../../infra/fs/types';
import type { FileScanBadge } from '../workspace/hooks/useWorkspaceStore';
import {
  collectDirPaths,
  compareNaturalNames,
  countFiles,
  countTreeFiles,
  countTreeStatuses,
  filterTreeNodes,
  sortTreeNodes,
} from './treeUtils';

function fileNode(name: string, path = name): FsNode {
  return { kind: 'file', name, path };
}

function dirNode(name: string, path: string, children: FsNode[]): FsNode {
  return { kind: 'dir', name, path, children };
}

describe('treeUtils', () => {
  describe('compareNaturalNames', () => {
    it('sorts Chinese chapter numbers naturally (第2章 before 第10章)', () => {
      const names = ['第10章.md', '第2章.md', '第1章.md', '第20章.md', '第3章.md'];
      const sorted = [...names].sort(compareNaturalNames);
      expect(sorted).toEqual(['第1章.md', '第2章.md', '第3章.md', '第10章.md', '第20章.md']);
    });

    it('sorts Chinese character numerals naturally (第二章 before 第十章 before 第一百零五章)', () => {
      const names = [
        '第一百零五章.md',
        '第十章.md',
        '第二章.md',
        '第一章.md',
        '第二十章.md',
        '第十二章.md',
      ];
      const sorted = [...names].sort(compareNaturalNames);
      expect(sorted).toEqual([
        '第一章.md',
        '第二章.md',
        '第十章.md',
        '第十二章.md',
        '第二十章.md',
        '第一百零五章.md',
      ]);
    });

    it('sorts ASCII numbers naturally and breaks case-only ties deterministically', () => {
      const names = ['ch10.md', 'ch2.md', 'Ch1.md', 'ch1.md'];
      const sorted = [...names].sort(compareNaturalNames);
      expect(sorted).toEqual(['Ch1.md', 'ch1.md', 'ch2.md', 'ch10.md']);
    });
  });

  describe('counts and directory collection', () => {
    const sampleTree: FsNode[] = [
      dirNode('vol1', 'vol1', [
        fileNode('第1章.md', 'vol1/第1章.md'),
        dirNode('extra', 'vol1/extra', [fileNode('番外.txt', 'vol1/extra/番外.txt')]),
      ]),
      fileNode('序章.md', '序章.md'),
      fileNode('后记.md', '后记.md'),
    ];

    it('counts files and collects nested directory paths', () => {
      expect(countTreeFiles(sampleTree)).toBe(4);
      expect(countFiles(sampleTree[0]!)).toBe(2);
      expect(collectDirPaths(sampleTree)).toEqual(['vol1', 'vol1/extra']);
      expect(collectDirPaths([fileNode('a.md')])).toEqual([]);
    });

    it('counts statuses across nested trees and defaults missing badges to unscanned', () => {
      const badges: Record<string, FileScanBadge> = {
        'vol1/第1章.md': 'warn',
        '序章.md': 'clean',
        'vol1/extra/番外.txt': 'warn',
      };
      expect(countTreeStatuses(sampleTree, badges)).toEqual({
        total: 4,
        warn: 2,
        clean: 1,
        unscanned: 1,
        scanned: 3,
      });
    });

    it('reports zero scanned when no files have badges', () => {
      expect(countTreeStatuses(sampleTree, {})).toEqual({
        total: 4,
        warn: 0,
        clean: 0,
        unscanned: 4,
        scanned: 0,
      });
    });
  });

  describe('filterTreeNodes', () => {
    const tree: FsNode[] = [
      dirNode('第一卷', '第一卷', [
        fileNode('第1章.md', '第一卷/第1章.md'),
        fileNode('第2章.md', '第一卷/第2章.md'),
      ]),
      dirNode('第二卷', '第二卷', [fileNode('第10章.md', '第二卷/第10章.md')]),
      fileNode('notes.txt', 'notes.txt'),
    ];
    const badges: Record<string, FileScanBadge> = {
      '第一卷/第1章.md': 'clean',
      '第一卷/第2章.md': 'warn',
      'notes.txt': 'clean',
    };

    it('returns the original reference when neither query nor status filter is active', () => {
      expect(filterTreeNodes(tree, { query: '   ', statusFilter: 'all', fileBadges: badges })).toBe(
        tree,
      );
    });

    it('filters by query against file name or relative path and prunes empty folders', () => {
      const byName = filterTreeNodes(tree, { query: '第10章', fileBadges: badges });
      expect(byName.map((n) => n.path)).toEqual(['第二卷']);
      expect(byName[0]?.children?.map((n) => n.path)).toEqual(['第二卷/第10章.md']);

      const byDirPath = filterTreeNodes(tree, { query: '第一卷', fileBadges: badges });
      expect(byDirPath.map((n) => n.path)).toEqual(['第一卷']);
      expect(byDirPath[0]?.children?.map((n) => n.name)).toEqual(['第1章.md', '第2章.md']);
    });

    it('filters by status (warn, clean, unscanned)', () => {
      const warnOnly = filterTreeNodes(tree, { statusFilter: 'warn', fileBadges: badges });
      expect(warnOnly.map((n) => n.path)).toEqual(['第一卷']);
      expect(warnOnly[0]?.children?.map((n) => n.path)).toEqual(['第一卷/第2章.md']);

      const unscannedOnly = filterTreeNodes(tree, {
        statusFilter: 'unscanned',
        fileBadges: badges,
      });
      expect(unscannedOnly.map((n) => n.path)).toEqual(['第二卷']);
      expect(unscannedOnly[0]?.children?.map((n) => n.path)).toEqual(['第二卷/第10章.md']);

      const cleanOnly = filterTreeNodes(tree, { statusFilter: 'clean', fileBadges: badges });
      expect(cleanOnly.map((n) => n.path)).toEqual(['第一卷', 'notes.txt']);
      expect(cleanOnly[0]?.children?.map((n) => n.path)).toEqual(['第一卷/第1章.md']);
    });

    it('combines query and status filter without mutating input nodes', () => {
      const originalFirstDirCount = tree[0]?.children?.length;
      const combined = filterTreeNodes(tree, {
        query: '第一卷',
        statusFilter: 'warn',
        fileBadges: badges,
      });
      expect(combined.map((n) => n.path)).toEqual(['第一卷']);
      expect(combined[0]?.children?.map((n) => n.path)).toEqual(['第一卷/第2章.md']);
      expect(tree[0]?.children?.length).toBe(originalFirstDirCount);
    });
  });

  describe('sortTreeNodes', () => {
    it('sorts naturally with folders before files at every level without mutating input', () => {
      const input: FsNode[] = [
        fileNode('第10章.md'),
        fileNode('第2章.md'),
        dirNode('卷10', '卷10', [
          fileNode('第12章.md', '卷10/第12章.md'),
          fileNode('第3章.md', '卷10/第3章.md'),
        ]),
        dirNode('卷2', '卷2', [fileNode('第1章.md', '卷2/第1章.md')]),
      ];

      const sorted = sortTreeNodes(input, 'natural', {});

      expect(sorted.map((n) => n.name)).toEqual(['卷2', '卷10', '第2章.md', '第10章.md']);
      expect(sorted[1]?.children?.map((n) => n.name)).toEqual(['第3章.md', '第12章.md']);
      // Input remains untouched.
      expect(input.map((n) => n.name)).toEqual(['第10章.md', '第2章.md', '卷10', '卷2']);
    });

    it('sorts priority mode as warn -> unscanned -> clean then natural name', () => {
      const input: FsNode[] = [
        fileNode('第1章.md'),
        fileNode('第10章.md'),
        fileNode('第2章.md'),
        fileNode('第3章.md'),
        fileNode('第11章.md'),
      ];
      const badges: Record<string, FileScanBadge> = {
        '第1章.md': 'clean',
        '第2章.md': 'warn',
        '第10章.md': 'warn',
        '第3章.md': 'clean',
        // 第11章.md intentionally unscanned
      };

      const sorted = sortTreeNodes(input, 'priority', badges);

      expect(sorted.map((n) => n.name)).toEqual([
        '第2章.md',
        '第10章.md',
        '第11章.md',
        '第1章.md',
        '第3章.md',
      ]);
    });

    it('keeps folders before files in priority mode and surfaces folders containing warn files', () => {
      const input: FsNode[] = [
        fileNode('root-warn.md'),
        dirNode('卷1', '卷1', [fileNode('第1章.md', '卷1/第1章.md')]),
        dirNode('卷2', '卷2', [fileNode('第2章.md', '卷2/第2章.md')]),
        dirNode('卷3', '卷3', [
          fileNode('第10章.md', '卷3/第10章.md'),
          fileNode('第2章.md', '卷3/第2章.md'),
        ]),
        dirNode('空目录', '空目录', []),
      ];
      const badges: Record<string, FileScanBadge> = {
        'root-warn.md': 'warn',
        '卷1/第1章.md': 'clean',
        // 卷2/第2章.md unscanned
        '卷3/第10章.md': 'warn',
        '卷3/第2章.md': 'clean',
      };

      const sorted = sortTreeNodes(input, 'priority', badges);

      expect(sorted.map((n) => n.name)).toEqual(['卷3', '卷2', '卷1', '空目录', 'root-warn.md']);
      expect(sorted[0]?.children?.map((n) => n.name)).toEqual(['第10章.md', '第2章.md']);
    });
  });
});
