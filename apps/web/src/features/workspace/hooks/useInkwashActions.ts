import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ScanReport, WorkspaceProject } from '@inkwash/core';
import { GatewayApiError } from '../../../infra/api/gateway';
import { loadDocumentVcsDetailed } from '../../../infra/storage/db';
import {
  BUSY_LABELS,
  commitOnBase,
  commitToSideBranch,
  executeWithWarmupRetry,
  normalizeEngineError,
  type BusyKind,
  type EngineActionContext,
  type EnginePatchSegment,
  type InkwashActionResult,
} from './inkwash/warming';
import { runScanAction, type ScanActionOptions } from './inkwash/scan';
import { runSurgicalPatchAction, type SurgicalPatchOptions } from './inkwash/surgical';
import { runRewriteAction, type RewriteActionOptions } from './inkwash/rewrite';

export { commitOnBase, commitToSideBranch, type EnginePatchSegment, type InkwashActionResult };

export function useInkwashActions(params: {
  projectRef: { current: WorkspaceProject | null };
  mutateDocument: (
    docId: string,
    updater: (latest: WorkspaceProject) => WorkspaceProject | null,
  ) => Promise<boolean>;
  setCompareBaseId: (id: string) => void;
  setCompareTargetId: (id: string) => void;
  selectedModelId?: string;
  authRequired?: boolean;
  isAuthenticated?: boolean;
  onRequireLogin?: () => void;
  onNotice?: (message: string, uniqueId?: string) => void;
  onBillingChanged?: () => void;
}) {
  const {
    projectRef,
    mutateDocument,
    setCompareBaseId,
    setCompareTargetId,
    selectedModelId,
    authRequired = false,
    isAuthenticated = true,
    onRequireLogin,
    onNotice,
    onBillingChanged,
  } = params;
  const [busy, setBusy] = useState<BusyKind[]>([]);
  const busyRef = useRef<BusyKind[]>([]);
  const activeControllersRef = useRef(new Set<AbortController>());

  useEffect(() => {
    const controllers = activeControllersRef.current;
    return () => {
      for (const ctrl of controllers) {
        ctrl.abort();
      }
      controllers.clear();
    };
  }, []);

  const assertEngineAuth = useCallback(() => {
    if (authRequired && !isAuthenticated) {
      onRequireLogin?.();
      throw new GatewayApiError('请先登录后再执行检测或精修', 401, 'AUTH_REQUIRED');
    }
  }, [authRequired, isAuthenticated, onRequireLogin]);

  const handleEngineAuthError = useCallback(
    (err: unknown): never => normalizeEngineError(err, onRequireLogin),
    [onRequireLogin],
  );

  const track = useCallback(async <T>(kind: BusyKind, fn: () => Promise<T>): Promise<T> => {
    busyRef.current = [...busyRef.current, kind];
    setBusy(busyRef.current);
    try {
      return await fn();
    } finally {
      const idx = busyRef.current.indexOf(kind);
      busyRef.current = busyRef.current.filter((_, i) => i !== idx);
      setBusy(busyRef.current);
    }
  }, []);

  const runWithWarmupRetry = useCallback(
    <T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> =>
      executeWithWarmupRetry({ fn, signal, selectedModelId, track, onNotice }),
    [onNotice, selectedModelId, track],
  );

  const createManagedController = useCallback((externalSignal?: AbortSignal) => {
    const controller = new AbortController();
    activeControllersRef.current.add(controller);
    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
      if (externalSignal.aborted) {
        controller.abort();
      } else {
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }
    const release = () => {
      activeControllersRef.current.delete(controller);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    };
    return { controller, release };
  }, []);

  const resolveProject = useCallback(
    async (targetDocId?: string): Promise<WorkspaceProject> => {
      const current = projectRef.current;
      if (!targetDocId) {
        if (!current) throw new Error('未加载当前项目');
        return current;
      }
      if (current && current.id === targetDocId) return current;
      const loaded = await loadDocumentVcsDetailed(targetDocId);
      if (loaded.status !== 'ok') throw new Error('目标文稿已不存在或无法读取');
      return loaded.doc;
    },
    [projectRef],
  );

  const ctx = useMemo<EngineActionContext>(
    () => ({
      projectRef,
      mutateDocument,
      setCompareBaseId,
      setCompareTargetId,
      selectedModelId,
      onBillingChanged,
      resolveProject,
      assertEngineAuth,
      handleEngineAuthError,
      createManagedController,
      track,
      runWithWarmupRetry,
    }),
    [
      assertEngineAuth,
      createManagedController,
      handleEngineAuthError,
      mutateDocument,
      onBillingChanged,
      projectRef,
      resolveProject,
      runWithWarmupRetry,
      selectedModelId,
      setCompareBaseId,
      setCompareTargetId,
      track,
    ],
  );

  const executeScan = useCallback(
    (options?: ScanActionOptions): Promise<ScanReport> => runScanAction(ctx, options),
    [ctx],
  );

  const executeEnginePatch = useCallback(
    (ranges: EnginePatchSegment[], options?: SurgicalPatchOptions): Promise<InkwashActionResult> =>
      runSurgicalPatchAction(ctx, ranges, options),
    [ctx],
  );

  const executeEngineRewrite = useCallback(
    (options?: RewriteActionOptions): Promise<InkwashActionResult> =>
      runRewriteAction(ctx, options),
    [ctx],
  );

  const isEngineBusy = busy.length > 0;
  const busyLabel = busy.length ? BUSY_LABELS[busy[busy.length - 1]!] : null;

  return {
    isEngineBusy,
    busyLabel,
    executeScan,
    executeEnginePatch,
    executeEngineRewrite,
  };
}
