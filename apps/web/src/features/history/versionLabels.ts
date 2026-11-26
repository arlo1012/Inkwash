import {
  DISK_VIRTUAL_REVISION_ID,
  type RevisionNode,
  type WorkspaceProject,
} from '@deai-studio/core';

/**
 * Assigns human-readable sequential version numbers (v1, v2, v3...) sorted oldest-first.
 */
export function buildVersionNumberMap(project: WorkspaceProject): Map<string, number> {
  const ordered = Object.values(project.revisions).sort(
    (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt),
  );
  const map = new Map<string, number>();
  ordered.forEach((rev, idx) => {
    map.set(rev.id, idx + 1);
  });
  return map;
}

/**
 * Returns a clean linear list of revisions sorted newest-first.
 */
export function listLinearRevisions(project: WorkspaceProject): RevisionNode[] {
  return Object.values(project.revisions).sort(
    (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt),
  );
}

/**
 * Formats a concise human-readable version tag (`v1`, `v2`, or `磁盘文件`).
 */
export function formatVersionTag(
  rev: Pick<RevisionNode, 'id'>,
  versionMap: Map<string, number>,
): string {
  if (rev.id === DISK_VIRTUAL_REVISION_ID) return '磁盘文件';
  const num = versionMap.get(rev.id);
  return num ? `v${num}` : 'v1';
}

export function formatRevisionOptionLabel(
  rev: RevisionNode,
  versionMap: Map<string, number>,
): string {
  const tag = formatVersionTag(rev, versionMap);
  const msg = rev.message.length > 26 ? `${rev.message.slice(0, 26)}…` : rev.message;
  return `${tag} · ${msg}`;
}
