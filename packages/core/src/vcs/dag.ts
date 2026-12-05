import type { InkwashPolicyConfig, FidelityDiff, ScanReport } from '../schemas/inkwash.js';
import type { RevisionActor, RevisionNode, WorkspaceProject } from '../schemas/vcs.js';
import { parseParagraphs } from '../inkwash/paragraphs.js';
import { defaultInkwashPolicy } from '../inkwash/presets.js';
import { computeTextSimilarity } from '../inkwash/quality.js';

function shortHashFromSeed(seed: string): string {
  // Deterministic 7-char hex hash (FNV-1a 32-bit) suitable for compact Git-like commit IDs
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0').slice(0, 7);
}

export function createId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function createWorkspaceProject(params: {
  id?: string;
  projectId?: string;
  relativePath?: string | null;
  title: string;
  initialContent: string;
  policy?: InkwashPolicyConfig;
  hasPolicyOverride?: boolean;
  knownEntities?: string[];
  fileEntities?: string[];
  lastSyncedContentHash?: string | null;
  lastSyncedAt?: string | null;
}): WorkspaceProject {
  const now = new Date().toISOString();
  const projectId = params.id ?? createId('proj');
  const revId = createId('rev');
  const content = params.initialContent;
  const paragraphs = parseParagraphs(content);
  const policy = params.policy ?? defaultInkwashPolicy('all-green', 'engine-auto');

  const rootRev: RevisionNode = {
    id: revId,
    shortHash: shortHashFromSeed(`${projectId}:${revId}:${content.length}`),
    parentId: null,
    branch: 'main',
    actor: 'user',
    message: '初始原稿',
    content,
    charCount: content.length,
    paragraphCount: paragraphs.length,
    modeSnapshot: {
      inkwashMode: policy.inkwashMode,
      targetLevel: policy.targetLevel,
      attempt: 0,
    },
    linkedTurnId: null,
    scanReport: null,
    fidelityDiff: null,
    similarityFromParent: null,
    warnings: [],
    createdAt: now,
  };

  return {
    id: projectId,
    // Display titles obey the storage limit without splitting a UTF-16 surrogate pair.
    title:
      params.title
        .trim()
        .slice(0, 160)
        .replace(/[\uD800-\uDBFF]$/u, '') || '未命名文章',
    ...(params.projectId ? { projectId: params.projectId } : {}),
    ...(params.relativePath !== undefined ? { relativePath: params.relativePath } : {}),
    currentBranch: 'main',
    headRevisionId: revId,
    branches: [
      {
        name: 'main',
        headRevisionId: revId,
        createdAt: now,
        updatedAt: now,
      },
    ],
    revisions: { [revId]: rootRev },
    policy,
    hasPolicyOverride: params.hasPolicyOverride ?? false,
    knownEntities: params.knownEntities ?? [],
    fileEntities: params.fileEntities ?? [],
    notes: [],
    ...(params.lastSyncedContentHash !== undefined
      ? { lastSyncedContentHash: params.lastSyncedContentHash }
      : {}),
    ...(params.lastSyncedAt !== undefined ? { lastSyncedAt: params.lastSyncedAt } : {}),
    createdAt: now,
    updatedAt: now,
  };
}

/** Checks references and topology before imported history can replace stored data. */
export function validateProjectDag(project: WorkspaceProject): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  const entries = Object.entries(project.revisions);
  const hasRevision = (id: string) => Object.hasOwn(project.revisions, id);
  let roots = 0;
  for (const [key, revision] of entries) {
    if (key !== revision.id) errors.push(`版本键与节点 ID 不一致：${key} / ${revision.id}`);
    if (revision.parentId === null) roots += 1;
    else if (!hasRevision(revision.parentId))
      errors.push(`版本 ${key} 的父节点不存在：${revision.parentId}`);
  }
  if (roots !== 1) errors.push(`历史必须恰好包含一个根节点，当前为 ${roots} 个`);
  if (!hasRevision(project.headRevisionId))
    errors.push(`当前 HEAD 不存在：${project.headRevisionId}`);

  const branchNames = new Set<string>();
  for (const branch of project.branches) {
    if (branchNames.has(branch.name)) errors.push(`分支名重复：${branch.name}`);
    branchNames.add(branch.name);
    if (!hasRevision(branch.headRevisionId))
      errors.push(`分支 ${branch.name} 的尖端不存在：${branch.headRevisionId}`);
  }
  if (!branchNames.has(project.currentBranch))
    errors.push(`当前分支不存在：${project.currentBranch}`);

  const colors = new Map<string, 'visiting' | 'done'>();
  for (const [key] of entries) {
    if (colors.has(key)) continue;
    const path: string[] = [];
    let cursor: string | null = key;
    while (cursor !== null && hasRevision(cursor) && !colors.has(cursor)) {
      colors.set(cursor, 'visiting');
      path.push(cursor);
      cursor = project.revisions[cursor]!.parentId;
    }
    if (cursor !== null && colors.get(cursor) === 'visiting')
      errors.push(`历史存在循环父引用：${cursor}`);
    for (const id of path) colors.set(id, 'done');
  }
  return { ok: errors.length === 0, errors };
}

function getOwnRevision(project: WorkspaceProject, revisionId: string): RevisionNode | undefined {
  return Object.hasOwn(project.revisions, revisionId) ? project.revisions[revisionId] : undefined;
}

export function getHeadRevision(project: WorkspaceProject): RevisionNode {
  const head = getOwnRevision(project, project.headRevisionId);
  if (!head) {
    throw new Error(`找不到当前工作节点 ${project.headRevisionId}`);
  }
  return head;
}

export function commitRevision(
  project: WorkspaceProject,
  params: {
    content: string;
    actor: RevisionActor;
    message: string;
    linkedTurnId?: string | null;
    scanReport?: ScanReport | null;
    fidelityDiff?: FidelityDiff | null;
    warnings?: string[];
    attempt?: number;
  },
): { project: WorkspaceProject; revision: RevisionNode; forkedBranch?: string } {
  const parent = getHeadRevision(project);
  const parentMs = Date.parse(parent.createdAt);
  const now = new Date(
    Number.isFinite(parentMs) ? Math.max(Date.now(), parentMs + 1) : Date.now(),
  ).toISOString();
  const activeBranch = project.branches.find((branch) => branch.name === project.currentBranch);
  if (!activeBranch) {
    throw new Error(`当前分支不存在：${project.currentBranch}`);
  }
  let forkedBranch: string | undefined;
  if (activeBranch.headRevisionId !== parent.id) {
    let suffix = 1;
    do {
      const ending = `-分叉-${suffix}`;
      forkedBranch = `${activeBranch.name.slice(0, 60 - ending.length)}${ending}`;
      suffix += 1;
    } while (project.branches.some((branch) => branch.name === forkedBranch));
    project = {
      ...project,
      currentBranch: forkedBranch,
      branches: [
        ...project.branches,
        {
          name: forkedBranch,
          headRevisionId: parent.id,
          createdAt: now,
          updatedAt: now,
        },
      ],
    };
  }
  const content = params.content;
  const revId = createId('rev');
  const paragraphs = parseParagraphs(content);
  const similarity = computeTextSimilarity(parent.content, content);

  const revision: RevisionNode = {
    id: revId,
    shortHash: shortHashFromSeed(`${parent.id}:${revId}:${content.slice(0, 64)}`),
    parentId: parent.id,
    branch: project.currentBranch,
    actor: params.actor,
    message: params.message.slice(0, 300),
    content,
    charCount: content.length,
    paragraphCount: paragraphs.length,
    modeSnapshot: {
      inkwashMode: project.policy.inkwashMode,
      targetLevel: project.policy.targetLevel,
      attempt: params.attempt ?? parent.modeSnapshot?.attempt ?? 0,
    },
    linkedTurnId: params.linkedTurnId ?? null,
    scanReport: params.scanReport ?? null,
    fidelityDiff: params.fidelityDiff ?? null,
    similarityFromParent: similarity,
    warnings: params.warnings ?? [],
    createdAt: now,
  };

  const branches = project.branches.map((b) =>
    b.name === project.currentBranch ? { ...b, headRevisionId: revId, updatedAt: now } : b,
  );

  return {
    revision,
    ...(forkedBranch ? { forkedBranch } : {}),
    project: {
      ...project,
      headRevisionId: revId,
      branches,
      revisions: {
        ...project.revisions,
        [revId]: revision,
      },
      updatedAt: now,
    },
  };
}

export function attachScanToRevision(
  project: WorkspaceProject,
  revisionId: string,
  scanReport: ScanReport,
): WorkspaceProject {
  const target = getOwnRevision(project, revisionId);
  if (!target) return project;
  return {
    ...project,
    revisions: {
      ...project.revisions,
      [revisionId]: {
        ...target,
        scanReport,
        modeSnapshot: {
          inkwashMode: scanReport.routing.policy.inkwashMode,
          targetLevel: scanReport.routing.policy.targetLevel,
          attempt: scanReport.routing.policy.attempt,
        },
      },
    },
    updatedAt: new Date().toISOString(),
  };
}

export function checkoutBranch(project: WorkspaceProject, branchName: string): WorkspaceProject {
  const branch = project.branches.find((b) => b.name === branchName);
  if (!branch) {
    throw new Error(`分支不存在：${branchName}`);
  }
  return {
    ...project,
    currentBranch: branch.name,
    headRevisionId: branch.headRevisionId,
    updatedAt: new Date().toISOString(),
  };
}

export function checkoutRevision(project: WorkspaceProject, revisionId: string): WorkspaceProject {
  const rev = getOwnRevision(project, revisionId);
  if (!rev) {
    throw new Error(`版本节点不存在：${revisionId}`);
  }
  // Imported history may retain nodes from a branch whose reference was removed.
  const matchingBranch =
    project.branches.find(
      (b) => b.name === project.currentBranch && b.headRevisionId === revisionId,
    ) ?? project.branches.find((b) => b.headRevisionId === revisionId);
  return {
    ...project,
    currentBranch:
      matchingBranch?.name ??
      project.branches.find((branch) => branch.name === rev.branch)?.name ??
      project.currentBranch,
    headRevisionId: revisionId,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Hard-resets the document to `revisionId` along its ancestor chain, pruning all
 * newer descendants and candidate branches outside that lineage.
 */
export function resetToRevision(
  project: WorkspaceProject,
  revisionId: string,
): { project: WorkspaceProject; removedCount: number } {
  const target = getOwnRevision(project, revisionId);
  if (!target) {
    throw new Error(`版本节点不存在：${revisionId}`);
  }
  const lineage = getRevisionLineage(project, revisionId);
  const keptRevisions: Record<string, RevisionNode> = {};
  for (const node of lineage) {
    keptRevisions[node.id] = node.branch === 'main' ? node : { ...node, branch: 'main' };
  }
  const removedCount = Math.max(0, Object.keys(project.revisions).length - lineage.length);
  const now = new Date().toISOString();
  const mainCreatedAt =
    project.branches.find((b) => b.name === 'main')?.createdAt ?? target.createdAt;
  return {
    removedCount,
    project: {
      ...project,
      currentBranch: 'main',
      headRevisionId: revisionId,
      branches: [
        {
          name: 'main',
          headRevisionId: revisionId,
          createdAt: mainCreatedAt,
          updatedAt: now,
        },
      ],
      revisions: keptRevisions,
      updatedAt: now,
    },
  };
}

export function createBranchFromRevision(
  project: WorkspaceProject,
  fromRevisionId: string,
  branchName: string,
): WorkspaceProject {
  const cleanName = branchName.trim().replace(/[^\w\u4e00-\u9fa5\-/]/gu, '-');
  if (!cleanName || cleanName.length > 60) {
    throw new Error('分支名称须为 1–60 个字符');
  }
  if (project.branches.some((b) => b.name === cleanName)) {
    throw new Error(`分支名已存在：${cleanName}`);
  }
  if (!getOwnRevision(project, fromRevisionId)) {
    throw new Error(`基线版本不存在：${fromRevisionId}`);
  }
  const now = new Date().toISOString();
  return {
    ...project,
    currentBranch: cleanName,
    headRevisionId: fromRevisionId,
    branches: [
      ...project.branches,
      {
        name: cleanName,
        headRevisionId: fromRevisionId,
        createdAt: now,
        updatedAt: now,
      },
    ],
    updatedAt: now,
  };
}

export function getRootRevision(project: WorkspaceProject): RevisionNode {
  const all = Object.values(project.revisions);
  const root = all.find((r) => r.parentId === null);
  return root ?? getHeadRevision(project);
}

/**
 * Returns chronological ancestor chain from root v0 to target revisionId (inclusive).
 */
export function getRevisionLineage(project: WorkspaceProject, revisionId: string): RevisionNode[] {
  const chain: RevisionNode[] = [];
  const visited = new Set<string>();
  let cursor: RevisionNode | undefined = getOwnRevision(project, revisionId);
  while (cursor && !visited.has(cursor.id)) {
    visited.add(cursor.id);
    chain.push(cursor);
    cursor = cursor.parentId ? getOwnRevision(project, cursor.parentId) : undefined;
  }
  return chain.reverse();
}

export interface CommitGraphRow {
  revision: RevisionNode;
  lane: number;
  parentLane: number | null;
  branchHeads: string[];
  isHead: boolean;
}

/**
 * Computes deterministic swimlane coordinates (newest first) for rendering a Git-like
 * commit graph SVG alongside the revision history list.
 */
export function computeCommitGraphLayout(project: WorkspaceProject): CommitGraphRow[] {
  const all = Object.values(project.revisions).sort(
    (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt),
  );

  const branchOrder = new Map<string, number>();
  branchOrder.set('main', 0);
  let nextLane = 1;
  for (const b of project.branches) {
    if (!branchOrder.has(b.name)) {
      branchOrder.set(b.name, nextLane);
      nextLane += 1;
    }
  }
  for (const r of all) {
    if (!branchOrder.has(r.branch)) {
      branchOrder.set(r.branch, nextLane);
      nextLane += 1;
    }
  }

  const headsByRev = new Map<string, string[]>();
  for (const b of project.branches) {
    const list = headsByRev.get(b.headRevisionId) ?? [];
    list.push(b.name);
    headsByRev.set(b.headRevisionId, list);
  }

  return all.map((revision) => {
    const lane = branchOrder.get(revision.branch) ?? 0;
    const parent = revision.parentId ? getOwnRevision(project, revision.parentId) : undefined;
    const parentLane = parent ? (branchOrder.get(parent.branch) ?? 0) : null;
    return {
      revision,
      lane,
      parentLane,
      branchHeads: headsByRev.get(revision.id) ?? [],
      isHead: revision.id === project.headRevisionId,
    };
  });
}
