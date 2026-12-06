import {
  ChatTurnSchema,
  HiddenWorkspaceConfigSchema,
  hiddenDocStorageId,
  migrateLegacyPolicyDefaults,
  WorkspaceProjectSchema,
  type HiddenWorkspaceConfig,
  type WorkspaceProject,
} from '@inkwash/core';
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
 * Persistence engine for optional relative hidden workspace directory (default `.inkwash/`).
 * Stores:
 *  - `.inkwash/project.json` (shared policy, shared entities, extension filters, sync mode)
 *  - `.inkwash/docs/<docSlug>/vcs.json` (isolated per-file Git DAG, scans, fidelity diffs)
 *  - `.inkwash/docs/<docSlug>/chat.json` (isolated per-file AI chat history)
 */
export async function loadHiddenProjectConfig(
  rootDir: FsDirectoryHandle,
  hiddenDirName = '.inkwash',
): Promise<HiddenWorkspaceConfig | null> {
  for (const candidate of hiddenDirName === '.inkwash'
    ? ['.inkwash', '.deai-studio']
    : [hiddenDirName]) {
    try {
      const raw = await readJsonFromDir(rootDir, [candidate, 'project.json']);
      const parsed = HiddenWorkspaceConfigSchema.safeParse(raw);
      if (parsed.success) {
        const migrated = migrateLegacyPolicyDefaults(parsed.data.defaultPolicy);
        if (migrated.changed) {
          const updated: HiddenWorkspaceConfig = { ...parsed.data, defaultPolicy: migrated.policy };
          await saveHiddenProjectConfig(rootDir, updated, candidate);
          return updated;
        }
        return parsed.data;
      }
    } catch {
      // Try next candidate
    }
  }
  return null;
}

export async function saveHiddenProjectConfig(
  rootDir: FsDirectoryHandle,
  config: HiddenWorkspaceConfig,
  hiddenDirName = '.inkwash',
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
  hiddenDirName = '.inkwash',
): Promise<WorkspaceProject | null> {
  const slug = hiddenDocStorageId(relativePath);
  for (const candidate of hiddenDirName === '.inkwash'
    ? ['.inkwash', '.deai-studio']
    : [hiddenDirName]) {
    try {
      const raw = await readJsonFromDir(rootDir, [candidate, 'docs', slug, 'vcs.json']);
      const parsed = WorkspaceProjectSchema.safeParse(raw);
      if (!parsed.success) {
        // Never let a later save overwrite an unreadable history: keep a copy next to it (W06).
        await writeJsonToDir(
          rootDir,
          [candidate, 'docs', slug, `vcs.invalid-${Date.now()}.json`],
          raw,
        ).catch(() => undefined);
        return null;
      }
      const migrated = migrateLegacyPolicyDefaults(parsed.data.policy);
      if (migrated.changed) {
        const updated: WorkspaceProject = { ...parsed.data, policy: migrated.policy };
        await saveHiddenDocumentVcs(rootDir, relativePath, updated, candidate);
        return updated;
      }
      return parsed.data;
    } catch {
      // Try next candidate
    }
  }
  return null;
}

export async function saveHiddenDocumentVcs(
  rootDir: FsDirectoryHandle,
  relativePath: string,
  doc: WorkspaceProject,
  hiddenDirName = '.inkwash',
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
  hiddenDirName = '.inkwash',
): Promise<HiddenChatRecord | null> {
  const slug = hiddenDocStorageId(relativePath);
  for (const candidate of hiddenDirName === '.inkwash'
    ? ['.inkwash', '.deai-studio']
    : [hiddenDirName]) {
    try {
      const raw = await readJsonFromDir(rootDir, [candidate, 'docs', slug, 'chat.json']);
      // v1 stored a bare array; v2 { updatedAt, turns } (W15); v3 adds `book` with every conversation.
      if (Array.isArray(raw)) {
        const parsed = z.array(ChatTurnSchema).safeParse(raw);
        if (parsed.success) {
          return { book: normalizeBook({ turns: parsed.data }), updatedAt: null };
        }
        continue;
      }
      const parsed = z
        .object({
          updatedAt: z.string(),
          turns: z.array(ChatTurnSchema).optional(),
          book: z.unknown(),
        })
        .safeParse(raw);
      if (parsed.success) {
        return { book: normalizeBook(parsed.data), updatedAt: parsed.data.updatedAt };
      }
    } catch {
      // Try next candidate
    }
  }
  return null;
}

export async function saveHiddenDocumentChat(
  rootDir: FsDirectoryHandle,
  relativePath: string,
  book: ChatBook,
  hiddenDirName = '.inkwash',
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
