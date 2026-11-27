import { ChatTurnSchema, type ChatTurn } from '@deai-studio/core';
import { z } from 'zod';

/** One conversation with the assistant about a document. */
export interface ChatThread {
  id: string;
  title: string;
  /** True once the user renamed it; auto-titling then leaves it alone. */
  hasCustomTitle?: boolean;
  createdAt: string;
  updatedAt: string;
  turns: ChatTurn[];
}

/** All conversations for one document (stored per `docKey`). */
export interface ChatBook {
  activeThreadId: string;
  threads: ChatThread[];
}

const ChatThreadSchema = z.object({
  id: z.string().min(1),
  title: z.string(),
  hasCustomTitle: z.boolean().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  turns: z.array(ChatTurnSchema),
});

export const ChatBookSchema = z.object({
  activeThreadId: z.string(),
  threads: z.array(ChatThreadSchema),
});

const DEFAULT_TITLE = '新对话';
const TITLE_MAX = 24;

export function newThreadId(): string {
  return `thr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export function createThread(turns: ChatTurn[] = [], now = new Date().toISOString()): ChatThread {
  return {
    id: newThreadId(),
    title: deriveTitle(turns) ?? DEFAULT_TITLE,
    createdAt: turns[0]?.createdAt ?? now,
    updatedAt: turns.at(-1)?.createdAt ?? now,
    turns,
  };
}

export function createBook(turns: ChatTurn[] = []): ChatBook {
  const t = createThread(turns);
  return { activeThreadId: t.id, threads: [t] };
}

/** First line of the first user message, without the attached-paragraph suffix. */
function deriveTitle(turns: ChatTurn[]): string | null {
  const first = turns.find((t) => t.role === 'user' && t.content.trim());
  if (!first) return null;
  const line = first.content
    .replace(/〔附带所选[^〕]*〕/g, '')
    .split('\n')
    .map((l) => l.trim())
    .find(Boolean);
  if (!line) return null;
  return line.length > TITLE_MAX ? `${line.slice(0, TITLE_MAX)}…` : line;
}

/**
 * Accepts the stored session (a book, or the legacy plain turn array) and returns a valid book.
 * Legacy history becomes the single first thread so nothing is lost.
 */
export function normalizeBook(
  raw: { book?: unknown; turns?: unknown } | null | undefined,
): ChatBook {
  const parsed = ChatBookSchema.safeParse(raw?.book);
  if (parsed.success && parsed.data.threads.length > 0) {
    const book = parsed.data;
    const hasActive = book.threads.some((t) => t.id === book.activeThreadId);
    return hasActive ? book : { ...book, activeThreadId: book.threads[0]!.id };
  }
  const legacy = z.array(ChatTurnSchema).safeParse(raw?.turns);
  return createBook(legacy.success ? legacy.data : []);
}

export function getActiveThread(book: ChatBook): ChatThread {
  return book.threads.find((t) => t.id === book.activeThreadId) ?? book.threads[0]!;
}

/** Replaces one thread's turns, refreshing its timestamp and automatic title. */
export function withThreadTurns(book: ChatBook, threadId: string, turns: ChatTurn[]): ChatBook {
  let found = false;
  const now = new Date().toISOString();
  const threads = book.threads.map((t) => {
    if (t.id !== threadId) return t;
    found = true;
    return {
      ...t,
      turns,
      updatedAt: now,
      title: t.hasCustomTitle ? t.title : (deriveTitle(turns) ?? t.title),
    };
  });
  if (!found) {
    // The thread was deleted while a run was still writing to it: keep the output as a new thread.
    const t = { ...createThread(turns, now), id: threadId };
    return { ...book, threads: [t, ...threads] };
  }
  return { ...book, threads };
}

/** Starts a new conversation, reusing the active one when it is still empty. */
export function withNewThread(book: ChatBook): ChatBook {
  const active = getActiveThread(book);
  if (active.turns.length === 0) return book;
  const t = createThread();
  return { activeThreadId: t.id, threads: [t, ...book.threads] };
}

export function withActiveThread(book: ChatBook, threadId: string): ChatBook {
  if (!book.threads.some((t) => t.id === threadId) || book.activeThreadId === threadId) return book;
  return { ...book, activeThreadId: threadId };
}

export function withRenamedThread(book: ChatBook, threadId: string, title: string): ChatBook {
  const clean = title.trim().slice(0, 60);
  if (!clean) return book;
  return {
    ...book,
    threads: book.threads.map((t) =>
      t.id === threadId ? { ...t, title: clean, hasCustomTitle: true } : t,
    ),
  };
}

/** Removes a thread; the book always keeps at least one (empty) conversation. */
export function withoutThread(book: ChatBook, threadId: string): ChatBook {
  const threads = book.threads.filter((t) => t.id !== threadId);
  if (threads.length === 0) return createBook();
  const activeThreadId = book.activeThreadId === threadId ? threads[0]!.id : book.activeThreadId;
  return { activeThreadId, threads };
}

/** Threads newest-first by last activity, for the history list. */
export function sortedThreads(book: ChatBook): ChatThread[] {
  return [...book.threads].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

/**
 * Splits a stored user message back into its text and the paragraphs it was scoped to
 * (the 〔附带所选 第1-3段、第5段〕 suffix written by the agent loop).
 */
export function splitScopedUserText(content: string): { text: string; nums: number[] } {
  const m = /\n*〔附带所选\s*([^〕]*)〕\s*$/.exec(content);
  if (!m) return { text: content.trim(), nums: [] };
  const nums: number[] = [];
  for (const r of m[1]!.matchAll(/第(\d+)(?:-(\d+))?段/g)) {
    const from = Number(r[1]);
    const to = Number(r[2] ?? r[1]);
    for (let n = from; n <= to && n - from < 500; n += 1) nums.push(n);
  }
  return { text: content.slice(0, m.index).trim(), nums };
}
