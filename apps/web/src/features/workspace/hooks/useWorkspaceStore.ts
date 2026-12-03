import { useCallback, useEffect, useRef, useState } from 'react';
import type { AgentExecutionMode, ProjectMeta } from '@inkwash/core';
import {
  ensureInitialProjects,
  loadAppPreferences,
  patchAppPreferences,
} from '../../../infra/storage/db';
import { useLocalFsBridge } from './useLocalFsBridge';
import type {
  AppPreferencesPatch,
  AutoRescanPrefs,
  CommitResult,
  DocBinding,
  FileScanBadge,
  StoreNotice,
} from './store/types';
import { useChatBookState } from './store/useChatBookState';
import { useDocumentDiskSync } from './store/useDocumentDiskSync';
import { useProjectGroups } from './store/useProjectGroups';
import { useProjectRegistry } from './store/useProjectRegistry';
import { useProviderProfiles } from './store/useProviderProfiles';

export type { AutoRescanPrefs, CommitResult, FileScanBadge, StoreNotice };

export function useWorkspaceStore(themeMode: 'light' | 'dark' | 'system') {
  const fs = useLocalFsBridge();

  const activeMetaRef = useRef<ProjectMeta | null>(null);
  const docBindingRef = useRef(new Map<string, DocBinding>());
  const activationSeqRef = useRef(0);

  const [executionMode, setExecutionMode] = useState<AgentExecutionMode>('auto');
  const executionModeRef = useRef<AgentExecutionMode>('auto');
  executionModeRef.current = executionMode;
  const [maxLoopSteps, setMaxLoopSteps] = useState<number>(0);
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

  const persistPreferences = useCallback((patch: AppPreferencesPatch) => {
    void patchAppPreferences(patch);
  }, []);
  void themeMode;

  const { providerState, saveProfiles, selectProfile } = useProviderProfiles();
  const groups = useProjectGroups(persistPreferences);
  const chat = useChatBookState({ fs, docBindingRef });
  const docSync = useDocumentDiskSync({
    fs,
    activeMetaRef,
    docBindingRef,
    activationSeqRef,
    pushNotice,
    bookFor: chat.bookFor,
    getPendingBook: chat.getPendingBook,
    resetOpenChat: chat.resetOpenChat,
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
  });

  // Initial hydration (intentionally runs once on mount to match prior store lifecycle)
  const hydrateGroupsRef = useRef(groups.hydrateGroups);
  hydrateGroupsRef.current = groups.hydrateGroups;
  const setProjectMetasRef = useRef(registry.setProjectMetas);
  setProjectMetasRef.current = registry.setProjectMetas;
  const activateProjectRef = useRef(registry.activateProject);
  activateProjectRef.current = registry.activateProject;

  useEffect(() => {
    let active = true;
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
    })();
    return () => {
      active = false;
    };
  }, []);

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
