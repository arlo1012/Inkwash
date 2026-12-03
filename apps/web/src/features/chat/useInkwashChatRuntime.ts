import { useMemo } from 'react';
import {
  useExternalStoreRuntime,
  type AppendMessage,
  type ExternalStoreThreadData,
  type ThreadMessageLike,
} from '@assistant-ui/react';
import type { ChatTurn, ToolCallRecord } from '@inkwash/core';
import { sortedThreads, type ChatBook } from './chatThreads';

type JsonObject = { readonly [key: string]: JsonValue };
type JsonValue = string | number | boolean | null | JsonObject | readonly JsonValue[];

function parseArgs(argsJson: string): JsonObject {
  try {
    const v = JSON.parse(argsJson || '{}') as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as JsonObject) : {};
  } catch {
    return {};
  }
}

const SETTLED: ReadonlySet<ToolCallRecord['status']> = new Set(['succeeded', 'failed', 'rejected']);

type ThreadMessagePart = Exclude<ThreadMessageLike['content'], string>[number];

function toolCallToPart(tc: ToolCallRecord): ThreadMessagePart {
  return {
    type: 'tool-call',
    toolCallId: tc.id,
    toolName: tc.name,
    args: parseArgs(tc.argsJson),
    argsText: tc.argsJson,
    ...(tc.startedAt !== undefined
      ? {
          timing: {
            startedAt: tc.startedAt,
            ...(tc.completedAt !== undefined ? { completedAt: tc.completedAt } : {}),
          },
        }
      : {}),
    ...(SETTLED.has(tc.status)
      ? {
          result: [tc.error ?? tc.summary ?? '', tc.resultJson ?? ''].filter(Boolean).join('\n\n'),
          isError: tc.status !== 'succeeded',
        }
      : {}),
  };
}

export function toThreadMessage(turn: ChatTurn, isLiveTurn: boolean): ThreadMessageLike {
  const createdAt = new Date(turn.createdAt);
  if (turn.role !== 'assistant') {
    return { id: turn.id, role: turn.role, createdAt, content: turn.content };
  }
  const content: ThreadMessagePart[] = [];

  if (turn.parts && turn.parts.length > 0) {
    const toolsById = new Map<string, ToolCallRecord>();
    for (const tc of turn.toolCalls) toolsById.set(tc.id, tc);
    const emittedToolIds = new Set<string>();
    const totalParts = turn.parts.length;

    for (let i = 0; i < totalParts; i += 1) {
      const part = turn.parts[i]!;
      const isLastPart = i === totalParts - 1;
      if (part.type === 'reasoning') {
        if (!part.text.trim()) continue;
        const isStreamingReasoning = isLiveTurn && part.completedAt === undefined;
        content.push({
          type: 'reasoning',
          ...(part.id ? { id: part.id } : {}),
          text: part.text,
          ...(part.startedAt !== undefined
            ? {
                timing: {
                  startedAt: part.startedAt,
                  ...(part.completedAt !== undefined ? { completedAt: part.completedAt } : {}),
                },
              }
            : {}),
          ...(isLiveTurn
            ? { status: isStreamingReasoning ? { type: 'running' } : { type: 'complete' } }
            : {}),
        });
      } else if (part.type === 'text') {
        if (!part.text.trim()) continue;
        content.push({
          type: 'text',
          ...(part.id ? { id: part.id } : {}),
          text: part.text,
          ...(isLiveTurn && !isLastPart ? { status: { type: 'complete' } } : {}),
        });
      } else if (part.type === 'tool-call') {
        const tc = toolsById.get(part.toolCallId);
        if (!tc) continue;
        emittedToolIds.add(tc.id);
        content.push(toolCallToPart(tc));
      }
    }

    for (const tc of turn.toolCalls) {
      if (!emittedToolIds.has(tc.id)) {
        content.push(toolCallToPart(tc));
      }
    }
  } else {
    // Legacy turns persisted before chronological `parts` existed.
    if (turn.reasoning?.trim()) content.push({ type: 'reasoning', text: turn.reasoning });
    for (const tc of turn.toolCalls) {
      content.push(toolCallToPart(tc));
    }
    if (turn.content.trim()) content.push({ type: 'text', text: turn.content });
  }

  const status: ThreadMessageLike['status'] = isLiveTurn
    ? { type: 'running' }
    : turn.error
      ? {
          type: 'incomplete',
          reason: turn.error.includes('中止') ? 'cancelled' : 'error',
          error: turn.error,
        }
      : { type: 'complete', reason: 'stop' };

  return { id: turn.id, role: 'assistant', createdAt, content, status };
}

function appendText(message: AppendMessage): string {
  return message.content
    .map((p) => (p.type === 'text' ? p.text : ''))
    .join('')
    .trim();
}

export interface InkwashChatRuntimeOptions {
  turns: ChatTurn[];
  book: ChatBook;
  isRunning: boolean;
  /** Blocks sending (e.g. an engine job is running) while keeping the input usable. */
  isSendDisabled: boolean;
  onSend: (text: string) => void;
  /**
   * Re-runs from a point in the conversation: `baseTurns` is the history to keep,
   * `userText` the user message to send after it (edit or regenerate).
   */
  onRerun: (baseTurns: ChatTurn[], userText: string) => void;
  onCancel: () => void;
  onNewThread: () => void;
  onSwitchThread: (threadId: string) => void;
  onRenameThread: (threadId: string, title: string) => void;
  onDeleteThread: (threadId: string) => void;
}

/**
 * Bridges the workspace store (source of truth for turns and conversations) to an
 * assistant-ui external-store runtime. The agent loop keeps running in our own hook;
 * the runtime only renders state and forwards user intents.
 */
export function useInkwashChatRuntime(opts: InkwashChatRuntimeOptions) {
  const { turns, book, isRunning } = opts;

  const lastAssistantId = useMemo(() => {
    const last = turns.at(-1);
    return last?.role === 'assistant' ? last.id : null;
  }, [turns]);

  const threads = useMemo<ExternalStoreThreadData<'regular'>[]>(
    () =>
      sortedThreads(book).map((t) => ({
        status: 'regular',
        id: t.id,
        title: t.title,
        custom: { updatedAt: t.updatedAt, turnCount: t.turns.length },
      })),
    [book],
  );

  return useExternalStoreRuntime<ChatTurn>({
    messages: turns,
    isRunning,
    isSendDisabled: opts.isSendDisabled,
    convertMessage: (turn) => toThreadMessage(turn, isRunning && turn.id === lastAssistantId),
    onNew: (message) => {
      const text = appendText(message);
      if (text) opts.onSend(text);
      return Promise.resolve();
    },
    onEdit: (message) => {
      const text = appendText(message);
      if (!text) return Promise.resolve();
      const idx = message.parentId ? turns.findIndex((t) => t.id === message.parentId) : -1;
      opts.onRerun(turns.slice(0, idx + 1), text);
      return Promise.resolve();
    },
    onReload: (parentId) => {
      const idx = parentId ? turns.findIndex((t) => t.id === parentId) : -1;
      const parent = idx >= 0 ? turns[idx] : undefined;
      if (parent?.role === 'user') opts.onRerun(turns.slice(0, idx), parent.content);
      return Promise.resolve();
    },
    onCancel: () => {
      opts.onCancel();
      return Promise.resolve();
    },
    unstable_capabilities: { copy: true },
    adapters: {
      threadList: {
        threadId: book.activeThreadId,
        threads,
        archivedThreads: [],
        onSwitchToNewThread: () => {
          if (!isRunning) opts.onNewThread();
        },
        onSwitchToThread: (id) => {
          if (!isRunning) opts.onSwitchThread(id);
        },
        onRename: (id, title) => opts.onRenameThread(id, title),
        onDelete: (id) => {
          if (!(isRunning && id === book.activeThreadId)) opts.onDeleteThread(id);
        },
      },
    },
  });
}
