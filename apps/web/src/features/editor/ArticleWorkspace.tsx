import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AdjustmentsHorizontalIcon,
  ArrowDownTrayIcon,
  ArrowUpTrayIcon,
  ChatBubbleLeftEllipsisIcon,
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
import { Tab, TabList } from '@astryxdesign/core/TabList';
import { DropdownMenu } from '@astryxdesign/core/DropdownMenu';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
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

/** Stage paddings (left gutter + right) and column gap, see reader.css. */
const STAGE_CHROME = 72 + 24 + 24;
const MIN_TEXT_W = 440;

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
  const marginWidth = canvasWidth >= 1180 ? 300 : 268;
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

  // E01: never silently drop or misplace an unsaved full-text draft.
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

  const handleCopyFullText = async () => {
    const text = revision.content.trim();
    if (!text) return;
    try {
      await navigator.clipboard.writeText(revision.content);
      showToast({ body: `已复制全文（${text.length} 字）`, uniqueID: 'copy-full' });
    } catch {
      showToast({ body: '剪贴板写入失败，请手动全选复制', uniqueID: 'copy-full-err' });
    }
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
                <IconButton
                  label="目录"
                  tooltip="打开目录"
                  variant="ghost"
                  icon={<Icon icon={FolderOpenIcon} size="sm" />}
                  onClick={onOpenTreeDrawer}
                />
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
          <HStack gap={1} vAlign="center" style={{ flexShrink: 0 }}>
            {diskSyncControl}
            {diskSyncControl && !isEmptyDoc && (
              <span className="inkwash-toolbar-sep" role="separator" aria-orientation="vertical" />
            )}
            {!isEmptyDoc && (
              <>
                <Button
                  label={scan ? '重新检测' : '开始检测'}
                  variant="primary"
                  size="sm"
                  isLoading={isBusy}
                  isDisabled={isFullDocEdit || paragraphs.length === 0 || isBusy}
                  icon={<Icon icon={SparklesIcon} size="sm" />}
                  onClick={onScanNow}
                />
                <Button
                  label={isFullDocEdit ? '阅读审阅' : '全文编辑'}
                  variant="ghost"
                  size="sm"
                  isDisabled={isBusy && !isFullDocEdit}
                  icon={
                    <Icon icon={isFullDocEdit ? DocumentTextIcon : PencilSquareIcon} size="sm" />
                  }
                  onClick={() => {
                    if (isFullDocEdit) leaveFullDocEdit();
                    else enterFullDocEdit();
                  }}
                />
              </>
            )}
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
              <Button
                label={`策略 · ${INKWASH_TARGET_LEVELS[policy.targetLevel].shortLabel}`}
                variant="ghost"
                size="sm"
                icon={<Icon icon={AdjustmentsHorizontalIcon} size="sm" />}
                tooltip="快速调整处理模式、严格档位与异味阈值"
              />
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
              <Button
                label="Aa"
                variant="ghost"
                size="sm"
                tooltip="阅读设置：字体、字号、行距、版心、背景、格式化文本"
              />
            </Popover>
            {!isEmptyDoc && (
              <DropdownMenu
                alignment="end"
                hasChevron={false}
                button={{
                  label: '更多操作',
                  variant: 'ghost',
                  size: 'sm',
                  isIconOnly: true,
                  icon: <Icon icon={EllipsisHorizontalIcon} size="sm" />,
                }}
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
                    label: '复制全文',
                    icon: <Icon icon={ClipboardDocumentIcon} size="sm" />,
                    isDisabled: paragraphs.length === 0,
                    onClick: () => void handleCopyFullText(),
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
                <Button
                  label="助手"
                  variant="ghost"
                  size="sm"
                  tooltip="打开助手"
                  icon={<Icon icon={SparklesIcon} size="sm" />}
                  onClick={onToggleInspector}
                />
              )}
            </span>
          </HStack>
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
              <TabList
                size="sm"
                value={effectiveFilter}
                onChange={(v) => {
                  setFilter(v as ReviewFilter);
                  review.clearActive();
                }}
              >
                {filterChips.map((c) => (
                  <Tab
                    key={c.id}
                    value={c.id}
                    label={c.label}
                    endContent={<Badge label={String(c.count)} variant="neutral" />}
                  />
                ))}
              </TabList>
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
                        <IconButton
                          label="删除批注"
                          tooltip="删除"
                          size="sm"
                          variant="ghost"
                          icon={<Icon icon={TrashIcon} size="sm" />}
                          onClick={() => review.deleteNote(n.id)}
                        />
                      </HStack>
                    ))}
                  </VStack>
                }
              >
                <Button
                  label={`失效批注 ${built.orphanedNotes.length}`}
                  size="sm"
                  variant="ghost"
                  tooltip="这些批注引用的段落已被删除"
                />
              </Popover>
            )}
            {built.problemNums.length > 0 && (
              <Button
                label="选中问题段"
                size="sm"
                variant="ghost"
                tooltip={`选中全部 ${built.problemNums.length} 个有问题或批注的段落，再批量精修 / 问助手`}
                icon={<Icon icon={CursorArrowRaysIcon} size="sm" />}
                onClick={review.selectAllProblems}
              />
            )}
            {!isBusy && liveRouting && !liveRouting.targetMet && (aiProblemNums.length > 0 || policy.inkwashMode === 'engine-auto') && (
              <Button
                label={
                  policy.inkwashMode === 'engine-auto'
                    ? liveRouting.route === 'surgical_only' &&
                      aiProblemRanges.length > 0 &&
                      aiProblemRanges.length <= 12
                      ? '定点精修'
                      : '整章引擎精修'
                    : '交给助手'
                }
                size="sm"
                variant="secondary"
                icon={
                  <Icon
                    icon={
                      policy.inkwashMode === 'engine-auto'
                        ? WrenchScrewdriverIcon
                        : SparklesIcon
                    }
                    size="sm"
                  />
                }
                tooltip={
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
              />
            )}
            <div className="inkwash-review-jumper">
              <IconButton
                label="上一处"
                tooltip="上一处（Alt+↑）"
                size="sm"
                variant="ghost"
                icon={<Icon icon={ChevronUpIcon} size="sm" />}
                isDisabled={itemCount === 0}
                onClick={() => review.jumpItem(-1, marginItems)}
              />
              <span className="inkwash-strip-jump-count">
                {activeIdx >= 0 ? activeIdx + 1 : '–'}/{itemCount}
              </span>
              <IconButton
                label="下一处"
                tooltip="下一处（Alt+↓）"
                size="sm"
                variant="ghost"
                icon={<Icon icon={ChevronDownIcon} size="sm" />}
                isDisabled={itemCount === 0}
                onClick={() => review.jumpItem(1, marginItems)}
              />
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
                      hasChevron
                      button={{
                        label: `已选 ${selectedNums.length} 段`,
                        variant: 'secondary',
                        size: 'sm',
                        tooltip: `已选 ${rangeSummary} · 点击调整选区（选中问题段 / 全选 / 反选）`,
                      }}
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
                    <IconButton
                      label="清除选择"
                      tooltip="清除选择（Esc）"
                      size="sm"
                      variant="ghost"
                      icon={<Icon icon={XMarkIcon} size="sm" />}
                      onClick={review.clearSelection}
                    />
                  </div>
                )
              }
              endContent={
                editing ? (
                  <div className="inkwash-dock-group" role="group" aria-label="保存或取消编辑">
                    <Button label="取消" size="sm" variant="ghost" onClick={review.cancelEdit} />
                    <Button
                      label="保存为新版本"
                      size="sm"
                      variant="primary"
                      isDisabled={
                        !editing.draft.trim() || editing.draft.trim() === editing.original.trim()
                      }
                      onClick={review.saveEdit}
                    />
                  </div>
                ) : (
                  <div className="inkwash-dock-actions">
                    <div className="inkwash-dock-group" role="group" aria-label="批注与编辑">
                      <Button
                        label="批注"
                        size="sm"
                        variant="ghost"
                        icon={<Icon icon={ChatBubbleLeftEllipsisIcon} size="sm" />}
                        isDisabled={!isContiguous || selectedNums.length > 60}
                        tooltip={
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
                      />
                      <Button
                        label="编辑"
                        size="sm"
                        variant="ghost"
                        icon={<Icon icon={PencilSquareIcon} size="sm" />}
                        isDisabled={!isContiguous || isBusy || selectedNums.length > 20}
                        tooltip={isContiguous ? '一起编辑所选段落' : '编辑需要连续段落'}
                        onClick={() => {
                          const r = selectedRanges[0]!;
                          review.startEdit(r.from, r.to ?? r.from);
                          review.clearSelection();
                        }}
                      />
                    </div>
                    <span
                      className="inkwash-toolbar-sep"
                      role="separator"
                      aria-orientation="vertical"
                    />
                    <div className="inkwash-dock-group" role="group" aria-label="精修处理">
                      <Button
                        label="问助手"
                        size="sm"
                        variant="secondary"
                        icon={<Icon icon={SparklesIcon} size="sm" />}
                        onClick={() => review.askAgent(selectedNums)}
                      />
                      <Button
                        label="精修"
                        size="sm"
                        variant="primary"
                        isLoading={isBusy}
                        isDisabled={isBusy || selectedRanges.length > 12}
                        tooltip={
                          selectedRanges.length > 12
                            ? '一次最多 12 个不连续区间'
                            : '定点精修所选段落'
                        }
                        icon={<Icon icon={WrenchScrewdriverIcon} size="sm" />}
                        onClick={() => {
                          review.patchViaEngine(selectedRanges);
                          review.clearSelection();
                        }}
                      />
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
