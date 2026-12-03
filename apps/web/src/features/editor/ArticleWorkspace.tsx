import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AdjustmentsHorizontalIcon,
  ArrowDownTrayIcon,
  ArrowTopRightOnSquareIcon,
  ArrowUpTrayIcon,
  ChatBubbleLeftEllipsisIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  ClipboardDocumentIcon,
  CursorArrowRaysIcon,
  DocumentTextIcon,
  EllipsisHorizontalIcon,
  FolderOpenIcon,
  LockClosedIcon,
  PencilSquareIcon,
  SparklesIcon,
  TrashIcon,
  WrenchScrewdriverIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import { Toolbar } from '@astryxdesign/core/Toolbar';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Text } from '@astryxdesign/core/Text';
import { useToast } from '@astryxdesign/core/Toast';
import { useImperativeAlertDialog } from '@astryxdesign/core/AlertDialog';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { DropdownMenu } from '@astryxdesign/core/DropdownMenu';
import { Icon } from '@astryxdesign/core/Icon';
import { Popover } from '@astryxdesign/core/Popover';
import {
  computeRoutingRecommendation,
  formatArticleText,
  INKWASH_TARGET_LEVELS,
  formatParagraphRanges,
  mergeParagraphNumbers,
  type InkwashPolicyConfig,
  type RevisionNode,
} from '@inkwash/core';
import { ReaderSettingsPanel } from '../reader/ReaderSettingsPanel';
import { readerCssVars, useReaderSettings } from '../reader/readerSettings';
import type { WorkspaceSection } from '../../app/shell-side-nav/WorkspaceSideNav';
import { useCopyToClipboard } from '../../hooks/use-copy-to-clipboard';
import { WorkspaceViewSwitcher } from '../workspace/components/WorkspaceViewSwitcher';
import { PolicyQuickPanel } from './PolicyQuickPanel';
import type { ReviewItem } from './annotations';
import type { MarginMode } from './MarginBalloons';
import type { ArticleReviewController } from './useArticleReviewState';
import { DocumentCanvas } from './DocumentCanvas';
import { ArticleEditorForm } from './ArticleEditorForm';
import './editor.css';
import './ArticleWorkspace.css';

export interface ControlledFullDocDraft {
  isEditing: boolean;
  draftText: string;
  commitMsg: string;
  draftBaseId: string;
  hasPasted?: boolean;
}

export interface ArticleWorkspaceProps {
  activeSection: WorkspaceSection;
  onSelectSection: (section: WorkspaceSection) => void;
  revision: RevisionNode;
  versionTag: string;
  policy: InkwashPolicyConfig;
  windowThreshold: number;
  isBusy: boolean;
  busyLabel: string | null;
  docTitle: string;
  isFolderProject: boolean;
  isInspectorOpen: boolean;
  review: ArticleReviewController;
  fullDocDraft?: ControlledFullDocDraft | null;
  onFullDocDraftChange?: (next: ControlledFullDocDraft | null) => void;
  diskSyncControl?: ReactNode;
  diskSyncBar?: ReactNode;
  onOpenTreeDrawer: () => void;
  onToggleInspector: () => void;
  onChangePolicy: (next: InkwashPolicyConfig) => void;
  onOpenPolicySettings: () => void;
  onSaveEdit: (
    newContent: string,
    commitMessage: string,
    options?: { autoFormat?: boolean },
  ) => void;
  onFormatText: (formattedContent: string) => void;
  onScanNow: () => void;
  onRewriteViaEngine?: () => void;
}

type ReviewFilter = 'all' | 'ai' | 'note' | 'resolved';

/** Stage paddings (left gutter + right) and column gap, see DocumentCanvas.css. */
const STAGE_CHROME = 64 + 18 + 18;
const MIN_TEXT_W = 440;
const ZHUQUE_DETECT_URL = 'https://matrix.tencent.com/ai-detect/';

export function ArticleWorkspace({
  activeSection,
  onSelectSection,
  revision,
  versionTag,
  policy,
  windowThreshold,
  isBusy,
  busyLabel,
  docTitle,
  isFolderProject,
  isInspectorOpen,
  review,
  fullDocDraft,
  onFullDocDraftChange,
  diskSyncControl,
  diskSyncBar,
  onOpenTreeDrawer,
  onToggleInspector,
  onChangePolicy,
  onOpenPolicySettings,
  onSaveEdit,
  onFormatText,
  onScanNow,
  onRewriteViaEngine,
}: ArticleWorkspaceProps) {
  const showToast = useToast();
  const { isCopied: isBodyCopied, copyToClipboard: copyBodyToClipboard } = useCopyToClipboard({
    copiedDuration: 2000,
  });
  const { settings, update, reset } = useReaderSettings();
  const [localFullDocDraft, setLocalFullDocDraft] = useState<ControlledFullDocDraft | null>(null);
  const activeDraft = onFullDocDraftChange ? (fullDocDraft ?? null) : localFullDocDraft;
  const updateFullDocDraft = useCallback(
    (
      next:
        | ControlledFullDocDraft
        | null
        | ((prev: ControlledFullDocDraft | null) => ControlledFullDocDraft | null),
    ) => {
      const resolved = typeof next === 'function' ? next(activeDraft) : next;
      if (onFullDocDraftChange) {
        onFullDocDraftChange(resolved);
      } else {
        setLocalFullDocDraft(resolved);
      }
    },
    [activeDraft, onFullDocDraftChange],
  );
  const isFullDocEdit = Boolean(activeDraft?.isEditing);
  const draftText = activeDraft?.draftText ?? revision.content;
  const commitMsg = activeDraft?.commitMsg ?? '';
  const draftBaseId = activeDraft?.draftBaseId ?? revision.id;
  const [canvasWidth, setCanvasWidth] = useState(1200);
  const [busySlow, setBusySlow] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!isBusy) return;
    const timer = window.setTimeout(() => setBusySlow(true), 5000);
    return () => {
      window.clearTimeout(timer);
      setBusySlow(false);
    };
  }, [isBusy]);

  const scan = revision.scanReport;
  const liveRouting = useMemo(
    () =>
      scan
        ? computeRoutingRecommendation({
            summary: scan.summary,
            windows: scan.windows,
            paragraphs: scan.paragraphs,
            defectSummary: scan.defectSummary,
            policy,
            attempt: scan.routing.policy.attempt,
          })
        : null,
    [policy, scan],
  );
  const { paragraphs, review: built, selectedNums, selectedRanges, editing } = review;
  const aiProblemNums = useMemo(
    () => [...new Set(built.aiItems.flatMap((it) => it.nums))].sort((a, b) => a - b),
    [built.aiItems],
  );
  const aiProblemRanges = useMemo(() => mergeParagraphNumbers(aiProblemNums), [aiProblemNums]);

  const [filter, setFilter] = useState<ReviewFilter>('all');

  // Review lives in the page margin: full balloons when there is room, else compact markers.
  const marginWidth = canvasWidth >= 1180 ? 264 : 236;
  const isNarrow = canvasWidth < 640;
  const fitsFull = canvasWidth >= MIN_TEXT_W + STAGE_CHROME + marginWidth;
  const marginMode: MarginMode = isNarrow
    ? 'compact'
    : settings.margin === 'full'
      ? 'full'
      : settings.margin === 'compact'
        ? 'compact'
        : fitsFull
          ? 'full'
          : 'compact';

  const handleWidth = useCallback((w: number) => setCanvasWidth(Math.round(w)), []);

  const confirmDialog = useImperativeAlertDialog();

  const enterFullDocEdit = () => {
    review.resetTransientUi();
    updateFullDocDraft({
      isEditing: true,
      draftText: revision.content,
      commitMsg: '',
      draftBaseId: revision.id,
    });
  };

  // Never silently drop or misplace an unsaved full-text draft.
  const leaveFullDocEdit = (afterLeave?: () => void) => {
    if (draftText === revision.content) {
      updateFullDocDraft(null);
      afterLeave?.();
      return;
    }
    confirmDialog.show({
      title: '放弃全文编辑的修改？',
      description: '全文编辑有未保存的修改，放弃后无法恢复。',
      actionLabel: '放弃修改',
      onAction: () => {
        confirmDialog.hide();
        updateFullDocDraft(null);
        afterLeave?.();
      },
    });
  };

  const handleSelectSection = (next: WorkspaceSection) => {
    if (next === activeSection) return;
    if (isFullDocEdit) {
      leaveFullDocEdit(() => onSelectSection(next));
      return;
    }
    onSelectSection(next);
  };

  const commitFullDoc = () => {
    const shouldAutoFormat =
      settings.autoFormatText &&
      Boolean(activeDraft?.hasPasted || revision.content.trim().length === 0);
    const defaultMsg = activeDraft?.hasPasted ? '粘贴正文' : '全文编辑正文';
    onSaveEdit(draftText, commitMsg.trim() || defaultMsg, { autoFormat: shouldAutoFormat });
    updateFullDocDraft(null);
  };

  const saveFullDoc = () => {
    if (draftBaseId === revision.id) {
      commitFullDoc();
      return;
    }
    confirmDialog.show({
      title: '正文已有更新的版本',
      description:
        '编辑期间正文已产生新版本（例如助手或引擎的修改）。保存将以你的全文覆盖为最新版本。',
      actionLabel: '仍然保存',
      onAction: () => {
        confirmDialog.hide();
        commitFullDoc();
      },
    });
  };

  const handleImportFile = async (file: File) => {
    const text = await file.text();
    if (!text.trim()) return;
    onSaveEdit(text, `导入文件：${file.name}`, { autoFormat: settings.autoFormatText });
    review.clearSelection();
    updateFullDocDraft(null);
  };

  const isDirty = isFullDocEdit && draftText !== revision.content;
  const hasUnsavedInlineEdit = Boolean(editing && editing.draft.trim() !== editing.original.trim());

  useEffect(() => {
    if (!isDirty && !hasUnsavedInlineEdit) return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [hasUnsavedInlineEdit, isDirty]);

  const requestImportFile = () => {
    if (isDirty || hasUnsavedInlineEdit) {
      confirmDialog.show({
        title: '放弃未保存的修改并导入文件？',
        description: '当前存在未保存的编辑草稿，导入本地文件将覆盖为新版本并丢弃草稿。',
        actionLabel: '放弃修改并导入',
        onAction: () => {
          confirmDialog.hide();
          updateFullDocDraft(null);
          review.cancelEdit();
          fileInputRef.current?.click();
        },
      });
      return;
    }
    fileInputRef.current?.click();
  };

  const handleExportMd = () => {
    const blob = new Blob([revision.content + '\n'], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${docTitle.replace(/[^\w一-龥-]+/gu, '_')}-${versionTag}.md`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  };

  const currentBodyText = isFullDocEdit ? draftText : revision.content;
  const hasCopyableBody = currentBodyText.trim().length > 0;

  const handleCopyFullText = () => {
    const trimmed = currentBodyText.trim();
    if (!trimmed) return;
    if (typeof navigator === 'undefined' || !navigator.clipboard) {
      showToast({ body: '剪贴板写入失败，请手动全选复制', uniqueID: 'copy-full-err' });
      return;
    }
    copyBodyToClipboard(currentBodyText);
    showToast({ body: `已复制正文（${trimmed.length} 字）`, uniqueID: 'copy-full' });
  };

  const isEmptyDoc = paragraphs.length === 0 && !isFullDocEdit;

  const currentFormatTarget = isFullDocEdit ? draftText : revision.content;
  const formattedCurrentText = useMemo(
    () => formatArticleText(currentFormatTarget),
    [currentFormatTarget],
  );
  const canFormatNow = Boolean(
    formattedCurrentText && formattedCurrentText !== currentFormatTarget,
  );
  const handleFormatNow = useCallback(() => {
    if (!formattedCurrentText || formattedCurrentText === currentFormatTarget) {
      showToast({ body: '当前文本已是标准格式', uniqueID: 'format-noop' });
      return;
    }
    if (isFullDocEdit) {
      updateFullDocDraft((prev) => ({
        isEditing: true,
        draftText: formattedCurrentText,
        commitMsg: prev?.commitMsg ?? '',
        draftBaseId: prev?.draftBaseId ?? revision.id,
        hasPasted: prev?.hasPasted,
      }));
      showToast({ body: '已格式化编辑中的文本', uniqueID: 'format-draft' });
      return;
    }
    onFormatText(formattedCurrentText);
  }, [
    currentFormatTarget,
    formattedCurrentText,
    isFullDocEdit,
    onFormatText,
    revision.id,
    showToast,
    updateFullDocDraft,
  ]);

  useEffect(() => {
    if (!isEmptyDoc || isBusy) return;
    const handleWindowPaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable ||
          target.closest('[role="dialog"]'))
      ) {
        return;
      }
      const pasted = e.clipboardData?.getData('text/plain') ?? '';
      if (!pasted.trim()) return;
      e.preventDefault();
      onSaveEdit(pasted, '粘贴正文', { autoFormat: settings.autoFormatText });
      review.clearSelection();
    };
    window.addEventListener('paste', handleWindowPaste);
    return () => window.removeEventListener('paste', handleWindowPaste);
  }, [isBusy, isEmptyDoc, onSaveEdit, review, settings.autoFormatText]);
  const effectiveFilter: ReviewFilter =
    filter === 'resolved' && built.resolvedNotes.length === 0 ? 'all' : filter;
  const marginItems: ReviewItem[] = useMemo(() => {
    if (effectiveFilter === 'ai') return built.aiItems;
    if (effectiveFilter === 'note') return built.noteItems;
    if (effectiveFilter === 'resolved') return built.resolvedNotes;
    return built.items;
  }, [built, effectiveFilter]);
  const filterChips: Array<{ id: ReviewFilter; label: string; count: number }> = [
    { id: 'all', label: '全部', count: built.items.length },
    { id: 'ai', label: '异味', count: built.aiItems.length },
    { id: 'note', label: '批注', count: built.noteItems.length },
    ...(built.resolvedNotes.length > 0
      ? [{ id: 'resolved' as const, label: '已解决', count: built.resolvedNotes.length }]
      : []),
  ];
  const itemCount = marginItems.length;
  const activeIdx = marginItems.findIndex((it) => it.id === review.activeItemId);
  const isContiguous = selectedRanges.length === 1;
  const editDelta = editing ? editing.draft.trim().length - editing.original.trim().length : 0;
  const hasFidelityDiff = Boolean(
    revision.fidelityDiff && revision.fidelityDiff.summaryLines.length > 0,
  );
  const hasReviewStrip =
    isBusy ||
    Boolean(scan) ||
    built.items.length > 0 ||
    built.resolvedNotes.length > 0 ||
    built.orphanedNotes.length > 0 ||
    hasFidelityDiff;
  const rangeSummary = selectedNums.length > 0 ? formatParagraphRanges(selectedRanges) : '';

  return (
    <div className="inkwash-article-ws">
      <input
        ref={fileInputRef}
        type="file"
        accept=".txt,.md,text/plain,text/markdown"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void handleImportFile(file);
          e.target.value = '';
        }}
      />

      <Toolbar
        label="正文标题栏"
        className="inkwash-pane-topbar"
        startContent={
          <HStack gap={1.5} vAlign="center" style={{ minWidth: 0, flex: 1 }}>
            {isFolderProject && (
              <span className="inkwash-tree-mobile-trigger">
                <button
                  type="button"
                  className="inkwash-act"
                  data-icon-only="true"
                  aria-label="目录"
                  title="打开目录"
                  onClick={onOpenTreeDrawer}
                >
                  <FolderOpenIcon aria-hidden />
                </button>
              </span>
            )}
            <Text type="body" weight="semibold" maxLines={1} style={{ minWidth: 0 }}>
              {docTitle}
            </Text>
            <span className="inkwash-toolbar-sep" role="separator" aria-orientation="vertical" />
            <WorkspaceViewSwitcher
              activeSection={activeSection}
              onSelectSection={handleSelectSection}
            />
            {paragraphs.length > 0 && (
              <span
                className="inkwash-meta-text inkwash-topbar-meta"
                style={{ whiteSpace: 'nowrap', flexShrink: 0 }}
              >
                {versionTag} · {paragraphs.length} 段 · {revision.charCount} 字
              </span>
            )}
          </HStack>
        }
        endContent={
          <div className="inkwash-topbar-actions">
            {diskSyncControl}
            {diskSyncControl && !isEmptyDoc && (
              <span className="inkwash-toolbar-sep" role="separator" aria-orientation="vertical" />
            )}
            {!isEmptyDoc && (
              <>
                <button
                  type="button"
                  className="inkwash-act"
                  data-tone="primary"
                  disabled={isFullDocEdit || paragraphs.length === 0 || isBusy}
                  aria-busy={isBusy || undefined}
                  onClick={onScanNow}
                >
                  {isBusy ? (
                    <span className="inkwash-act-spin" aria-hidden />
                  ) : (
                    <SparklesIcon aria-hidden />
                  )}
                  <span>{scan ? '重新检测' : '开始检测'}</span>
                </button>
                <button
                  type="button"
                  className="inkwash-act"
                  disabled={isBusy && !isFullDocEdit}
                  onClick={() => {
                    if (isFullDocEdit) leaveFullDocEdit();
                    else enterFullDocEdit();
                  }}
                >
                  {isFullDocEdit ? (
                    <DocumentTextIcon aria-hidden />
                  ) : (
                    <PencilSquareIcon aria-hidden />
                  )}
                  <span>{isFullDocEdit ? '阅读审阅' : '全文编辑'}</span>
                </button>
                <button
                  type="button"
                  className="inkwash-act"
                  data-active={isBodyCopied ? 'true' : undefined}
                  disabled={!hasCopyableBody}
                  title="复制当前正文内容到剪贴板"
                  onClick={handleCopyFullText}
                >
                  {isBodyCopied ? <CheckIcon aria-hidden /> : <ClipboardDocumentIcon aria-hidden />}
                  <span>{isBodyCopied ? '已复制' : '复制正文'}</span>
                </button>
              </>
            )}
            <a
              className="inkwash-act"
              href={ZHUQUE_DETECT_URL}
              target="_blank"
              rel="noopener noreferrer"
              title="前往腾讯朱雀 AI 文本检测（新标签页）"
            >
              <ArrowTopRightOnSquareIcon aria-hidden />
              <span>朱雀检测</span>
            </a>
            <Popover
              label="策略速调"
              placement="below"
              alignment="end"
              content={
                <PolicyQuickPanel
                  policy={policy}
                  onChange={onChangePolicy}
                  onOpenFullSettings={onOpenPolicySettings}
                />
              }
            >
              {(triggerProps) => (
                <button
                  type="button"
                  {...triggerProps}
                  className="inkwash-act"
                  title="快速调整处理模式、严格档位与异味阈值"
                >
                  <AdjustmentsHorizontalIcon aria-hidden />
                  <span>策略·{INKWASH_TARGET_LEVELS[policy.targetLevel].shortLabel}</span>
                </button>
              )}
            </Popover>
            <Popover
              label="阅读设置"
              placement="below"
              alignment="end"
              content={
                <ReaderSettingsPanel
                  settings={settings}
                  onChange={update}
                  onReset={reset}
                  canFormatNow={canFormatNow}
                  isFormatDisabled={isBusy}
                  onFormatNow={handleFormatNow}
                />
              }
            >
              {(triggerProps) => (
                <button
                  type="button"
                  {...triggerProps}
                  className="inkwash-act"
                  title="阅读设置：字体、字号、行距、版心、背景、格式化文本"
                >
                  Aa
                </button>
              )}
            </Popover>
            {!isEmptyDoc && (
              <DropdownMenu
                alignment="end"
                hasChevron={false}
                renderTrigger={(triggerProps) => (
                  <button
                    type="button"
                    {...triggerProps}
                    className="inkwash-act"
                    data-icon-only="true"
                    aria-label="更多操作"
                    title="更多操作"
                  >
                    <EllipsisHorizontalIcon aria-hidden />
                  </button>
                )}
                items={[
                  ...(onRewriteViaEngine
                    ? [
                        {
                          label: '整章引擎精修',
                          icon: <Icon icon={WrenchScrewdriverIcon} size="sm" />,
                          isDisabled:
                            isBusy ||
                            isFullDocEdit ||
                            paragraphs.length === 0 ||
                            policy.inkwashMode === 'llm-only',
                          onClick: onRewriteViaEngine,
                        },
                        { type: 'divider' as const },
                      ]
                    : []),
                  {
                    label: '复制正文',
                    icon: <Icon icon={ClipboardDocumentIcon} size="sm" />,
                    isDisabled: !hasCopyableBody,
                    onClick: handleCopyFullText,
                  },
                  {
                    label: '导入本地文件（覆盖为新版本）',
                    icon: <Icon icon={ArrowUpTrayIcon} size="sm" />,
                    isDisabled: isBusy,
                    onClick: requestImportFile,
                  },
                  {
                    label: '导出 Markdown',
                    icon: <Icon icon={ArrowDownTrayIcon} size="sm" />,
                    isDisabled: paragraphs.length === 0,
                    onClick: handleExportMd,
                  },
                  { type: 'divider' },
                  {
                    label: '策略设置…',
                    icon: <Icon icon={AdjustmentsHorizontalIcon} size="sm" />,
                    onClick: onOpenPolicySettings,
                  },
                ]}
              />
            )}
            <span className="inkwash-desktop-only">
              {!isInspectorOpen && (
                <button
                  type="button"
                  className="inkwash-act"
                  title="打开助手"
                  onClick={onToggleInspector}
                >
                  <SparklesIcon aria-hidden />
                  <span>助手</span>
                </button>
              )}
            </span>
          </div>
        }
      />

      {diskSyncBar}

      {paragraphs.length > 0 && !isFullDocEdit && hasReviewStrip && (
        <div className="inkwash-review-strip">
          <div className="inkwash-review-strip-left">
            {isBusy ? (
              <>
                <Icon icon={LockClosedIcon} size="sm" />
                <span className="inkwash-review-label">{busyLabel ?? '正在处理'}</span>
                <span className="inkwash-meta-text inkwash-strip-ellipsis">
                  {busySlow ? '远端引擎预热或推理中（冷启约 1~2 分钟）' : '完成前正文已锁定'}
                </span>
              </>
            ) : scan && liveRouting ? (
              <>
                <StatusDot
                  variant={liveRouting.targetMet ? 'success' : 'warning'}
                  label={liveRouting.targetMet ? '已达标' : '未达标'}
                />
                <span
                  className="inkwash-review-label inkwash-strip-ellipsis"
                  title={liveRouting.label}
                >
                  {liveRouting.label}
                </span>
                <span className="inkwash-meta-text inkwash-strip-ellipsis inkwash-strip-shrink-first">
                  整段 {scan.summary.segmentAiProb.toFixed(2)} · 最高窗{' '}
                  {(scan.summary.windowMaxAiProb ?? 0).toFixed(2)}
                </span>
              </>
            ) : (
              <span className="inkwash-meta-text inkwash-strip-ellipsis">尚未检测</span>
            )}
            {!isBusy && revision.fidelityDiff && revision.fidelityDiff.summaryLines.length > 0 && (
              <Tooltip content={`保真核对：${revision.fidelityDiff.summaryLines.join('；')}`}>
                <Badge
                  variant="warning"
                  label={`保真 ${revision.fidelityDiff.summaryLines.length}`}
                />
              </Tooltip>
            )}
          </div>

          <div className="inkwash-review-strip-right">
            {built.items.length + built.resolvedNotes.length > 0 && (
              <div className="inkwash-filter-tabs" role="tablist" aria-label="批注与异味筛选">
                {filterChips.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    role="tab"
                    aria-selected={effectiveFilter === c.id}
                    className="inkwash-filter-tab"
                    data-active={effectiveFilter === c.id ? 'true' : 'false'}
                    onClick={() => {
                      setFilter(c.id);
                      review.clearActive();
                    }}
                  >
                    <span>{c.label}</span>
                    <span className="inkwash-filter-count">{c.count}</span>
                  </button>
                ))}
              </div>
            )}
            {built.items.length + built.resolvedNotes.length > 0 &&
              (built.orphanedNotes.length > 0 ||
                built.problemNums.length > 0 ||
                (!isBusy &&
                  liveRouting &&
                  !liveRouting.targetMet &&
                  (aiProblemNums.length > 0 || policy.inkwashMode === 'engine-auto'))) && (
                <span className="inkwash-strip-sep" aria-hidden="true" />
              )}
            {built.orphanedNotes.length > 0 && (
              <Popover
                label="失去原文的批注"
                placement="below"
                alignment="end"
                content={
                  <VStack gap={2} style={{ width: 320, maxHeight: 360, overflowY: 'auto' }}>
                    <Text type="body" weight="semibold">
                      原段落已删除的批注
                    </Text>
                    {built.orphanedNotes.map((n) => (
                      <HStack key={n.id} gap={1} vAlign="start">
                        <VStack gap={0.5} style={{ flex: 1, minWidth: 0 }}>
                          {n.quote && (
                            <Text type="body" color="secondary" maxLines={2}>
                              「{n.quote}」
                            </Text>
                          )}
                          <Text type="body">{n.body}</Text>
                          <Text type="body" color="secondary">
                            原位置 P{n.anchorFrom}
                          </Text>
                        </VStack>
                        <button
                          type="button"
                          className="inkwash-act"
                          data-icon-only="true"
                          aria-label="删除批注"
                          title="删除"
                          onClick={() => review.deleteNote(n.id)}
                        >
                          <TrashIcon aria-hidden />
                        </button>
                      </HStack>
                    ))}
                  </VStack>
                }
              >
                {(triggerProps) => (
                  <button
                    type="button"
                    {...triggerProps}
                    className="inkwash-act"
                    title="这些批注引用的段落已被删除"
                  >
                    失效批注 {built.orphanedNotes.length}
                  </button>
                )}
              </Popover>
            )}
            {built.problemNums.length > 0 && (
              <button
                type="button"
                className="inkwash-act"
                title={`选中全部 ${built.problemNums.length} 个有问题或批注的段落，再批量精修 / 问助手`}
                onClick={review.selectAllProblems}
              >
                <CursorArrowRaysIcon aria-hidden />
                <span>选中问题段</span>
              </button>
            )}
            {!isBusy &&
              liveRouting &&
              !liveRouting.targetMet &&
              (aiProblemNums.length > 0 || policy.inkwashMode === 'engine-auto') && (
                <button
                  type="button"
                  className="inkwash-act"
                  data-tone="subtle"
                  title={
                    policy.inkwashMode === 'engine-auto'
                      ? liveRouting.route === 'surgical_only' &&
                        aiProblemRanges.length > 0 &&
                        aiProblemRanges.length <= 12
                        ? `对局部 ${aiProblemNums.length} 个异味段直接调用引擎定点精修（绿段不动）`
                        : '直接调用去味引擎执行整章重构与滑窗精修，不经由右侧助手'
                      : `把全部 ${aiProblemNums.length} 个异味段交给助手处理`
                  }
                  onClick={() => {
                    if (policy.inkwashMode === 'engine-auto') {
                      if (
                        liveRouting.route === 'surgical_only' &&
                        aiProblemRanges.length > 0 &&
                        aiProblemRanges.length <= 12
                      ) {
                        review.patchViaEngine(aiProblemRanges);
                      } else if (onRewriteViaEngine) {
                        onRewriteViaEngine();
                      } else if (aiProblemRanges.length > 0) {
                        review.patchViaEngine(aiProblemRanges.slice(0, 12));
                      }
                    } else {
                      review.askAgent(
                        aiProblemNums,
                        `请针对标出的 ${aiProblemNums.length} 个异味段落去除异味、保持原有情节与人物声口，改完后复检。`,
                        true,
                      );
                    }
                  }}
                >
                  {policy.inkwashMode === 'engine-auto' ? (
                    <WrenchScrewdriverIcon aria-hidden />
                  ) : (
                    <SparklesIcon aria-hidden />
                  )}
                  <span>
                    {policy.inkwashMode === 'engine-auto'
                      ? liveRouting.route === 'surgical_only' &&
                        aiProblemRanges.length > 0 &&
                        aiProblemRanges.length <= 12
                        ? '定点精修'
                        : '整章引擎精修'
                      : '交给助手'}
                  </span>
                </button>
              )}
            <span className="inkwash-strip-sep" aria-hidden="true" />
            <div className="inkwash-review-jumper">
              <button
                type="button"
                className="inkwash-jump-btn"
                aria-label="上一处"
                title="上一处（Alt+↑）"
                disabled={itemCount === 0}
                onClick={() => review.jumpItem(-1, marginItems)}
              >
                <ChevronUpIcon aria-hidden />
              </button>
              <span className="inkwash-strip-jump-count">
                {activeIdx >= 0 ? activeIdx + 1 : '–'}/{itemCount}
              </span>
              <button
                type="button"
                className="inkwash-jump-btn"
                aria-label="下一处"
                title="下一处（Alt+↓）"
                disabled={itemCount === 0}
                onClick={() => review.jumpItem(1, marginItems)}
              >
                <ChevronDownIcon aria-hidden />
              </button>
            </div>
          </div>
        </div>
      )}

      {isFullDocEdit ? (
        <div
          className="inkwash-full-editor-host"
          data-theme={settings.theme}
          style={readerCssVars(settings)}
        >
          <ArticleEditorForm
            draftText={draftText}
            commitMessage={commitMsg}
            isDirty={isDirty}
            onChangeDraft={(nextText) =>
              updateFullDocDraft((prev) => ({
                isEditing: true,
                draftText: nextText,
                commitMsg: prev?.commitMsg ?? '',
                draftBaseId: prev?.draftBaseId ?? revision.id,
                hasPasted: prev?.hasPasted,
              }))
            }
            onChangeCommitMessage={(nextMsg) =>
              updateFullDocDraft((prev) => ({
                isEditing: true,
                draftText: prev?.draftText ?? revision.content,
                commitMsg: nextMsg,
                draftBaseId: prev?.draftBaseId ?? revision.id,
                hasPasted: prev?.hasPasted,
              }))
            }
            onPasteDetected={() =>
              updateFullDocDraft((prev) => ({
                isEditing: true,
                draftText: prev?.draftText ?? revision.content,
                commitMsg: prev?.commitMsg ?? '',
                draftBaseId: prev?.draftBaseId ?? revision.id,
                hasPasted: true,
              }))
            }
            onCancel={() => leaveFullDocEdit()}
            onSave={saveFullDoc}
          />
        </div>
      ) : paragraphs.length === 0 ? (
        <div className="inkwash-scroll-area">
          <EmptyState
            icon={<Icon icon={DocumentTextIcon} size="lg" />}
            title="当前文稿为空"
            description="粘贴正文或导入 Markdown / TXT，即可开始检测、批注与版本对比。"
            actions={
              <>
                <Button label="粘贴 / 编辑正文" variant="primary" onClick={enterFullDocEdit} />
                <Button
                  label="导入本地文件"
                  variant="secondary"
                  icon={<Icon icon={ArrowUpTrayIcon} size="sm" />}
                  onClick={requestImportFile}
                />
              </>
            }
          />
        </div>
      ) : (
        <div className="inkwash-canvas-host">
          <DocumentCanvas
            review={review}
            scan={scan}
            windowThreshold={windowThreshold}
            settings={settings}
            marginItems={marginItems}
            marginMode={marginMode}
            marginWidth={marginWidth}
            onWidthChange={handleWidth}
          />

          {(editing || selectedNums.length > 0) && (
            <Toolbar
              label={editing ? '段落编辑' : '所选段落操作'}
              size="sm"
              className="inkwash-dock-bar"
              startContent={
                editing ? (
                  <div className="inkwash-dock-group" role="group" aria-label="段落编辑状态">
                    <span className="inkwash-dock-title">
                      正在编辑{' '}
                      {editing.from === editing.to
                        ? `第 ${editing.from} 段`
                        : `第 ${editing.from}–${editing.to} 段`}
                    </span>
                    <span className="inkwash-meta-text inkwash-dock-meta">
                      {editing.draft.trim() === editing.original.trim()
                        ? '未修改'
                        : editDelta === 0
                          ? '字数不变'
                          : `${editDelta > 0 ? '+' : ''}${editDelta} 字`}
                      <span className="inkwash-dock-shortcut"> · Ctrl+S 保存 · Esc 取消</span>
                    </span>
                  </div>
                ) : (
                  <div className="inkwash-dock-group" role="group" aria-label="当前选区">
                    <DropdownMenu
                      alignment="start"
                      placement="above"
                      renderTrigger={(triggerProps) => (
                        <button
                          type="button"
                          {...triggerProps}
                          className="inkwash-act"
                          data-tone="subtle"
                          title={`已选 ${rangeSummary} · 点击调整选区（选中问题段 / 全选 / 反选）`}
                        >
                          <span>已选 {selectedNums.length} 段</span>
                          <ChevronDownIcon aria-hidden />
                        </button>
                      )}
                      items={[
                        {
                          label: `选中全部问题段（${built.problemNums.length}）`,
                          isDisabled: built.problemNums.length === 0,
                          onClick: review.selectAllProblems,
                        },
                        { label: '全选（Ctrl+Shift+A）', onClick: review.selectAll },
                        { label: '反选', onClick: review.invertSelection },
                      ]}
                    />
                    <span className="inkwash-meta-text inkwash-dock-ranges" title={rangeSummary}>
                      {rangeSummary}
                    </span>
                    <button
                      type="button"
                      className="inkwash-act"
                      data-icon-only="true"
                      aria-label="清除选择"
                      title="清除选择（Esc）"
                      onClick={review.clearSelection}
                    >
                      <XMarkIcon aria-hidden />
                    </button>
                  </div>
                )
              }
              endContent={
                editing ? (
                  <div className="inkwash-dock-group" role="group" aria-label="保存或取消编辑">
                    <button type="button" className="inkwash-act" onClick={review.cancelEdit}>
                      取消
                    </button>
                    <button
                      type="button"
                      className="inkwash-act"
                      data-tone="primary"
                      disabled={
                        !editing.draft.trim() || editing.draft.trim() === editing.original.trim()
                      }
                      onClick={review.saveEdit}
                    >
                      保存为新版本
                    </button>
                  </div>
                ) : (
                  <div className="inkwash-dock-actions">
                    <div className="inkwash-dock-group" role="group" aria-label="批注与编辑">
                      <button
                        type="button"
                        className="inkwash-act"
                        disabled={!isContiguous || selectedNums.length > 60}
                        title={
                          !isContiguous
                            ? '批注需要连续段落'
                            : selectedNums.length > 60
                              ? '单条批注最多覆盖 60 段'
                              : '为所选段落写批注'
                        }
                        onClick={() => {
                          const r = selectedRanges[0]!;
                          review.startCompose(r.from, r.to ?? r.from);
                        }}
                      >
                        <ChatBubbleLeftEllipsisIcon aria-hidden />
                        <span>批注</span>
                      </button>
                      <button
                        type="button"
                        className="inkwash-act"
                        disabled={!isContiguous || isBusy || selectedNums.length > 20}
                        title={isContiguous ? '一起编辑所选段落' : '编辑需要连续段落'}
                        onClick={() => {
                          const r = selectedRanges[0]!;
                          review.startEdit(r.from, r.to ?? r.from);
                          review.clearSelection();
                        }}
                      >
                        <PencilSquareIcon aria-hidden />
                        <span>编辑</span>
                      </button>
                    </div>
                    <span
                      className="inkwash-toolbar-sep"
                      role="separator"
                      aria-orientation="vertical"
                    />
                    <div className="inkwash-dock-group" role="group" aria-label="精修处理">
                      <button
                        type="button"
                        className="inkwash-act"
                        data-tone="subtle"
                        onClick={() => review.askAgent(selectedNums)}
                      >
                        <SparklesIcon aria-hidden />
                        <span>问助手</span>
                      </button>
                      <button
                        type="button"
                        className="inkwash-act"
                        data-tone="primary"
                        disabled={isBusy || selectedRanges.length > 12}
                        aria-busy={isBusy || undefined}
                        title={
                          selectedRanges.length > 12
                            ? '一次最多 12 个不连续区间'
                            : '定点精修所选段落'
                        }
                        onClick={() => {
                          review.patchViaEngine(selectedRanges);
                          review.clearSelection();
                        }}
                      >
                        {isBusy ? (
                          <span className="inkwash-act-spin" aria-hidden />
                        ) : (
                          <WrenchScrewdriverIcon aria-hidden />
                        )}
                        <span>精修</span>
                      </button>
                    </div>
                  </div>
                )
              }
            />
          )}
        </div>
      )}
      {confirmDialog.element}
    </div>
  );
}
