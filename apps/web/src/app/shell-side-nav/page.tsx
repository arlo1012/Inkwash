import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { FolderOpenIcon, ViewColumnsIcon } from '@heroicons/react/24/outline';
import { Toolbar } from '@astryxdesign/core/Toolbar';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { useImperativeAlertDialog } from '@astryxdesign/core/AlertDialog';
import { AppShell } from '@astryxdesign/core/AppShell';
import { Button } from '@astryxdesign/core/Button';
import { Drawer } from '@astryxdesign/core/Drawer';
import { Icon } from '@astryxdesign/core/Icon';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { ResizeHandle, useResizable } from '@astryxdesign/core/Resizable';
import { Text } from '@astryxdesign/core/Text';
import { useToast } from '@astryxdesign/core/Toast';
import { VisuallyHidden } from '@astryxdesign/core/VisuallyHidden';
import {
  DISK_VIRTUAL_REVISION_ID,
  getHeadRevision,
  getRootRevision,
  remapParagraphNumbersAfterDiff,
  type GatewayCapabilities,
} from '@inkwash/core';
import { GatewayApiError, logoutSession } from '../../infra/api/gateway';
import {
  ArticleWorkspace,
  type ControlledFullDocDraft,
} from '../../features/editor/ArticleWorkspace';
import {
  useArticleReviewState,
  type AskAgentRequest,
} from '../../features/editor/useArticleReviewState';
import { DiffViewer } from '../../features/diff/DiffViewer';
import { CommitGraphPanel } from '../../features/history/CommitGraphPanel';
import { DiagnosticsDashboard } from '../../features/history/DiagnosticsDashboard';
import { buildVersionNumberMap, formatVersionTag } from '../../features/history/versionLabels';
import { AgentChatPanel } from '../../features/chat/AgentChatPanel';
import { getActiveThread, splitScopedUserText } from '../../features/chat/chatThreads';
import { FolderFileTreePanel } from '../../features/file-tree/FolderFileTreePanel';
import { useWorkspaceStore } from '../../features/workspace/hooks/useWorkspaceStore';
import { useInkwashActions } from '../../features/workspace/hooks/useInkwashActions';
import { useAgentLoop } from '../../features/workspace/hooks/useAgentLoop';
import {
  MobileBottomNav,
  type MobileTab,
} from '../../features/workspace/components/MobileBottomNav';
import { RightInspectorPane } from '../../features/workspace/components/RightInspectorPane';
import { NewProjectDialog } from '../../features/workspace/components/NewProjectDialog';
import { WorkspaceViewSwitcher } from '../../features/workspace/components/WorkspaceViewSwitcher';
import {
  PersonalAccountPane,
  type PersonalConsoleView,
} from '../../features/admin/UserConsoleSections';
import BusinessSettingsDialog from '../settings-dialog/page';
import type { SettingsPanelId } from '../settings-dialog/registry';
import {
  WorkspaceSideNav,
  type SidebarActiveView,
  type WorkspaceSection,
} from './WorkspaceSideNav';
import { RenameProjectDialog } from './RenameProjectDialog';
import { DiskSyncBanner, DiskSyncControl, hasInlineDiskSyncControl } from './DiskSyncBar';
import './page.css';

export interface ShellSideNavWorkbenchProps {
  capabilities: GatewayCapabilities;
  themeMode: 'light' | 'dark' | 'system';
  onChangeThemeMode: (mode: 'light' | 'dark' | 'system') => void;
  onRequireLogin: () => void;
  onOpenLanding?: () => void;
  onCapabilitiesRefresh: () => Promise<void>;
  onOpenAdmin?: () => void;
}

const inspectorWidthVar = (size: number): CSSProperties =>
  ({ '--inkwash-inspector-width': `${size}px` }) as CSSProperties;

export default function ShellSideNavWorkbench({
  capabilities,
  themeMode,
  onChangeThemeMode,
  onRequireLogin,
  onOpenLanding,
  onCapabilitiesRefresh,
  onOpenAdmin,
}: ShellSideNavWorkbenchProps) {
  const showToast = useToast();
  const confirmDialog = useImperativeAlertDialog();

  const store = useWorkspaceStore(themeMode);
  const [activeView, setActiveView] = useState<SidebarActiveView>('workspace');
  const [section, setSection] = useState<WorkspaceSection>('article');
  const [mobileTab, setMobileTab] = useState<MobileTab>('article');
  const handleSelectSection = useCallback((next: WorkspaceSection) => {
    setSection(next);
    if (next === 'article' || next === 'diff' || next === 'history') {
      setMobileTab(next);
    } else {
      setMobileTab('article');
    }
  }, []);
  const [viewportWidth, setViewportWidth] = useState(1440);
  const [isInspectorOpen, setIsInspectorOpen] = useState(true);
  const [isTreeDrawerOpen, setIsTreeDrawerOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [settingsPanel, setSettingsPanel] = useState<SettingsPanelId>('providers');
  const [isNewProjectOpen, setIsNewProjectOpen] = useState(false);
  const [renamingProject, setRenamingProject] = useState<{ id: string; title: string } | null>(
    null,
  );
  // The composer owns its text; the page only keeps a copy (ref) so it survives the pane
  // unmounting (E03). Keeping it out of state means typing never re-renders the workbench.
  const chatDraftRef = useRef('');
  const setChatDraft = useCallback((v: string) => {
    chatDraftRef.current = v;
  }, []);
  const [chatContextNums, setChatContextNums] = useState<number[]>([]);
  const [chatFocusToken, setChatFocusToken] = useState(0);
  const [isChatHistoryOpen, setIsChatHistoryOpen] = useState(false);

  const isMobileViewport = viewportWidth <= 767;

  const singleResize = useResizable({
    defaultSize: 440,
    minSize: 360,
    maxSize: 720,
    autoSaveId: 'inkwash-inspector-width-v2',
  });

  const treeResize = useResizable({
    defaultSize: 260,
    minSize: 200,
    maxSize: 560,
    autoSaveId: 'inkwash-filetree-width',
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
      if (err instanceof GatewayApiError) {
        if (err.status === 401) {
          onRequireLogin();
          return '请先登录后再使用该服务';
        }
        if (err.status === 402 || err.code === 'INSUFFICIENT_CREDITS') {
          if (capabilities.user) {
            setActiveView('credits');
          } else {
            openSettings('account');
          }
          return err.message || '积分不足，请先前往「额度与签到」签到或联系管理员充值';
        }
        if (err.status === 403 && err.code === 'ACCOUNT_DISABLED') {
          return '当前账号已被禁用，请联系管理员';
        }
      }
      return err instanceof Error ? err.message : String(err);
    },
    [capabilities.user, onRequireLogin, openSettings],
  );

  const effectiveSelectedModelId =
    capabilities.models.find((m) => m.id === store.selectedInkwashModelId)?.id ??
    capabilities.models.find((m) => m.isDefault)?.id ??
    capabilities.models[0]?.id;

  const engine = useInkwashActions({
    projectRef: store.projectRef,
    mutateDocument: store.mutateDocument,
    setCompareBaseId: store.setCompareBaseId,
    setCompareTargetId: store.setCompareTargetId,
    selectedModelId: effectiveSelectedModelId,
    authRequired: capabilities.authRequired,
    isAuthenticated: Boolean(capabilities.user),
    onRequireLogin,
    onNotice: (message, uniqueId) => showToast({ body: message, uniqueID: uniqueId }),
    onBillingChanged: () => {
      void onCapabilitiesRefresh();
    },
  });

  const agent = useAgentLoop({
    projectRef: store.projectRef,
    turnsRef: store.turnsRef,
    activeThreadIdRef: store.activeThreadIdRef,
    profiles: store.providerState.profiles,
    activeProfileId: store.providerState.activeProfileId,
    executionMode: store.executionMode,
    executionModeRef: store.executionModeRef,
    maxLoopSteps: store.maxLoopSteps,
    persistProject: store.persistProject,
    mutateDocument: store.mutateDocument,
    persistTurns: store.persistTurns,
    setCompareBaseId: store.setCompareBaseId,
    setCompareTargetId: store.setCompareTargetId,
    changeExecutionMode: store.changeExecutionMode,
    executeScan: engine.executeScan,
    executeEngineRewrite: engine.executeEngineRewrite,
    executeEnginePatch: engine.executeEnginePatch,
    handleGatewayError,
    onOpenProviderSettings: () => openSettings('providers'),
    onErrorToast: (msg) => showToast({ body: msg, uniqueID: 'agent-err' }),
  });

  const activeMeta = store.activeMeta;
  const activeDoc = store.activeDocument;
  const headRevision = activeDoc ? getHeadRevision(activeDoc) : null;
  const effectivePolicy = activeDoc?.policy ?? activeMeta?.defaultPolicy;

  const isLocked = engine.isEngineBusy || agent.isAgentRunning;

  const ensureChatVisible = useCallback(() => {
    setIsInspectorOpen(true);
    if (isMobileViewport) setMobileTab('chat');
  }, [isMobileViewport]);

  /** Re-runs detection on the new head after a hand edit / UI refine, when enabled in settings. */
  const rescanAfterChange = useCallback(
    (reason: string) => {
      void engine
        .executeScan()
        .then((r) => {
          showToast({
            body: `${reason}，已重新检测：整段 ${r.summary.segmentAiProb.toFixed(2)}，${r.routing.label}`,
            uniqueID: 'auto-rescan',
          });
        })
        .catch((err) => {
          showToast({
            body: `${reason}，但自动复检失败：${handleGatewayError(err)}`,
            uniqueID: 'auto-rescan-err',
          });
        });
    },
    [engine, handleGatewayError, showToast],
  );

  const handleCommitEdit = useCallback(
    (content: string, msg: string, options?: { autoFormat?: boolean }) => {
      const res = store.commitUserEdit(content, msg, 'user', options);
      if (!res) return;
      // W07: only report success after the write is durable.
      void res.saved.then((ok) => {
        if (!ok) return;
        const savedLabel = res.forkedBranch
          ? res.autoFormatted
            ? `已保存到新分支「${res.forkedBranch}」并新增格式化版本`
            : `已保存到新分支「${res.forkedBranch}」`
          : res.autoFormatted
            ? '已保存并新增格式化版本'
            : '已保存为新版本';
        if (store.autoRescan.afterManualEdit) {
          rescanAfterChange(savedLabel);
          return;
        }
        showToast({ body: savedLabel, uniqueID: 'commit-user' });
      });
    },
    [rescanAfterChange, showToast, store],
  );

  const handleFormatText = useCallback(
    (formattedContent: string) => {
      const res = store.commitUserEdit(formattedContent, '格式化文本', 'format');
      if (!res) return;
      void res.saved.then((ok) => {
        if (!ok) return;
        const label = res.forkedBranch
          ? `已在新分支「${res.forkedBranch}」新增格式化版本`
          : '已新增格式化版本';
        showToast({ body: label, uniqueID: 'format-text' });
      });
    },
    [showToast, store],
  );

  const handlePatchSelectedViaEngine = useCallback(
    (ranges: Parameters<typeof engine.executeEnginePatch>[0]) => {
      void engine
        .executeEnginePatch(ranges)
        .then((res) => {
          if (res.ok && res.revisionId && store.autoRescan.afterEnginePatch) {
            rescanAfterChange(res.summary);
            return;
          }
          showToast({ body: res.summary, uniqueID: 'patch-ui' });
        })
        .catch((err) => {
          showToast({ body: handleGatewayError(err), uniqueID: 'patch-ui-err' });
        });
    },
    [engine, handleGatewayError, rescanAfterChange, showToast, store.autoRescan.afterEnginePatch],
  );

  const handleRewriteViaEngine = useCallback(() => {
    void engine
      .executeEngineRewrite({ force: true })
      .then((res) => {
        showToast({ body: res.summary, uniqueID: 'rewrite-ui' });
      })
      .catch((err) => {
        showToast({ body: handleGatewayError(err), uniqueID: 'rewrite-ui-err' });
      });
  }, [engine, handleGatewayError, showToast]);

  const [fullDocDraftByDoc, setFullDocDraftByDoc] = useState<
    Record<string, ControlledFullDocDraft>
  >({});

  const review = useArticleReviewState({
    doc: activeDoc,
    revision: headRevision,
    windowThreshold: effectivePolicy?.skipThresholdWindowMax ?? 0.2,
    isLocked,
    onSaveEdit: handleCommitEdit,
    onMutateNotes: store.mutateNotes,
    onAskAgent: (req) => askAgentRef.current(req),
    onPatchViaEngine: handlePatchSelectedViaEngine,
  });

  // Keep queued chat context paragraph numbers aligned across revisions of the same doc,
  // and clear them when switching to another document.
  const activeDocIdForChat = activeDoc?.id ?? null;
  const headRevIdForChat = headRevision?.id ?? null;
  const currentParaTextsForChat = useMemo(
    () => review.paragraphs.map((p) => p.text),
    [review.paragraphs],
  );
  const [trackedChatDocId, setTrackedChatDocId] = useState(activeDocIdForChat);
  const [trackedChatRevId, setTrackedChatRevId] = useState(headRevIdForChat);
  const [trackedChatTexts, setTrackedChatTexts] = useState<string[]>(currentParaTextsForChat);
  if (trackedChatDocId !== activeDocIdForChat) {
    setTrackedChatDocId(activeDocIdForChat);
    setTrackedChatRevId(headRevIdForChat);
    setTrackedChatTexts(currentParaTextsForChat);
    if (chatContextNums.length > 0) setChatContextNums([]);
  } else if (trackedChatRevId !== headRevIdForChat) {
    const prevTexts = trackedChatTexts;
    setTrackedChatRevId(headRevIdForChat);
    setTrackedChatTexts(currentParaTextsForChat);
    if (chatContextNums.length > 0) {
      setChatContextNums((prev) =>
        remapParagraphNumbersAfterDiff(prevTexts, currentParaTextsForChat, prev),
      );
    }
  }

  const activeFullDocDraft = activeDoc ? (fullDocDraftByDoc[activeDoc.id] ?? null) : null;
  const hasUnsavedFullDocDraft = Boolean(
    activeDoc &&
    headRevision &&
    activeFullDocDraft?.isEditing &&
    activeFullDocDraft.draftText !== headRevision.content,
  );
  const hasUnsavedInlineEdit = Boolean(
    review.editing && review.editing.draft.trim() !== review.editing.original.trim(),
  );
  const hasAnyUnsavedEdit = hasUnsavedFullDocDraft || hasUnsavedInlineEdit;

  useEffect(() => {
    if (!hasAnyUnsavedEdit) return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [hasAnyUnsavedEdit]);

  const setActiveFullDocDraft = useCallback(
    (docId: string, next: ControlledFullDocDraft | null) => {
      setFullDocDraftByDoc((prev) => {
        if (!next) {
          if (!(docId in prev)) return prev;
          const copy = { ...prev };
          delete copy[docId];
          return copy;
        }
        return { ...prev, [docId]: next };
      });
    },
    [],
  );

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
      if (!activeDoc) return;
      void agent.sendAgentMessage(text, {
        contextNums: nums,
        contextNotes: notesForNums(nums),
      });
      setChatContextNums([]);
    },
    [activeDoc, agent, notesForNums],
  );

  const askAgentRef = useRef<(req: AskAgentRequest) => void>(() => undefined);
  askAgentRef.current = (req: AskAgentRequest) => {
    ensureChatVisible();
    if (req.autoSend && req.instruction) {
      if (agent.isAgentRunning) {
        showToast({ body: '助手正在执行，请稍后再发送', uniqueID: 'agent-busy' });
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
  const activeThread = getActiveThread(store.chatBook);
  const isFolderProject = activeMeta.sourceType === 'folder';
  const isArticleView = section === 'article' && Boolean(activeDoc && headRevision);
  const activeResize = singleResize;

  const guardSwitch = (): boolean => {
    if (agent.isAgentRunning || engine.isEngineBusy) {
      showToast({
        body: agent.isAgentRunning
          ? '助手正在处理当前文稿，请等待完成或中止后再切换'
          : `${engine.busyLabel ?? '引擎任务'}进行中，请等待完成后再切换文件/项目`,
        uniqueID: 'switch-guard',
      });
      return false;
    }
    return true;
  };

  const confirmDiscardUnsaved = (afterConfirm: () => void) => {
    if (!hasAnyUnsavedEdit) {
      afterConfirm();
      return;
    }
    confirmDialog.show({
      title: '放弃未保存的正文修改？',
      description: '当前文稿有尚未保存的编辑草稿，继续操作将丢弃这些未保存修改。',
      actionLabel: '放弃修改并继续',
      onAction: () => {
        confirmDialog.hide();
        if (activeDoc) {
          setActiveFullDocDraft(activeDoc.id, null);
        }
        review.cancelEdit();
        afterConfirm();
      },
    });
  };

  const guardNavigation = (afterGuard: () => void) => {
    if (!guardSwitch()) return;
    confirmDiscardUnsaved(afterGuard);
  };

  const handleLogout = async () => {
    await logoutSession().catch(() => undefined);
    await onCapabilitiesRefresh();
    showToast({ body: '已退出当前登录态（本地文稿与模型配置已保留）', uniqueID: 'logout' });
  };

  const handleScanNow = () => {
    void engine
      .executeScan()
      .then((r) => {
        showToast({
          body: `检测完成：整段 ${r.summary.segmentAiProb.toFixed(2)}，${r.routing.label}`,
          uniqueID: 'scan-ok',
        });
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
        if (path === activeMeta.activeFilePath) {
          setIsTreeDrawerOpen(false);
          return;
        }
        guardNavigation(() => {
          void store.openFolderFile(path);
          setIsTreeDrawerOpen(false);
        });
      }}
      onRefresh={() => void store.fs.refreshTree(activeMeta)}
      onGrantPermission={() => {
        if (!guardSwitch()) return;
        void store.fs.grantPermission(activeMeta).then((ok) => {
          if (ok) void store.switchProject(activeMeta.id);
        });
      }}
      onChangeAllowedExtensions={(exts) =>
        void store.updateProjectMeta({ allowedExtensions: exts })
      }
    />
  );

  const diskSyncProps = {
    meta: activeMeta,
    relativePath: activeDoc?.relativePath ?? null,
    permission: store.fs.permission,
    isDirtyAgainstDisk: store.isDirtyAgainstDisk,
    onGrantPermission: () => {
      if (!guardSwitch()) return;
      void store.fs.grantPermission(activeMeta).then((ok) => {
        if (ok) void store.switchProject(activeMeta.id);
      });
    },
    onPullFromDisk: () => {
      void store
        .pullFromDisk()
        .then((res) => showToast({ body: res.message, uniqueID: 'disk-pull' }))
        .catch((err) =>
          showToast({
            body: err instanceof Error ? err.message : '拉取失败',
            uniqueID: 'disk-pull-err',
          }),
        );
    },
    onPushToDisk: () => {
      void store
        .pushToDisk()
        .then((msg) => showToast({ body: msg, uniqueID: 'disk-push' }))
        .catch((err: unknown) => {
          if (err instanceof Error && err.name === 'DiskConflictError') {
            // W08: explicit, informed overwrite only.
            confirmDialog.show({
              title: '磁盘文件已在外部被修改',
              description: `${err.message}\n\n仍要用当前版本覆盖磁盘文件吗？外部修改将丢失。`,
              actionLabel: '覆盖磁盘文件',
              onAction: () => {
                confirmDialog.hide();
                void store
                  .pushToDisk({ force: true })
                  .then((msg) => showToast({ body: msg, uniqueID: 'disk-push' }))
                  .catch((e: unknown) =>
                    showToast({
                      body: e instanceof Error ? e.message : '写回失败',
                      uniqueID: 'disk-push-err',
                    }),
                  );
              },
            });
            return;
          }
          showToast({
            body: err instanceof Error ? err.message : '写回失败',
            uniqueID: 'disk-push-err',
          });
        });
    },
    onCompareWithDisk: () => {
      if (!headRevision) return;
      store.setCompareBaseId(DISK_VIRTUAL_REVISION_ID);
      store.setCompareTargetId(headRevision.id);
      setSection('diff');
      if (isMobileViewport) setMobileTab('diff');
    },
  };

  const diskSyncControl = hasInlineDiskSyncControl(activeMeta, store.fs.permission) ? (
    <DiskSyncControl {...diskSyncProps} />
  ) : undefined;
  const diskSyncBanner = <DiskSyncBanner {...diskSyncProps} />;

  const chatPanelNode = (
    <AgentChatPanel
      turns={store.turns}
      book={store.chatBook}
      hasActiveDocument={Boolean(activeDoc)}
      isHistoryOpen={isChatHistoryOpen}
      onCloseHistory={() => setIsChatHistoryOpen(false)}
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
      draft={chatDraftRef.current}
      onDraftChange={setChatDraft}
      contextNums={chatContextNums}
      onClearContext={() => setChatContextNums([])}
      focusToken={chatFocusToken}
      getOriginalText={getOriginalText}
      onSendMessage={(msg) => sendChatMessage(msg, chatContextNums)}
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
          contextNotes: notesForNums(nums),
        });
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
    <div ref={rootRef} className="inkwash-shell-root">
      <VisuallyHidden as="h1">Inkwash — 文稿审阅与版本对比工作台</VisuallyHidden>

      <AppShell
        contentPadding={0}
        height="fill"
        sideNav={
          <WorkspaceSideNav
            projects={store.projectMetas}
            activeProjectId={activeMeta.id}
            activeView={capabilities.user ? activeView : 'workspace'}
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
            onNewProject={() => {
              guardNavigation(() => setIsNewProjectOpen(true));
            }}
            onNewQuickDoc={() => {
              guardNavigation(() => {
                void store.createManualProject('未命名文稿', '').then(() => {
                  setActiveView('workspace');
                  setSection('article');
                });
              });
            }}
            onNewSessionInGroup={(groupId) => {
              guardNavigation(() => {
                const existingCount = store.projectMetas.filter(
                  (p) => store.projectGroupMap[p.id] === groupId,
                ).length;
                void store.createManualProject(`会话 ${existingCount + 1}`, '').then((created) => {
                  store.moveProjectToGroup(created.id, groupId);
                  setActiveView('workspace');
                  setSection('article');
                });
              });
            }}
            onSwitchProject={(id) => {
              if (id === activeMeta.id) {
                setActiveView('workspace');
                return;
              }
              guardNavigation(() => {
                setActiveView('workspace');
                void store.switchProject(id);
              });
            }}
            onRenameProject={(proj) => setRenamingProject({ id: proj.id, title: proj.title })}
            onDeleteProject={(id) => {
              if (!guardSwitch()) return;
              const remove = () => {
                void store.removeProject(id).then(() => {
                  showToast({ body: '已移除项目', uniqueID: 'del-proj' });
                });
              };
              if (id === activeMeta.id) {
                confirmDiscardUnsaved(remove);
              } else {
                remove();
              }
            }}
            onSelectPersonalView={(nextView: PersonalConsoleView) => setActiveView(nextView)}
            onClickBrand={() => {
              if (capabilities.user) {
                setActiveView('workspace');
              } else {
                onOpenLanding?.();
              }
            }}
            onOpenSettings={openSettings}
            onRequireLogin={onRequireLogin}
            onOpenAdmin={onOpenAdmin ? () => guardNavigation(() => onOpenAdmin()) : undefined}
          />
        }
      >
        <div className="inkwash-shell-main">
          {capabilities.user && activeView !== 'workspace' ? (
            <div className="inkwash-shell-body">
              <PersonalAccountPane
                view={activeView}
                capabilities={capabilities}
                onChangeView={setActiveView}
                onBackToWorkspace={() => setActiveView('workspace')}
                onCapabilitiesRefresh={onCapabilitiesRefresh}
              />
            </div>
          ) : (
            <>
              <div className="inkwash-shell-body">
                {/* Folder Project File Tree on the LEFT of the content area */}
                {isFolderProject && (
                  <>
                    <div
                      className="inkwash-tree-desktop-slot"
                      style={{ '--inkwash-tree-width': `${treeResize.size}px` } as CSSProperties}
                    >
                      {renderFileTree()}
                    </div>
                    <span className="inkwash-tree-desktop-slot-handle">
                      <ResizeHandle
                        direction="horizontal"
                        resizable={treeResize.props}
                        pillPlacement="end"
                        label="调整文件树宽度"
                        className="inkwash-resize-handle"
                      />
                    </span>
                  </>
                )}

                {/* Center Workspace Canvas */}
                <section
                  className={`inkwash-main-pane ${mobileTab !== 'chat' ? 'inkwash-mobile-visible' : 'inkwash-mobile-hidden'}`}
                  aria-label="主工作区"
                >
                  {isArticleView && activeDoc && headRevision ? (
                    <ArticleWorkspace
                      key={activeDoc.id}
                      activeSection={section}
                      onSelectSection={handleSelectSection}
                      revision={headRevision}
                      versionTag={headVersionTag}
                      policy={effectivePolicy}
                      windowThreshold={effectivePolicy.skipThresholdWindowMax}
                      isBusy={isLocked}
                      busyLabel={agent.isAgentRunning ? '助手正在处理' : engine.busyLabel}
                      docTitle={activeDoc.title}
                      isFolderProject={isFolderProject}
                      isInspectorOpen={isInspectorOpen}
                      review={review}
                      fullDocDraft={activeFullDocDraft}
                      onFullDocDraftChange={(next) => setActiveFullDocDraft(activeDoc.id, next)}
                      diskSyncControl={diskSyncControl}
                      diskSyncBar={diskSyncBanner}
                      onOpenTreeDrawer={() => setIsTreeDrawerOpen(true)}
                      onToggleInspector={() => setIsInspectorOpen((v) => !v)}
                      onChangePolicy={(nextPolicy) =>
                        store.updatePolicy(
                          nextPolicy,
                          isFolderProject && activeDoc?.hasPolicyOverride ? 'file' : 'project',
                        )
                      }
                      onOpenPolicySettings={() => openSettings('policy')}
                      onSaveEdit={handleCommitEdit}
                      onFormatText={handleFormatText}
                      onScanNow={handleScanNow}
                      onRewriteViaEngine={handleRewriteViaEngine}
                    />
                  ) : (
                    <>
                      <Toolbar
                        label="工作区标题栏"
                        className="inkwash-pane-topbar"
                        startContent={
                          <HStack gap={1.5} vAlign="center" style={{ minWidth: 0, flex: 1 }}>
                            {isFolderProject && (
                              <span className="inkwash-tree-mobile-trigger">
                                <Button
                                  label="目录"
                                  variant="secondary"
                                  icon={<Icon icon={FolderOpenIcon} size="sm" />}
                                  onClick={() => setIsTreeDrawerOpen(true)}
                                />
                              </span>
                            )}
                            <Text
                              type="body"
                              weight="semibold"
                              maxLines={1}
                              style={{ minWidth: 0 }}
                            >
                              {activeDoc ? activeDoc.title : activeMeta.title}
                            </Text>
                            <span
                              className="inkwash-toolbar-sep"
                              role="separator"
                              aria-orientation="vertical"
                            />
                            <WorkspaceViewSwitcher
                              activeSection={section}
                              onSelectSection={handleSelectSection}
                            />
                          </HStack>
                        }
                        endContent={
                          <HStack gap={1} vAlign="center" style={{ flexShrink: 0 }}>
                            {diskSyncControl}
                            <span className="inkwash-desktop-only">
                              <Button
                                label={isInspectorOpen ? '收起侧栏' : '展开侧栏'}
                                size="sm"
                                variant="ghost"
                                icon={<Icon icon={ViewColumnsIcon} size="sm" />}
                                onClick={() => setIsInspectorOpen((v) => !v)}
                              />
                            </span>
                          </HStack>
                        }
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
                                  onClick={() => setIsTreeDrawerOpen(true)}
                                />
                              ) : undefined
                            }
                          />
                        </div>
                      ) : (
                        <>
                          {section === 'diff' && (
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
                                    rescanAfterChange(`已完成${label}`);
                                    return;
                                  }
                                  showToast({ body: `已完成${label}`, uniqueID: 'hunk-revert' });
                                });
                              }}
                            />
                          )}

                          {section === 'history' && (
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
                                guardNavigation(() => {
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
                                    rescanAfterChange(`已完成${label}`);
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

                          {section === 'diagnostics' && (
                            <DiagnosticsDashboard
                              project={activeDoc}
                              isFolderProject={isFolderProject}
                              sharedEntities={activeMeta.sharedEntities}
                              fileEntities={activeDoc.fileEntities}
                              onUpdateEntities={store.updateKnownEntities}
                            />
                          )}
                        </>
                      )}
                    </>
                  )}
                </section>

                {/* Right sidebar: AI assistant (review lives in the page margin) */}
                {isInspectorOpen && (
                  <ResizeHandle
                    direction="horizontal"
                    resizable={activeResize.props}
                    isReversed
                    pillPlacement="start"
                    label="调整右侧栏宽度"
                    className="inkwash-resize-handle"
                  />
                )}

                {(isInspectorOpen || isMobileViewport) && (
                  <aside
                    className={`inkwash-inspector-pane ${mobileTab === 'chat' ? 'inkwash-mobile-visible' : 'inkwash-mobile-hidden'}`}
                    style={inspectorWidthVar(activeResize.size)}
                    aria-label="助手"
                  >
                    <RightInspectorPane
                      isAgentRunning={agent.isAgentRunning}
                      threadTitle={activeThread.title}
                      threadCount={store.chatBook.threads.length}
                      isHistoryOpen={isChatHistoryOpen}
                      onToggleHistory={() => setIsChatHistoryOpen((v) => !v)}
                      onNewThread={() => {
                        store.newChatThread();
                        setIsChatHistoryOpen(false);
                        setChatFocusToken((t) => t + 1);
                      }}
                      onClose={() => setIsInspectorOpen(false)}
                    >
                      {chatPanelNode}
                    </RightInspectorPane>
                  </aside>
                )}
              </div>

              <MobileBottomNav
                activeTab={mobileTab}
                onSelectTab={(tab) => {
                  if (tab === mobileTab) return;
                  if (tab === 'diff' || tab === 'history') {
                    confirmDiscardUnsaved(() => {
                      setMobileTab(tab);
                      setSection(tab);
                    });
                    return;
                  }
                  setMobileTab(tab);
                  if (tab === 'article') {
                    setSection('article');
                  }
                }}
              />
            </>
          )}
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

      {isSettingsOpen && (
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
          autoRescan={store.autoRescan}
          profiles={store.providerState.profiles}
          activeProfileId={store.providerState.activeProfileId}
          themeMode={themeMode}
          isChatOpen={isInspectorOpen}
          capabilities={capabilities}
          selectedInkwashModelId={effectiveSelectedModelId}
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
            if (!guardSwitch()) return;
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
          onToggleChatOpen={setIsInspectorOpen}
          onRequireLogin={onRequireLogin}
          onLogout={() => void handleLogout()}
          onNavigatePersonalView={(v) => {
            setIsSettingsOpen(false);
            setActiveView(v);
          }}
        />
      )}

      {isNewProjectOpen && (
        <NewProjectDialog
          isOpen={isNewProjectOpen}
          onOpenChange={setIsNewProjectOpen}
          onCreateManualProject={async ({ projectName, sessionTitle, initialContent }) => {
            const gid = store.createProjectGroup(projectName);
            const created = await store.createManualProject(sessionTitle, initialContent);
            if (gid) store.moveProjectToGroup(created.id, gid);
            setIsNewProjectOpen(false);
            setActiveView('workspace');
            setSection('article');
            showToast({ body: `已创建手动项目「${projectName}」`, uniqueID: 'new-manual' });
          }}
          onCreateLinkedFile={async (params) => {
            const created = await store.createLinkedFileProject(params);
            setIsNewProjectOpen(false);
            setActiveView('workspace');
            setSection('article');
            showToast({ body: `已关联本地文件「${created.title}」`, uniqueID: 'new-file' });
          }}
          onCreateLinkedFolder={async (params) => {
            const created = await store.createLinkedFolderProject(params);
            setIsNewProjectOpen(false);
            setActiveView('workspace');
            setSection('article');
            showToast({ body: `已关联本地文件夹「${created.title}」`, uniqueID: 'new-folder' });
          }}
        />
      )}

      {renamingProject && (
        <RenameProjectDialog
          project={renamingProject}
          onClose={() => setRenamingProject(null)}
          onConfirm={store.renameProject}
        />
      )}
      {confirmDialog.element}
    </div>
  );
}
