import { useCallback, useEffect, useRef, useState } from 'react';
import {
  buildDocumentKey,
  checkoutRevision,
  commitRevision,
  computeContentFingerprint,
  createBranchFromRevision,
  createProjectMeta,
  createWorkspaceProject,
  defaultDeaiPolicy,
  getHeadRevision,
  getRootRevision,
  mergeKnownEntities,
  normalizeExtensions,
  type AgentExecutionMode,
  type ChatTurn,
  type DeaiPolicyConfig,
  type ProjectMeta,
  type ProviderProfile,
  type WorkspaceProject,
} from '@deai-studio/core';
import {
  deleteProjectCascade,
  ensureInitialProjects,
  listAllDocumentsForProject,
  loadAppPreferences,
  loadDocumentVcs,
  loadProjectSession,
  saveAppPreferences,
  saveDocumentVcs,
  saveHandleBundle,
  saveProjectMeta,
  saveProjectSession,
} from '../../../infra/storage/db';
import { loadProviderProfiles, saveProviderProfiles } from '../../../infra/storage/providers';
import { flattenFilePaths } from '../../../infra/fs/localFs';
import type { FsDirectoryHandle, FsFileHandle, StoredHandleBundle } from '../../../infra/fs/types';
import { useLocalFsBridge } from './useLocalFsBridge';

export type FileScanBadge = 'clean' | 'warn' | 'unscanned';

export function useWorkspaceStore(themeMode: 'light' | 'dark' | 'system') {
  const fs = useLocalFsBridge();

  const [projectMetas, setProjectMetas] = useState<ProjectMeta[]>([]);
  const [activeMeta, setActiveMeta] = useState<ProjectMeta | null>(null);
  const activeMetaRef = useRef<ProjectMeta | null>(null);
  activeMetaRef.current = activeMeta;

  // Strictly scoped active single-document VCS (type 1/2 = project doc; type 3 = active file doc)
  const [activeDocument, setActiveDocument] = useState<WorkspaceProject | null>(null);
  const projectRef = useRef<WorkspaceProject | null>(null);
  projectRef.current = activeDocument;

  const [fileBadges, setFileBadges] = useState<Record<string, FileScanBadge>>({});
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const turnsRef = useRef<ChatTurn[]>([]);
  turnsRef.current = turns;

  const [providerState, setProviderState] = useState<{
    profiles: ProviderProfile[];
    activeProfileId: string;
  }>(() => loadProviderProfiles());

  const [compareBaseId, setCompareBaseId] = useState<string>('');
  const [compareTargetId, setCompareTargetId] = useState<string>('');
  const [executionMode, setExecutionMode] = useState<AgentExecutionMode>('auto');
  const [maxLoopSteps, setMaxLoopSteps] = useState<number>(8);

  const hydrateFileBadges = useCallback(async (projectId: string) => {
    const docs = await listAllDocumentsForProject(projectId);
    const map: Record<string, FileScanBadge> = {};
    for (const d of docs) {
      if (!d.relativePath) continue;
      const head = getHeadRevision(d);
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

  const openDocumentForProject = useCallback(
    async (meta: ProjectMeta, relativePath: string | null) => {
      const docKey = buildDocumentKey(meta.id, relativePath);
      const hiddenKey = relativePath ?? meta.sourceLabel ?? meta.id;

      let diskText: string | null = null;
      if (meta.sourceType !== 'manual') {
        diskText = await fs.readDiskFile(meta, relativePath);
      } else {
        fs.setDiskContent(null);
      }

      const [idbDoc, hiddenDoc] = await Promise.all([
        loadDocumentVcs(docKey),
        meta.useHiddenWorkspace ? fs.readHiddenDoc(meta, hiddenKey) : Promise.resolve(null),
      ]);

      let resolved = idbDoc;
      if (hiddenDoc && (!idbDoc || Date.parse(hiddenDoc.updatedAt) > Date.parse(idbDoc.updatedAt))) {
        resolved = { ...hiddenDoc, id: docKey, projectId: meta.id, relativePath };
        await saveDocumentVcs(resolved);
      }

      if (!resolved) {
        const initialContent = diskText ?? '';
        const title = relativePath ? relativePath.split('/').pop() ?? relativePath : meta.title;
        resolved = createWorkspaceProject({
          id: docKey,
          projectId: meta.id,
          relativePath,
          title,
          initialContent,
          policy: meta.defaultPolicy,
          knownEntities: meta.sharedEntities,
          fileEntities: [],
          lastSyncedContentHash: diskText !== null ? computeContentFingerprint(diskText) : null,
          lastSyncedAt: diskText !== null ? new Date().toISOString() : null,
        });
        await saveDocumentVcs(resolved);
        if (meta.useHiddenWorkspace) {
          void fs.writeHiddenDoc(meta, hiddenKey, resolved);
        }
      } else {
        resolved = applyEffectiveProjectDefaults(resolved, meta);
      }

      projectRef.current = resolved;
      setActiveDocument(resolved);
      const head = getHeadRevision(resolved);
      const root = getRootRevision(resolved);
      setCompareBaseId(head.parentId ?? root.id);
      setCompareTargetId(head.id);

      const [idbTurns, hiddenTurns] = await Promise.all([
        loadProjectSession(docKey),
        meta.useHiddenWorkspace ? fs.readHiddenChat(meta, hiddenKey) : Promise.resolve(null),
      ]);
      const chosenTurns =
        hiddenTurns && hiddenTurns.length > idbTurns.length ? hiddenTurns : idbTurns;
      turnsRef.current = chosenTurns;
      setTurns(chosenTurns);
      if (chosenTurns !== idbTurns) {
        void saveProjectSession(docKey, chosenTurns);
      }
    },
    [applyEffectiveProjectDefaults, fs],
  );

  const activateProject = useCallback(
    async (meta: ProjectMeta) => {
      activeMetaRef.current = meta;
      setActiveMeta(meta);
      const { tree } = await fs.loadForProject(meta);

      // Sync shared config from `.deai-studio/project.json` when available and newer
      let effectiveMeta = meta;
      if (meta.useHiddenWorkspace) {
        const hiddenCfg = await fs.readHiddenConfig(meta);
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
          activeMetaRef.current = effectiveMeta;
          setActiveMeta(effectiveMeta);
          setProjectMetas((prev) =>
            prev.map((p) => (p.id === effectiveMeta.id ? effectiveMeta : p)),
          );
        }
      }

      if (effectiveMeta.sourceType === 'folder') {
        await hydrateFileBadges(effectiveMeta.id);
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
          await openDocumentForProject(effectiveMeta, chosenPath);
        } else {
          projectRef.current = null;
          setActiveDocument(null);
          turnsRef.current = [];
          setTurns([]);
        }
      } else {
        setFileBadges({});
        await openDocumentForProject(effectiveMeta, null);
      }
    },
    [fs, hydrateFileBadges, openDocumentForProject],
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
      await activateProject(initial);
    })();
    return () => {
      active = false;
    };
  }, []);

  const persistPreferences = useCallback(
    (
      patch: Partial<{
        activeProjectId: string | null;
        executionMode: AgentExecutionMode;
        maxLoopSteps: number;
      }>,
    ) => {
      void loadAppPreferences().then((curr) =>
        saveAppPreferences({ ...curr, ...patch, themeMode }),
      );
    },
    [themeMode],
  );

  const persistProject = useCallback(
    (nextDoc: WorkspaceProject) => {
      const meta = activeMetaRef.current;
      projectRef.current = nextDoc;
      setActiveDocument(nextDoc);
      void saveDocumentVcs(nextDoc);

      if (meta && nextDoc.relativePath) {
        const head = getHeadRevision(nextDoc);
        const badge: FileScanBadge = !head.scanReport
          ? 'unscanned'
          : head.scanReport.routing.targetMet
            ? 'clean'
            : 'warn';
        setFileBadges((prev) => ({ ...prev, [nextDoc.relativePath!]: badge }));
      }

      if (meta?.useHiddenWorkspace) {
        const hiddenKey = nextDoc.relativePath ?? meta.sourceLabel ?? meta.id;
        void fs.writeHiddenDoc(meta, hiddenKey, nextDoc);
      }

      // Optional auto write-back when enabled in settings
      if (meta && meta.sourceType !== 'manual' && meta.syncWriteMode === 'auto') {
        const head = getHeadRevision(nextDoc);
        const hash = computeContentFingerprint(head.content);
        if (hash !== nextDoc.lastSyncedContentHash) {
          void fs
            .writeDiskFile(meta, nextDoc.relativePath ?? null, head.content)
            .then(({ contentHash, syncedAt }) => {
              const synced: WorkspaceProject = {
                ...nextDoc,
                lastSyncedContentHash: contentHash,
                lastSyncedAt: syncedAt,
              };
              projectRef.current = synced;
              setActiveDocument(synced);
              void saveDocumentVcs(synced);
              if (meta.useHiddenWorkspace) {
                const hiddenKey = synced.relativePath ?? meta.sourceLabel ?? meta.id;
                void fs.writeHiddenDoc(meta, hiddenKey, synced);
              }
            })
            .catch(() => undefined);
        }
      }
    },
    [fs],
  );

  const persistTurns = useCallback(
    (docKey: string, nextTurns: ChatTurn[]) => {
      turnsRef.current = nextTurns;
      setTurns(nextTurns);
      void saveProjectSession(docKey, nextTurns);
      const meta = activeMetaRef.current;
      const doc = projectRef.current;
      if (meta?.useHiddenWorkspace && doc) {
        const hiddenKey = doc.relativePath ?? meta.sourceLabel ?? meta.id;
        void fs.writeHiddenChat(meta, hiddenKey, nextTurns);
      }
    },
    [fs],
  );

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
      const updatedMeta: ProjectMeta = {
        ...meta,
        activeFilePath: relativePath,
        updatedAt: new Date().toISOString(),
      };
      activeMetaRef.current = updatedMeta;
      setActiveMeta(updatedMeta);
      setProjectMetas((prev) => prev.map((p) => (p.id === updatedMeta.id ? updatedMeta : p)));
      void saveProjectMeta(updatedMeta);
      await openDocumentForProject(updatedMeta, relativePath);
    },
    [openDocumentForProject],
  );

  const createManualProject = useCallback(
    async (title: string, initialContent: string): Promise<ProjectMeta> => {
      const policy = activeMetaRef.current?.defaultPolicy ?? defaultDeaiPolicy('all-green', 'llm-first');
      const meta = createProjectMeta({
        title: title.trim() || `新文稿 ${projectMetas.length + 1}`,
        sourceType: 'manual',
        defaultPolicy: policy,
      });
      const doc = createWorkspaceProject({
        id: meta.id,
        projectId: meta.id,
        relativePath: null,
        title: meta.title,
        initialContent,
        policy,
      });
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
      const policy = activeMetaRef.current?.defaultPolicy ?? defaultDeaiPolicy('all-green', 'llm-first');
      const meta = createProjectMeta({
        title: params.title.trim() || params.fileName,
        sourceType: 'file',
        sourceLabel: params.fileName,
        useHiddenWorkspace: Boolean(params.useHiddenWorkspace && params.workspaceDirHandle),
        syncWriteMode: params.syncWriteMode,
        defaultPolicy: policy,
      });
      const bundle: StoredHandleBundle = {
        projectId: meta.id,
        ...(params.fileHandle ? { fileHandle: params.fileHandle } : {}),
        ...(params.workspaceDirHandle ? { workspaceDirHandle: params.workspaceDirHandle } : {}),
        ...(!params.fileHandle ? { fallbackFiles: { __single__: params.content } } : {}),
        updatedAt: new Date().toISOString(),
      };
      const doc = createWorkspaceProject({
        id: meta.id,
        projectId: meta.id,
        relativePath: null,
        title: params.fileName,
        initialContent: params.content,
        policy,
        lastSyncedContentHash: computeContentFingerprint(params.content),
        lastSyncedAt: new Date().toISOString(),
      });
      await saveProjectMeta(meta);
      await saveHandleBundle(bundle);
      await saveDocumentVcs(doc);
      setProjectMetas((prev) => [meta, ...prev]);
      persistPreferences({ activeProjectId: meta.id });
      await activateProject(meta);
      if (meta.useHiddenWorkspace) {
        void fs.writeHiddenConfig(meta);
        void fs.writeHiddenDoc(meta, params.fileName, doc);
      }
      return meta;
    },
    [activateProject, fs, persistPreferences],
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
      const policy = activeMetaRef.current?.defaultPolicy ?? defaultDeaiPolicy('all-green', 'llm-first');
      const meta = createProjectMeta({
        title: params.title.trim() || params.dirName,
        sourceType: 'folder',
        sourceLabel: params.dirName,
        allowedExtensions: normalizeExtensions(params.allowedExtensions),
        useHiddenWorkspace: Boolean(params.useHiddenWorkspace && params.dirHandle),
        syncWriteMode: params.syncWriteMode,
        defaultPolicy: policy,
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
        void fs.writeHiddenConfig(meta);
      }
      return meta;
    },
    [activateProject, fs, persistPreferences],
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
      await saveProjectMeta(next);
      if (next.useHiddenWorkspace) {
        void fs.writeHiddenConfig(next);
      }

      // Propagate updated shared policy / shared entities to active doc immediately
      const doc = projectRef.current;
      if (doc) {
        const updatedDoc = applyEffectiveProjectDefaults(doc, next);
        projectRef.current = updatedDoc;
        setActiveDocument(updatedDoc);
        void saveDocumentVcs(updatedDoc);
      }

      if (patch.allowedExtensions && next.sourceType === 'folder') {
        await fs.refreshTree(next);
      }
    },
    [applyEffectiveProjectDefaults, fs],
  );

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
      const remaining = projectMetas.filter((p) => p.id !== projectId);
      if (remaining.length > 0) {
        setProjectMetas(remaining);
        if (activeMetaRef.current?.id === projectId) {
          persistPreferences({ activeProjectId: remaining[0]!.id });
          await activateProject(remaining[0]!);
        }
        return;
      }
      const policy = defaultDeaiPolicy('all-green', 'llm-first');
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
    (nextPolicy: DeaiPolicyConfig, scope: 'project' | 'file' = 'project') => {
      const meta = activeMetaRef.current;
      const doc = projectRef.current;
      if (!meta) return;
      if (scope === 'project' || meta.sourceType !== 'folder') {
        void updateProjectMeta({ defaultPolicy: nextPolicy });
        if (doc && doc.hasPolicyOverride) {
          persistProject({ ...doc, policy: nextPolicy, hasPolicyOverride: false, updatedAt: new Date().toISOString() });
        }
        return;
      }
      if (doc) {
        persistProject({ ...doc, policy: nextPolicy, hasPolicyOverride: true, updatedAt: new Date().toISOString() });
      }
    },
    [persistProject, updateProjectMeta],
  );

  const resetFilePolicyOverride = useCallback(() => {
    const meta = activeMetaRef.current;
    const doc = projectRef.current;
    if (!meta || !doc) return;
    persistProject({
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
        persistProject({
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
      actor: 'user' | 'hunk-revert' | 'disk-sync' = 'user',
    ) => {
      const cur = projectRef.current;
      if (!cur) return null;
      const head = getHeadRevision(cur);
      const committed = commitRevision(cur, { content, actor, message });
      persistProject(committed.project);
      setCompareBaseId(head.id);
      setCompareTargetId(committed.revision.id);
      return committed.revision;
    },
    [persistProject],
  );

  const pullFromDisk = useCallback(async (): Promise<{ changed: boolean; message: string }> => {
    const meta = activeMetaRef.current;
    const doc = projectRef.current;
    if (!meta || !doc || meta.sourceType === 'manual') {
      return { changed: false, message: '当前文稿未关联本地文件' };
    }
    const diskText = await fs.readDiskFile(meta, doc.relativePath ?? null);
    if (diskText === null) {
      throw new Error('无法读取本地文件，请先点击恢复目录/文件授权');
    }
    const diskHash = computeContentFingerprint(diskText);
    const head = getHeadRevision(doc);
    const headHash = computeContentFingerprint(head.content);
    if (diskHash === headHash) {
      persistProject({ ...doc, lastSyncedContentHash: diskHash, lastSyncedAt: new Date().toISOString() });
      return { changed: false, message: '本地磁盘文件与当前版本一致，无需同步' };
    }
    const committed = commitRevision(doc, {
      content: diskText,
      actor: 'disk-sync',
      message: '从本地磁盘拉取外部更新',
    });
    const synced: WorkspaceProject = {
      ...committed.project,
      lastSyncedContentHash: diskHash,
      lastSyncedAt: new Date().toISOString(),
    };
    persistProject(synced);
    setCompareBaseId(head.id);
    setCompareTargetId(committed.revision.id);
    const versionNum = Object.keys(synced.revisions).length;
    return { changed: true, message: `已从磁盘拉取更新，记录为 v${versionNum}` };
  }, [fs, persistProject]);

  const pushToDisk = useCallback(async (): Promise<string> => {
    const meta = activeMetaRef.current;
    const doc = projectRef.current;
    if (!meta || !doc || meta.sourceType === 'manual') {
      throw new Error('当前文稿未关联本地文件');
    }
    const head = getHeadRevision(doc);
    const { contentHash, syncedAt } = await fs.writeDiskFile(
      meta,
      doc.relativePath ?? null,
      head.content,
    );
    const synced: WorkspaceProject = {
      ...doc,
      lastSyncedContentHash: contentHash,
      lastSyncedAt: syncedAt,
    };
    projectRef.current = synced;
    setActiveDocument(synced);
    void saveDocumentVcs(synced);
    if (meta.useHiddenWorkspace) {
      const hiddenKey = synced.relativePath ?? meta.sourceLabel ?? meta.id;
      void fs.writeHiddenDoc(meta, hiddenKey, synced);
    }
    return '已成功写回本地文件';
  }, [fs]);

  const checkout = useCallback(
    (revId: string) => {
      const cur = projectRef.current;
      if (!cur) return;
      const next = checkoutRevision(cur, revId);
      persistProject(next);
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
      persistProject(createBranchFromRevision(cur, fromId, name));
    },
    [persistProject],
  );

  const importBundle = useCallback(
    (imported: WorkspaceProject) => {
      const cur = projectRef.current;
      const meta = activeMetaRef.current;
      const scoped: WorkspaceProject = {
        ...imported,
        id: cur?.id ?? imported.id,
        projectId: meta?.id ?? imported.projectId,
        relativePath: cur?.relativePath ?? null,
      };
      persistProject(scoped);
      const head = getHeadRevision(scoped);
      setCompareBaseId(head.parentId ?? getRootRevision(scoped).id);
      setCompareTargetId(head.id);
    },
    [persistProject],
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

  const headContent = activeDocument ? getHeadRevision(activeDocument).content : '';
  const isDirtyAgainstDisk =
    activeMeta?.sourceType !== 'manual' &&
    fs.diskContent !== null &&
    computeContentFingerprint(headContent) !== computeContentFingerprint(fs.diskContent);

  return {
    fs,
    projectMetas,
    activeMeta,
    activeDocument,
    projectRef,
    fileBadges,
    turns,
    turnsRef,
    providerState,
    compareBaseId,
    compareTargetId,
    setCompareBaseId,
    setCompareTargetId,
    executionMode,
    maxLoopSteps,
    isDirtyAgainstDisk,
    persistProject,
    persistTurns,
    switchProject,
    openFolderFile,
    createManualProject,
    createLinkedFileProject,
    createLinkedFolderProject,
    updateProjectMeta,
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
  };
}
