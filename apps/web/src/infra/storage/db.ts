import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import {
  createProjectMeta,
  createWorkspaceProject,
  defaultInkwashPolicy,
  migrateLegacyPolicyDefaults,
  ProjectMetaSchema,
  WorkspaceProjectSchema,
  type AgentExecutionMode,
  type ChatTurn,
  type ProjectMeta,
  type WorkspaceProject,
} from '@inkwash/core';
import type { StoredHandleBundle } from '../fs/types';
import { getActiveThread, normalizeBook, type ChatBook } from '../../features/chat/chatThreads';

export interface ProjectChatSession {
  projectId: string;
  /** Active conversation's turns (kept for older builds that only read this field). */
  turns: ChatTurn[];
  /** All conversations for the document (v2). */
  book?: ChatBook;
  updatedAt: string;
}

export interface AppPreferences {
  id: 'app';
  activeProjectId: string | null;
  themeMode: 'light' | 'dark' | 'system';
  executionMode: AgentExecutionMode;
  /** 0 = no cap: the assistant decides when a turn is finished. */
  maxLoopSteps: number;
  /** Re-run detection automatically after the user edits or engine-refines text from the UI. */
  autoRescanAfterManualEdit?: boolean;
  autoRescanAfterEnginePatch?: boolean;
  /** User-defined sidebar groups for projects, in display order. */
  projectGroups?: ProjectGroup[];
  /** projectId → groupId; projects not listed are ungrouped. */
  projectGroupMap?: Record<string, string>;
  /** Pinned project IDs displayed at the top of the sidebar, in pin order. */
  pinnedProjectIds?: string[];
  /** Selected server Inkwash engine model ID. */
  selectedInkwashModelId?: string;
  /** Bumped when stored defaults must be migrated. */
  prefsVersion?: number;
}

export interface ProjectGroup {
  id: string;
  name: string;
  isCollapsed?: boolean;
}

const PREFS_VERSION = 3;

function defaultPreferences(): AppPreferences {
  return {
    id: 'app',
    activeProjectId: null,
    themeMode: 'light',
    executionMode: 'auto',
    maxLoopSteps: 0,
    autoRescanAfterManualEdit: false,
    autoRescanAfterEnginePatch: true,
    prefsVersion: PREFS_VERSION,
  };
}

/**
 * v1 capped agent turns at 1..12 steps (default 8); v2 leaves the cap off unless set again.
 * v3 disables auto-rescan on manual save by default to avoid unwanted credit spend & pauses.
 */
function migratePreferences(prefs: AppPreferences): AppPreferences {
  const version = prefs.prefsVersion ?? 1;
  if (version >= PREFS_VERSION) return prefs;
  return {
    ...defaultPreferences(),
    ...prefs,
    ...(version < 2 ? { maxLoopSteps: 0 } : {}),
    ...(version < 3 ? { autoRescanAfterManualEdit: false } : {}),
    prefsVersion: PREFS_VERSION,
  };
}

interface InkwashDbSchema extends DBSchema {
  /** Per-document Git VCS records keyed by `docKey` (`projectId` or `${projectId}::${relativePath}`) */
  projects: {
    key: string;
    value: WorkspaceProject;
    indexes: { 'by-updated': string };
  };
  /** Top-level projects (manual / linked single file / linked folder) */
  projectMetas: {
    key: string;
    value: ProjectMeta;
    indexes: { 'by-updated': string };
  };
  /** Per-document isolated chat sessions keyed by `docKey` */
  sessions: {
    key: string;
    value: ProjectChatSession;
  };
  /** Persisted File System Access API handles & fallback maps keyed by `projectId` */
  fsHandles: {
    key: string;
    value: StoredHandleBundle;
  };
  preferences: {
    key: 'app';
    value: AppPreferences;
  };
}

const DB_NAME = 'inkwash-v1';
const LEGACY_DB_NAME = 'deai-studio-v1';
const DB_VERSION = 2;

let dbPromise: Promise<IDBPDatabase<InkwashDbSchema>> | null = null;

async function migrateLegacyIndexedDbIfNeeded(
  targetDb: IDBPDatabase<InkwashDbSchema>,
): Promise<void> {
  try {
    if (typeof indexedDB === 'undefined') return;
    const existingProjects = await targetDb.count('projects');
    const existingMetas = await targetDb.count('projectMetas');
    if (existingProjects > 0 || existingMetas > 0) return;

    if (typeof indexedDB.databases === 'function') {
      const list = await indexedDB.databases();
      if (!list.some((d) => d.name === LEGACY_DB_NAME)) return;
    }

    const legacyDb = await openDB<InkwashDbSchema>(LEGACY_DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('projects')) {
          const store = db.createObjectStore('projects', { keyPath: 'id' });
          store.createIndex('by-updated', 'updatedAt');
        }
        if (!db.objectStoreNames.contains('projectMetas')) {
          const metaStore = db.createObjectStore('projectMetas', { keyPath: 'id' });
          metaStore.createIndex('by-updated', 'updatedAt');
        }
        if (!db.objectStoreNames.contains('sessions'))
          db.createObjectStore('sessions', { keyPath: 'projectId' });
        if (!db.objectStoreNames.contains('fsHandles'))
          db.createObjectStore('fsHandles', { keyPath: 'projectId' });
        if (!db.objectStoreNames.contains('preferences'))
          db.createObjectStore('preferences', { keyPath: 'id' });
      },
    });
    const legacyCount = (await legacyDb.count('projects')) + (await legacyDb.count('projectMetas'));
    if (legacyCount === 0) {
      legacyDb.close();
      return;
    }
    const stores = ['projects', 'projectMetas', 'sessions', 'fsHandles', 'preferences'] as const;
    for (const storeName of stores) {
      const rows = await legacyDb.getAll(storeName);
      if (!rows.length) continue;
      const tx = targetDb.transaction(storeName, 'readwrite');
      for (const row of rows) {
        await tx.store.put(row);
      }
      await tx.done;
    }
    legacyDb.close();
  } catch {
    // Non-fatal: keep new DB clean if legacy migration is unavailable
  }
}

function getDb(): Promise<IDBPDatabase<InkwashDbSchema>> {
  if (!dbPromise) {
    dbPromise = (async () => {
      const db = await openDB<InkwashDbSchema>(DB_NAME, DB_VERSION, {
        upgrade(db) {
          if (!db.objectStoreNames.contains('projects')) {
            const store = db.createObjectStore('projects', { keyPath: 'id' });
            store.createIndex('by-updated', 'updatedAt');
          }
          if (!db.objectStoreNames.contains('projectMetas')) {
            const metaStore = db.createObjectStore('projectMetas', { keyPath: 'id' });
            metaStore.createIndex('by-updated', 'updatedAt');
          }
          if (!db.objectStoreNames.contains('sessions')) {
            db.createObjectStore('sessions', { keyPath: 'projectId' });
          }
          if (!db.objectStoreNames.contains('fsHandles')) {
            db.createObjectStore('fsHandles', { keyPath: 'projectId' });
          }
          if (!db.objectStoreNames.contains('preferences')) {
            db.createObjectStore('preferences', { keyPath: 'id' });
          }
        },
      });
      await migrateLegacyIndexedDbIfNeeded(db);
      return db;
    })();
  }
  return dbPromise;
}

export async function listProjectMetas(): Promise<ProjectMeta[]> {
  const db = await getDb();
  const raw = await db.getAllFromIndex('projectMetas', 'by-updated');
  const valid: ProjectMeta[] = [];
  for (const item of raw) {
    const parsed = ProjectMetaSchema.safeParse(item);
    if (!parsed.success) continue;
    const migrated = migrateLegacyPolicyDefaults(parsed.data.defaultPolicy);
    if (migrated.changed) {
      const updated: ProjectMeta = { ...parsed.data, defaultPolicy: migrated.policy };
      await db.put('projectMetas', updated);
      valid.push(updated);
    } else {
      valid.push(parsed.data);
    }
  }
  return valid.reverse();
}

export async function saveProjectMeta(meta: ProjectMeta): Promise<void> {
  const validated = ProjectMetaSchema.parse(meta);
  const db = await getDb();
  await db.put('projectMetas', validated);
}

export type DocumentLoadResult =
  | { status: 'missing' }
  | { status: 'ok'; doc: WorkspaceProject }
  | { status: 'invalid'; backupKey: string; issues: string };

/**
 * Loads a document VCS record. An existing but invalid/unmigratable record is copied to a
 * backup key first so that the caller can safely initialise a fresh document without ever
 * destroying the original history (W06).
 */
export async function loadDocumentVcsDetailed(docKey: string): Promise<DocumentLoadResult> {
  const db = await getDb();
  const raw = (await db.get('projects', docKey)) as unknown;
  if (!raw) return { status: 'missing' };
  const parsed = WorkspaceProjectSchema.safeParse(raw);
  if (parsed.success) {
    const migrated = migrateLegacyPolicyDefaults(parsed.data.policy);
    if (migrated.changed) {
      const updated: WorkspaceProject = { ...parsed.data, policy: migrated.policy };
      await db.put('projects', updated);
      return { status: 'ok', doc: updated };
    }
    return { status: 'ok', doc: parsed.data };
  }
  const backupKey = `${docKey}::__invalid-backup-${Date.now()}`;
  try {
    await db.put('projects', { ...(raw as WorkspaceProject), id: backupKey });
  } catch {
    // keep going: the original record stays untouched until the caller overwrites it
  }
  return {
    status: 'invalid',
    backupKey,
    issues: parsed.error.issues
      .slice(0, 3)
      .map((i) => `${i.path.join('.')}: ${i.message}`)
      .join('; '),
  };
}

export async function loadDocumentVcs(docKey: string): Promise<WorkspaceProject | null> {
  const res = await loadDocumentVcsDetailed(docKey);
  return res.status === 'ok' ? res.doc : null;
}

function mergeConcurrentDocs(stored: WorkspaceProject, mine: WorkspaceProject): WorkspaceProject {
  // Revisions are immutable and keyed by unique ids, so a union never loses work.
  const revisions = { ...stored.revisions, ...mine.revisions };
  const branches = [...mine.branches];
  for (const b of stored.branches) {
    const same = branches.find((x) => x.name === b.name);
    if (!same) {
      branches.push(b);
    } else if (same.headRevisionId !== b.headRevisionId && revisions[b.headRevisionId]) {
      let name = `${b.name}-另一标签页`;
      let i = 2;
      while (branches.some((x) => x.name === name)) name = `${b.name}-另一标签页-${i++}`;
      branches.push({ ...b, name });
    }
  }
  const notesById = new Map(stored.notes.map((n) => [n.id, n]));
  for (const n of mine.notes) {
    const prev = notesById.get(n.id);
    if (!prev || prev.updatedAt <= n.updatedAt) notesById.set(n.id, n);
  }
  return {
    ...mine,
    revisions,
    branches,
    notes: [...notesById.values()],
    updatedAt: new Date().toISOString(),
  };
}

export interface SaveDocumentResult {
  doc: WorkspaceProject;
  merged: boolean;
}

/**
 * Persists a document with optimistic concurrency (W04). When the stored record changed since
 * `expectedUpdatedAt` (another tab or window wrote it), both histories are merged in the same
 * transaction instead of one overwriting the other.
 */
export async function saveDocumentVcsChecked(
  doc: WorkspaceProject,
  expectedUpdatedAt: string | null,
): Promise<SaveDocumentResult> {
  const validated = WorkspaceProjectSchema.parse(doc);
  const db = await getDb();
  const tx = db.transaction('projects', 'readwrite');
  const store = tx.objectStore('projects');
  const currentRaw = (await store.get(validated.id)) as unknown;
  let toWrite = validated;
  let merged = false;
  if (currentRaw && expectedUpdatedAt !== null) {
    const current = WorkspaceProjectSchema.safeParse(currentRaw);
    if (current.success && current.data.updatedAt !== expectedUpdatedAt) {
      const hasForeign =
        Object.keys(current.data.revisions).some((id) => !validated.revisions[id]) ||
        current.data.notes.some((n) => !validated.notes.some((m) => m.id === n.id));
      if (hasForeign) {
        toWrite = mergeConcurrentDocs(current.data, validated);
        merged = true;
      }
    }
  }
  await store.put(toWrite);
  await tx.done;
  return { doc: toWrite, merged };
}

export async function saveDocumentVcs(doc: WorkspaceProject): Promise<void> {
  const validated = WorkspaceProjectSchema.parse(doc);
  const db = await getDb();
  await db.put('projects', validated);
}

export async function listAllDocumentsForProject(projectId: string): Promise<WorkspaceProject[]> {
  const db = await getDb();
  const all = await db.getAll('projects');
  const prefix = `${projectId}::`;
  const result: WorkspaceProject[] = [];
  for (const item of all) {
    if (item.id.includes('::__invalid-backup-')) continue;
    if (item.id === projectId || item.id.startsWith(prefix) || item.projectId === projectId) {
      const parsed = WorkspaceProjectSchema.safeParse(item);
      if (parsed.success) result.push(parsed.data);
    }
  }
  return result;
}

export async function deleteProjectCascade(projectId: string): Promise<void> {
  const db = await getDb();
  const prefix = `${projectId}::`;
  const tx = db.transaction(['projectMetas', 'projects', 'sessions', 'fsHandles'], 'readwrite');
  await tx.objectStore('projectMetas').delete(projectId);
  await tx.objectStore('fsHandles').delete(projectId);

  const allDocKeys = await tx.objectStore('projects').getAllKeys();
  for (const key of allDocKeys) {
    if (key === projectId || key.startsWith(prefix)) {
      await tx.objectStore('projects').delete(key);
      await tx.objectStore('sessions').delete(key);
    }
  }
  await tx.done;
}

export async function loadHandleBundle(projectId: string): Promise<StoredHandleBundle | null> {
  const db = await getDb();
  const rec = await db.get('fsHandles', projectId);
  return rec ?? null;
}

export async function saveHandleBundle(bundle: StoredHandleBundle): Promise<void> {
  const db = await getDb();
  await db.put('fsHandles', bundle);
}

export async function loadProjectSessionRecord(
  docKey: string,
): Promise<{ book: ChatBook; updatedAt: string } | null> {
  const db = await getDb();
  const rec = await db.get('sessions', docKey);
  if (!rec) return null;
  return { book: normalizeBook(rec), updatedAt: rec.updatedAt };
}

export async function saveProjectSession(
  docKey: string,
  book: ChatBook,
  updatedAt: string = new Date().toISOString(),
): Promise<void> {
  const db = await getDb();
  await db.put('sessions', {
    projectId: docKey,
    turns: getActiveThread(book).turns,
    book,
    updatedAt,
  });
}

export async function loadAppPreferences(): Promise<AppPreferences> {
  const db = await getDb();
  const existing = await db.get('preferences', 'app');
  if (!existing) return defaultPreferences();
  const migrated = migratePreferences(existing);
  if (migrated !== existing) await db.put('preferences', migrated);
  return migrated;
}

export async function saveAppPreferences(prefs: AppPreferences): Promise<void> {
  const db = await getDb();
  await db.put('preferences', prefs);
}

/** Read-modify-write inside one transaction so concurrent preference updates never clobber (W16). */
export async function patchAppPreferences(
  patch: Partial<Omit<AppPreferences, 'id'>>,
): Promise<void> {
  const db = await getDb();
  const tx = db.transaction('preferences', 'readwrite');
  const store = tx.objectStore('preferences');
  const existing = await store.get('app');
  const base: AppPreferences = existing ? migratePreferences(existing) : defaultPreferences();
  await store.put({ ...base, ...patch, id: 'app' });
  await tx.done;
}

/**
 * Ensures at least one project exists and smoothly migrates any legacy v1 documents
 * into `ProjectMeta` records without data loss.
 */
let ensureInitialPromise: Promise<{ projectMetas: ProjectMeta[]; activeMeta: ProjectMeta }> | null =
  null;

/** Single-flight: React StrictMode / double mounts must not create two blank projects. */
export function ensureInitialProjects(): Promise<{
  projectMetas: ProjectMeta[];
  activeMeta: ProjectMeta;
}> {
  ensureInitialPromise ??= ensureInitialProjectsOnce().finally(() => {
    ensureInitialPromise = null;
  });
  return ensureInitialPromise;
}

async function ensureInitialProjectsOnce(): Promise<{
  projectMetas: ProjectMeta[];
  activeMeta: ProjectMeta;
}> {
  let metas = await listProjectMetas();

  if (metas.length === 0) {
    const db = await getDb();
    const legacyDocs = await db.getAll('projects');
    if (legacyDocs.length > 0) {
      const migrated: ProjectMeta[] = [];
      for (const raw of legacyDocs) {
        const parsed = WorkspaceProjectSchema.safeParse(raw);
        if (!parsed.success || parsed.data.id.includes('::')) continue;
        const doc = parsed.data;
        const meta = createProjectMeta({
          id: doc.id,
          title: doc.title,
          sourceType: 'manual',
          defaultPolicy: doc.policy,
          sharedEntities: doc.knownEntities,
        });
        await saveProjectMeta(meta);
        migrated.push(meta);
      }
      if (migrated.length > 0) {
        metas = migrated;
      }
    }
  }

  if (metas.length === 0) {
    const policy = defaultInkwashPolicy('all-green', 'engine-auto');
    const meta = createProjectMeta({
      title: '未命名文稿',
      sourceType: 'manual',
      defaultPolicy: policy,
      sharedEntities: [],
    });
    const doc = createWorkspaceProject({
      id: meta.id,
      projectId: meta.id,
      relativePath: null,
      title: meta.title,
      initialContent: '',
      policy,
      knownEntities: [],
    });
    await saveProjectMeta(meta);
    await saveDocumentVcs(doc);
    return { projectMetas: [meta], activeMeta: meta };
  }

  const prefs = await loadAppPreferences();
  const activeMeta = metas.find((m) => m.id === prefs.activeProjectId) ?? metas[0]!;
  return { projectMetas: metas, activeMeta };
}
