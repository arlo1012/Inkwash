import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import {
  ChatTurnSchema,
  createProjectMeta,
  createWorkspaceProject,
  defaultDeaiPolicy,
  ProjectMetaSchema,
  WorkspaceProjectSchema,
  type AgentExecutionMode,
  type ChatTurn,
  type ProjectMeta,
  type WorkspaceProject,
} from '@deai-studio/core';
import { z } from 'zod';
import type { StoredHandleBundle } from '../fs/types';

export interface ProjectChatSession {
  projectId: string;
  turns: ChatTurn[];
  updatedAt: string;
}

export interface AppPreferences {
  id: 'app';
  activeProjectId: string | null;
  themeMode: 'light' | 'dark' | 'system';
  executionMode: AgentExecutionMode;
  maxLoopSteps: number;
}

interface DeaiStudioDbSchema extends DBSchema {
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

const DB_NAME = 'deai-studio-v1';
const DB_VERSION = 2;

let dbPromise: Promise<IDBPDatabase<DeaiStudioDbSchema>> | null = null;

function getDb(): Promise<IDBPDatabase<DeaiStudioDbSchema>> {
  if (!dbPromise) {
    dbPromise = openDB<DeaiStudioDbSchema>(DB_NAME, DB_VERSION, {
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
  }
  return dbPromise;
}

export async function listProjectMetas(): Promise<ProjectMeta[]> {
  const db = await getDb();
  const raw = await db.getAllFromIndex('projectMetas', 'by-updated');
  const valid: ProjectMeta[] = [];
  for (const item of raw) {
    const parsed = ProjectMetaSchema.safeParse(item);
    if (parsed.success) valid.push(parsed.data);
  }
  return valid.reverse();
}

export async function saveProjectMeta(meta: ProjectMeta): Promise<void> {
  const validated = ProjectMetaSchema.parse(meta);
  const db = await getDb();
  await db.put('projectMetas', validated);
}

export async function loadDocumentVcs(docKey: string): Promise<WorkspaceProject | null> {
  const db = await getDb();
  const raw = await db.get('projects', docKey);
  if (!raw) return null;
  const parsed = WorkspaceProjectSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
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

export async function loadProjectSession(docKey: string): Promise<ChatTurn[]> {
  const db = await getDb();
  const rec = await db.get('sessions', docKey);
  if (!rec) return [];
  const parsed = z.array(ChatTurnSchema).safeParse(rec.turns);
  return parsed.success ? parsed.data : [];
}

export async function saveProjectSession(docKey: string, turns: ChatTurn[]): Promise<void> {
  const db = await getDb();
  await db.put('sessions', {
    projectId: docKey,
    turns,
    updatedAt: new Date().toISOString(),
  });
}

export async function loadAppPreferences(): Promise<AppPreferences> {
  const db = await getDb();
  const existing = await db.get('preferences', 'app');
  if (existing) return existing;
  return {
    id: 'app',
    activeProjectId: null,
    themeMode: 'light',
    executionMode: 'auto',
    maxLoopSteps: 8,
  };
}

export async function saveAppPreferences(prefs: AppPreferences): Promise<void> {
  const db = await getDb();
  await db.put('preferences', prefs);
}

/**
 * Ensures at least one project exists and smoothly migrates any legacy v1 documents
 * into `ProjectMeta` records without data loss.
 */
export async function ensureInitialProjects(): Promise<{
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
    const policy = defaultDeaiPolicy('all-green', 'llm-first');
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
