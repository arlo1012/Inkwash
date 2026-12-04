import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowUpTrayIcon, DocumentTextIcon } from '@heroicons/react/24/outline';
import { useImperativeAlertDialog } from '@astryxdesign/core/AlertDialog';
import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Icon } from '@astryxdesign/core/Icon';
import { useToast } from '@astryxdesign/core/Toast';
import {
  computeRoutingRecommendation,
  formatArticleText,
  formatParagraphRanges,
  mergeParagraphNumbers,
  type InkwashPolicyConfig,
  type RevisionNode,
} from '@inkwash/core';
import type { WorkspaceSection } from '../../app/shell-side-nav/WorkspaceSideNav';
import { useCopyToClipboard } from '../../hooks/use-copy-to-clipboard';
import { readerCssVars, useReaderSettings } from '../reader/readerSettings';
import type { ReviewItem } from './annotations';
import { ArticleEditorForm } from './ArticleEditorForm';
import { DocumentCanvas } from './DocumentCanvas';
import { EditorTopToolbar } from './EditorTopToolbar';
import type { MarginMode } from './MarginBalloons';
import { ReviewFilterBar, type ReviewFilter, type ReviewFilterChip } from './ReviewFilterBar';
import { SelectionActionDock } from './SelectionActionDock';
import type { ArticleReviewController } from './useArticleReviewState';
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
  onRewriteViaEngine?: (range?: { from: number; to?: number }) => void;
}

/** Stage paddings (left gutter + right) and column gap, see DocumentCanvas.css. */
const STAGE_CHROME = 64 + 18 + 18;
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
  const formattedCurrentText = useMemo(() => formatArticleText(currentBodyText), [currentBodyText]);
  const canFormatNow = Boolean(formattedCurrentText && formattedCurrentText !== currentBodyText);

  const handleFormatNow = useCallback(() => {
    if (!formattedCurrentText || formattedCurrentText === currentBodyText) {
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
    currentBodyText,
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

  const filterChips: ReviewFilterChip[] = [
    { id: 'all', label: '全部', count: built.items.length },
    { id: 'ai', label: '异味', count: built.aiItems.length },
    { id: 'note', label: '批注', count: built.noteItems.length },
    ...(built.resolvedNotes.length > 0
      ? [{ id: 'resolved' as const, label: '已解决', count: built.resolvedNotes.length }]
      : []),
  ];
  const activeIdx = marginItems.findIndex((it) => it.id === review.activeItemId);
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

      <EditorTopToolbar
        activeSection={activeSection}
        onSelectSection={handleSelectSection}
        docTitle={docTitle}
        versionTag={versionTag}
        paragraphCount={paragraphs.length}
        revision={revision}
        isFolderProject={isFolderProject}
        isEmptyDoc={isEmptyDoc}
        isFullDocEdit={isFullDocEdit}
        isBusy={isBusy}
        hasScan={Boolean(scan)}
        isBodyCopied={isBodyCopied}
        hasCopyableBody={hasCopyableBody}
        isInspectorOpen={isInspectorOpen}
        policy={policy}
        settings={settings}
        canFormatNow={canFormatNow}
        diskSyncControl={diskSyncControl}
        onOpenTreeDrawer={onOpenTreeDrawer}
        onScanNow={onScanNow}
        onToggleFullDocEdit={() => {
          if (isFullDocEdit) leaveFullDocEdit();
          else enterFullDocEdit();
        }}
        onCopyFullText={handleCopyFullText}
        onChangePolicy={onChangePolicy}
        onOpenPolicySettings={onOpenPolicySettings}
        onUpdateReaderSettings={update}
        onResetReaderSettings={reset}
        onFormatNow={handleFormatNow}
        onRewriteViaEngine={onRewriteViaEngine ? () => onRewriteViaEngine() : undefined}
        onRequestImportFile={requestImportFile}
        onExportMd={handleExportMd}
        onToggleInspector={onToggleInspector}
      />

      {diskSyncBar}

      {paragraphs.length > 0 && !isFullDocEdit && hasReviewStrip && (
        <ReviewFilterBar
          revision={revision}
          scan={scan}
          liveRouting={liveRouting}
          policy={policy}
          isBusy={isBusy}
          busyLabel={busyLabel}
          busySlow={busySlow}
          built={built}
          effectiveFilter={effectiveFilter}
          filterChips={filterChips}
          marginItems={marginItems}
          activeIdx={activeIdx}
          aiProblemNums={aiProblemNums}
          aiProblemRanges={aiProblemRanges}
          review={review}
          onSelectFilter={(next) => {
            setFilter(next);
            review.clearActive();
          }}
          onRewriteViaEngine={onRewriteViaEngine ? () => onRewriteViaEngine() : undefined}
        />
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
            <SelectionActionDock
              editing={editing}
              selectedNums={selectedNums}
              selectedRanges={selectedRanges}
              selectedChars={selectedNums.reduce(
                (sum, n) => sum + (paragraphs[n - 1]?.text.length ?? 0),
                0,
              )}
              rangeSummary={rangeSummary}
              problemCount={built.problemNums.length}
              isBusy={isBusy}
              policy={policy}
              review={review}
              onRewriteSection={onRewriteViaEngine}
            />
          )}
        </div>
      )}
      {confirmDialog.element}
    </div>
  );
}
