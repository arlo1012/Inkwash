import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useImperativeAlertDialog } from '@astryxdesign/core/AlertDialog';
import { useResizable } from '@astryxdesign/core/Resizable';
import { useToast } from '@astryxdesign/core/Toast';
import {
  DISK_VIRTUAL_REVISION_ID,
  getHeadRevision,
  remapParagraphNumbersAfterDiff,
  type GatewayCapabilities,
} from '@inkwash/core';
import { logoutSession } from '../../infra/api/auth';
import { GatewayApiError } from '../../infra/api/http';
import type { ControlledFullDocDraft } from '../../features/editor/ArticleWorkspace';
import {
  useArticleReviewState,
  type AskAgentRequest,
} from '../../features/editor/useArticleReviewState';
import { buildVersionNumberMap, formatVersionTag } from '../../features/history/versionLabels';
import { getActiveThread } from '../../features/chat/chatThreads';
import { useWorkspaceStore } from '../../features/workspace/hooks/useWorkspaceStore';
import { useInkwashActions } from '../../features/workspace/hooks/useInkwashActions';
import { useAgentLoop } from '../../features/workspace/hooks/useAgentLoop';
import type { MobileTab } from '../../features/workspace/components/MobileBottomNav';
import type { PersonalConsoleView } from '../../features/admin/UserConsoleSections';
import type { SettingsPanelId } from '../settings-dialog/registry';
import type { WorkspaceSection } from './WorkspaceSideNav';

export interface UseWorkspaceControllerParams {
  capabilities: GatewayCapabilities;
  themeMode: 'light' | 'dark' | 'system';
  onRequireLogin: () => void;
  onCapabilitiesRefresh: () => Promise<void>;
  onNavigatePersonalView: (view: PersonalConsoleView) => void;
}

export function useWorkspaceController({
  capabilities,
  themeMode,
  onRequireLogin,
  onCapabilitiesRefresh,
  onNavigatePersonalView,
}: UseWorkspaceControllerParams) {
  const showToast = useToast();
  const confirmDialog = useImperativeAlertDialog();

  const store = useWorkspaceStore(themeMode);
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

  // Composer owns its text; keep a ref copy so it survives pane unmounting without re-rendering.
  const chatDraftRef = useRef('');
  const setChatDraft = useCallback((v: string) => {
    chatDraftRef.current = v;
  }, []);
  const [chatContextNums, setChatContextNums] = useState<number[]>([]);
  const [chatFocusToken, setChatFocusToken] = useState(0);
  const [isChatHistoryOpen, setIsChatHistoryOpen] = useState(false);

  const isMobileViewport = viewportWidth <= 767;

  const inspectorResize = useResizable({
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
            onNavigatePersonalView('credits');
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
    [capabilities.user, onNavigatePersonalView, onRequireLogin, openSettings],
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

  const handleRewriteViaEngine = useCallback(
    (range?: { from: number; to?: number }) => {
      void engine
        .executeEngineRewrite({ force: true, ...(range ? { range } : {}) })
        .then((res) => {
          showToast({ body: res.summary, uniqueID: 'rewrite-ui' });
        })
        .catch((err) => {
          showToast({ body: handleGatewayError(err), uniqueID: 'rewrite-ui-err' });
        });
    },
    [engine, handleGatewayError, showToast],
  );

  const [fullDocDraftByDoc, setFullDocDraftByDoc] = useState<
    Record<string, ControlledFullDocDraft>
  >({});

  const askAgentRef = useRef<(req: AskAgentRequest) => void>(() => undefined);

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

  // Remap queued chat context paragraph numbers across revisions, clear across doc switches.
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

  const guardSwitch = useCallback((): boolean => {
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
  }, [agent.isAgentRunning, engine.busyLabel, engine.isEngineBusy, showToast]);

  const confirmDiscardUnsaved = useCallback(
    (afterConfirm: () => void) => {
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
    },
    [activeDoc, confirmDialog, hasAnyUnsavedEdit, review, setActiveFullDocDraft],
  );

  const guardNavigation = useCallback(
    (afterGuard: () => void) => {
      if (!guardSwitch()) return;
      confirmDiscardUnsaved(afterGuard);
    },
    [confirmDiscardUnsaved, guardSwitch],
  );

  const handleLogout = useCallback(async () => {
    await logoutSession().catch(() => undefined);
    await onCapabilitiesRefresh();
    showToast({ body: '已退出当前登录态（本地文稿与模型配置已保留）', uniqueID: 'logout' });
  }, [onCapabilitiesRefresh, showToast]);

  const handleScanNow = useCallback(() => {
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
  }, [engine, handleGatewayError, showToast]);

  const versionMap = activeDoc ? buildVersionNumberMap(activeDoc) : new Map<string, number>();
  const headVersionTag = headRevision ? formatVersionTag(headRevision, versionMap) : 'v1';
  const activeProfile =
    store.providerState.profiles.find((p) => p.id === store.providerState.activeProfileId) ??
    store.providerState.profiles[0]!;
  const activeThread = getActiveThread(store.chatBook);
  const isFolderProject = activeMeta?.sourceType === 'folder';
  const isArticleView = section === 'article' && Boolean(activeDoc && headRevision);

  const diskSyncProps = activeMeta
    ? {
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
      }
    : null;

  return {
    showToast,
    confirmDialog,
    store,
    engine,
    agent,
    review,
    section,
    setSection,
    mobileTab,
    setMobileTab,
    handleSelectSection,
    isMobileViewport,
    rootRef,
    inspectorResize,
    treeResize,
    isInspectorOpen,
    setIsInspectorOpen,
    isTreeDrawerOpen,
    setIsTreeDrawerOpen,
    isSettingsOpen,
    setIsSettingsOpen,
    settingsPanel,
    openSettings,
    isNewProjectOpen,
    setIsNewProjectOpen,
    renamingProject,
    setRenamingProject,
    chatDraftRef,
    setChatDraft,
    chatContextNums,
    setChatContextNums,
    chatFocusToken,
    setChatFocusToken,
    isChatHistoryOpen,
    setIsChatHistoryOpen,
    effectiveSelectedModelId,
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
    activeFullDocDraft,
    setActiveFullDocDraft,
    notesForNums,
    sendChatMessage,
    getOriginalText,
    rescanAfterChange,
    handleCommitEdit,
    handleFormatText,
    handleRewriteViaEngine,
    handleScanNow,
    handleLogout,
    guardSwitch,
    confirmDiscardUnsaved,
    guardNavigation,
    diskSyncProps,
  };
}
