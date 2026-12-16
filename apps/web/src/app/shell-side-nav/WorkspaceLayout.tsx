import { lazy, Suspense, useCallback, useMemo, useState, type CSSProperties } from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router';
import { FolderOpenIcon } from '@heroicons/react/24/outline';
import { AppShell } from '@astryxdesign/core/AppShell';
import { Button } from '@astryxdesign/core/Button';
import { Center } from '@astryxdesign/core/Center';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Icon } from '@astryxdesign/core/Icon';
import { VStack } from '@astryxdesign/core/Layout';
import { ResizeHandle } from '@astryxdesign/core/Resizable';
import { SizeProvider } from '@astryxdesign/core/SizeContext';
import { Text } from '@astryxdesign/core/Text';
import { VisuallyHidden } from '@astryxdesign/core/VisuallyHidden';
import { getRootRevision } from '@inkwash/core';
import { useAppSession } from '../AppSessionContext';
import { ArticleWorkspace } from '../../features/editor/ArticleWorkspace';
import { formatVersionTag } from '../../features/history/versionLabels';
import { splitScopedUserText } from '../../features/chat/chatThreads';
import { FolderFileTreePanel } from '../../features/file-tree/FolderFileTreePanel';
import { MobileBottomNav } from '../../features/workspace/components/MobileBottomNav';
import { RightInspectorPane } from '../../features/workspace/components/RightInspectorPane';
import { WorkspaceTopbar } from '../../features/workspace/components/WorkspaceTopbar';
import type { PersonalConsoleView } from '../../features/admin/UserConsoleSections';
import { WorkspaceSideNav, type SidebarActiveView } from './WorkspaceSideNav';
import { DiskSyncBanner, DiskSyncControl, hasInlineDiskSyncControl } from './DiskSyncBar';
import { useWorkspaceController } from './useWorkspaceController';
import './page.css';

const DiffViewer = lazy(() =>
  import('../../features/diff/DiffViewer').then((m) => ({ default: m.DiffViewer })),
);
const CommitGraphPanel = lazy(() =>
  import('../../features/history/CommitGraphPanel').then((m) => ({ default: m.CommitGraphPanel })),
);
const DiagnosticsDashboard = lazy(() =>
  import('../../features/history/DiagnosticsDashboard').then((m) => ({
    default: m.DiagnosticsDashboard,
  })),
);
const AgentChatPanel = lazy(() =>
  import('../../features/chat/AgentChatPanel').then((m) => ({ default: m.AgentChatPanel })),
);
const UploadTraceDialog = lazy(() =>
  import('../../features/workspace/components/UploadTraceDialog').then((m) => ({
    default: m.UploadTraceDialog,
  })),
);
const WorkspaceModals = lazy(() =>
  import('./WorkspaceModals').then((m) => ({ default: m.WorkspaceModals })),
);

const inspectorWidthVar = (size: number): CSSProperties =>
  ({ '--inkwash-inspector-width': `${size}px` }) as CSSProperties;

function resolveSidebarView(pathname: string): SidebarActiveView {
  if (pathname === '/account/credits' || pathname === '/account') return 'credits';
  if (pathname === '/account/ledger') return 'ledger';
  if (pathname === '/account/calls') return 'calls';
  if (pathname === '/account/api-keys') return 'api-keys';
  return 'workspace';
}

export function WorkspaceLayout() {
  const {
    capabilities,
    themeMode,
    setThemeMode,
    requireLogin,
    openLanding,
    openAdmin,
    refreshCapabilities,
  } = useAppSession();
  const location = useLocation();
  const navigate = useNavigate();

  const navigatePersonalView = useCallback(
    (view: PersonalConsoleView) => {
      void navigate(`/account/${view}`);
    },
    [navigate],
  );

  const navigateWorkspace = useCallback(() => {
    if (location.pathname.startsWith('/account')) {
      void navigate('/workspace');
    }
  }, [location.pathname, navigate]);

  const handleRequireLogin = useCallback(() => requireLogin('login'), [requireLogin]);
  const handleCapabilitiesRefresh = useCallback(async () => {
    await refreshCapabilities();
  }, [refreshCapabilities]);

  if (!capabilities) return null;

  return (
    <WorkspaceLayoutInner
      capabilities={capabilities}
      themeMode={themeMode}
      onChangeThemeMode={setThemeMode}
      onRequireLogin={handleRequireLogin}
      onOpenLanding={openLanding}
      onOpenAdmin={openAdmin}
      onCapabilitiesRefresh={handleCapabilitiesRefresh}
      activeView={capabilities.user ? resolveSidebarView(location.pathname) : 'workspace'}
      onNavigatePersonalView={navigatePersonalView}
      onNavigateWorkspace={navigateWorkspace}
    />
  );
}

interface WorkspaceLayoutInnerProps {
  capabilities: NonNullable<ReturnType<typeof useAppSession>['capabilities']>;
  themeMode: 'light' | 'dark' | 'system';
  onChangeThemeMode: (mode: 'light' | 'dark' | 'system') => void;
  onRequireLogin: () => void;
  onOpenLanding: () => void;
  onOpenAdmin: () => void;
  onCapabilitiesRefresh: () => Promise<void>;
  activeView: SidebarActiveView;
  onNavigatePersonalView: (view: PersonalConsoleView) => void;
  onNavigateWorkspace: () => void;
}

function WorkspaceLayoutInner({
  capabilities,
  themeMode,
  onChangeThemeMode,
  onRequireLogin,
  onOpenLanding,
  onOpenAdmin,
  onCapabilitiesRefresh,
  activeView,
  onNavigatePersonalView,
  onNavigateWorkspace,
}: WorkspaceLayoutInnerProps) {
  const ctrl = useWorkspaceController({
    capabilities,
    themeMode,
    onRequireLogin,
    onCapabilitiesRefresh,
    onNavigatePersonalView,
  });

  const {
    showToast,
    confirmDialog,
    store,
    engine,
    agent,
    review,
    activeMeta,
    activeDoc,
    headRevision,
    effectivePolicy,
    isLocked,
    versionMap,
    headVersionTag,
    activeProfile,
    activeThread,
    isFolderProject,
    isArticleView,
    diskSyncProps,
  } = ctrl;

  const [isUploadTraceOpen, setIsUploadTraceOpen] = useState(false);
  const [uploadedTraceHeads, setUploadedTraceHeads] = useState<Record<string, string>>({});
  const [modalsMounted, setModalsMounted] = useState(false);
  const [uploadTraceMounted, setUploadTraceMounted] = useState(false);

  const anyModalOpen =
    ctrl.isTreeDrawerOpen ||
    ctrl.isSettingsOpen ||
    ctrl.isNewProjectOpen ||
    Boolean(ctrl.renamingProject);
  if (anyModalOpen && !modalsMounted) {
    setModalsMounted(true);
  }
  if (isUploadTraceOpen && !uploadTraceMounted) {
    setUploadTraceMounted(true);
  }

  const traceProject = useMemo(() => {
    if (!activeDoc || !effectivePolicy) return null;
    const mergedEntities = [
      ...new Set([
        ...(activeMeta?.sharedEntities ?? []),
        ...(activeDoc.fileEntities ?? []),
        ...(activeDoc.knownEntities ?? []),
      ]),
    ];
    return {
      ...activeDoc,
      policy: effectivePolicy,
      knownEntities: mergedEntities,
    };
  }, [activeDoc, activeMeta?.sharedEntities, effectivePolicy]);

  if (!activeMeta || !effectivePolicy || !diskSyncProps) {
    return (
      <VStack hAlign="center" vAlign="center" style={{ height: '100dvh' }}>
        <Text type="body" color="secondary">
          正在初始化本地版本库与工作台…
        </Text>
      </VStack>
    );
  }

  const renderFileTree = () => (
    <FolderFileTreePanel
      folderName={activeMeta.sourceLabel ?? activeMeta.title}
      nodes={store.fs.fileTree}
      activeFilePath={activeMeta.activeFilePath}
      allowedExtensions={activeMeta.allowedExtensions}
      permission={store.fs.permission}
      fileBadges={store.fileBadges}
      isDirtyActiveFile={store.isDirtyAgainstDisk}
      isAgentRunning={agent.isAgentRunning}
      onSelectFile={(path) => {
        if (path === activeMeta.activeFilePath) {
          ctrl.setIsTreeDrawerOpen(false);
          return;
        }
        ctrl.guardNavigation(() => {
          void store.openFolderFile(path);
          ctrl.setIsTreeDrawerOpen(false);
        });
      }}
      onRefresh={() => void store.fs.refreshTree(activeMeta)}
      onGrantPermission={() => {
        if (!ctrl.guardSwitch()) return;
        void store.fs.grantPermission(activeMeta).then((ok) => {
          if (ok) void store.switchProject(activeMeta.id);
        });
      }}
      onChangeAllowedExtensions={(exts) =>
        void store.updateProjectMeta({ allowedExtensions: exts })
      }
    />
  );

  const diskSyncControl = hasInlineDiskSyncControl(activeMeta, store.fs.permission) ? (
    <DiskSyncControl {...diskSyncProps} />
  ) : undefined;
  const diskSyncBanner = <DiskSyncBanner {...diskSyncProps} />;

  const chatPanelNode = (
    <Suspense fallback={null}>
      <AgentChatPanel
      turns={store.turns}
      book={store.chatBook}
      hasActiveDocument={Boolean(activeDoc)}
      isHistoryOpen={ctrl.isChatHistoryOpen}
      onCloseHistory={() => ctrl.setIsChatHistoryOpen(false)}
      onNewThread={store.newChatThread}
      onSwitchThread={store.switchChatThread}
      onRenameThread={store.renameChatThread}
      onDeleteThread={store.deleteChatThread}
      isRunning={agent.isAgentRunning}
      isBusy={engine.isEngineBusy}
      policy={effectivePolicy}
      executionMode={store.executionMode}
      activeProfile={activeProfile}
      profiles={store.providerState.profiles}
      pendingApproval={agent.pendingApproval}
      draft={ctrl.chatDraftRef.current}
      onDraftChange={ctrl.setChatDraft}
      contextNums={ctrl.chatContextNums}
      onClearContext={() => ctrl.setChatContextNums([])}
      focusToken={ctrl.chatFocusToken}
      getOriginalText={ctrl.getOriginalText}
      onSendMessage={(msg) => ctrl.sendChatMessage(msg, ctrl.chatContextNums)}
      onStop={agent.stopAgent}
      onSelectModel={(profileId, modelId) => {
        const now = new Date().toISOString();
        const next = store.providerState.profiles.map((p) =>
          p.id === profileId && p.model !== modelId ? { ...p, model: modelId, updatedAt: now } : p,
        );
        store.saveProfiles(next, profileId);
      }}
      onChangeProfileParameters={(profileId, parameters) => {
        const now = new Date().toISOString();
        const next = store.providerState.profiles.map((p) =>
          p.id === profileId ? { ...p, parameters, updatedAt: now } : p,
        );
        store.saveProfiles(next, store.providerState.activeProfileId);
      }}
      onRerun={(baseTurns, userText) => {
        if (agent.isAgentRunning) return;
        const { text, nums } = splitScopedUserText(userText);
        void agent.sendAgentMessage(text, {
          baseTurns,
          contextNums: nums,
          contextNotes: ctrl.notesForNums(nums),
        });
      }}
      onOpenProviderSettings={() => ctrl.openSettings('providers')}
      onOpenPolicySettings={() => ctrl.openSettings('policy')}
      onToggleExecutionMode={store.changeExecutionMode}
      onInspectRevisionDiff={(revId) => {
        if (!activeDoc) return;
        const rev = activeDoc.revisions[revId];
        if (!rev) return;
        store.setCompareBaseId(rev.parentId ?? getRootRevision(activeDoc).id);
        store.setCompareTargetId(rev.id);
        ctrl.setSection('diff');
        if (ctrl.isMobileViewport) ctrl.setMobileTab('diff');
      }}
      onResolveApproval={agent.resolveApproval}
    />
    </Suspense>
  );

  return (
    <SizeProvider value="sm">
      <div ref={ctrl.rootRef} className="inkwash-shell-root">
      <VisuallyHidden as="h1">Inkwash — 文稿审阅与版本对比工作台</VisuallyHidden>

      <AppShell
        contentPadding={0}
        height="fill"
        sideNav={
          <WorkspaceSideNav
            projects={store.projectMetas}
            activeProjectId={activeMeta.id}
            activeView={activeView}
            capabilities={capabilities}
            groups={store.projectGroups}
            groupMap={store.projectGroupMap}
            pinnedProjectIds={store.pinnedProjectIds}
            onTogglePinProject={store.togglePinProject}
            onCreateGroup={(name, moveId) => void store.createProjectGroup(name, moveId)}
            onRenameGroup={store.renameProjectGroup}
            onDeleteGroup={store.deleteProjectGroup}
            onMoveGroup={store.moveProjectGroup}
            onReorderGroup={store.reorderProjectGroup}
            onToggleGroup={store.toggleProjectGroupCollapsed}
            onMoveProjectToGroup={store.moveProjectToGroup}
            onNewProject={() => ctrl.guardNavigation(() => ctrl.setIsNewProjectOpen(true))}
            onNewQuickDoc={() => {
              ctrl.guardNavigation(() => {
                void store.createManualProject('未命名文稿', '').then(() => {
                  onNavigateWorkspace();
                  ctrl.setSection('article');
                });
              });
            }}
            onNewSessionInGroup={(groupId) => {
              ctrl.guardNavigation(() => {
                const existingCount = store.projectMetas.filter(
                  (p) => store.projectGroupMap[p.id] === groupId,
                ).length;
                void store.createManualProject(`会话 ${existingCount + 1}`, '').then((created) => {
                  store.moveProjectToGroup(created.id, groupId);
                  onNavigateWorkspace();
                  ctrl.setSection('article');
                });
              });
            }}
            onSwitchProject={(id) => {
              if (id === activeMeta.id) {
                onNavigateWorkspace();
                return;
              }
              ctrl.guardNavigation(() => {
                onNavigateWorkspace();
                void store.switchProject(id);
              });
            }}
            onRenameProject={(proj) => ctrl.setRenamingProject({ id: proj.id, title: proj.title })}
            onDeleteProject={(id) => {
              if (!ctrl.guardSwitch()) return;
              const remove = () => {
                void store.removeProject(id).then(() => {
                  showToast({ body: '已移除项目', uniqueID: 'del-proj' });
                });
              };
              if (id === activeMeta.id) {
                ctrl.confirmDiscardUnsaved(remove);
              } else {
                remove();
              }
            }}
            onSelectPersonalView={onNavigatePersonalView}
            onClickBrand={() => {
              if (capabilities.user) {
                onNavigateWorkspace();
              } else {
                onOpenLanding();
              }
            }}
            onOpenSettings={ctrl.openSettings}
            onRequireLogin={onRequireLogin}
            onOpenAdmin={
              capabilities.isAdmin ? () => ctrl.guardNavigation(() => onOpenAdmin()) : undefined
            }
          />
        }
      >
        <div className="inkwash-shell-main">
          {capabilities.user && activeView !== 'workspace' ? (
            <div className="inkwash-shell-body">
              <Suspense
                fallback={
                  <Center axis="both" style={{ flex: 1, minHeight: 240 }}>
                    <Text type="supporting" color="secondary">
                      正在加载视图…
                    </Text>
                  </Center>
                }
              >
                <Outlet />
              </Suspense>
            </div>
          ) : (
            <>
              <div className="inkwash-shell-body">
                {isFolderProject && (
                  <>
                    <div
                      className="inkwash-tree-desktop-slot"
                      style={
                        { '--inkwash-tree-width': `${ctrl.treeResize.size}px` } as CSSProperties
                      }
                    >
                      {renderFileTree()}
                    </div>
                    <span className="inkwash-tree-desktop-slot-handle">
                      <ResizeHandle
                        direction="horizontal"
                        resizable={ctrl.treeResize.props}
                        pillPlacement="end"
                        label="调整文件树宽度"
                        className="inkwash-resize-handle"
                      />
                    </span>
                  </>
                )}

                <section
                  className={`inkwash-main-pane ${ctrl.mobileTab !== 'chat' ? 'inkwash-mobile-visible' : 'inkwash-mobile-hidden'}`}
                  aria-label="主工作区"
                >
                  {isArticleView && activeDoc && headRevision ? (
                    <ArticleWorkspace
                      key={activeDoc.id}
                      activeSection={ctrl.section}
                      onSelectSection={ctrl.handleSelectSection}
                      revision={headRevision}
                      versionTag={headVersionTag}
                      policy={effectivePolicy}
                      windowThreshold={effectivePolicy.skipThresholdWindowMax}
                      isBusy={isLocked}
                      busyLabel={agent.isAgentRunning ? '助手正在处理' : engine.busyLabel}
                      docTitle={activeDoc.title}
                      isFolderProject={isFolderProject}
                      isInspectorOpen={ctrl.isInspectorOpen}
                      review={review}
                      fullDocDraft={ctrl.activeFullDocDraft}
                      onFullDocDraftChange={(next) =>
                        ctrl.setActiveFullDocDraft(activeDoc.id, next)
                      }
                      diskSyncControl={diskSyncControl}
                      diskSyncBar={diskSyncBanner}
                      onOpenTreeDrawer={() => ctrl.setIsTreeDrawerOpen(true)}
                      onToggleInspector={() => ctrl.setIsInspectorOpen((v) => !v)}
                      onChangePolicy={(nextPolicy) =>
                        store.updatePolicy(
                          nextPolicy,
                          isFolderProject && activeDoc?.hasPolicyOverride ? 'file' : 'project',
                        )
                      }
                      onOpenPolicySettings={() => ctrl.openSettings('policy')}
                      onSaveEdit={ctrl.handleCommitEdit}
                      onFormatText={ctrl.handleFormatText}
                      onScanNow={ctrl.handleScanNow}
                      onRewriteViaEngine={ctrl.handleRewriteViaEngine}
                      canUploadTraces={capabilities.canUploadTraces}
                      isTraceUploadedForHead={Boolean(
                        activeDoc && uploadedTraceHeads[activeDoc.id] === activeDoc.headRevisionId,
                      )}
                      onOpenUploadTrace={() => setIsUploadTraceOpen(true)}
                    />
                  ) : (
                    <>
                      <WorkspaceTopbar
                        label="工作区标题栏"
                        title={activeDoc ? activeDoc.title : activeMeta.title}
                        activeSection={ctrl.section}
                        onSelectSection={ctrl.handleSelectSection}
                        isFolderProject={isFolderProject}
                        onOpenTreeDrawer={() => ctrl.setIsTreeDrawerOpen(true)}
                        diskSyncControl={diskSyncControl}
                        isInspectorOpen={ctrl.isInspectorOpen}
                        onToggleInspector={() => ctrl.setIsInspectorOpen((v) => !v)}
                      />

                      {diskSyncBanner}

                      {!activeDoc || !headRevision ? (
                        <div className="inkwash-scroll-area">
                          <EmptyState
                            icon={<Icon icon={FolderOpenIcon} size="lg" />}
                            title="请从左侧目录选择一个文件"
                            description="每个文件的对话记录、修改历史与收敛趋势均严格独立，互不干扰。"
                            actions={
                              isFolderProject ? (
                                <Button
                                  label="打开目录树"
                                  variant="secondary"
                                  onClick={() => ctrl.setIsTreeDrawerOpen(true)}
                                />
                              ) : undefined
                            }
                          />
                        </div>
                      ) : (
                        <Suspense fallback={null}>
                          {ctrl.section === 'diff' && (
                            <DiffViewer
                              project={activeDoc}
                              baseRevisionId={store.compareBaseId}
                              targetRevisionId={store.compareTargetId}
                              diskContent={store.fs.diskContent}
                              isBusy={isLocked}
                              onChangeCompare={(baseId, targetId) => {
                                store.setCompareBaseId(baseId);
                                store.setCompareTargetId(targetId);
                              }}
                              onRevertHunk={(revertedContent, label) => {
                                if (isLocked) return;
                                const res = store.commitUserEdit(
                                  revertedContent,
                                  label,
                                  'hunk-revert',
                                );
                                if (!res) return;
                                void res.saved.then((ok) => {
                                  if (!ok) return;
                                  if (store.autoRescan.afterManualEdit) {
                                    ctrl.rescanAfterChange(`已完成${label}`);
                                    return;
                                  }
                                  showToast({ body: `已完成${label}`, uniqueID: 'hunk-revert' });
                                });
                              }}
                            />
                          )}

                          {ctrl.section === 'history' && (
                            <CommitGraphPanel
                              project={activeDoc}
                              isBusy={isLocked}
                              onRestoreRevision={(revId) => {
                                if (isLocked) return;
                                const tag = formatVersionTag({ id: revId }, versionMap);
                                store.checkout(revId);
                                showToast({
                                  body: `已恢复当前正文至 ${tag}`,
                                  uniqueID: 'restore-ver',
                                });
                                ctrl.setSection('article');
                                if (ctrl.isMobileViewport) ctrl.setMobileTab('article');
                              }}
                              onResetRevision={(revId) => {
                                if (isLocked) return;
                                const tag = formatVersionTag({ id: revId }, versionMap);
                                const { removedCount } = store.resetToRevision(revId);
                                showToast({
                                  body:
                                    removedCount > 0
                                      ? `已回退至 ${tag}，并清理 ${removedCount} 条后续/候选记录`
                                      : `已回退至 ${tag}`,
                                  uniqueID: 'reset-ver',
                                });
                              }}
                              onSelectCompare={(baseId, targetId) => {
                                store.setCompareBaseId(baseId);
                                store.setCompareTargetId(targetId);
                                ctrl.setSection('diff');
                                if (ctrl.isMobileViewport) ctrl.setMobileTab('diff');
                              }}
                              onImportProjectBundle={(imported) => {
                                ctrl.guardNavigation(() => {
                                  void store.importBundle(imported).then((res) => {
                                    showToast({ body: res.message, uniqueID: 'import-res' });
                                  });
                                });
                              }}
                              onRevertHunk={(revertedContent, label) => {
                                if (isLocked) return;
                                const res = store.commitUserEdit(
                                  revertedContent,
                                  label,
                                  'hunk-revert',
                                );
                                if (!res) return;
                                void res.saved.then((ok) => {
                                  if (!ok) return;
                                  if (store.autoRescan.afterManualEdit) {
                                    ctrl.rescanAfterChange(`已完成${label}`);
                                    return;
                                  }
                                  showToast({
                                    body: `已完成${label}`,
                                    uniqueID: 'hunk-revert-log',
                                  });
                                });
                              }}
                            />
                          )}

                          {ctrl.section === 'diagnostics' && (
                            <DiagnosticsDashboard
                              project={activeDoc}
                              isFolderProject={isFolderProject}
                              sharedEntities={activeMeta.sharedEntities}
                              fileEntities={activeDoc.fileEntities}
                              onUpdateEntities={store.updateKnownEntities}
                            />
                          )}
                        </Suspense>
                      )}
                    </>
                  )}
                </section>

                {ctrl.isInspectorOpen && (
                  <ResizeHandle
                    direction="horizontal"
                    resizable={ctrl.inspectorResize.props}
                    isReversed
                    pillPlacement="start"
                    label="调整右侧栏宽度"
                    className="inkwash-resize-handle"
                  />
                )}

                {(ctrl.isInspectorOpen || ctrl.isMobileViewport) && (
                  <aside
                    className={`inkwash-inspector-pane ${ctrl.mobileTab === 'chat' ? 'inkwash-mobile-visible' : 'inkwash-mobile-hidden'}`}
                    style={inspectorWidthVar(ctrl.inspectorResize.size)}
                    aria-label="助手"
                  >
                    <RightInspectorPane
                      isAgentRunning={agent.isAgentRunning}
                      threadTitle={activeThread.title}
                      threadCount={store.chatBook.threads.length}
                      isHistoryOpen={ctrl.isChatHistoryOpen}
                      onToggleHistory={() => ctrl.setIsChatHistoryOpen((v) => !v)}
                      onNewThread={() => {
                        store.newChatThread();
                        ctrl.setIsChatHistoryOpen(false);
                        ctrl.setChatFocusToken((t) => t + 1);
                      }}
                      onClose={() => ctrl.setIsInspectorOpen(false)}
                    >
                      {chatPanelNode}
                    </RightInspectorPane>
                  </aside>
                )}
              </div>

              <MobileBottomNav
                activeTab={ctrl.mobileTab}
                onSelectTab={(tab) => {
                  if (tab === ctrl.mobileTab) return;
                  if (tab === 'diff' || tab === 'history') {
                    ctrl.confirmDiscardUnsaved(() => {
                      ctrl.setMobileTab(tab);
                      ctrl.setSection(tab);
                    });
                    return;
                  }
                  ctrl.setMobileTab(tab);
                  if (tab === 'article') {
                    ctrl.setSection('article');
                  }
                }}
              />
            </>
          )}
        </div>
      </AppShell>

      <Suspense fallback={null}>
        {modalsMounted && (
        <WorkspaceModals
        isFolderProject={isFolderProject}
        isTreeDrawerOpen={ctrl.isTreeDrawerOpen}
        onTreeDrawerOpenChange={ctrl.setIsTreeDrawerOpen}
        renderFileTree={renderFileTree}
        isSettingsOpen={ctrl.isSettingsOpen}
        settingsPanel={ctrl.settingsPanel}
        onSettingsOpenChange={ctrl.setIsSettingsOpen}
        activeMeta={activeMeta}
        activeDoc={activeDoc}
        fsPermission={store.fs.permission}
        hasWorkspaceDir={store.fs.hasWorkspaceDir}
        executionMode={store.executionMode}
        maxLoopSteps={store.maxLoopSteps}
        autoRescan={store.autoRescan}
        profiles={store.providerState.profiles}
        activeProfileId={store.providerState.activeProfileId}
        themeMode={themeMode}
        isInspectorOpen={ctrl.isInspectorOpen}
        capabilities={capabilities}
        selectedInkwashModelId={ctrl.effectiveSelectedModelId}
        onChangeSelectedInkwashModelId={store.changeSelectedInkwashModelId}
        onCapabilitiesRefresh={onCapabilitiesRefresh}
        onSaveProfiles={store.saveProfiles}
        onChangePolicy={store.updatePolicy}
        onResetFilePolicyOverride={store.resetFilePolicyOverride}
        onChangeExecutionMode={store.changeExecutionMode}
        onChangeMaxLoopSteps={store.changeMaxLoopSteps}
        onChangeAutoRescan={store.changeAutoRescan}
        onUpdateProjectMeta={store.updateProjectMeta}
        onGrantFsPermission={async () => {
          if (!ctrl.guardSwitch()) return;
          const ok = await store.fs.grantPermission(activeMeta);
          if (ok) await store.switchProject(activeMeta.id);
        }}
        onAttachCompanionDir={async () => {
          try {
            const ok = await store.fs.attachCompanionDir(activeMeta);
            if (ok) {
              await store.updateProjectMeta({ useHiddenWorkspace: true });
              const backed = await store.backupActiveToHidden();
              showToast({
                body: backed
                  ? '已启用 .inkwash/ 隐藏工作区，并备份了当前文稿的历史与对话'
                  : '已启用隐藏工作区，但当前文稿备份失败，请检查目录写入权限',
                uniqueID: 'hidden-ok',
              });
            }
          } catch (err) {
            if (err instanceof DOMException && err.name === 'AbortError') return;
            showToast({
              body: err instanceof Error ? err.message : '目录授权失败',
              uniqueID: 'hidden-err',
            });
          }
        }}
        onUpdateEntities={store.updateKnownEntities}
        onChangeThemeMode={onChangeThemeMode}
        onToggleChatOpen={ctrl.setIsInspectorOpen}
        onRequireLogin={onRequireLogin}
        onLogout={() => void ctrl.handleLogout()}
        onNavigatePersonalView={(v) => {
          ctrl.setIsSettingsOpen(false);
          onNavigatePersonalView(v);
        }}
        isNewProjectOpen={ctrl.isNewProjectOpen}
        onNewProjectOpenChange={ctrl.setIsNewProjectOpen}
        onCreateManualProject={async ({ projectName, sessionTitle, initialContent }) => {
          const gid = store.createProjectGroup(projectName);
          const created = await store.createManualProject(sessionTitle, initialContent);
          if (gid) store.moveProjectToGroup(created.id, gid);
          ctrl.setIsNewProjectOpen(false);
          onNavigateWorkspace();
          ctrl.setSection('article');
          showToast({ body: `已创建手动项目「${projectName}」`, uniqueID: 'new-manual' });
        }}
        onCreateLinkedFile={async (params) => {
          const created = await store.createLinkedFileProject(params);
          ctrl.setIsNewProjectOpen(false);
          onNavigateWorkspace();
          ctrl.setSection('article');
          showToast({ body: `已关联本地文件「${created.title}」`, uniqueID: 'new-file' });
        }}
        onCreateLinkedFolder={async (params) => {
          const created = await store.createLinkedFolderProject(params);
          ctrl.setIsNewProjectOpen(false);
          onNavigateWorkspace();
          ctrl.setSection('article');
          showToast({ body: `已关联本地文件夹「${created.title}」`, uniqueID: 'new-folder' });
        }}
        renamingProject={ctrl.renamingProject}
        onCloseRename={() => ctrl.setRenamingProject(null)}
        onConfirmRename={store.renameProject}
      />
        )}

      {traceProject && uploadTraceMounted && (
        <UploadTraceDialog
          isOpen={isUploadTraceOpen}
          onClose={() => setIsUploadTraceOpen(false)}
          project={traceProject}
          turns={store.turns}
          modelId={ctrl.effectiveSelectedModelId}
          assistantModel={activeProfile?.model ?? null}
          lastUploadedHeadId={uploadedTraceHeads[traceProject.id] ?? null}
          onUploaded={({ headRevisionId }) => {
            setUploadedTraceHeads((prev) => ({
              ...prev,
              [traceProject.id]: headRevisionId,
            }));
          }}
        />
      )}
      </Suspense>

      {confirmDialog.element}
      </div>
    </SizeProvider>
  );
}

export default WorkspaceLayout;
