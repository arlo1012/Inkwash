import { useCallback, useEffect, useRef, useState } from 'react';
import {
  buildDocumentKey,
  checkoutRevision,
  commitRevision,
  computeContentFingerprint,
  computeLosslessFingerprint,
  createBranchFromRevision,
  createProjectMeta,
  createWorkspaceProject,
  defaultInkwashPolicy,
  formatArticleText,
  getHeadRevision,
  getRootRevision,
  mergeKnownEntities,
  normalizeExtensions,
  type AgentExecutionMode,
  type ChatTurn,
  type InkwashPolicyConfig,
  type DocumentNote,
  type ProjectMeta,
  type ProviderProfile,
  type RevisionNode,
  type WorkspaceProject,
  validateProjectDag,
} from '@inkwash/core';
import {
  deleteProjectCascade,
  ensureInitialProjects,
  listAllDocumentsForProject,
  loadAppPreferences,
  loadDocumentVcsDetailed,
  loadProjectSessionRecord,
  patchAppPreferences,
  type ProjectGroup,
  saveDocumentVcs,
  saveDocumentVcsChecked,
  saveHandleBundle,
  saveProjectMeta,
  saveProjectSession,
} from '../../../infra/storage/db';
import { loadProviderProfiles, saveProviderProfiles } from '../../../infra/storage/providers';
import { flattenFilePaths } from '../../../infra/fs/localFs';
import { loadHiddenDocumentVcs, loadHiddenProjectConfig } from '../../../infra/fs/hiddenWorkspace';
import type { FsDirectoryHandle, FsFileHandle, StoredHandleBundle } from '../../../infra/fs/types';
import { migrateLegacyNotes } from '../../editor/legacyNotes';
import { loadReaderSettings } from '../../reader/readerSettings';
import {
  moveProjectInGroupMap,
  reorderProjectGroups,
  type GroupDropPosition,
} from '../../../app/shell-side-nav/projectGroupOps';
import { useLocalFsBridge } from './useLocalFsBridge';
import {
  createBook,
  getActiveThread,
  withActiveThread,
  withNewThread,
  withoutThread,
  withRenamedThread,
  withThreadTurns,
  type ChatBook,
} from '../../chat/chatThreads';

export interface AutoRescanPrefs {
  /** After saving a hand edit (paragraph / multi-paragraph / full-document edit). */
  afterManualEdit: boolean;
  /** After an engine refine started from the document (not by the assistant). */
  afterEnginePatch: boolean;
}

export type FileScanBadge = 'clean' | 'warn' | 'unscanned';

export interface StoreNotice {
  id: number;
  message: string;
  tone: 'info' | 'warning' | 'error';
}

export interface CommitResult {
  revision: RevisionNode;
  /** Resolves true once the revision is durably stored in IndexedDB. */
  saved: Promise<boolean>;
  forkedBranch?: string;
  /** True when an additional formatted revision was automatically committed on top. */
  autoFormatted?: boolean;
}

class DiskConflictError extends Error {
  constructor() {
    super('本地文件在外部被修改过，为避免覆盖已停止写回。请先「拉取」或「与磁盘对比」后再写回。');
    this.name = 'DiskConflictError';
  }
}

const TURN_PERSIST_THROTTLE_MS = 900;
const SYNC_CHANNEL = 'inkwash-doc-sync';

function hiddenKeyFor(meta: ProjectMeta, relativePath: string | null | undefined): string {
  return relativePath ?? meta.sourceLabel ?? meta.id;
}

/**
 * Fingerprint comparable with a stored sync hash: new hashes are lossless (W08), legacy ones
 * were computed after trimming / newline normalisation.
 */
function fingerprintLike(stored: string | null | undefined, text: string): string {
  return stored && !stored.startsWith('raw1_')
    ? computeContentFingerprint(text)
    : computeLosslessFingerprint(text);
}

function appendFormattedRevisionIfNeeded(doc: WorkspaceProject): {
  doc: WorkspaceProject;
  formatted: boolean;
} {
  if (!loadReaderSettings().autoFormatText) return { doc, formatted: false };
  const head = getHeadRevision(doc);
  const formatted = formatArticleText(head.content);
  if (!formatted || formatted === head.content) return { doc, formatted: false };
  const next = commitRevision(doc, {
    content: formatted,
    actor: 'format',
    message: '格式化文本',
  });
  return { doc: next.project, formatted: true };
}

export function useWorkspaceStore(themeMode: 'light' | 'dark' | 'system') {
  const fs = useLocalFsBridge();

  const [projectMetas, setProjectMetas] = useState<ProjectMeta[]>([]);
  const [activeMeta, setActiveMeta] = useState<ProjectMeta | null>(null);
  const activeMetaRef = useRef<ProjectMeta | null>(null);
  activeMetaRef.current = activeMeta;

  // Strictly scoped active single-document VCS (manual/file project doc, or the open folder file)
  const [activeDocument, setActiveDocument] = useState<WorkspaceProject | null>(null);
  const projectRef = useRef<WorkspaceProject | null>(null);

  const [fileBadges, setFileBadges] = useState<Record<string, FileScanBadge>>({});
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const turnsRef = useRef<ChatTurn[]>([]);
  const turnsDocRef = useRef<string | null>(null);
  // All conversations of the open document; `turns` mirrors the active one (item: chat history).
  const [chatBook, setChatBook] = useState<ChatBook>(() => createBook());
  const chatBookRef = useRef<ChatBook>(chatBook);
  /** Latest book per document key, so a run that outlives a switch still appends correctly. */
  const bookByDocRef = useRef(new Map<string, ChatBook>());

  const [providerState, setProviderState] = useState<{
    profiles: ProviderProfile[];
    activeProfileId: string;
  }>(() => loadProviderProfiles());

  const [compareBaseId, setCompareBaseId] = useState<string>('');
  const [compareTargetId, setCompareTargetId] = useState<string>('');
  const [executionMode, setExecutionMode] = useState<AgentExecutionMode>('auto');
  const executionModeRef = useRef<AgentExecutionMode>('auto');
  executionModeRef.current = executionMode;
  const [maxLoopSteps, setMaxLoopSteps] = useState<number>(0);
  const [projectGroups, setProjectGroups] = useState<ProjectGroup[]>([]);
  const [projectGroupMap, setProjectGroupMap] = useState<Record<string, string>>({});
  const groupsRef = useRef<{ groups: ProjectGroup[]; map: Record<string, string> }>({
    groups: [],
    map: {},
  });
  const [pinnedProjectIds, setPinnedProjectIds] = useState<string[]>([]);
  const pinnedRef = useRef<string[]>([]);
  const [autoRescan, setAutoRescan] = useState<AutoRescanPrefs>({
    afterManualEdit: false,
    afterEnginePatch: true,
  });
  const [selectedInkwashModelId, setSelectedInkwashModelId] = useState<string | undefined>(
    undefined,
  );

  const [notice, setNotice] = useState<StoreNotice | null>(null);
  const noticeSeq = useRef(0);
  const pushNotice = useCallback((message: string, tone: StoreNotice['tone'] = 'info') => {
    noticeSeq.current += 1;
    setNotice({ id: noticeSeq.current, message, tone });
  }, []);

  /** Last stored `updatedAt` known to this tab, per document (optimistic concurrency, W04). */
  const knownVersionRef = useRef(new Map<string, string>());
  /** Hidden-workspace key + meta per open document key, so late writes go to the right place. */
  const docBindingRef = useRef(new Map<string, { meta: ProjectMeta; hiddenKey: string }>());
  const activationSeqRef = useRef(0);
  const channelRef = useRef<BroadcastChannel | null>(null);

  const setActiveDoc = useCallback((doc: WorkspaceProject | null) => {
    projectRef.current = doc;
    setActiveDocument(doc);
  }, []);

  const hydrateFileBadges = useCallback(async (projectId: string) => {
    const docs = await listAllDocumentsForProject(projectId);
    const map: Record<string, FileScanBadge> = {};
    for (const d of docs) {
      if (!d.relativePath) continue;
      const head = d.revisions[d.headRevisionId];
      if (!head) continue;
      map[d.relativePath] = !head.scanReport
        ? 'unscanned'
        : head.scanReport.routing.targetMet
          ? 'clean'
          : 'warn';
    }
    setFileBadges(map);
  }, []);

  const applyEffectiveProjectDefaults = useCallback(
    (doc: WorkspaceProject, meta: ProjectMeta): WorkspaceProject => ({
      ...doc,
      policy: doc.hasPolicyOverride ? doc.policy : meta.defaultPolicy,
      knownEntities: mergeKnownEntities(meta.sharedEntities, doc.fileEntities),
    }),
    [],
  );

  // ------------------------------------------------------------------------------------------
  // Durable writes
  // ------------------------------------------------------------------------------------------

  /** Stores a document with merge-on-conflict; applies a merged result back to the UI. */
  const storeDocument = useCallback(
    async (doc: WorkspaceProject): Promise<boolean> => {
      const expected = knownVersionRef.current.get(doc.id) ?? null;
      knownVersionRef.current.set(doc.id, doc.updatedAt);
      try {
        const res = await saveDocumentVcsChecked(doc, expected);
        knownVersionRef.current.set(doc.id, res.doc.updatedAt);
        if (res.merged) {
          if (projectRef.current?.id === doc.id) {
            const meta = activeMetaRef.current;
            setActiveDoc(meta ? applyEffectiveProjectDefaults(res.doc, meta) : res.doc);
          }
          pushNotice(
            '检测到其他标签页也修改了此文稿，已合并两边的版本（冲突的分支以「另一标签页」命名）。',
            'warning',
          );
        }
        channelRef.current?.postMessage({ docId: doc.id, updatedAt: res.doc.updatedAt });
        return true;
      } catch (err) {
        pushNotice(
          `保存到本地数据库失败：${err instanceof Error ? err.message : String(err)}。请勿刷新页面，可导出 Markdown 备份。`,
          'error',
        );
        return false;
      }
    },
    [applyEffectiveProjectDefaults, pushNotice, setActiveDoc],
  );

  const writeBackToDisk = useCallback(
    async (docId: string, opts: { force: boolean }): Promise<string> => {
      const binding = docBindingRef.current.get(docId);
      const doc = projectRef.current?.id === docId ? projectRef.current : null;
      if (!binding || !doc) throw new Error('当前文稿已切换，写回已取消');
      const { meta } = binding;
      const head = getHeadRevision(doc);
      const disk = await fs.peekDiskFile(meta, doc.relativePath ?? null);
      if (disk !== null) {
        if (disk === head.content) return '本地文件已是最新';
        const externallyChanged = doc.lastSyncedContentHash
          ? fingerprintLike(doc.lastSyncedContentHash, disk) !== doc.lastSyncedContentHash
          : false;
        if (externallyChanged && !opts.force) throw new DiskConflictError();
      }
      const { contentHash, syncedAt } = await fs.writeDiskFile(
        meta,
        doc.relativePath ?? null,
        head.content,
      );
      // Merge only the sync metadata into whatever is the latest state now (W02).
      const latest = projectRef.current;
      if (latest && latest.id === docId) {
        const next = { ...latest, lastSyncedContentHash: contentHash, lastSyncedAt: syncedAt };
        setActiveDoc(next);
        void storeDocument(next);
      }
      return '已写回本地文件';
    },
    [fs, setActiveDoc, storeDocument],
  );

  const persistProject = useCallback(
    (nextDoc: WorkspaceProject, opts?: { skipWriteBack?: boolean }): Promise<boolean> => {
      const binding = docBindingRef.current.get(nextDoc.id);
      const meta = binding?.meta ?? activeMetaRef.current;
      if (projectRef.current?.id === nextDoc.id || projectRef.current === null) {
        setActiveDoc(nextDoc);
      }
      const saved = storeDocument(nextDoc);

      if (meta && nextDoc.relativePath) {
        const head = nextDoc.revisions[nextDoc.headRevisionId];
        const badge: FileScanBadge = !head?.scanReport
          ? 'unscanned'
          : head.scanReport.routing.targetMet
            ? 'clean'
            : 'warn';
        setFileBadges((prev) => ({ ...prev, [nextDoc.relativePath!]: badge }));
      }

      if (meta?.useHiddenWorkspace) {
        void fs.writeHiddenDoc(
          meta,
          binding?.hiddenKey ?? hiddenKeyFor(meta, nextDoc.relativePath),
          nextDoc,
        );
      }

      if (
        !opts?.skipWriteBack &&
        meta &&
        meta.sourceType !== 'manual' &&
        meta.syncWriteMode === 'auto'
      ) {
        const head = nextDoc.revisions[nextDoc.headRevisionId];
        if (
          head &&
          fingerprintLike(nextDoc.lastSyncedContentHash, head.content) !==
            nextDoc.lastSyncedContentHash
        ) {
          void writeBackToDisk(nextDoc.id, { force: false }).catch((err: unknown) => {
            if (err instanceof DiskConflictError) pushNotice(err.message, 'warning');
          });
        }
      }
      return saved;
    },
    [fs, pushNotice, setActiveDoc, storeDocument, writeBackToDisk],
  );

  /**
   * Applies an update to a document using its *latest* state (W01). Works for the active
   * document and for background documents (loaded from IndexedDB).
   */
  const mutateDocument = useCallback(
    async (
      docId: string,
      updater: (latest: WorkspaceProject) => WorkspaceProject | null,
    ): Promise<boolean> => {
      const active = projectRef.current;
      if (active && active.id === docId) {
        const next = updater(active);
        if (!next || next === active) return true;
        return persistProject(next);
      }
      const loaded = await loadDocumentVcsDetailed(docId);
      if (loaded.status !== 'ok') return false;
      const next = updater(loaded.doc);
      if (!next || next === loaded.doc) return true;
      knownVersionRef.current.set(docId, loaded.doc.updatedAt);
      const ok = await storeDocument(next);
      const binding = docBindingRef.current.get(docId);
      if (ok && binding?.meta.useHiddenWorkspace)
        void fs.writeHiddenDoc(binding.meta, binding.hiddenKey, next);
      return ok;
    },
    [fs, persistProject, storeDocument],
  );

  const mutateNotes = useCallback(
    (mutate: (notes: DocumentNote[]) => DocumentNote[]) => {
      const docId = projectRef.current?.id;
      if (!docId) return;
      void mutateDocument(docId, (latest) => {
        const nextNotes = mutate(latest.notes);
        if (nextNotes === latest.notes) return null;
        return { ...latest, notes: nextNotes, updatedAt: new Date().toISOString() };
      });
    },
    [mutateDocument],
  );

  // ------------------------------------------------------------------------------------------
  // Chat persistence (throttled while streaming, A04)
  // ------------------------------------------------------------------------------------------

  const pendingTurnsRef = useRef(new Map<string, { book: ChatBook; timer: number | null }>());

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
    [fs],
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

  /** Writes one conversation's turns (the agent passes the thread it started in). */
  const persistTurns = useCallback(
    (docKey: string, threadId: string, nextTurns: ChatTurn[], opts?: { live?: boolean }) => {
      commitBook(docKey, withThreadTurns(bookFor(docKey), threadId, nextTurns), opts);
    },
    [bookFor, commitBook],
  );

  const activeThreadIdRef = useRef<string>(chatBook.activeThreadId);
  activeThreadIdRef.current = chatBook.activeThreadId;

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

  useEffect(() => {
    const flushAll = () => {
      for (const key of [...pendingTurnsRef.current.keys()]) flushTurns(key);
    };
    window.addEventListener('pagehide', flushAll);
    return () => window.removeEventListener('pagehide', flushAll);
  }, [flushTurns]);

  // ------------------------------------------------------------------------------------------
  // Opening documents / projects (sequenced, W03)
  // ------------------------------------------------------------------------------------------

  const openDocumentForProject = useCallback(
    async (meta: ProjectMeta, relativePath: string | null, seq: number) => {
      const isStale = () => seq !== activationSeqRef.current;
      const docKey = buildDocumentKey(meta.id, relativePath);
      const hiddenKey = hiddenKeyFor(meta, relativePath);

      let diskText: string | null = null;
      if (meta.sourceType !== 'manual') {
        diskText = await fs.readDiskFile(meta, relativePath);
      } else {
        fs.setDiskContent(null);
      }
      if (isStale()) return;

      const [idbRes, hiddenDoc] = await Promise.all([
        loadDocumentVcsDetailed(docKey),
        meta.useHiddenWorkspace ? fs.readHiddenDoc(meta, hiddenKey) : Promise.resolve(null),
      ]);
      if (isStale()) return;

      if (idbRes.status === 'invalid') {
        pushNotice(
          `本地历史记录无法读取（${idbRes.issues}），原始数据已备份为 ${idbRes.backupKey}，未被覆盖。`,
          'warning',
        );
      }
      const idbDoc = idbRes.status === 'ok' ? idbRes.doc : null;

      let resolved: WorkspaceProject | null = idbDoc;
      let needsSave = false;
      if (hiddenDoc) {
        const hiddenRevs = Object.keys(hiddenDoc.revisions).length;
        const idbRevs = idbDoc ? Object.keys(idbDoc.revisions).length : 0;
        // W05: a freshly re-linked project has a 1-revision doc that is "newer" but poorer.
        const preferHidden =
          !idbDoc ||
          hiddenRevs > idbRevs ||
          (hiddenRevs === idbRevs &&
            Date.parse(hiddenDoc.updatedAt) > Date.parse(idbDoc.updatedAt));
        if (preferHidden) {
          resolved = { ...hiddenDoc, id: docKey, projectId: meta.id, relativePath };
          needsSave = true;
        }
      }

      let ephemeral = false;
      if (!resolved) {
        // W06: never persist an empty draft just because the linked file could not be read.
        ephemeral = meta.sourceType !== 'manual' && diskText === null;
        const title = relativePath ? (relativePath.split('/').pop() ?? relativePath) : meta.title;
        resolved = createWorkspaceProject({
          id: docKey,
          projectId: meta.id,
          relativePath,
          title,
          initialContent: diskText ?? '',
          policy: meta.defaultPolicy,
          knownEntities: meta.sharedEntities,
          fileEntities: [],
          lastSyncedContentHash: diskText !== null ? computeLosslessFingerprint(diskText) : null,
          lastSyncedAt: diskText !== null ? new Date().toISOString() : null,
        });
        needsSave = !ephemeral;
        if (ephemeral) {
          pushNotice(
            '暂时无法读取关联的本地文件，请点击「恢复授权」。在此之前不会创建或覆盖历史记录。',
            'warning',
          );
        }
      }

      const legacy = migrateLegacyNotes(resolved);
      if (legacy && legacy.length) {
        resolved = {
          ...resolved,
          notes: [...resolved.notes, ...legacy],
          updatedAt: new Date().toISOString(),
        };
        needsSave = !ephemeral;
      }

      if (!ephemeral && Object.keys(resolved.revisions).length === 1) {
        const autoFormatted = appendFormattedRevisionIfNeeded(resolved);
        if (autoFormatted.formatted) {
          resolved = autoFormatted.doc;
          needsSave = true;
        }
      }

      resolved = applyEffectiveProjectDefaults(resolved, meta);
      if (isStale()) return;

      docBindingRef.current.set(docKey, { meta, hiddenKey });
      if (idbDoc) knownVersionRef.current.set(docKey, idbDoc.updatedAt);
      else knownVersionRef.current.delete(docKey);

      setActiveDoc(resolved);
      const head = getHeadRevision(resolved);
      const root = getRootRevision(resolved);
      setCompareBaseId(head.parentId ?? root.id);
      setCompareTargetId(head.id);

      if (needsSave) {
        void storeDocument(resolved);
        if (meta.useHiddenWorkspace && (!hiddenDoc || resolved.updatedAt !== hiddenDoc.updatedAt)) {
          void fs.writeHiddenDoc(meta, hiddenKey, resolved);
        }
      }

      const [idbTurns, hiddenTurns] = await Promise.all([
        loadProjectSessionRecord(docKey),
        meta.useHiddenWorkspace ? fs.readHiddenChat(meta, hiddenKey) : Promise.resolve(null),
      ]);
      if (isStale()) return;
      // W15: choose by recency, never by length.
      let chosen = idbTurns?.book ?? createBook();
      if (hiddenTurns) {
        const hiddenAt = hiddenTurns.updatedAt ? Date.parse(hiddenTurns.updatedAt) : 0;
        const idbAt = idbTurns ? Date.parse(idbTurns.updatedAt) : -1;
        if (!idbTurns || (hiddenTurns.updatedAt && hiddenAt > idbAt)) {
          chosen = hiddenTurns.book;
          void saveProjectSession(
            docKey,
            chosen,
            hiddenTurns.updatedAt ?? new Date().toISOString(),
          );
        }
      }
      // A run still writing to this document keeps the newer in-memory copy.
      resetOpenChat(docKey, pendingTurnsRef.current.get(docKey)?.book ?? chosen);
    },
    [applyEffectiveProjectDefaults, fs, pushNotice, resetOpenChat, setActiveDoc, storeDocument],
  );

  const activateProject = useCallback(
    async (meta: ProjectMeta) => {
      const seq = ++activationSeqRef.current;
      const isStale = () => seq !== activationSeqRef.current;
      activeMetaRef.current = meta;
      setActiveMeta(meta);
      const { tree } = await fs.loadForProject(meta);
      if (isStale()) return;

      let effectiveMeta = meta;
      if (meta.useHiddenWorkspace) {
        const hiddenCfg = await fs.readHiddenConfig(meta);
        if (isStale()) return;
        if (hiddenCfg && Date.parse(hiddenCfg.updatedAt) > Date.parse(meta.updatedAt)) {
          effectiveMeta = {
            ...meta,
            allowedExtensions: hiddenCfg.allowedExtensions,
            syncWriteMode: hiddenCfg.syncWriteMode,
            defaultPolicy: hiddenCfg.defaultPolicy,
            sharedEntities: hiddenCfg.sharedEntities,
            updatedAt: hiddenCfg.updatedAt,
          };
          await saveProjectMeta(effectiveMeta);
          if (isStale()) return;
          activeMetaRef.current = effectiveMeta;
          setActiveMeta(effectiveMeta);
          setProjectMetas((prev) =>
            prev.map((p) => (p.id === effectiveMeta.id ? effectiveMeta : p)),
          );
        }
      }

      if (effectiveMeta.sourceType === 'folder') {
        await hydrateFileBadges(effectiveMeta.id);
        if (isStale()) return;
        const paths = flattenFilePaths(tree);
        const chosenPath =
          effectiveMeta.activeFilePath && paths.includes(effectiveMeta.activeFilePath)
            ? effectiveMeta.activeFilePath
            : (paths[0] ?? null);
        if (chosenPath) {
          if (chosenPath !== effectiveMeta.activeFilePath) {
            effectiveMeta = { ...effectiveMeta, activeFilePath: chosenPath };
            activeMetaRef.current = effectiveMeta;
            setActiveMeta(effectiveMeta);
            void saveProjectMeta(effectiveMeta);
          }
          await openDocumentForProject(effectiveMeta, chosenPath, seq);
        } else {
          setActiveDoc(null);
          resetOpenChat(null, createBook());
        }
      } else {
        setFileBadges({});
        await openDocumentForProject(effectiveMeta, null, seq);
      }
    },
    [fs, hydrateFileBadges, openDocumentForProject, resetOpenChat, setActiveDoc],
  );

  // Initial hydration
  useEffect(() => {
    let active = true;
    void (async () => {
      const [{ projectMetas: list, activeMeta: initial }, prefs] = await Promise.all([
        ensureInitialProjects(),
        loadAppPreferences(),
      ]);
      if (!active) return;
      setProjectMetas(list);
      setExecutionMode(prefs.executionMode);
      setMaxLoopSteps(prefs.maxLoopSteps);
      groupsRef.current = { groups: prefs.projectGroups ?? [], map: prefs.projectGroupMap ?? {} };
      setProjectGroups(groupsRef.current.groups);
      setProjectGroupMap(groupsRef.current.map);
      pinnedRef.current = prefs.pinnedProjectIds ?? [];
      setPinnedProjectIds(pinnedRef.current);
      setAutoRescan({
        afterManualEdit: prefs.autoRescanAfterManualEdit ?? false,
        afterEnginePatch: prefs.autoRescanAfterEnginePatch ?? true,
      });
      setSelectedInkwashModelId(prefs.selectedInkwashModelId);
      await activateProject(initial);
    })();
    return () => {
      active = false;
    };
  }, []);

  // Cross-tab sync: another tab saved the open document → reload it (W04).
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const ch = new BroadcastChannel(SYNC_CHANNEL);
    channelRef.current = ch;
    ch.onmessage = (ev: MessageEvent<{ docId?: string; updatedAt?: string }>) => {
      const { docId, updatedAt } = ev.data ?? {};
      const cur = projectRef.current;
      if (!docId || !cur || cur.id !== docId) return;
      if (knownVersionRef.current.get(docId) === updatedAt) return;
      void loadDocumentVcsDetailed(docId).then((res) => {
        if (res.status !== 'ok' || projectRef.current?.id !== docId) return;
        knownVersionRef.current.set(docId, res.doc.updatedAt);
        const meta = activeMetaRef.current;
        setActiveDoc(meta ? applyEffectiveProjectDefaults(res.doc, meta) : res.doc);
        pushNotice('此文稿在其他标签页有更新，已同步到最新版本。');
      });
    };
    return () => {
      ch.close();
      channelRef.current = null;
    };
  }, [applyEffectiveProjectDefaults, pushNotice, setActiveDoc]);

  const persistPreferences = useCallback(
    (
      patch: Partial<{
        activeProjectId: string | null;
        executionMode: AgentExecutionMode;
        maxLoopSteps: number;
        autoRescanAfterManualEdit: boolean;
        autoRescanAfterEnginePatch: boolean;
        projectGroups: ProjectGroup[];
        projectGroupMap: Record<string, string>;
        pinnedProjectIds: string[];
        selectedInkwashModelId: string;
      }>,
    ) => {
      void patchAppPreferences(patch);
    },
    [],
  );
  void themeMode;

  const switchProject = useCallback(
    async (projectId: string) => {
      const target = projectMetas.find((m) => m.id === projectId);
      if (!target) return;
      persistPreferences({ activeProjectId: target.id });
      await activateProject(target);
    },
    [activateProject, persistPreferences, projectMetas],
  );

  const openFolderFile = useCallback(
    async (relativePath: string) => {
      const meta = activeMetaRef.current;
      if (!meta || meta.sourceType !== 'folder') return;
      const seq = ++activationSeqRef.current;
      const updatedMeta: ProjectMeta = {
        ...meta,
        activeFilePath: relativePath,
        updatedAt: new Date().toISOString(),
      };
      activeMetaRef.current = updatedMeta;
      setActiveMeta(updatedMeta);
      setProjectMetas((prev) => prev.map((p) => (p.id === updatedMeta.id ? updatedMeta : p)));
      void saveProjectMeta(updatedMeta);
      await openDocumentForProject(updatedMeta, relativePath, seq);
    },
    [openDocumentForProject],
  );

  const createManualProject = useCallback(
    async (
      title: string,
      initialContent: string,
      imported?: WorkspaceProject,
    ): Promise<ProjectMeta> => {
      const policy =
        activeMetaRef.current?.defaultPolicy ?? defaultInkwashPolicy('all-green', 'engine-auto');
      const meta = createProjectMeta({
        title: title.trim() || `新文稿 ${projectMetas.length + 1}`,
        sourceType: 'manual',
        defaultPolicy: imported?.policy ?? policy,
      });
      let doc: WorkspaceProject = imported
        ? { ...imported, id: meta.id, projectId: meta.id, relativePath: null, title: meta.title }
        : createWorkspaceProject({
            id: meta.id,
            projectId: meta.id,
            relativePath: null,
            title: meta.title,
            initialContent,
            policy,
          });
      if (!imported) {
        doc = appendFormattedRevisionIfNeeded(doc).doc;
      }
      await saveProjectMeta(meta);
      await saveDocumentVcs(doc);
      setProjectMetas((prev) => [meta, ...prev]);
      persistPreferences({ activeProjectId: meta.id });
      await activateProject(meta);
      return meta;
    },
    [activateProject, persistPreferences, projectMetas.length],
  );

  const createLinkedFileProject = useCallback(
    async (params: {
      title: string;
      fileName: string;
      content: string;
      fileHandle?: FsFileHandle;
      workspaceDirHandle?: FsDirectoryHandle;
      useHiddenWorkspace: boolean;
      syncWriteMode: 'manual' | 'auto';
    }): Promise<ProjectMeta> => {
      const policy =
        activeMetaRef.current?.defaultPolicy ?? defaultInkwashPolicy('all-green', 'engine-auto');
      const useHidden = Boolean(params.useHiddenWorkspace && params.workspaceDirHandle);
      // W05: adopt an existing companion history/config instead of overwriting it.
      const existingCfg =
        useHidden && params.workspaceDirHandle
          ? await loadHiddenProjectConfig(params.workspaceDirHandle)
          : null;
      const existingDoc =
        useHidden && params.workspaceDirHandle
          ? await loadHiddenDocumentVcs(params.workspaceDirHandle, params.fileName)
          : null;
      const meta = createProjectMeta({
        title: params.title.trim() || params.fileName,
        sourceType: 'file',
        sourceLabel: params.fileName,
        useHiddenWorkspace: useHidden,
        syncWriteMode: existingCfg?.syncWriteMode ?? params.syncWriteMode,
        defaultPolicy: existingCfg?.defaultPolicy ?? policy,
        ...(existingCfg ? { sharedEntities: existingCfg.sharedEntities } : {}),
      });
      const bundle: StoredHandleBundle = {
        projectId: meta.id,
        ...(params.fileHandle ? { fileHandle: params.fileHandle } : {}),
        ...(params.workspaceDirHandle ? { workspaceDirHandle: params.workspaceDirHandle } : {}),
        ...(!params.fileHandle ? { fallbackFiles: { __single__: params.content } } : {}),
        updatedAt: new Date().toISOString(),
      };
      let doc: WorkspaceProject;
      if (existingDoc) {
        doc = { ...existingDoc, id: meta.id, projectId: meta.id, relativePath: null };
        const head = getHeadRevision(doc);
        if (head.content !== params.content) {
          // Keep both: the disk version becomes a new revision on top of the restored history.
          const committed = commitRevision(doc, {
            content: params.content,
            actor: 'disk-sync',
            message: '重新关联时磁盘内容与历史不同，记录磁盘版本',
          });
          const withFormat = appendFormattedRevisionIfNeeded(committed.project);
          doc = {
            ...withFormat.doc,
            lastSyncedContentHash: computeLosslessFingerprint(params.content),
            lastSyncedAt: new Date().toISOString(),
          };
        }
        pushNotice('已从伴随目录恢复该文件的历史记录与批注。');
      } else {
        doc = createWorkspaceProject({
          id: meta.id,
          projectId: meta.id,
          relativePath: null,
          title: params.fileName,
          initialContent: params.content,
          policy: meta.defaultPolicy,
          lastSyncedContentHash: computeLosslessFingerprint(params.content),
          lastSyncedAt: new Date().toISOString(),
        });
        doc = appendFormattedRevisionIfNeeded(doc).doc;
      }
      await saveProjectMeta(meta);
      await saveHandleBundle(bundle);
      await saveDocumentVcs(doc);
      setProjectMetas((prev) => [meta, ...prev]);
      persistPreferences({ activeProjectId: meta.id });
      await activateProject(meta);
      if (meta.useHiddenWorkspace) {
        void fs.writeHiddenConfig(meta);
        if (!existingDoc || doc.updatedAt !== existingDoc.updatedAt) {
          void fs.writeHiddenDoc(meta, params.fileName, doc);
        }
      }
      return meta;
    },
    [activateProject, fs, persistPreferences, pushNotice],
  );

  const createLinkedFolderProject = useCallback(
    async (params: {
      title: string;
      dirName: string;
      dirHandle?: FsDirectoryHandle;
      fallbackFiles?: Record<string, string>;
      allowedExtensions: string[];
      useHiddenWorkspace: boolean;
      syncWriteMode: 'manual' | 'auto';
    }): Promise<ProjectMeta> => {
      const policy =
        activeMetaRef.current?.defaultPolicy ?? defaultInkwashPolicy('all-green', 'engine-auto');
      const useHidden = Boolean(params.useHiddenWorkspace && params.dirHandle);
      const existingCfg =
        useHidden && params.dirHandle ? await loadHiddenProjectConfig(params.dirHandle) : null;
      const meta = createProjectMeta({
        title: params.title.trim() || params.dirName,
        sourceType: 'folder',
        sourceLabel: params.dirName,
        allowedExtensions: normalizeExtensions(
          existingCfg?.allowedExtensions ?? params.allowedExtensions,
        ),
        useHiddenWorkspace: useHidden,
        syncWriteMode: existingCfg?.syncWriteMode ?? params.syncWriteMode,
        defaultPolicy: existingCfg?.defaultPolicy ?? policy,
        ...(existingCfg ? { sharedEntities: existingCfg.sharedEntities } : {}),
      });
      const bundle: StoredHandleBundle = {
        projectId: meta.id,
        ...(params.dirHandle ? { dirHandle: params.dirHandle } : {}),
        ...(params.fallbackFiles ? { fallbackFiles: params.fallbackFiles } : {}),
        updatedAt: new Date().toISOString(),
      };
      await saveProjectMeta(meta);
      await saveHandleBundle(bundle);
      setProjectMetas((prev) => [meta, ...prev]);
      persistPreferences({ activeProjectId: meta.id });
      await activateProject(meta);
      if (meta.useHiddenWorkspace) {
        if (existingCfg) pushNotice('已沿用伴随目录中的项目策略与共享专名。');
        void fs.writeHiddenConfig(meta);
      }
      return meta;
    },
    [activateProject, fs, persistPreferences, pushNotice],
  );

  const updateProjectMeta = useCallback(
    async (patch: Partial<ProjectMeta>) => {
      const cur = activeMetaRef.current;
      if (!cur) return;
      const next: ProjectMeta = {
        ...cur,
        ...patch,
        ...(patch.allowedExtensions
          ? { allowedExtensions: normalizeExtensions(patch.allowedExtensions) }
          : {}),
        updatedAt: new Date().toISOString(),
      };
      activeMetaRef.current = next;
      setActiveMeta(next);
      setProjectMetas((prev) => prev.map((p) => (p.id === next.id ? next : p)));
      for (const [k, b] of docBindingRef.current) {
        if (b.meta.id === next.id) docBindingRef.current.set(k, { ...b, meta: next });
      }
      await saveProjectMeta(next);
      if (next.useHiddenWorkspace) {
        void fs.writeHiddenConfig(next);
      }

      // Propagate shared policy / entities to the active doc (view only: inherited values
      // are recomputed on open, so no new history write is needed).
      const doc = projectRef.current;
      if (doc) setActiveDoc(applyEffectiveProjectDefaults(doc, next));

      if (patch.allowedExtensions && next.sourceType === 'folder') {
        await fs.refreshTree(next);
      }
    },
    [applyEffectiveProjectDefaults, fs, setActiveDoc],
  );

  /** W14: after enabling the hidden workspace, back up the current document & chat right away. */
  const backupActiveToHidden = useCallback(async (): Promise<boolean> => {
    const meta = activeMetaRef.current;
    const doc = projectRef.current;
    if (!meta || !doc) return false;
    const hiddenKey = hiddenKeyFor(meta, doc.relativePath);
    docBindingRef.current.set(doc.id, { meta, hiddenKey });
    try {
      await fs.writeHiddenDoc(meta, hiddenKey, doc);
      await fs.writeHiddenChat(meta, hiddenKey, bookFor(doc.id));
      return true;
    } catch {
      return false;
    }
  }, [bookFor, fs]);

  const renameProject = useCallback(
    (projectId: string, nextTitle: string) => {
      const clean = nextTitle.trim();
      if (!clean) return;
      const target = projectMetas.find((p) => p.id === projectId);
      if (!target) return;
      const updated: ProjectMeta = { ...target, title: clean, updatedAt: new Date().toISOString() };
      setProjectMetas((prev) => prev.map((p) => (p.id === projectId ? updated : p)));
      if (activeMetaRef.current?.id === projectId) {
        activeMetaRef.current = updated;
        setActiveMeta(updated);
      }
      void saveProjectMeta(updated);
    },
    [projectMetas],
  );

  const removeProject = useCallback(
    async (projectId: string) => {
      await deleteProjectCascade(projectId);
      if (pinnedRef.current.includes(projectId)) {
        const nextPinned = pinnedRef.current.filter((id) => id !== projectId);
        pinnedRef.current = nextPinned;
        setPinnedProjectIds(nextPinned);
        persistPreferences({ pinnedProjectIds: nextPinned });
      }
      if (groupsRef.current.map[projectId]) {
        const nextMap = { ...groupsRef.current.map };
        delete nextMap[projectId];
        groupsRef.current = { ...groupsRef.current, map: nextMap };
        setProjectGroupMap(nextMap);
        persistPreferences({ projectGroupMap: nextMap });
      }
      const remaining = projectMetas.filter((p) => p.id !== projectId);
      if (remaining.length > 0) {
        setProjectMetas(remaining);
        if (activeMetaRef.current?.id === projectId) {
          persistPreferences({ activeProjectId: remaining[0]!.id });
          await activateProject(remaining[0]!);
        }
        return;
      }
      const policy = defaultInkwashPolicy('all-green', 'engine-auto');
      const blankMeta = createProjectMeta({
        title: '未命名文稿',
        sourceType: 'manual',
        defaultPolicy: policy,
      });
      const blankDoc = createWorkspaceProject({
        id: blankMeta.id,
        projectId: blankMeta.id,
        relativePath: null,
        title: blankMeta.title,
        initialContent: '',
        policy,
      });
      await saveProjectMeta(blankMeta);
      await saveDocumentVcs(blankDoc);
      setProjectMetas([blankMeta]);
      persistPreferences({ activeProjectId: blankMeta.id });
      await activateProject(blankMeta);
    },
    [activateProject, persistPreferences, projectMetas],
  );

  const updatePolicy = useCallback(
    (nextPolicy: InkwashPolicyConfig, scope: 'project' | 'file' = 'project') => {
      const meta = activeMetaRef.current;
      const doc = projectRef.current;
      if (!meta) return;
      if (scope === 'project' || meta.sourceType !== 'folder') {
        // E06: changing the project default must not silently drop a file-level override.
        void updateProjectMeta({ defaultPolicy: nextPolicy });
        if (doc && doc.hasPolicyOverride && meta.sourceType !== 'folder') {
          void persistProject({
            ...doc,
            policy: nextPolicy,
            hasPolicyOverride: false,
            updatedAt: new Date().toISOString(),
          });
        }
        return;
      }
      if (doc) {
        void persistProject({
          ...doc,
          policy: nextPolicy,
          hasPolicyOverride: true,
          updatedAt: new Date().toISOString(),
        });
      }
    },
    [persistProject, updateProjectMeta],
  );

  const resetFilePolicyOverride = useCallback(() => {
    const meta = activeMetaRef.current;
    const doc = projectRef.current;
    if (!meta || !doc) return;
    void persistProject({
      ...doc,
      policy: meta.defaultPolicy,
      hasPolicyOverride: false,
      updatedAt: new Date().toISOString(),
    });
  }, [persistProject]);

  const updateKnownEntities = useCallback(
    (entities: string[], scope: 'project' | 'file' = 'project') => {
      const meta = activeMetaRef.current;
      const doc = projectRef.current;
      if (!meta) return;
      if (scope === 'project' || meta.sourceType !== 'folder') {
        void updateProjectMeta({ sharedEntities: entities });
        return;
      }
      if (doc) {
        void persistProject({
          ...doc,
          fileEntities: entities,
          knownEntities: mergeKnownEntities(meta.sharedEntities, entities),
          updatedAt: new Date().toISOString(),
        });
      }
    },
    [persistProject, updateProjectMeta],
  );

  const commitUserEdit = useCallback(
    (
      content: string,
      message: string,
      actor: 'user' | 'hunk-revert' | 'disk-sync' | 'format' = 'user',
      options?: { autoFormat?: boolean },
    ): CommitResult | null => {
      const cur = projectRef.current;
      if (!cur) return null;
      const head = getHeadRevision(cur);
      const committed = commitRevision(cur, { content, actor, message });
      let finalProject = committed.project;
      let finalRevision = committed.revision;
      let compareBase = head.id;
      let autoFormatted = false;

      if (options?.autoFormat && actor !== 'format') {
        const formatted = formatArticleText(content);
        if (formatted && formatted !== content) {
          const formattedCommit = commitRevision(finalProject, {
            content: formatted,
            actor: 'format',
            message: '格式化文本',
          });
          finalProject = formattedCommit.project;
          finalRevision = formattedCommit.revision;
          compareBase = committed.revision.id;
          autoFormatted = true;
        }
      }

      const saved = persistProject(finalProject);
      setCompareBaseId(compareBase);
      setCompareTargetId(finalRevision.id);
      const forked = committed.forkedBranch;
      return {
        revision: finalRevision,
        saved,
        ...(autoFormatted ? { autoFormatted: true } : {}),
        ...(forked ? { forkedBranch: forked } : {}),
      };
    },
    [persistProject],
  );

  const pullFromDisk = useCallback(async (): Promise<{ changed: boolean; message: string }> => {
    const meta = activeMetaRef.current;
    const doc = projectRef.current;
    if (!meta || !doc || meta.sourceType === 'manual') {
      return { changed: false, message: '当前文稿未关联本地文件' };
    }
    const docId = doc.id;
    const expectedHead = doc.headRevisionId;
    const diskText = await fs.readDiskFile(meta, doc.relativePath ?? null);
    if (diskText === null) {
      throw new Error('无法读取本地文件，请先点击恢复目录/文件授权');
    }
    const latest = projectRef.current;
    if (!latest || latest.id !== docId) throw new Error('读取期间已切换文稿，已取消拉取');
    if (latest.headRevisionId !== expectedHead) throw new Error('读取期间正文有新版本，请重新拉取');
    const diskHash = computeLosslessFingerprint(diskText);
    const head = getHeadRevision(latest);
    if (diskText === head.content) {
      void persistProject(
        { ...latest, lastSyncedContentHash: diskHash, lastSyncedAt: new Date().toISOString() },
        { skipWriteBack: true },
      );
      return { changed: false, message: '本地磁盘文件与当前版本一致，无需同步' };
    }
    const committed = commitRevision(latest, {
      content: diskText,
      actor: 'disk-sync',
      message: '从本地磁盘拉取外部更新',
    });
    const withFormat = appendFormattedRevisionIfNeeded(committed.project);
    const synced: WorkspaceProject = {
      ...withFormat.doc,
      lastSyncedContentHash: diskHash,
      lastSyncedAt: new Date().toISOString(),
    };
    void persistProject(synced, { skipWriteBack: true });
    setCompareBaseId(withFormat.formatted ? committed.revision.id : head.id);
    setCompareTargetId(synced.headRevisionId);
    return {
      changed: true,
      message: withFormat.formatted
        ? '已从磁盘拉取更新并新增格式化版本'
        : '已从磁盘拉取更新并记录为新版本',
    };
  }, [fs, persistProject]);

  const pushToDisk = useCallback(
    async (opts?: { force?: boolean }): Promise<string> => {
      const meta = activeMetaRef.current;
      const doc = projectRef.current;
      if (!meta || !doc || meta.sourceType === 'manual') {
        throw new Error('当前文稿未关联本地文件');
      }
      return writeBackToDisk(doc.id, { force: Boolean(opts?.force) });
    },
    [writeBackToDisk],
  );

  const checkout = useCallback(
    (revId: string) => {
      const cur = projectRef.current;
      if (!cur) return;
      const next = checkoutRevision(cur, revId);
      void persistProject(next);
      const rev = next.revisions[revId];
      if (rev) {
        setCompareBaseId(rev.parentId ?? getRootRevision(next).id);
        setCompareTargetId(rev.id);
      }
    },
    [persistProject],
  );

  const createBranch = useCallback(
    (fromId: string, name: string) => {
      const cur = projectRef.current;
      if (!cur) return;
      void persistProject(createBranchFromRevision(cur, fromId, name));
    },
    [persistProject],
  );

  /** W10: imported histories become a separate document, never overwrite the current one. */
  const importBundle = useCallback(
    async (imported: WorkspaceProject): Promise<{ ok: boolean; message: string }> => {
      const { errors } = validateProjectDag(imported);
      if (errors.length)
        return { ok: false, message: `历史包校验失败：${errors.slice(0, 3).join('；')}` };
      const meta = await createManualProject(`导入：${imported.title}`, '', imported);
      return { ok: true, message: `已导入为新文稿「${meta.title}」，原文稿保持不变` };
    },
    [createManualProject],
  );

  const saveProfiles = useCallback((profiles: ProviderProfile[], activeProfileId: string) => {
    setProviderState({ profiles, activeProfileId });
    saveProviderProfiles(profiles, activeProfileId);
  }, []);

  const selectProfile = useCallback(
    (profileId: string) => saveProfiles(providerState.profiles, profileId),
    [providerState.profiles, saveProfiles],
  );

  const changeExecutionMode = useCallback(
    (mode: AgentExecutionMode) => {
      executionModeRef.current = mode;
      setExecutionMode(mode);
      persistPreferences({ executionMode: mode });
    },
    [persistPreferences],
  );

  const changeMaxLoopSteps = useCallback(
    (steps: number) => {
      setMaxLoopSteps(steps);
      persistPreferences({ maxLoopSteps: steps });
    },
    [persistPreferences],
  );

  // ------------------------------------------------------------------------------------------
  // Sidebar project groups (browser-local preference)
  // ------------------------------------------------------------------------------------------

  const commitGroups = useCallback(
    (groups: ProjectGroup[], map: Record<string, string>) => {
      groupsRef.current = { groups, map };
      setProjectGroups(groups);
      setProjectGroupMap(map);
      persistPreferences({ projectGroups: groups, projectGroupMap: map });
    },
    [persistPreferences],
  );

  const createProjectGroup = useCallback(
    (name: string, moveProjectId?: string): string | null => {
      const clean = name.trim().slice(0, 40);
      if (!clean) return null;
      const id = `grp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const { groups, map } = groupsRef.current;
      commitGroups(
        [...groups, { id, name: clean }],
        moveProjectId ? { ...map, [moveProjectId]: id } : map,
      );
      return id;
    },
    [commitGroups],
  );

  const renameProjectGroup = useCallback(
    (groupId: string, name: string) => {
      const clean = name.trim().slice(0, 40);
      if (!clean) return;
      const { groups, map } = groupsRef.current;
      commitGroups(
        groups.map((g) => (g.id === groupId ? { ...g, name: clean } : g)),
        map,
      );
    },
    [commitGroups],
  );

  /** Deletes a group; its projects become ungrouped (never deleted). */
  const deleteProjectGroup = useCallback(
    (groupId: string) => {
      const { groups, map } = groupsRef.current;
      const nextMap = Object.fromEntries(Object.entries(map).filter(([, g]) => g !== groupId));
      commitGroups(
        groups.filter((g) => g.id !== groupId),
        nextMap,
      );
    },
    [commitGroups],
  );

  const moveProjectToGroup = useCallback(
    (projectId: string, groupId: string | null) => {
      const { groups, map } = groupsRef.current;
      const next = moveProjectInGroupMap(groups, map, projectId, groupId);
      commitGroups(next.groups, next.map);
    },
    [commitGroups],
  );

  const moveProjectGroup = useCallback(
    (groupId: string, delta: -1 | 1) => {
      const { groups, map } = groupsRef.current;
      const i = groups.findIndex((g) => g.id === groupId);
      const j = i + delta;
      if (i < 0 || j < 0 || j >= groups.length) return;
      const next = [...groups];
      [next[i], next[j]] = [next[j]!, next[i]!];
      commitGroups(next, map);
    },
    [commitGroups],
  );

  const reorderProjectGroup = useCallback(
    (sourceGroupId: string, targetGroupId: string, position: GroupDropPosition) => {
      const { groups, map } = groupsRef.current;
      const next = reorderProjectGroups(groups, sourceGroupId, targetGroupId, position);
      if (next === groups) return;
      commitGroups(next, map);
    },
    [commitGroups],
  );

  const togglePinProject = useCallback(
    (projectId: string) => {
      const prev = pinnedRef.current;
      const next = prev.includes(projectId)
        ? prev.filter((id) => id !== projectId)
        : [projectId, ...prev];
      pinnedRef.current = next;
      setPinnedProjectIds(next);
      persistPreferences({ pinnedProjectIds: next });
    },
    [persistPreferences],
  );

  const toggleProjectGroupCollapsed = useCallback(
    (groupId: string) => {
      const { groups, map } = groupsRef.current;
      commitGroups(
        groups.map((g) => (g.id === groupId ? { ...g, isCollapsed: !g.isCollapsed } : g)),
        map,
      );
    },
    [commitGroups],
  );

  const changeAutoRescan = useCallback(
    (next: AutoRescanPrefs) => {
      setAutoRescan(next);
      persistPreferences({
        autoRescanAfterManualEdit: next.afterManualEdit,
        autoRescanAfterEnginePatch: next.afterEnginePatch,
      });
    },
    [persistPreferences],
  );

  const changeSelectedInkwashModelId = useCallback(
    (modelId: string) => {
      setSelectedInkwashModelId(modelId);
      persistPreferences({ selectedInkwashModelId: modelId });
    },
    [persistPreferences],
  );

  const headContent = activeDocument
    ? (activeDocument.revisions[activeDocument.headRevisionId]?.content ?? '')
    : '';
  const isDirtyAgainstDisk =
    activeMeta?.sourceType !== 'manual' &&
    fs.diskContent !== null &&
    headContent !== fs.diskContent;

  return {
    fs,
    projectMetas,
    activeMeta,
    activeDocument,
    projectRef,
    fileBadges,
    turns,
    turnsRef,
    chatBook,
    activeThreadIdRef,
    newChatThread,
    switchChatThread,
    renameChatThread,
    deleteChatThread,
    providerState,
    compareBaseId,
    compareTargetId,
    setCompareBaseId,
    setCompareTargetId,
    executionMode,
    executionModeRef,
    maxLoopSteps,
    autoRescan,
    selectedInkwashModelId,
    projectGroups,
    projectGroupMap,
    pinnedProjectIds,
    togglePinProject,
    createProjectGroup,
    renameProjectGroup,
    deleteProjectGroup,
    moveProjectToGroup,
    moveProjectGroup,
    reorderProjectGroup,
    toggleProjectGroupCollapsed,
    isDirtyAgainstDisk,
    notice,
    pushNotice,
    persistProject,
    mutateDocument,
    mutateNotes,
    persistTurns,
    switchProject,
    openFolderFile,
    createManualProject,
    createLinkedFileProject,
    createLinkedFolderProject,
    updateProjectMeta,
    backupActiveToHidden,
    renameProject,
    removeProject,
    updatePolicy,
    resetFilePolicyOverride,
    updateKnownEntities,
    commitUserEdit,
    pullFromDisk,
    pushToDisk,
    checkout,
    createBranch,
    importBundle,
    saveProfiles,
    selectProfile,
    changeExecutionMode,
    changeMaxLoopSteps,
    changeAutoRescan,
    changeSelectedInkwashModelId,
  };
}
