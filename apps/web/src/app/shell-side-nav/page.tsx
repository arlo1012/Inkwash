import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { FolderOpenIcon, ViewColumnsIcon } from '@heroicons/react/24/outline';
import { AppShell } from '@astryxdesign/core/AppShell';
import { Button } from '@astryxdesign/core/Button';
import { Drawer } from '@astryxdesign/core/Drawer';
import { Icon } from '@astryxdesign/core/Icon';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { ResizeHandle, useResizable } from '@astryxdesign/core/Resizable';
import { Heading, Text } from '@astryxdesign/core/Text';
import { useToast } from '@astryxdesign/core/Toast';
import { VisuallyHidden } from '@astryxdesign/core/VisuallyHidden';
import {
  DISK_VIRTUAL_REVISION_ID,
  getHeadRevision,
  getRootRevision,
  type GatewayCapabilities,
} from '@deai-studio/core';
import { GatewayApiError, logoutSession } from '../../infra/api/gateway';
import { ArticleWorkspace } from '../../features/editor/ArticleWorkspace';
import { ReviewInspectorPanel } from '../../features/editor/ReviewInspectorPanel';
import {
  useArticleReviewState,
  type AskAgentRequest,
} from '../../features/editor/useArticleReviewState';
import { DiffViewer } from '../../features/diff/DiffViewer';
import { CommitGraphPanel } from '../../features/history/CommitGraphPanel';
import { DiagnosticsDashboard } from '../../features/history/DiagnosticsDashboard';
import { buildVersionNumberMap, formatVersionTag } from '../../features/history/versionLabels';
import { AgentChatPanel } from '../../features/chat/AgentChatPanel';
import { FolderFileTreePanel } from '../../features/file-tree/FolderFileTreePanel';
import { useWorkspaceStore } from '../../features/workspace/hooks/useWorkspaceStore';
import { useDeaiActions } from '../../features/workspace/hooks/useDeaiActions';
import { useAgentLoop } from '../../features/workspace/hooks/useAgentLoop';
import {
  MobileBottomNav,
  type MobileTab,
} from '../../features/workspace/components/MobileBottomNav';
import {
  RightInspectorPane,
  type RightInspectorTab,
} from '../../features/workspace/components/RightInspectorPane';
import { NewProjectDialog } from '../../features/workspace/components/NewProjectDialog';
import BusinessSettingsDialog from '../settings-dialog/page';
import type { SettingsPanelId } from '../settings-dialog/registry';
import { WorkspaceSideNav, type WorkspaceSection } from './WorkspaceSideNav';
import { RenameProjectDialog } from './RenameProjectDialog';
import { DiskSyncBar } from './DiskSyncBar';

export interface ShellSideNavWorkbenchProps {
  capabilities: GatewayCapabilities;
  themeMode: 'light' | 'dark' | 'system';
  onChangeThemeMode: (mode: 'light' | 'dark' | 'system') => void;
  onRequireLogin: () => void;
  onCapabilitiesRefresh: () => Promise<void>;
}

const SECTION_TITLES: Record<WorkspaceSection, string> = {
  article: '正文与热力图',
  diff: '版本对比',
  history: '修改历史',
  diagnostics: '收敛趋势',
};

const inspectorWidthVar = (size: number): CSSProperties =>
  ({ '--deai-inspector-width': `${size}px` }) as CSSProperties;

export default function ShellSideNavWorkbench({
  capabilities,
  themeMode,
  onChangeThemeMode,
  onRequireLogin,
  onCapabilitiesRefresh,
}: ShellSideNavWorkbenchProps) {
  const showToast = useToast();

  const store = useWorkspaceStore(themeMode);
  const [section, setSection] = useState<WorkspaceSection>('article');
  const [mobileTab, setMobileTab] = useState<MobileTab>('article');
  const [viewportWidth, setViewportWidth] = useState(1440);
  const [isInspectorOpen, setIsInspectorOpen] = useState(true);
  const [inspectorTab, setInspectorTab] = useState<RightInspectorTab>('review');
  const [isSplitInspector, setIsSplitInspector] = useState(false);
  const [isTreeDrawerOpen, setIsTreeDrawerOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [settingsPanel, setSettingsPanel] = useState<SettingsPanelId>('providers');
  const [isNewProjectOpen, setIsNewProjectOpen] = useState(false);
  const [renamingProject, setRenamingProject] = useState<{ id: string; title: string } | null>(
    null,
  );
  const [chatDraft, setChatDraft] = useState('');
  const [chatContextNums, setChatContextNums] = useState<number[]>([]);
  const [chatFocusToken, setChatFocusToken] = useState(0);
  const [isMarginVisible, setIsMarginVisible] = useState(false);
  const marginVisibleRef = useRef(false);
  marginVisibleRef.current = isMarginVisible;

  const isMobileViewport = viewportWidth <= 767;
  const canSplitInspector = viewportWidth >= 1360;

  const singleResize = useResizable({
    defaultSize: 440,
    minSize: 360,
    maxSize: 720,
    autoSaveId: 'deai-studio-inspector-width-v2',
  });

  const splitResize = useResizable({
    defaultSize: 800,
    minSize: 660,
    maxSize: 1060,
    autoSaveId: 'deai-studio-inspector-split-width-v2',
  });

  // E05: callback ref so the observer binds when the workbench actually mounts.
  const roRef = useRef<ResizeObserver | null>(null);
  const rootRef = useCallback((el: HTMLDivElement | null) => {
    roRef.current?.disconnect();
    roRef.current = null;
    if (!el || typeof ResizeObserver === 'undefined') return;
    setViewportWidth(el.getBoundingClientRect().width || window.innerWidth);
    const ro = new ResizeObserver((entries) => {
      setViewportWidth(entries[0]?.contentRect.width ?? window.innerWidth);
    });
    ro.observe(el);
    roRef.current = ro;
  }, []);

  useEffect(() => {
    const n = store.notice;
    if (!n) return;
    showToast({ body: n.message, uniqueID: `store-notice-${n.id}` });
  }, [showToast, store.notice]);

  const openSettings = useCallback((panel: SettingsPanelId) => {
    setSettingsPanel(panel);
    setIsSettingsOpen(true);
  }, []);

  const handleGatewayError = useCallback(
    (err: unknown): string => {
      if (err instanceof GatewayApiError && err.status === 401) {
        onRequireLogin();
        return '请先登录后再使用该服务';
      }
      return err instanceof Error ? err.message : String(err);
    },
    [onRequireLogin],
  );

  const deai = useDeaiActions({
    projectRef: store.projectRef,
    mutateDocument: store.mutateDocument,
    setCompareBaseId: store.setCompareBaseId,
    setCompareTargetId: store.setCompareTargetId,
  });

  const agent = useAgentLoop({
    projectRef: store.projectRef,
    turnsRef: store.turnsRef,
    profiles: store.providerState.profiles,
    activeProfileId: store.providerState.activeProfileId,
    executionMode: store.executionMode,
    executionModeRef: store.executionModeRef,
    maxLoopSteps: store.maxLoopSteps,
    persistProject: store.persistProject,
    persistTurns: store.persistTurns,
    setCompareBaseId: store.setCompareBaseId,
    setCompareTargetId: store.setCompareTargetId,
    changeExecutionMode: store.changeExecutionMode,
    executeScan: deai.executeScan,
    executeEngineRewrite: deai.executeEngineRewrite,
    executeEnginePatch: deai.executeEnginePatch,
    handleGatewayError,
    onOpenProviderSettings: () => openSettings('providers'),
    onErrorToast: (msg) => showToast({ body: msg, uniqueID: 'agent-err' }),
  });

  const activeMeta = store.activeMeta;
  const activeDoc = store.activeDocument;
  const headRevision = activeDoc ? getHeadRevision(activeDoc) : null;
  const effectivePolicy = activeDoc?.policy ?? activeMeta?.defaultPolicy;

  const isLocked = deai.isDeaiBusy || agent.isAgentRunning;

  const ensureReviewVisible = useCallback(() => {
    // With page-margin balloons the review UI is already beside the text.
    if (marginVisibleRef.current && !isMobileViewport) return;
    setIsInspectorOpen(true);
    if (!isSplitInspector || !canSplitInspector) {
      setInspectorTab('review');
    }
    if (isMobileViewport) setMobileTab('chat');
  }, [canSplitInspector, isMobileViewport, isSplitInspector]);

  const ensureChatVisible = useCallback(() => {
    setIsInspectorOpen(true);
    if (!isSplitInspector || !canSplitInspector) {
      setInspectorTab('chat');
    }
    if (isMobileViewport) setMobileTab('chat');
  }, [canSplitInspector, isMobileViewport, isSplitInspector]);

  const handleCommitEdit = useCallback(
    (content: string, msg: string) => {
      const res = store.commitUserEdit(content, msg, 'user');
      if (!res) return;
      // W07: only report success after the write is durable.
      void res.saved.then((ok) => {
        if (!ok) return;
        showToast({
          body: res.forkedBranch ? `已保存到新分支「${res.forkedBranch}」` : '已保存为新版本',
          uniqueID: 'commit-user',
        });
      });
    },
    [showToast, store],
  );

  const handlePatchSelectedViaEngine = useCallback(
    (ranges: Parameters<typeof deai.executeEnginePatch>[0]) => {
      void deai
        .executeEnginePatch(ranges)
        .then((res) => {
          showToast({ body: res.summary, uniqueID: 'patch-ui' });
        })
        .catch((err) => {
          showToast({ body: handleGatewayError(err), uniqueID: 'patch-ui-err' });
        });
    },
    [deai, handleGatewayError, showToast],
  );

  const review = useArticleReviewState({
    doc: activeDoc,
    revision: headRevision,
    windowThreshold: effectivePolicy?.skipThresholdWindowMax ?? 0.2,
    isLocked,
    onSaveEdit: handleCommitEdit,
    onMutateNotes: store.mutateNotes,
    onAskAgent: (req) => askAgentRef.current(req),
    onPatchViaEngine: handlePatchSelectedViaEngine,
    onEnsureReviewVisible: ensureReviewVisible,
  });

  const notesForNums = useCallback(
    (nums: number[]) => {
      const set = new Set(nums);
      return review.review.noteItems
        .filter((it) => it.nums.some((n) => set.has(n)))
        .map((it) => `P${it.from}${it.to !== it.from ? `–${it.to}` : ''}：${it.note.body}`);
    },
    [review.review.noteItems],
  );

  const sendChatMessage = useCallback(
    (text: string, nums: number[]) => {
      void agent.sendAgentMessage(text, {
        contextNums: nums,
        contextNotes: notesForNums(nums),
      });
      setChatContextNums([]);
    },
    [agent, notesForNums],
  );

  const askAgentRef = useRef<(req: AskAgentRequest) => void>(() => undefined);
  askAgentRef.current = (req: AskAgentRequest) => {
    ensureChatVisible();
    if (req.autoSend && req.instruction) {
      if (agent.isAgentRunning) {
        showToast({ body: 'AI 助手正在执行，请稍后再发送', uniqueID: 'agent-busy' });
        return;
      }
      sendChatMessage(req.instruction, req.nums);
      return;
    }
    setChatContextNums(req.nums);
    if (req.instruction) setChatDraft(req.instruction);
    setChatFocusToken((t) => t + 1);
  };

  const getOriginalText = useCallback(
    (from: number, to: number) =>
      review.paragraphs
        .slice(Math.max(0, from - 1), Math.max(0, to))
        .map((p) => p.text)
        .join('\n\n'),
    [review.paragraphs],
  );

  const reviewCount = useMemo(() => review.review.items.length, [review.review.items]);

  if (!activeMeta || !effectivePolicy) {
    return (
      <VStack hAlign="center" vAlign="center" style={{ height: '100dvh' }}>
        <Text type="body" color="secondary">
          正在初始化本地版本库与工作台…
        </Text>
      </VStack>
    );
  }

  const versionMap = activeDoc ? buildVersionNumberMap(activeDoc) : new Map<string, number>();
  const headVersionTag = headRevision ? formatVersionTag(headRevision, versionMap) : 'v1';
  const activeProfile =
    store.providerState.profiles.find((p) => p.id === store.providerState.activeProfileId) ??
    store.providerState.profiles[0]!;
  const isFolderProject = activeMeta.sourceType === 'folder';
  const isArticleView = section === 'article' && Boolean(activeDoc && headRevision);
  const effectiveSplit = isArticleView && isSplitInspector && canSplitInspector;
  const activeResize = effectiveSplit ? splitResize : singleResize;

  const guardSwitch = (): boolean => {
    if (agent.isAgentRunning || deai.isDeaiBusy) {
      showToast({
        body: agent.isAgentRunning
          ? 'AI 助手正在处理当前文稿，请等待完成或中止后再切换'
          : `${deai.busyLabel ?? '引擎任务'}进行中，请等待完成后再切换文件/项目`,
        uniqueID: 'switch-guard',
      });
      return false;
    }
    return true;
  };

  const handleLogout = async () => {
    await logoutSession().catch(() => undefined);
    await onCapabilitiesRefresh();
    showToast({ body: '已退出当前登录态（本地文稿与模型配置已保留）', uniqueID: 'logout' });
  };

  const handleScanNow = () => {
    void deai
      .executeScan()
      .then((r) => {
        showToast({
          body: `检测完成：整段 ${r.summary.segmentAiProb.toFixed(2)}，${r.routing.label}`,
          uniqueID: 'scan-ok',
        });
        if (store.turns.length === 0 && !effectiveSplit) {
          setIsInspectorOpen(true);
          setInspectorTab('review');
        }
      })
      .catch((err) => {
        showToast({ body: handleGatewayError(err), uniqueID: 'scan-err' });
      });
  };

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
        if (!guardSwitch()) return;
        void store.openFolderFile(path);
        setIsTreeDrawerOpen(false);
      }}
      onRefresh={() => void store.fs.refreshTree(activeMeta)}
      onGrantPermission={() => {
        void store.fs.grantPermission(activeMeta).then((ok) => {
          if (ok) void store.switchProject(activeMeta.id);
        });
      }}
      onChangeAllowedExtensions={(exts) =>
        void store.updateProjectMeta({ allowedExtensions: exts })
      }
    />
  );

  const diskSyncBar = (
    <DiskSyncBar
      meta={activeMeta}
      relativePath={activeDoc?.relativePath ?? null}
      permission={store.fs.permission}
      isDirtyAgainstDisk={store.isDirtyAgainstDisk}
      onGrantPermission={() => {
        void store.fs.grantPermission(activeMeta).then((ok) => {
          if (ok) void store.switchProject(activeMeta.id);
        });
      }}
      onPullFromDisk={() => {
        void store
          .pullFromDisk()
          .then((res) => showToast({ body: res.message, uniqueID: 'disk-pull' }))
          .catch((err) =>
            showToast({
              body: err instanceof Error ? err.message : '拉取失败',
              uniqueID: 'disk-pull-err',
            }),
          );
      }}
      onPushToDisk={() => {
        void store
          .pushToDisk()
          .then((msg) => showToast({ body: msg, uniqueID: 'disk-push' }))
          .catch((err: unknown) => {
            if (err instanceof Error && err.name === 'DiskConflictError') {
              // W08: explicit, informed overwrite only.
              if (
                window.confirm(`${err.message}\n\n仍要用当前版本覆盖磁盘文件吗？（外部修改将丢失）`)
              ) {
                void store
                  .pushToDisk({ force: true })
                  .then((msg) => showToast({ body: msg, uniqueID: 'disk-push' }))
                  .catch((e: unknown) =>
                    showToast({
                      body: e instanceof Error ? e.message : '写回失败',
                      uniqueID: 'disk-push-err',
                    }),
                  );
              }
              return;
            }
            showToast({
              body: err instanceof Error ? err.message : '写回失败',
              uniqueID: 'disk-push-err',
            });
          });
      }}
      onCompareWithDisk={() => {
        if (!headRevision) return;
        store.setCompareBaseId(DISK_VIRTUAL_REVISION_ID);
        store.setCompareTargetId(headRevision.id);
        setSection('diff');
        if (isMobileViewport) setMobileTab('diff');
      }}
    />
  );

  const reviewPanelNode = (
    <ReviewInspectorPanel
      review={review}
      scan={headRevision?.scanReport ?? null}
      isBusy={deai.isDeaiBusy}
      hasContent={review.paragraphs.length > 0}
      hostsComposer={!isMarginVisible || isMobileViewport}
      onScanNow={handleScanNow}
    />
  );

  const chatPanelNode = (
    <AgentChatPanel
      turns={store.turns}
      isRunning={agent.isAgentRunning}
      isBusy={deai.isDeaiBusy}
      policy={effectivePolicy}
      executionMode={store.executionMode}
      activeProfile={activeProfile}
      profiles={store.providerState.profiles}
      pendingApproval={agent.pendingApproval}
      draft={chatDraft}
      onDraftChange={setChatDraft}
      contextNums={chatContextNums}
      onClearContext={() => setChatContextNums([])}
      focusToken={chatFocusToken}
      getOriginalText={getOriginalText}
      onSendMessage={(msg) => sendChatMessage(msg, chatContextNums)}
      onStop={agent.stopAgent}
      onSelectProfile={store.selectProfile}
      onSelectModel={(modelId) => {
        const next = store.providerState.profiles.map((p) =>
          p.id === activeProfile.id
            ? { ...p, model: modelId, updatedAt: new Date().toISOString() }
            : p,
        );
        store.saveProfiles(next, activeProfile.id);
      }}
      onOpenProviderSettings={() => openSettings('providers')}
      onOpenPolicySettings={() => openSettings('policy')}
      onToggleExecutionMode={store.changeExecutionMode}
      onInspectRevisionDiff={(revId) => {
        if (!activeDoc) return;
        const rev = activeDoc.revisions[revId];
        if (!rev) return;
        store.setCompareBaseId(rev.parentId ?? getRootRevision(activeDoc).id);
        store.setCompareTargetId(rev.id);
        setSection('diff');
        if (isMobileViewport) setMobileTab('diff');
      }}
      onResolveApproval={agent.resolveApproval}
    />
  );

  return (
    <div ref={rootRef} className="deai-shell-root">
      <VisuallyHidden as="h1">墨韵去味工坊 · AI 去味与版本对比工作台</VisuallyHidden>

      <AppShell
        contentPadding={0}
        height="fill"
        sideNav={
          <WorkspaceSideNav
            activeSection={section}
            projects={store.projectMetas}
            activeProjectId={activeMeta.id}
            capabilities={capabilities}
            onSelectSection={(next) => {
              setSection(next);
              if (next === 'article' || next === 'diff' || next === 'history') {
                setMobileTab(next);
              } else {
                setMobileTab('article');
              }
            }}
            onNewProject={() => {
              if (!guardSwitch()) return;
              setIsNewProjectOpen(true);
            }}
            onSwitchProject={(id) => {
              if (!guardSwitch()) return;
              void store.switchProject(id);
            }}
            onRenameProject={(proj) => setRenamingProject({ id: proj.id, title: proj.title })}
            onDeleteProject={(id) => {
              if (!guardSwitch()) return;
              void store.removeProject(id).then(() => {
                showToast({ body: '已移除项目', uniqueID: 'del-proj' });
              });
            }}
            onOpenSettings={openSettings}
            onRequireLogin={onRequireLogin}
          />
        }
      >
        <div className="deai-shell-main">
          <div className="deai-shell-body">
            {/* Folder Project File Tree on the LEFT of the content area */}
            {isFolderProject && <div className="deai-tree-desktop-slot">{renderFileTree()}</div>}

            {/* Center Workspace Canvas */}
            <section
              className={`deai-main-pane ${mobileTab !== 'chat' ? 'deai-mobile-visible' : 'deai-mobile-hidden'}`}
              aria-label="主工作区"
            >
              {isArticleView && activeDoc && headRevision ? (
                <ArticleWorkspace
                  key={activeDoc.id}
                  revision={headRevision}
                  versionTag={headVersionTag}
                  windowThreshold={effectivePolicy.skipThresholdWindowMax}
                  isBusy={isLocked}
                  busyLabel={agent.isAgentRunning ? 'AI 助手正在处理' : deai.busyLabel}
                  docTitle={activeDoc.title}
                  isFolderProject={isFolderProject}
                  isInspectorOpen={isInspectorOpen}
                  review={review}
                  diskSyncBar={diskSyncBar}
                  onOpenTreeDrawer={() => setIsTreeDrawerOpen(true)}
                  onToggleInspector={() => setIsInspectorOpen((v) => !v)}
                  onOpenReviewPanel={ensureReviewVisible}
                  onOpenPolicySettings={() => openSettings('policy')}
                  onSaveEdit={handleCommitEdit}
                  onScanNow={handleScanNow}
                  onMarginVisibilityChange={setIsMarginVisible}
                />
              ) : (
                <>
                  <div className="deai-pane-topbar">
                    <HStack gap={1.5} vAlign="center" style={{ minWidth: 0, flex: 1 }}>
                      {isFolderProject && (
                        <span className="deai-tree-mobile-trigger">
                          <Button
                            label="目录"
                            variant="secondary"
                            icon={<Icon icon={FolderOpenIcon} size="sm" />}
                            onClick={() => setIsTreeDrawerOpen(true)}
                          />
                        </span>
                      )}
                      <Text type="body" weight="semibold" maxLines={1} style={{ minWidth: 0 }}>
                        {activeDoc ? activeDoc.title : activeMeta.title}
                      </Text>
                      <span
                        className="deai-meta-text"
                        style={{ whiteSpace: 'nowrap', flexShrink: 0 }}
                      >
                        / {SECTION_TITLES[section]}
                      </span>
                    </HStack>

                    <HStack gap={1.5} vAlign="center" style={{ flexShrink: 0 }}>
                      <span className="deai-desktop-only">
                        <Button
                          label={isInspectorOpen ? '收起侧栏' : '展开侧栏'}
                          variant="ghost"
                          icon={<Icon icon={ViewColumnsIcon} size="sm" />}
                          onClick={() => setIsInspectorOpen((v) => !v)}
                        />
                      </span>
                    </HStack>
                  </div>

                  {diskSyncBar}

                  {!activeDoc || !headRevision ? (
                    <div className="deai-scroll-area">
                      <div className="deai-empty-hero">
                        <Heading level={3}>请从左侧目录选择一个文件</Heading>
                        <Text type="body" color="secondary" style={{ textAlign: 'center' }}>
                          每个文件的对话记录、修改历史与收敛趋势均严格独立，互不干扰。
                        </Text>
                        {isFolderProject && (
                          <HStack gap={2} style={{ marginTop: 4 }}>
                            <Button
                              label="打开目录树"
                              variant="secondary"
                              onClick={() => setIsTreeDrawerOpen(true)}
                            />
                          </HStack>
                        )}
                      </div>
                    </div>
                  ) : (
                    <>
                      {section === 'diff' && (
                        <DiffViewer
                          project={activeDoc}
                          baseRevisionId={store.compareBaseId}
                          targetRevisionId={store.compareTargetId}
                          diskContent={store.fs.diskContent}
                          onChangeCompare={(baseId, targetId) => {
                            store.setCompareBaseId(baseId);
                            store.setCompareTargetId(targetId);
                          }}
                          onRevertHunk={(revertedContent, label) => {
                            store.commitUserEdit(revertedContent, label, 'hunk-revert');
                            showToast({ body: `已完成${label}`, uniqueID: 'hunk-revert' });
                          }}
                        />
                      )}

                      {section === 'history' && (
                        <CommitGraphPanel
                          project={activeDoc}
                          onRestoreRevision={(revId) => {
                            const tag = formatVersionTag({ id: revId }, versionMap);
                            store.checkout(revId);
                            showToast({ body: `已恢复当前正文至 ${tag}`, uniqueID: 'restore-ver' });
                            setSection('article');
                            if (isMobileViewport) setMobileTab('article');
                          }}
                          onSelectCompare={(baseId, targetId) => {
                            store.setCompareBaseId(baseId);
                            store.setCompareTargetId(targetId);
                            setSection('diff');
                            if (isMobileViewport) setMobileTab('diff');
                          }}
                          onImportProjectBundle={(imported) => {
                            if (!guardSwitch()) return;
                            void store.importBundle(imported).then((res) => {
                              showToast({ body: res.message, uniqueID: 'import-res' });
                            });
                          }}
                          onRevertHunk={(revertedContent, label) => {
                            store.commitUserEdit(revertedContent, label, 'hunk-revert');
                            showToast({ body: `已完成${label}`, uniqueID: 'hunk-revert-log' });
                          }}
                        />
                      )}

                      {section === 'diagnostics' && (
                        <DiagnosticsDashboard
                          project={activeDoc}
                          onUpdateKnownEntities={(entities) =>
                            store.updateKnownEntities(
                              entities,
                              isFolderProject ? 'file' : 'project',
                            )
                          }
                        />
                      )}
                    </>
                  )}
                </>
              )}
            </section>

            {/* Unified Resizable Right Inspector Sidebar (Review Annotations & AI Assistant) */}
            {isInspectorOpen && (
              <ResizeHandle
                direction="horizontal"
                resizable={activeResize.props}
                isReversed
                pillPlacement="start"
                hasDivider
                label="调整右侧栏宽度"
                className="deai-resize-handle"
              />
            )}

            {(isInspectorOpen || isMobileViewport) && (
              <aside
                className={`deai-inspector-pane ${mobileTab === 'chat' ? 'deai-mobile-visible' : 'deai-mobile-hidden'}`}
                style={inspectorWidthVar(activeResize.size)}
                aria-label="右侧批注与 AI 助手栏"
              >
                <RightInspectorPane
                  showReviewTab={isArticleView}
                  activeTab={inspectorTab}
                  isSplitView={isSplitInspector}
                  canSplitView={canSplitInspector}
                  annotationCount={reviewCount}
                  hasActiveReviewTask={Boolean(review.compose) || Boolean(review.editing)}
                  isAgentRunning={agent.isAgentRunning}
                  hasChatTurns={store.turns.length > 0}
                  onSelectTab={setInspectorTab}
                  onToggleSplitView={() => setIsSplitInspector((v) => !v)}
                  onClearChat={() => {
                    if (activeDoc) store.persistTurns(activeDoc.id, []);
                  }}
                  reviewContent={reviewPanelNode}
                  chatContent={chatPanelNode}
                />
              </aside>
            )}
          </div>

          <MobileBottomNav
            activeTab={mobileTab}
            onSelectTab={(tab) => {
              setMobileTab(tab);
              if (tab === 'article' || tab === 'diff' || tab === 'history') {
                setSection(tab);
              }
            }}
          />
        </div>
      </AppShell>

      {isFolderProject && (
        <Drawer
          isOpen={isTreeDrawerOpen}
          onOpenChange={setIsTreeDrawerOpen}
          side="start"
          width={280}
          padding={0}
          label="项目文件目录"
        >
          {renderFileTree()}
        </Drawer>
      )}

      <BusinessSettingsDialog
        isOpen={isSettingsOpen}
        initialPanel={settingsPanel}
        onOpenChange={setIsSettingsOpen}
        projectMeta={activeMeta}
        activeDocument={activeDoc}
        fsPermission={store.fs.permission}
        hasWorkspaceDir={store.fs.hasWorkspaceDir}
        executionMode={store.executionMode}
        maxLoopSteps={store.maxLoopSteps}
        profiles={store.providerState.profiles}
        activeProfileId={store.providerState.activeProfileId}
        themeMode={themeMode}
        isChatOpen={isInspectorOpen}
        capabilities={capabilities}
        onSaveProfiles={store.saveProfiles}
        onChangePolicy={store.updatePolicy}
        onResetFilePolicyOverride={store.resetFilePolicyOverride}
        onChangeExecutionMode={store.changeExecutionMode}
        onChangeMaxLoopSteps={store.changeMaxLoopSteps}
        onUpdateProjectMeta={store.updateProjectMeta}
        onGrantFsPermission={async () => {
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
                  ? '已启用 .deai-studio/ 隐藏工作区，并备份了当前文稿的历史与对话'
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
        onToggleChatOpen={setIsInspectorOpen}
        onRequireLogin={onRequireLogin}
        onLogout={() => void handleLogout()}
      />

      <NewProjectDialog
        isOpen={isNewProjectOpen}
        onOpenChange={setIsNewProjectOpen}
        onCreateManual={async (title, content) => {
          const created = await store.createManualProject(title, content);
          setIsNewProjectOpen(false);
          setSection('article');
          showToast({ body: `已创建手动文稿「${created.title}」`, uniqueID: 'new-manual' });
        }}
        onCreateLinkedFile={async (params) => {
          const created = await store.createLinkedFileProject(params);
          setIsNewProjectOpen(false);
          setSection('article');
          showToast({ body: `已关联本地文件「${created.title}」`, uniqueID: 'new-file' });
        }}
        onCreateLinkedFolder={async (params) => {
          const created = await store.createLinkedFolderProject(params);
          setIsNewProjectOpen(false);
          setSection('article');
          showToast({ body: `已关联本地文件夹「${created.title}」`, uniqueID: 'new-folder' });
        }}
      />

      <RenameProjectDialog
        project={renamingProject}
        onClose={() => setRenamingProject(null)}
        onConfirm={store.renameProject}
      />
    </div>
  );
}
