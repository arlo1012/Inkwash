import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import type { ChatTurn } from '@inkwash/core';
import { saveProjectSession } from '../../../../infra/storage/db';
import {
  createBook,
  getActiveThread,
  withActiveThread,
  withNewThread,
  withoutThread,
  withRenamedThread,
  withThreadTurns,
  type ChatBook,
} from '../../../chat/chatThreads';
import type { useLocalFsBridge } from '../useLocalFsBridge';
import type { DocBinding } from './types';

const TURN_PERSIST_THROTTLE_MS = 900;

export function useChatBookState(params: {
  fs: ReturnType<typeof useLocalFsBridge>;
  docBindingRef: MutableRefObject<Map<string, DocBinding>>;
  initial?: {
    chatDocKey: string | null;
    chatBook: ChatBook;
    bookByDoc: Map<string, ChatBook>;
  };
}) {
  const { fs, docBindingRef, initial } = params;

  const initialBook = initial?.chatBook ?? createBook();
  const initialTurns = getActiveThread(initialBook).turns;

  const [turns, setTurns] = useState<ChatTurn[]>(() => initialTurns);
  const turnsRef = useRef<ChatTurn[]>(initialTurns);
  const turnsDocRef = useRef<string | null>(initial?.chatDocKey ?? null);
  const [chatBook, setChatBook] = useState<ChatBook>(() => initialBook);
  const chatBookRef = useRef<ChatBook>(initialBook);
  /** Latest book per document key, so a run that outlives a switch still appends correctly. */
  const bookByDocRef = useRef(new Map<string, ChatBook>(initial?.bookByDoc ?? []));
  const pendingTurnsRef = useRef(new Map<string, { book: ChatBook; timer: number | null }>());

  const activeThreadIdRef = useRef<string>(chatBook.activeThreadId);
  activeThreadIdRef.current = chatBook.activeThreadId;

  const flushTurns = useCallback(
    (docKey: string) => {
      const pending = pendingTurnsRef.current.get(docKey);
      if (!pending) return;
      if (pending.timer !== null) window.clearTimeout(pending.timer);
      pendingTurnsRef.current.delete(docKey);
      const updatedAt = new Date().toISOString();
      void saveProjectSession(docKey, pending.book, updatedAt);
      const binding = docBindingRef.current.get(docKey);
      if (binding?.meta.useHiddenWorkspace) {
        void fs.writeHiddenChat(binding.meta, binding.hiddenKey, pending.book);
      }
    },
    [docBindingRef, fs],
  );

  /** Publishes a document's book to state (when open) and schedules / performs its write. */
  const commitBook = useCallback(
    (docKey: string, book: ChatBook, opts?: { live?: boolean }) => {
      bookByDocRef.current.set(docKey, book);
      if (turnsDocRef.current === docKey) {
        chatBookRef.current = book;
        setChatBook(book);
        const active = getActiveThread(book).turns;
        if (turnsRef.current !== active) {
          turnsRef.current = active;
          setTurns(active);
        }
      }
      const map = pendingTurnsRef.current;
      const prev = map.get(docKey);
      if (opts?.live) {
        if (prev) prev.book = book;
        else {
          const timer = window.setTimeout(() => flushTurns(docKey), TURN_PERSIST_THROTTLE_MS);
          map.set(docKey, { book, timer });
        }
        return;
      }
      map.set(docKey, { book, timer: prev?.timer ?? null });
      flushTurns(docKey);
    },
    [flushTurns],
  );

  const bookFor = useCallback(
    (docKey: string): ChatBook =>
      bookByDocRef.current.get(docKey) ??
      (turnsDocRef.current === docKey ? chatBookRef.current : createBook()),
    [],
  );

  const getPendingBook = useCallback(
    (docKey: string): ChatBook | undefined => pendingTurnsRef.current.get(docKey)?.book,
    [],
  );

  /** Writes one conversation's turns (the agent passes the thread it started in). */
  const persistTurns = useCallback(
    (docKey: string, threadId: string, nextTurns: ChatTurn[], opts?: { live?: boolean }) => {
      commitBook(docKey, withThreadTurns(bookFor(docKey), threadId, nextTurns), opts);
    },
    [bookFor, commitBook],
  );

  const updateOpenBook = useCallback(
    (update: (book: ChatBook) => ChatBook) => {
      const docKey = turnsDocRef.current;
      if (!docKey) return;
      const cur = bookFor(docKey);
      const next = update(cur);
      if (next !== cur) commitBook(docKey, next);
    },
    [bookFor, commitBook],
  );

  const newChatThread = useCallback(() => updateOpenBook(withNewThread), [updateOpenBook]);
  const switchChatThread = useCallback(
    (threadId: string) => updateOpenBook((b) => withActiveThread(b, threadId)),
    [updateOpenBook],
  );
  const renameChatThread = useCallback(
    (threadId: string, title: string) =>
      updateOpenBook((b) => withRenamedThread(b, threadId, title)),
    [updateOpenBook],
  );
  const deleteChatThread = useCallback(
    (threadId: string) => updateOpenBook((b) => withoutThread(b, threadId)),
    [updateOpenBook],
  );

  const resetOpenChat = useCallback((docKey: string | null, book: ChatBook) => {
    turnsDocRef.current = docKey;
    chatBookRef.current = book;
    setChatBook(book);
    const active = getActiveThread(book).turns;
    turnsRef.current = active;
    setTurns(active);
    if (docKey) bookByDocRef.current.set(docKey, book);
  }, []);

  const flushAllTurns = useCallback(() => {
    for (const key of [...pendingTurnsRef.current.keys()]) flushTurns(key);
  }, [flushTurns]);

  useEffect(() => {
    window.addEventListener('pagehide', flushAllTurns);
    return () => {
      window.removeEventListener('pagehide', flushAllTurns);
      flushAllTurns();
    };
  }, [flushAllTurns]);

  return {
    turns,
    turnsRef,
    turnsDocRef,
    chatBook,
    bookByDocRef,
    activeThreadIdRef,
    bookFor,
    getPendingBook,
    persistTurns,
    resetOpenChat,
    newChatThread,
    switchChatThread,
    renameChatThread,
    deleteChatThread,
  };
}
