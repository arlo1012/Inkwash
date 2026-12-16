import { commitRevision, type ParagraphRange, type WorkspaceProject } from '@inkwash/core';
import { GatewayApiError, waitForEngineReady } from '../../../../infra/api/gateway';

export interface EnginePatchSegment extends ParagraphRange {
  repairNotes?: string;
  advisoryNotes?: string;
  sourceReference?: string;
}

export interface InkwashActionResult {
  ok: boolean;
  summary: string;
  notes: string;
  revisionId: string | null;
  /** Set when the document moved on while the job ran and the result was saved on a side branch. */
  forkedBranch?: string;
  /** Set when an ineffective rewrite was preserved on a candidate branch without advancing HEAD. */
  candidateBranch?: string;
}

export type BusyKind = 'warming' | 'scan' | 'patch' | 'rewrite';

export const BUSY_LABELS: Record<BusyKind, string> = {
  warming: '引擎冷却唤醒中',
  scan: '正在体检全文',
  patch: '引擎正在定点精修所选段落',
  rewrite: '引擎正在精修',
};

export interface EngineActionContext {
  projectRef: { current: WorkspaceProject | null };
  mutateDocument: (
    docId: string,
    updater: (latest: WorkspaceProject) => WorkspaceProject | null,
  ) => Promise<boolean>;
  setCompareBaseId: (id: string) => void;
  setCompareTargetId: (id: string) => void;
  selectedModelId?: string;
  onBillingChanged?: () => void;
  resolveProject: (targetDocId?: string) => Promise<WorkspaceProject>;
  assertEngineAuth: () => void;
  handleEngineAuthError: (err: unknown) => never;
  createManagedController: (externalSignal?: AbortSignal) => {
    controller: AbortController;
    release: () => void;
  };
  track: <T>(kind: BusyKind, fn: () => Promise<T>) => Promise<T>;
  runWithWarmupRetry: <T>(fn: () => Promise<T>, signal?: AbortSignal) => Promise<T>;
}

/**
 * Always commits onto a new side branch without advancing the active branch's HEAD.
 * Caps branches sharing `prefix` at `maxBranches` (pruning oldest non-active branches)
 * so repeated candidate runs never clutter the branch sidebar.
 */
export function commitToSideBranch(
  latest: WorkspaceProject,
  baseRevisionId: string,
  params: Parameters<typeof commitRevision>[1],
  options?: { prefix?: string; maxBranches?: number },
): { project: WorkspaceProject; revisionId: string; branchName: string } {
  const base = latest.revisions[baseRevisionId];
  if (!base) throw new Error('原始版本已不存在，结果无法保存');
  const prefix = options?.prefix ?? '引擎候选';
  const maxBranches = Math.max(1, options?.maxBranches ?? 3);

  // Prune oldest non-active branches under the same prefix before allocating the new one.
  const prefixRe = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}(?:-\\d+)?$`, 'u');
  const existingSamePrefix = latest.branches
    .filter((b) => b.name !== latest.currentBranch && prefixRe.test(b.name))
    .sort((a, b) => Date.parse(a.updatedAt) - Date.parse(b.updatedAt));
  const dropCount = Math.max(0, existingSamePrefix.length - (maxBranches - 1));
  const toDrop = new Set(existingSamePrefix.slice(0, dropCount).map((b) => b.name));
  const keptBranches = toDrop.size
    ? latest.branches.filter((b) => !toDrop.has(b.name))
    : latest.branches;

  let name = prefix;
  let i = 2;
  while (keptBranches.some((b) => b.name === name)) name = `${prefix}-${i++}`;
  const now = new Date().toISOString();
  const temp: WorkspaceProject = {
    ...latest,
    currentBranch: name,
    headRevisionId: baseRevisionId,
    branches: [
      ...keptBranches,
      { name, headRevisionId: baseRevisionId, createdAt: now, updatedAt: now },
    ],
  };
  const c = commitRevision(temp, params);
  return {
    project: {
      ...c.project,
      currentBranch: latest.currentBranch,
      headRevisionId: latest.headRevisionId,
    },
    revisionId: c.revision.id,
    branchName: name,
  };
}

/**
 * Commits a job result onto the revision it was computed from (W01):
 * - base is still HEAD → normal commit;
 * - base is no longer HEAD → commit on a new side branch, HEAD and the author's newer
 *   work stay untouched.
 */
export function commitOnBase(
  latest: WorkspaceProject,
  baseRevisionId: string,
  params: Parameters<typeof commitRevision>[1],
): { project: WorkspaceProject; revisionId: string; forkedBranch?: string } {
  if (latest.headRevisionId === baseRevisionId) {
    const c = commitRevision(latest, params);
    return { project: c.project, revisionId: c.revision.id };
  }
  const side = commitToSideBranch(latest, baseRevisionId, params, {
    prefix: '引擎结果',
    maxBranches: 10,
  });
  return {
    project: side.project,
    revisionId: side.revisionId,
    forkedBranch: side.branchName,
  };
}

/**
 * Executes an engine call and, if the gateway replies with `503 ENGINE_WARMING`,
 * waits for the single-flight health check via `/api/inkwash/health?async=true`
 * and retries once automatically.
 */
export async function executeWithWarmupRetry<T>(params: {
  fn: () => Promise<T>;
  signal?: AbortSignal;
  selectedModelId?: string;
  track: <R>(kind: BusyKind, run: () => Promise<R>) => Promise<R>;
  onNotice?: (message: string, uniqueId?: string) => void;
}): Promise<T> {
  const { fn, signal, selectedModelId, track, onNotice } = params;
  try {
    return await fn();
  } catch (err) {
    if (err instanceof GatewayApiError && err.status === 503 && err.code === 'ENGINE_WARMING') {
      onNotice?.('引擎冷却唤醒中，正在等待健康检测就绪…', 'engine-warming');
      await track('warming', () =>
        waitForEngineReady({
          modelId: selectedModelId,
          signal,
          initialDelayMs: err.retryAfterMs ?? 3000,
        }),
      );
      onNotice?.('引擎已就绪，正在自动继续执行…', 'engine-warming');
      return await fn();
    }
    throw err;
  }
}

export function normalizeEngineError(err: unknown, onRequireLogin?: () => void): never {
  if (err instanceof GatewayApiError && err.status === 401) {
    onRequireLogin?.();
  }
  if (err instanceof GatewayApiError && err.status === 503 && err.code === 'ENGINE_COOLDOWN') {
    const waitSec = err.retryAfterMs ? Math.max(1, Math.ceil(err.retryAfterMs / 1000)) : 20;
    throw new GatewayApiError(
      `引擎健康检测失败，冷却退避中，请约 ${waitSec} 秒后重试`,
      503,
      'ENGINE_COOLDOWN',
      { retryAfterMs: err.retryAfterMs, state: err.state },
    );
  }
  throw err;
}
