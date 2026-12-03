import { useCallback, useEffect, useRef, useState } from 'react';
import { getHeadRevision, runAgentTurn, type ChatTurn, type WorkspaceProject } from '@inkwash/core';
import { loadDocumentVcsDetailed } from '../../../infra/storage/db';
import { useApprovalQueue } from './agent/approvalQueue';
import { buildScopedTurnInput, createScopeTracker, mapRangesToHead } from './agent/scope';
import { createAgentToolExecutor } from './agent/toolExecutor';
import { buildFailedTurn, isAgentAbortError } from './agent/turnLifecycle';
import type { AgentSendOptions, AgentToolRuntime, UseAgentLoopParams } from './agent/types';

export { mapRangesToHead };
export type { AgentSendOptions };

export function useAgentLoop(params: UseAgentLoopParams) {
  const {
    projectRef,
    turnsRef,
    activeThreadIdRef,
    profiles,
    activeProfileId,
    executionMode,
    executionModeRef,
    maxLoopSteps,
    persistProject,
    mutateDocument,
    persistTurns,
    setCompareBaseId,
    setCompareTargetId,
    changeExecutionMode,
    executeScan,
    executeEngineRewrite,
    executeEnginePatch,
    handleGatewayError,
    onOpenProviderSettings,
    onErrorToast,
  } = params;

  const [isAgentRunning, setIsAgentRunning] = useState(false);
  const runningRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const {
    pendingApproval,
    requestApproval,
    resolveApproval,
    cancelPendingApproval,
    clearApproval,
  } = useApprovalQueue(changeExecutionMode);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, []);

  const sendAgentMessage = useCallback(
    async (text: string, opts?: AgentSendOptions) => {
      const proj = projectRef.current;
      if (!proj || runningRef.current) return;

      const activeProfile = profiles.find((p) => p.id === activeProfileId) ?? profiles[0];
      if (!activeProfile) {
        onOpenProviderSettings();
        return;
      }

      const docKey = proj.id;
      let latestScopedDoc: WorkspaceProject = proj;

      const resolveScopedDoc = async (): Promise<WorkspaceProject | null> => {
        const active = projectRef.current;
        if (active && active.id === docKey) {
          latestScopedDoc = active;
          return active;
        }
        const loaded = await loadDocumentVcsDetailed(docKey);
        if (loaded.status === 'ok') {
          latestScopedDoc = loaded.doc;
          return loaded.doc;
        }
        return null;
      };

      const applyScopedMutation = async (
        updater: (latest: WorkspaceProject) => WorkspaceProject | null,
      ): Promise<boolean> => {
        if (mutateDocument) {
          return mutateDocument(docKey, (latest) => {
            const next = updater(latest);
            if (next) latestScopedDoc = next;
            return next;
          });
        }
        const cur = await resolveScopedDoc();
        if (!cur) return false;
        const next = updater(cur);
        if (!next || next === cur) return true;
        latestScopedDoc = next;
        return persistProject(next);
      };

      const headAtSend = getHeadRevision(proj);
      const { initialScope, modelMessage, userTurn } = buildScopedTurnInput(
        headAtSend.id,
        text,
        opts,
      );
      const scopeTracker = createScopeTracker(initialScope);

      const threadId = activeThreadIdRef.current;
      const prevTurns = opts?.baseTurns ?? turnsRef.current ?? [];
      const baseTurns = [...prevTurns, userTurn];
      persistTurns(docKey, threadId, baseTurns);

      const controller = new AbortController();
      abortRef.current = controller;
      runningRef.current = true;
      setIsAgentRunning(true);

      let currentAssistantTurnId = '';
      let lastLiveTurn: ChatTurn | null = null;

      const toolRuntime: AgentToolRuntime = {
        docKey,
        signal: controller.signal,
        getCurrentTurnId: () => currentAssistantTurnId,
        getLatestScopedDoc: () => latestScopedDoc,
        resolveScopedDoc,
        applyScopedMutation,
        ...scopeTracker,
        selectRevisionDiff: (baseId, targetId) => {
          if (projectRef.current?.id === docKey) {
            setCompareBaseId(baseId);
            setCompareTargetId(targetId);
          }
        },
        executeScan,
        executeEngineRewrite,
        executeEnginePatch,
        handleGatewayError,
      };
      const executor = createAgentToolExecutor(toolRuntime);

      try {
        const finalTurn = await runAgentTurn({
          profile: activeProfile,
          getProject: () => {
            const active = projectRef.current;
            if (active && active.id === docKey) {
              latestScopedDoc = active;
            }
            return latestScopedDoc;
          },
          history: prevTurns,
          userMessage: modelMessage,
          executionMode,
          getExecutionMode: () => executionModeRef.current ?? executionMode,
          scope: initialScope,
          maxLoopSteps,
          executor,
          signal: controller.signal,
          requestApproval,
          onTurnUpdate: (liveTurn) => {
            currentAssistantTurnId = liveTurn.id;
            lastLiveTurn = liveTurn;
            persistTurns(docKey, threadId, [...baseTurns, liveTurn], { live: true });
          },
        });
        persistTurns(docKey, threadId, [...baseTurns, finalTurn]);
      } catch (err) {
        const aborted = isAgentAbortError(err, controller.signal);
        const msg = aborted
          ? '已手动中止本轮执行'
          : err instanceof Error
            ? err.message
            : String(err);
        const failedTurn = buildFailedTurn({
          liveTurn: lastLiveTurn,
          fallbackId: currentAssistantTurnId,
          message: msg,
        });
        persistTurns(docKey, threadId, [...baseTurns, failedTurn]);
        if (!aborted) onErrorToast(msg);
      } finally {
        runningRef.current = false;
        setIsAgentRunning(false);
        clearApproval();
        abortRef.current = null;
      }
    },
    [
      activeProfileId,
      activeThreadIdRef,
      clearApproval,
      executeEnginePatch,
      executeEngineRewrite,
      executeScan,
      executionMode,
      executionModeRef,
      handleGatewayError,
      maxLoopSteps,
      mutateDocument,
      onErrorToast,
      onOpenProviderSettings,
      persistProject,
      persistTurns,
      profiles,
      projectRef,
      requestApproval,
      setCompareBaseId,
      setCompareTargetId,
      turnsRef,
    ],
  );

  const stopAgent = useCallback(() => {
    cancelPendingApproval('用户中止了本轮任务');
    abortRef.current?.abort();
  }, [cancelPendingApproval]);

  return {
    isAgentRunning,
    pendingApproval,
    sendAgentMessage,
    stopAgent,
    resolveApproval,
  };
}
