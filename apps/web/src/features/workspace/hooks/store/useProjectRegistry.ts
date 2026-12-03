import { useCallback, useState, type MutableRefObject } from 'react';
import {
  commitRevision,
  computeLosslessFingerprint,
  createProjectMeta,
  createWorkspaceProject,
  defaultInkwashPolicy,
  getHeadRevision,
  mergeKnownEntities,
  normalizeExtensions,
  validateProjectDag,
  type InkwashPolicyConfig,
  type ProjectMeta,
  type WorkspaceProject,
} from '@inkwash/core';
import {
  deleteProjectCascade,
  saveDocumentVcs,
  saveHandleBundle,
  saveProjectMeta,
} from '../../../../infra/storage/db';
import { flattenFilePaths } from '../../../../infra/fs/localFs';
import {
  loadHiddenDocumentVcs,
  loadHiddenProjectConfig,
} from '../../../../infra/fs/hiddenWorkspace';
import type {
  FsDirectoryHandle,
  FsFileHandle,
  StoredHandleBundle,
} from '../../../../infra/fs/types';
import { createBook, type ChatBook } from '../../../chat/chatThreads';
import type { useLocalFsBridge } from '../useLocalFsBridge';
import {
  appendFormattedRevisionIfNeeded,
  applyEffectiveProjectDefaults,
  type AppPreferencesPatch,
  type DocBinding,
  type FileScanBadge,
  type StoreNotice,
} from './types';

export function useProjectRegistry(params: {
  fs: ReturnType<typeof useLocalFsBridge>;
  activeMetaRef: MutableRefObject<ProjectMeta | null>;
  docBindingRef: MutableRefObject<Map<string, DocBinding>>;
  activationSeqRef: MutableRefObject<number>;
  projectRef: MutableRefObject<WorkspaceProject | null>;
  setActiveDoc: (doc: WorkspaceProject | null) => void;
  setFileBadges: (badges: Record<string, FileScanBadge>) => void;
  hydrateFileBadges: (projectId: string) => Promise<void>;
  openDocumentForProject: (
    meta: ProjectMeta,
    relativePath: string | null,
    seq: number,
  ) => Promise<void>;
  persistProject: (
    nextDoc: WorkspaceProject,
    opts?: { skipWriteBack?: boolean },
  ) => Promise<boolean>;
  resetOpenChat: (docKey: string | null, book: ChatBook) => void;
  persistPreferences: (patch: AppPreferencesPatch) => void;
  pushNotice: (message: string, tone?: StoreNotice['tone']) => void;
  removeProjectFromGroupsAndPins: (projectId: string) => void;
  initial?: {
    projectMetas: ProjectMeta[];
    activeMeta: ProjectMeta | null;
  };
}) {
  const {
    fs,
    activeMetaRef,
    docBindingRef,
    activationSeqRef,
    projectRef,
    setActiveDoc,
    setFileBadges,
    hydrateFileBadges,
    openDocumentForProject,
    persistProject,
    resetOpenChat,
    persistPreferences,
    pushNotice,
    removeProjectFromGroupsAndPins,
    initial,
  } = params;

  const [projectMetas, setProjectMetas] = useState<ProjectMeta[]>(
    () => initial?.projectMetas ?? [],
  );
  const [activeMeta, setActiveMeta] = useState<ProjectMeta | null>(
    () => initial?.activeMeta ?? null,
  );
  activeMetaRef.current = activeMeta;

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
    [
      activationSeqRef,
      activeMetaRef,
      fs,
      hydrateFileBadges,
      openDocumentForProject,
      resetOpenChat,
      setActiveDoc,
      setFileBadges,
    ],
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
    [activationSeqRef, activeMetaRef, openDocumentForProject],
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
    [activateProject, activeMetaRef, persistPreferences, projectMetas.length],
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
    [activateProject, activeMetaRef, fs, persistPreferences, pushNotice],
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
    [activateProject, activeMetaRef, fs, persistPreferences, pushNotice],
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

      const doc = projectRef.current;
      if (doc) setActiveDoc(applyEffectiveProjectDefaults(doc, next));

      if (patch.allowedExtensions && next.sourceType === 'folder') {
        await fs.refreshTree(next);
      }
    },
    [activeMetaRef, docBindingRef, fs, projectRef, setActiveDoc],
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
    [activeMetaRef, projectMetas],
  );

  const removeProject = useCallback(
    async (projectId: string) => {
      await deleteProjectCascade(projectId);
      removeProjectFromGroupsAndPins(projectId);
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
    [
      activateProject,
      activeMetaRef,
      persistPreferences,
      projectMetas,
      removeProjectFromGroupsAndPins,
    ],
  );

  const updatePolicy = useCallback(
    (nextPolicy: InkwashPolicyConfig, scope: 'project' | 'file' = 'project') => {
      const meta = activeMetaRef.current;
      const doc = projectRef.current;
      if (!meta) return;
      if (scope === 'project' || meta.sourceType !== 'folder') {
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
    [activeMetaRef, persistProject, projectRef, updateProjectMeta],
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
  }, [activeMetaRef, persistProject, projectRef]);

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
    [activeMetaRef, persistProject, projectRef, updateProjectMeta],
  );

  const importBundle = useCallback(
    async (imported: WorkspaceProject): Promise<{ ok: boolean; message: string }> => {
      const { errors } = validateProjectDag(imported);
      if (errors.length) {
        return { ok: false, message: `历史包校验失败：${errors.slice(0, 3).join('；')}` };
      }
      const meta = await createManualProject(`导入：${imported.title}`, '', imported);
      return { ok: true, message: `已导入为新文稿「${meta.title}」，原文稿保持不变` };
    },
    [createManualProject],
  );

  return {
    projectMetas,
    setProjectMetas,
    activeMeta,
    activateProject,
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
    importBundle,
  };
}
