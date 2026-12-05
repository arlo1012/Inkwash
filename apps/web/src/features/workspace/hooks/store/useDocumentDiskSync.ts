import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import {
  buildDocumentKey,
  checkoutRevision,
  commitRevision,
  computeLosslessFingerprint,
  createBranchFromRevision,
  createWorkspaceProject,
  formatArticleText,
  getHeadRevision,
  getRootRevision,
  resetToRevision,
  type DocumentNote,
  type ProjectMeta,
  type WorkspaceProject,
} from '@inkwash/core';
import {
  listAllDocumentsForProject,
  loadDocumentVcsDetailed,
  loadProjectSessionRecord,
  saveDocumentVcsChecked,
  saveProjectSession,
} from '../../../../infra/storage/db';
import { createBook, type ChatBook } from '../../../chat/chatThreads';
import { migrateLegacyNotes } from '../../../editor/legacyNotes';
import type { useLocalFsBridge } from '../useLocalFsBridge';
import {
  appendFormattedRevisionIfNeeded,
  applyEffectiveProjectDefaults,
  DiskConflictError,
  fingerprintLike,
  hiddenKeyFor,
  type CommitResult,
  type DocBinding,
  type FileScanBadge,
  type StoreNotice,
} from './types';

const SYNC_CHANNEL = 'inkwash-doc-sync';

export function useDocumentDiskSync(params: {
  fs: ReturnType<typeof useLocalFsBridge>;
  activeMetaRef: MutableRefObject<ProjectMeta | null>;
  docBindingRef: MutableRefObject<Map<string, DocBinding>>;
  activationSeqRef: MutableRefObject<number>;
  pushNotice: (message: string, tone?: StoreNotice['tone']) => void;
  bookFor: (docKey: string) => ChatBook;
  getPendingBook: (docKey: string) => ChatBook | undefined;
  resetOpenChat: (docKey: string | null, book: ChatBook) => void;
  initial?: {
    activeDocument: WorkspaceProject | null;
    fileBadges: Record<string, FileScanBadge>;
    compareBaseId: string;
    compareTargetId: string;
    knownVersions: Map<string, string>;
  };
}) {
  const {
    fs,
    activeMetaRef,
    docBindingRef,
    activationSeqRef,
    pushNotice,
    bookFor,
    getPendingBook,
    resetOpenChat,
    initial,
  } = params;

  const [activeDocument, setActiveDocument] = useState<WorkspaceProject | null>(
    () => initial?.activeDocument ?? null,
  );
  const projectRef = useRef<WorkspaceProject | null>(initial?.activeDocument ?? null);
  const [fileBadges, setFileBadges] = useState<Record<string, FileScanBadge>>(
    () => initial?.fileBadges ?? {},
  );
  const [compareBaseId, setCompareBaseId] = useState<string>(() => initial?.compareBaseId ?? '');
  const [compareTargetId, setCompareTargetId] = useState<string>(
    () => initial?.compareTargetId ?? '',
  );

  /** Last stored `updatedAt` known to this tab, per document (optimistic concurrency). */
  const knownVersionRef = useRef(new Map<string, string>(initial?.knownVersions ?? []));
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
    [activeMetaRef, pushNotice, setActiveDoc],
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
      // Merge only the sync metadata into whatever is the latest state now.
      const latest = projectRef.current;
      if (latest && latest.id === docId) {
        const next = { ...latest, lastSyncedContentHash: contentHash, lastSyncedAt: syncedAt };
        setActiveDoc(next);
        void storeDocument(next);
      }
      return '已写回本地文件';
    },
    [docBindingRef, fs, setActiveDoc, storeDocument],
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
    [activeMetaRef, docBindingRef, fs, pushNotice, setActiveDoc, storeDocument, writeBackToDisk],
  );

  /**
   * Applies an update to a document using its latest state. Works for the active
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
      if (ok && binding?.meta.useHiddenWorkspace) {
        void fs.writeHiddenDoc(binding.meta, binding.hiddenKey, next);
      }
      return ok;
    },
    [docBindingRef, fs, persistProject, storeDocument],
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
      resetOpenChat(docKey, getPendingBook(docKey) ?? chosen);
    },
    [
      activationSeqRef,
      docBindingRef,
      fs,
      getPendingBook,
      pushNotice,
      resetOpenChat,
      setActiveDoc,
      storeDocument,
    ],
  );

  // Cross-tab sync: another tab saved the open document -> reload it.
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
  }, [activeMetaRef, pushNotice, setActiveDoc]);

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
  }, [activeMetaRef, bookFor, docBindingRef, fs]);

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
  }, [activeMetaRef, fs, persistProject]);

  const pushToDisk = useCallback(
    async (opts?: { force?: boolean }): Promise<string> => {
      const meta = activeMetaRef.current;
      const doc = projectRef.current;
      if (!meta || !doc || meta.sourceType === 'manual') {
        throw new Error('当前文稿未关联本地文件');
      }
      return writeBackToDisk(doc.id, { force: Boolean(opts?.force) });
    },
    [activeMetaRef, writeBackToDisk],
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

  const resetToRev = useCallback(
    (revId: string): { removedCount: number } => {
      const cur = projectRef.current;
      if (!cur) return { removedCount: 0 };
      const { project: next, removedCount } = resetToRevision(cur, revId);
      void persistProject(next);
      const rev = next.revisions[revId];
      if (rev) {
        setCompareBaseId(rev.parentId ?? getRootRevision(next).id);
        setCompareTargetId(rev.id);
      }
      return { removedCount };
    },
    [persistProject],
  );

  return {
    activeDocument,
    projectRef,
    setActiveDoc,
    fileBadges,
    setFileBadges,
    hydrateFileBadges,
    compareBaseId,
    compareTargetId,
    setCompareBaseId,
    setCompareTargetId,
    knownVersionRef,
    persistProject,
    mutateDocument,
    mutateNotes,
    openDocumentForProject,
    backupActiveToHidden,
    commitUserEdit,
    pullFromDisk,
    pushToDisk,
    checkout,
    createBranch,
    resetToRev,
  };
}
