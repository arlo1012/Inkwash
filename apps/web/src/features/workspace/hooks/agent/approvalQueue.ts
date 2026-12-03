import { useCallback, useEffect, useRef, useState } from 'react';
import type { AgentExecutionMode, ApprovalDecision, ToolCallRecord } from '@inkwash/core';

/**
 * Manages step-mode human approval prompts for mutating / GPU agent tool calls.
 * Cleans up any pending promise automatically on unmount or explicit cancellation.
 */
export function useApprovalQueue(changeExecutionMode: (mode: AgentExecutionMode) => void) {
  const [pendingApproval, setPendingApproval] = useState<ToolCallRecord | null>(null);
  const resolverRef = useRef<((decision: ApprovalDecision) => void) | null>(null);

  useEffect(() => {
    return () => {
      if (resolverRef.current) {
        resolverRef.current({ approved: false, userNote: '组件已卸载，任务已中止' });
        resolverRef.current = null;
      }
    };
  }, []);

  const requestApproval = useCallback(
    (toolCall: ToolCallRecord) =>
      new Promise<ApprovalDecision>((resolve) => {
        resolverRef.current = resolve;
        setPendingApproval(toolCall);
      }),
    [],
  );

  const resolveApproval = useCallback(
    (decision: ApprovalDecision) => {
      const resolver = resolverRef.current;
      resolverRef.current = null;
      setPendingApproval(null);
      if (decision.switchToAuto) {
        changeExecutionMode('auto');
      }
      resolver?.(decision);
    },
    [changeExecutionMode],
  );

  const cancelPendingApproval = useCallback((userNote: string) => {
    if (resolverRef.current) {
      resolverRef.current({ approved: false, userNote });
      resolverRef.current = null;
      setPendingApproval(null);
    }
  }, []);

  const clearApproval = useCallback(() => {
    setPendingApproval(null);
    resolverRef.current = null;
  }, []);

  return {
    pendingApproval,
    requestApproval,
    resolveApproval,
    cancelPendingApproval,
    clearApproval,
  };
}
