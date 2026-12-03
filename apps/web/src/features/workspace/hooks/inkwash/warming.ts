import { commitRevision, type ParagraphRange, type WorkspaceProject } from '@inkwash/core';
import { GatewayApiError, waitForEngineReady } from '../../../../infra/api/gateway';

export interface EnginePatchSegment extends ParagraphRange {
  repairNotes?: string;
  sourceReference?: string;
}

export interface InkwashActionResult {
  ok: boolean;
  summary: string;
  notes: string;
  revisionId: string | null;
  /** Set when the document moved on while the job ran and the result was saved on a side branch. */
  forkedBranch?: string;
}

export type BusyKind = 'warming' | 'scan' | 'patch' | 'rewrite';

export const BUSY_LABELS: Record<BusyKind, string> = {
  warming: '引擎冷却唤醒中',
  scan: '正在体检全文',
  patch: '引擎正在定点精修所选段落',
  rewrite: '引擎正在整章精修',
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
  const base = latest.revisions[baseRevisionId];
  if (!base) throw new Error('原始版本已不存在，结果无法保存');
  let name = '引擎结果';
  let i = 2;
  while (latest.branches.some((b) => b.name === name)) name = `引擎结果-${i++}`;
  const now = new Date().toISOString();
  const temp: WorkspaceProject = {
    ...latest,
    currentBranch: name,
    headRevisionId: baseRevisionId,
    branches: [
      ...latest.branches,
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
    forkedBranch: name,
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
