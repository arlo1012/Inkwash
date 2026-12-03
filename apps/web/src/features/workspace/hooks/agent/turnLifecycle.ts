import type { ChatTurn } from '@inkwash/core';
import { isAbortError } from '../../../../shared/async';

export function isAgentAbortError(err: unknown, signal?: AbortSignal): boolean {
  return Boolean(signal?.aborted || isAbortError(err));
}

/**
 * Preserves everything already streamed in a turn while marking open reasoning blocks
 * and in-flight tool calls settled with the failure or abort reason.
 */
export function buildFailedTurn(params: {
  liveTurn: ChatTurn | null;
  fallbackId: string;
  message: string;
  settledAt?: number;
}): ChatTurn {
  const { liveTurn, fallbackId, message, settledAt = Date.now() } = params;
  if (!liveTurn) {
    return {
      id: fallbackId || `err_${Date.now().toString(36)}`,
      role: 'assistant',
      content: '',
      error: message,
      parts: [],
      toolCalls: [],
      linkedRevisionIds: [],
      createdAt: new Date().toISOString(),
    };
  }
  return {
    ...liveTurn,
    error: message,
    parts: liveTurn.parts?.map((p) =>
      p.type === 'reasoning' && p.completedAt === undefined ? { ...p, completedAt: settledAt } : p,
    ),
    toolCalls: liveTurn.toolCalls.map((tc) =>
      tc.status === 'running' || tc.status === 'pending' || tc.status === 'awaiting_approval'
        ? {
            ...tc,
            status: 'failed' as const,
            error: tc.error ?? message,
            completedAt: tc.completedAt ?? settledAt,
          }
        : tc,
    ),
  };
}
