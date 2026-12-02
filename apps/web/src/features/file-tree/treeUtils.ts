import { naturalKey } from '../../infra/fs/localFs';
import type { FsNode } from '../../infra/fs/types';
import type { FileScanBadge } from '../workspace/hooks/useWorkspaceStore';

export type FileStatusFilter = 'all' | FileScanBadge;
export type FileSortMode = 'natural' | 'priority';

export interface TreeStatusCounts {
  total: number;
  warn: number;
  clean: number;
  unscanned: number;
  scanned: number;
}

export interface TreeFilterOptions {
  query?: string;
  statusFilter?: FileStatusFilter;
  fileBadges: Record<string, FileScanBadge>;
}

const NATURAL_COLLATOR = new Intl.Collator('zh-CN', {
  numeric: true,
  sensitivity: 'base',
});

const STATUS_PRIORITY: Record<FileScanBadge, number> = {
  warn: 0,
  unscanned: 1,
  clean: 2,
};

const EMPTY_DIR_PRIORITY = 3;

export function getFileBadge(
  path: string,
  fileBadges: Record<string, FileScanBadge>,
): FileScanBadge {
  return fileBadges[path] ?? 'unscanned';
}

export function compareNaturalNames(a: string, b: string): number {
  const cmp = NATURAL_COLLATOR.compare(naturalKey(a), naturalKey(b));
  if (cmp !== 0) return cmp;
  const fallback = NATURAL_COLLATOR.compare(a, b);
  if (fallback !== 0) return fallback;
  return a < b ? -1 : a > b ? 1 : 0;
}

export function countFiles(node: FsNode): number {
  if (node.kind === 'file') return 1;
  return (node.children ?? []).reduce((sum, child) => sum + countFiles(child), 0);
}

export function countTreeFiles(nodes: FsNode[]): number {
  return nodes.reduce((sum, node) => sum + countFiles(node), 0);
}

export function collectDirPaths(nodes: FsNode[], out: string[] = []): string[] {
  for (const node of nodes) {
    if (node.kind === 'dir') {
      out.push(node.path);
      if (node.children) {
        collectDirPaths(node.children, out);
      }
    }
  }
  return out;
}

export function countTreeStatuses(
  nodes: FsNode[],
  fileBadges: Record<string, FileScanBadge>,
): TreeStatusCounts {
  let warn = 0;
  let clean = 0;
  let unscanned = 0;

  const walk = (list: FsNode[]) => {
    for (const node of list) {
      if (node.kind === 'file') {
        const badge = getFileBadge(node.path, fileBadges);
        if (badge === 'warn') warn += 1;
        else if (badge === 'clean') clean += 1;
        else unscanned += 1;
      } else if (node.children) {
        walk(node.children);
      }
    }
  };

  walk(nodes);

  const scanned = warn + clean;
  return {
    total: scanned + unscanned,
    warn,
    clean,
    unscanned,
    scanned,
  };
}

export function filterTreeNodes(nodes: FsNode[], options: TreeFilterOptions): FsNode[] {
  const q = (options.query ?? '').trim().toLowerCase();
  const statusFilter = options.statusFilter ?? 'all';
  if (!q && statusFilter === 'all') return nodes;

  const walk = (list: FsNode[]): FsNode[] => {
    const out: FsNode[] = [];
    for (const node of list) {
      if (node.kind === 'file') {
        const matchesQuery =
          !q || node.name.toLowerCase().includes(q) || node.path.toLowerCase().includes(q);
        const matchesStatus =
          statusFilter === 'all' || getFileBadge(node.path, options.fileBadges) === statusFilter;
        if (matchesQuery && matchesStatus) {
          out.push(node);
        }
      } else if (node.children) {
        const sub = walk(node.children);
        if (sub.length > 0) {
          out.push({ ...node, children: sub });
        }
      }
    }
    return out;
  };

  return walk(nodes);
}

interface RankedNode {
  node: FsNode;
  priority: number;
}

function sortRanked(
  nodes: FsNode[],
  mode: FileSortMode,
  fileBadges: Record<string, FileScanBadge>,
): RankedNode[] {
  const ranked: RankedNode[] = nodes.map((node) => {
    if (node.kind === 'file') {
      return {
        node,
        priority: STATUS_PRIORITY[getFileBadge(node.path, fileBadges)],
      };
    }

    const sortedChildren = sortRanked(node.children ?? [], mode, fileBadges);
    let bestPriority = EMPTY_DIR_PRIORITY;
    for (const child of sortedChildren) {
      if (child.priority < bestPriority) {
        bestPriority = child.priority;
      }
    }
    return {
      node: {
        ...node,
        children: sortedChildren.map((child) => child.node),
      },
      priority: bestPriority,
    };
  });

  ranked.sort((a, b) => {
    if (a.node.kind !== b.node.kind) {
      return a.node.kind === 'dir' ? -1 : 1;
    }
    if (mode === 'priority' && a.priority !== b.priority) {
      return a.priority - b.priority;
    }
    const nameCmp = compareNaturalNames(a.node.name, b.node.name);
    if (nameCmp !== 0) return nameCmp;
    return compareNaturalNames(a.node.path, b.node.path);
  });

  return ranked;
}

export function sortTreeNodes(
  nodes: FsNode[],
  mode: FileSortMode,
  fileBadges: Record<string, FileScanBadge>,
): FsNode[] {
  return sortRanked(nodes, mode, fileBadges).map((entry) => entry.node);
}
