import type { ChatTurn, ToolCallRecord } from '@inkwash/core';

type JsonObject = { readonly [key: string]: JsonValue };
type JsonValue = string | number | boolean | null | JsonObject | readonly JsonValue[];

export type NativeThreadPart =
  | {
      type: 'reasoning';
      id?: string;
      text: string;
      timing?: { startedAt: number; completedAt?: number };
      status?: { type: 'running' | 'complete' };
    }
  | {
      type: 'text';
      id?: string;
      text: string;
      status?: { type: 'complete' };
    }
  | {
      type: 'tool-call';
      toolCallId: string;
      toolName: ToolCallRecord['name'];
      args: JsonObject;
      argsText: string;
      timing?: { startedAt: number; completedAt?: number };
      result?: string;
      isError?: boolean;
    };

export interface NativeThreadMessage {
  id: string;
  role: ChatTurn['role'];
  createdAt: Date;
  content: string | readonly NativeThreadPart[];
  status?:
    | { type: 'running' }
    | { type: 'complete'; reason: 'stop' }
    | { type: 'incomplete'; reason: 'cancelled' | 'error'; error: string };
}

function parseArgs(argsJson: string): JsonObject {
  try {
    const v = JSON.parse(argsJson || '{}') as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as JsonObject) : {};
  } catch {
    return {};
  }
}

const SETTLED: ReadonlySet<ToolCallRecord['status']> = new Set(['succeeded', 'failed', 'rejected']);

function toolCallToPart(tc: ToolCallRecord): NativeThreadPart {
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

export function toThreadMessage(turn: ChatTurn, isLiveTurn: boolean): NativeThreadMessage {
  const createdAt = new Date(turn.createdAt);
  if (turn.role !== 'assistant') {
    return { id: turn.id, role: turn.role, createdAt, content: turn.content };
  }
  const content: NativeThreadPart[] = [];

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
      if (!emittedToolIds.has(tc.id)) content.push(toolCallToPart(tc));
    }
  } else {
    if (turn.reasoning?.trim()) content.push({ type: 'reasoning', text: turn.reasoning });
    for (const tc of turn.toolCalls) content.push(toolCallToPart(tc));
    if (turn.content.trim()) content.push({ type: 'text', text: turn.content });
  }

  const status: NativeThreadMessage['status'] = isLiveTurn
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
