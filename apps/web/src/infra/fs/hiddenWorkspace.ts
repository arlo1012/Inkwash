import {
  ChatTurnSchema,
  HiddenWorkspaceConfigSchema,
  hiddenDocStorageId,
  WorkspaceProjectSchema,
  type HiddenWorkspaceConfig,
  type WorkspaceProject,
} from '@deai-studio/core';
import { z } from 'zod';
import { queryHandlePermission } from './localFs';
import { getActiveThread, normalizeBook, type ChatBook } from '../../features/chat/chatThreads';
import type { FsDirectoryHandle } from './types';

async function readJsonFromDir(dir: FsDirectoryHandle, segments: string[]): Promise<unknown> {
  let cursor = dir;
  for (let i = 0; i < segments.length - 1; i += 1) {
    cursor = await cursor.getDirectoryHandle(segments[i]!, { create: false });
  }
  const fh = await cursor.getFileHandle(segments[segments.length - 1]!, { create: false });
  const file = await fh.getFile();
  const text = await file.text();
  return JSON.parse(text) as unknown;
}

async function writeJsonToDir(
  dir: FsDirectoryHandle,
  segments: string[],
  payload: unknown,
): Promise<void> {
  const perm = await queryHandlePermission(dir, 'readwrite');
  if (perm !== 'granted') return;

  let cursor = dir;
  for (let i = 0; i < segments.length - 1; i += 1) {
    cursor = await cursor.getDirectoryHandle(segments[i]!, { create: true });
  }
  const fh = await cursor.getFileHandle(segments[segments.length - 1]!, { create: true });
  const writable = await fh.createWritable();
  await writable.write(JSON.stringify(payload, null, 2) + '\n');
  await writable.close();
}

/**
 * Persistence engine for optional relative hidden workspace directory (default `.deai-studio/`).
 * Stores:
 *  - `.deai-studio/project.json` (shared policy, shared entities, extension filters, sync mode)
 *  - `.deai-studio/docs/<docSlug>/vcs.json` (isolated per-file Git DAG, scans, fidelity diffs)
 *  - `.deai-studio/docs/<docSlug>/chat.json` (isolated per-file AI chat history)
 */
export async function loadHiddenProjectConfig(
  rootDir: FsDirectoryHandle,
  hiddenDirName = '.deai-studio',
): Promise<HiddenWorkspaceConfig | null> {
  try {
    const raw = await readJsonFromDir(rootDir, [hiddenDirName, 'project.json']);
    const parsed = HiddenWorkspaceConfigSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function saveHiddenProjectConfig(
  rootDir: FsDirectoryHandle,
  config: HiddenWorkspaceConfig,
  hiddenDirName = '.deai-studio',
): Promise<void> {
  try {
    await writeJsonToDir(rootDir, [hiddenDirName, 'project.json'], config);
  } catch {
    // Non-fatal: IndexedDB remains authoritative fallback if disk permission is revoked
  }
}

export async function loadHiddenDocumentVcs(
  rootDir: FsDirectoryHandle,
  relativePath: string,
  hiddenDirName = '.deai-studio',
): Promise<WorkspaceProject | null> {
  try {
    const slug = hiddenDocStorageId(relativePath);
    const raw = await readJsonFromDir(rootDir, [hiddenDirName, 'docs', slug, 'vcs.json']);
    const parsed = WorkspaceProjectSchema.safeParse(raw);
    if (!parsed.success) {
      // Never let a later save overwrite an unreadable history: keep a copy next to it (W06).
      await writeJsonToDir(
        rootDir,
        [hiddenDirName, 'docs', slug, `vcs.invalid-${Date.now()}.json`],
        raw,
      ).catch(() => undefined);
      return null;
    }
    return parsed.data;
  } catch {
    return null;
  }
}

export async function saveHiddenDocumentVcs(
  rootDir: FsDirectoryHandle,
  relativePath: string,
  doc: WorkspaceProject,
  hiddenDirName = '.deai-studio',
): Promise<void> {
  try {
    const slug = hiddenDocStorageId(relativePath);
    await writeJsonToDir(rootDir, [hiddenDirName, 'docs', slug, 'vcs.json'], doc);
  } catch {
    // Non-fatal fallback
  }
}

export interface HiddenChatRecord {
  book: ChatBook;
  updatedAt: string | null;
}

export async function loadHiddenDocumentChat(
  rootDir: FsDirectoryHandle,
  relativePath: string,
  hiddenDirName = '.deai-studio',
): Promise<HiddenChatRecord | null> {
  try {
    const slug = hiddenDocStorageId(relativePath);
    const raw = await readJsonFromDir(rootDir, [hiddenDirName, 'docs', slug, 'chat.json']);
    // v1 stored a bare array; v2 { updatedAt, turns } (W15); v3 adds `book` with every conversation.
    if (Array.isArray(raw)) {
      const parsed = z.array(ChatTurnSchema).safeParse(raw);
      return parsed.success
        ? { book: normalizeBook({ turns: parsed.data }), updatedAt: null }
        : null;
    }
    const parsed = z
      .object({
        updatedAt: z.string(),
        turns: z.array(ChatTurnSchema).optional(),
        book: z.unknown(),
      })
      .safeParse(raw);
    return parsed.success
      ? { book: normalizeBook(parsed.data), updatedAt: parsed.data.updatedAt }
      : null;
  } catch {
    return null;
  }
}

export async function saveHiddenDocumentChat(
  rootDir: FsDirectoryHandle,
  relativePath: string,
  book: ChatBook,
  hiddenDirName = '.deai-studio',
  updatedAt: string = new Date().toISOString(),
): Promise<void> {
  try {
    const slug = hiddenDocStorageId(relativePath);
    await writeJsonToDir(rootDir, [hiddenDirName, 'docs', slug, 'chat.json'], {
      updatedAt,
      turns: getActiveThread(book).turns,
      book,
    });
  } catch {
    // Non-fatal fallback
  }
}
