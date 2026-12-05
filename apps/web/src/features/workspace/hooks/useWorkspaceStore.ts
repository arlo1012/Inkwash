import { useCallback, useEffect, useRef, useState } from 'react';
import type { AgentExecutionMode, ProjectMeta } from '@inkwash/core';
import {
  ensureInitialProjects,
  loadAppPreferences,
  loadDocumentVcsDetailed,
  patchAppPreferences,
} from '../../../infra/storage/db';
import { useLocalFsBridge } from './useLocalFsBridge';
import {
  applyEffectiveProjectDefaults,
  type AppPreferencesPatch,
  type AutoRescanPrefs,
  type CommitResult,
  type DocBinding,
  type FileScanBadge,
  type StoreNotice,
} from './store/types';
import { useChatBookState } from './store/useChatBookState';
import { useDocumentDiskSync } from './store/useDocumentDiskSync';
import { useProjectGroups } from './store/useProjectGroups';
import { useProjectRegistry } from './store/useProjectRegistry';
import { useProviderProfiles } from './store/useProviderProfiles';
import {
  clearWorkspaceSnapshotCache,
  getWorkspaceSnapshot,
  setWorkspaceSnapshot,
  type WorkspaceStoreSnapshot,
} from './store/workspaceSnapshotCache';

export { clearWorkspaceSnapshotCache };
export type { AutoRescanPrefs, CommitResult, FileScanBadge, StoreNotice };

export function useWorkspaceStore(themeMode: 'light' | 'dark' | 'system') {
  const initialSnapRef = useRef<WorkspaceStoreSnapshot | null | undefined>(undefined);
  if (initialSnapRef.current === undefined) {
    initialSnapRef.current = getWorkspaceSnapshot();
  }
  const initialSnap = initialSnapRef.current;
  const isWarmMount = Boolean(initialSnap?.hydrated && initialSnap.activeMeta);
  const [isHydrated, setIsHydrated] = useState<boolean>(isWarmMount);
  const hydratedRef = useRef<boolean>(isWarmMount);
  hydratedRef.current = isHydrated;

  const fs = useLocalFsBridge();

  const activeMetaRef = useRef<ProjectMeta | null>(initialSnap?.activeMeta ?? null);
  const docBindingRef = useRef(new Map<string, DocBinding>(initialSnap?.docBindings ?? []));
  const activationSeqRef = useRef(0);

  const [executionMode, setExecutionMode] = useState<AgentExecutionMode>(
    () => initialSnap?.executionMode ?? 'auto',
  );
  const executionModeRef = useRef<AgentExecutionMode>(executionMode);
  executionModeRef.current = executionMode;
  const [maxLoopSteps, setMaxLoopSteps] = useState<number>(() => initialSnap?.maxLoopSteps ?? 0);
  const [autoRescan, setAutoRescan] = useState<AutoRescanPrefs>(
    () =>
      initialSnap?.autoRescan ?? {
        afterManualEdit: false,
        afterEnginePatch: true,
      },
  );
  const [selectedInkwashModelId, setSelectedInkwashModelId] = useState<string | undefined>(
    () => initialSnap?.selectedInkwashModelId,
  );

  const [notice, setNotice] = useState<StoreNotice | null>(null);
  const noticeSeq = useRef(0);
  const pushNotice = useCallback((message: string, tone: StoreNotice['tone'] = 'info') => {
    noticeSeq.current += 1;
    setNotice({ id: noticeSeq.current, message, tone });
  }, []);

  const persistPreferences = useCallback((patch: AppPreferencesPatch) => {
    void patchAppPreferences(patch);
  }, []);
  void themeMode;

  const { providerState, saveProfiles, selectProfile } = useProviderProfiles();
  const groups = useProjectGroups(
    persistPreferences,
    initialSnap
      ? {
          projectGroups: initialSnap.projectGroups,
          projectGroupMap: initialSnap.projectGroupMap,
          pinnedProjectIds: initialSnap.pinnedProjectIds,
        }
      : undefined,
  );
  const chat = useChatBookState({
    fs,
    docBindingRef,
    initial: initialSnap
      ? {
          chatDocKey: initialSnap.chatDocKey,
          chatBook: initialSnap.chatBook,
          bookByDoc: initialSnap.bookByDoc,
        }
      : undefined,
  });
  const docSync = useDocumentDiskSync({
    fs,
    activeMetaRef,
    docBindingRef,
    activationSeqRef,
    pushNotice,
    bookFor: chat.bookFor,
    getPendingBook: chat.getPendingBook,
    resetOpenChat: chat.resetOpenChat,
    initial: initialSnap
      ? {
          activeDocument: initialSnap.activeDocument,
          fileBadges: initialSnap.fileBadges,
          compareBaseId: initialSnap.compareBaseId,
          compareTargetId: initialSnap.compareTargetId,
          knownVersions: initialSnap.knownVersions,
        }
      : undefined,
  });
  const registry = useProjectRegistry({
    fs,
    activeMetaRef,
    docBindingRef,
    activationSeqRef,
    projectRef: docSync.projectRef,
    setActiveDoc: docSync.setActiveDoc,
    setFileBadges: docSync.setFileBadges,
    hydrateFileBadges: docSync.hydrateFileBadges,
    openDocumentForProject: docSync.openDocumentForProject,
    persistProject: docSync.persistProject,
    resetOpenChat: chat.resetOpenChat,
    persistPreferences,
    pushNotice,
    removeProjectFromGroupsAndPins: groups.removeProjectFromGroupsAndPins,
    initial: initialSnap
      ? {
          projectMetas: initialSnap.projectMetas,
          activeMeta: initialSnap.activeMeta,
        }
      : undefined,
  });

  // Continuously capture latest hydrated snapshot so Workspace -> Admin -> Workspace restores at 0ms.
  const latestSnapshotRef = useRef<WorkspaceStoreSnapshot | null>(null);
  latestSnapshotRef.current = {
    hydrated: hydratedRef.current,
    projectMetas: registry.projectMetas,
    activeMeta: registry.activeMeta,
    activeDocument: docSync.activeDocument,
    fileBadges: docSync.fileBadges,
    chatDocKey: chat.turnsDocRef.current,
    chatBook: chat.chatBook,
    bookByDoc: new Map(chat.bookByDocRef.current),
    compareBaseId: docSync.compareBaseId,
    compareTargetId: docSync.compareTargetId,
    executionMode,
    maxLoopSteps,
    autoRescan,
    selectedInkwashModelId,
    projectGroups: groups.projectGroups,
    projectGroupMap: groups.projectGroupMap,
    pinnedProjectIds: groups.pinnedProjectIds,
    knownVersions: new Map(docSync.knownVersionRef.current),
    docBindings: new Map(docBindingRef.current),
  };

  useEffect(() => {
    if (isHydrated && latestSnapshotRef.current) {
      setWorkspaceSnapshot(latestSnapshotRef.current);
    }
  }, [
    autoRescan,
    chat.chatBook,
    docSync.activeDocument,
    docSync.compareBaseId,
    docSync.compareTargetId,
    docSync.fileBadges,
    executionMode,
    groups.pinnedProjectIds,
    groups.projectGroupMap,
    groups.projectGroups,
    isHydrated,
    maxLoopSteps,
    registry.activeMeta,
    registry.projectMetas,
    selectedInkwashModelId,
  ]);

  useEffect(
    () => () => {
      if (hydratedRef.current && latestSnapshotRef.current) {
        setWorkspaceSnapshot({
          ...latestSnapshotRef.current,
          chatDocKey: chat.turnsDocRef.current,
          bookByDoc: new Map(chat.bookByDocRef.current),
          knownVersions: new Map(docSync.knownVersionRef.current),
          docBindings: new Map(docBindingRef.current),
        });
      }
    },
    [chat.bookByDocRef, chat.turnsDocRef, docSync.knownVersionRef],
  );

  // Initial hydration on cold mount; silent non-blocking reconciliation on warm remount.
  const hydrateGroupsRef = useRef(groups.hydrateGroups);
  hydrateGroupsRef.current = groups.hydrateGroups;
  const setProjectMetasRef = useRef(registry.setProjectMetas);
  setProjectMetasRef.current = registry.setProjectMetas;
  const activateProjectRef = useRef(registry.activateProject);
  activateProjectRef.current = registry.activateProject;
  const loadForProjectRef = useRef(fs.loadForProject);
  loadForProjectRef.current = fs.loadForProject;
  const readDiskFileRef = useRef(fs.readDiskFile);
  readDiskFileRef.current = fs.readDiskFile;
  const setActiveDocRef = useRef(docSync.setActiveDoc);
  setActiveDocRef.current = docSync.setActiveDoc;

  useEffect(() => {
    let active = true;
    const startSeq = activationSeqRef.current;

    if (isWarmMount && initialSnap?.activeMeta) {
      const warmMeta = initialSnap.activeMeta;
      const warmDoc = initialSnap.activeDocument;
      void (async () => {
        if (warmMeta.sourceType !== 'manual') {
          await loadForProjectRef.current(warmMeta);
          if (active && activationSeqRef.current === startSeq) {
            await readDiskFileRef.current(warmMeta, warmDoc?.relativePath ?? null);
          }
        }
        if (!active || activationSeqRef.current !== startSeq || !warmDoc) return;
        const res = await loadDocumentVcsDetailed(warmDoc.id);
        if (!active || activationSeqRef.current !== startSeq) return;
        if (
          res.status === 'ok' &&
          res.doc.updatedAt !== docSync.knownVersionRef.current.get(warmDoc.id) &&
          docSync.projectRef.current?.id === warmDoc.id
        ) {
          docSync.knownVersionRef.current.set(warmDoc.id, res.doc.updatedAt);
          const meta = activeMetaRef.current;
          setActiveDocRef.current(meta ? applyEffectiveProjectDefaults(res.doc, meta) : res.doc);
        }
      })();
      return () => {
        active = false;
      };
    }

    void (async () => {
      const [{ projectMetas: list, activeMeta: initial }, prefs] = await Promise.all([
        ensureInitialProjects(),
        loadAppPreferences(),
      ]);
      if (!active) return;
      setProjectMetasRef.current(list);
      setExecutionMode(prefs.executionMode);
      setMaxLoopSteps(prefs.maxLoopSteps);
      hydrateGroupsRef.current(prefs);
      setAutoRescan({
        afterManualEdit: prefs.autoRescanAfterManualEdit ?? false,
        afterEnginePatch: prefs.autoRescanAfterEnginePatch ?? true,
      });
      setSelectedInkwashModelId(prefs.selectedInkwashModelId);
      await activateProjectRef.current(initial);
      if (!active) return;
      hydratedRef.current = true;
      setIsHydrated(true);
    })();
    return () => {
      active = false;
    };
  }, [
    chat.bookByDocRef,
    chat.turnsDocRef,
    docSync.knownVersionRef,
    docSync.projectRef,
    initialSnap,
    isWarmMount,
  ]);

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

  const headContent = docSync.activeDocument
    ? (docSync.activeDocument.revisions[docSync.activeDocument.headRevisionId]?.content ?? '')
    : '';
  const isDirtyAgainstDisk =
    registry.activeMeta?.sourceType !== 'manual' &&
    fs.diskContent !== null &&
    headContent !== fs.diskContent;

  return {
    fs,
    projectMetas: registry.projectMetas,
    activeMeta: registry.activeMeta,
    activeDocument: docSync.activeDocument,
    projectRef: docSync.projectRef,
    fileBadges: docSync.fileBadges,
    turns: chat.turns,
    turnsRef: chat.turnsRef,
    chatBook: chat.chatBook,
    activeThreadIdRef: chat.activeThreadIdRef,
    newChatThread: chat.newChatThread,
    switchChatThread: chat.switchChatThread,
    renameChatThread: chat.renameChatThread,
    deleteChatThread: chat.deleteChatThread,
    providerState,
    compareBaseId: docSync.compareBaseId,
    compareTargetId: docSync.compareTargetId,
    setCompareBaseId: docSync.setCompareBaseId,
    setCompareTargetId: docSync.setCompareTargetId,
    executionMode,
    executionModeRef,
    maxLoopSteps,
    autoRescan,
    selectedInkwashModelId,
    projectGroups: groups.projectGroups,
    projectGroupMap: groups.projectGroupMap,
    pinnedProjectIds: groups.pinnedProjectIds,
    togglePinProject: groups.togglePinProject,
    createProjectGroup: groups.createProjectGroup,
    renameProjectGroup: groups.renameProjectGroup,
    deleteProjectGroup: groups.deleteProjectGroup,
    moveProjectToGroup: groups.moveProjectToGroup,
    moveProjectGroup: groups.moveProjectGroup,
    reorderProjectGroup: groups.reorderProjectGroup,
    toggleProjectGroupCollapsed: groups.toggleProjectGroupCollapsed,
    isDirtyAgainstDisk,
    notice,
    pushNotice,
    persistProject: docSync.persistProject,
    mutateDocument: docSync.mutateDocument,
    mutateNotes: docSync.mutateNotes,
    persistTurns: chat.persistTurns,
    switchProject: registry.switchProject,
    openFolderFile: registry.openFolderFile,
    createManualProject: registry.createManualProject,
    createLinkedFileProject: registry.createLinkedFileProject,
    createLinkedFolderProject: registry.createLinkedFolderProject,
    updateProjectMeta: registry.updateProjectMeta,
    backupActiveToHidden: docSync.backupActiveToHidden,
    renameProject: registry.renameProject,
    removeProject: registry.removeProject,
    updatePolicy: registry.updatePolicy,
    resetFilePolicyOverride: registry.resetFilePolicyOverride,
    updateKnownEntities: registry.updateKnownEntities,
    commitUserEdit: docSync.commitUserEdit,
    pullFromDisk: docSync.pullFromDisk,
    pushToDisk: docSync.pushToDisk,
    checkout: docSync.checkout,
    resetToRevision: docSync.resetToRev,
    createBranch: docSync.createBranch,
    importBundle: registry.importBundle,
    saveProfiles,
    selectProfile,
    changeExecutionMode,
    changeMaxLoopSteps,
    changeAutoRescan,
    changeSelectedInkwashModelId,
  };
}
