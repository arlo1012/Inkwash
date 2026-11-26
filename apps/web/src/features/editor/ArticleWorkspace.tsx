import { useRef, useState, type ReactNode } from 'react';
import {
  AdjustmentsHorizontalIcon,
  ArrowDownTrayIcon,
  ArrowUpTrayIcon,
  ChatBubbleBottomCenterTextIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  DocumentTextIcon,
  EllipsisHorizontalIcon,
  FolderOpenIcon,
  PencilSquareIcon,
  SparklesIcon,
  ViewColumnsIcon,
  WrenchScrewdriverIcon,
} from '@heroicons/react/24/outline';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Heading, Text } from '@astryxdesign/core/Text';
import { Button } from '@astryxdesign/core/Button';
import { DropdownMenu } from '@astryxdesign/core/DropdownMenu';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { formatParagraphRanges, type RevisionNode } from '@deai-studio/core';
import type { ArticleReviewController } from './useArticleReviewState';
import { DocumentReaderStream } from './DocumentReaderStream';
import { ArticleEditorForm } from './ArticleEditorForm';

export interface ArticleWorkspaceProps {
  revision: RevisionNode;
  versionTag: string;
  windowThreshold: number;
  isBusy: boolean;
  docTitle: string;
  isFolderProject: boolean;
  isInspectorOpen: boolean;
  review: ArticleReviewController;
  diskSyncBar?: ReactNode;
  onOpenTreeDrawer: () => void;
  onToggleInspector: () => void;
  onOpenReviewPanel: () => void;
  onOpenPolicySettings: () => void;
  onSaveEdit: (newContent: string, commitMessage: string) => void;
  onScanNow: () => void;
}

export function ArticleWorkspace({
  revision,
  versionTag,
  windowThreshold,
  isBusy,
  docTitle,
  isFolderProject,
  isInspectorOpen,
  review,
  diskSyncBar,
  onOpenTreeDrawer,
  onToggleInspector,
  onOpenReviewPanel,
  onOpenPolicySettings,
  onSaveEdit,
  onScanNow,
}: ArticleWorkspaceProps) {
  const [isFullDocEdit, setIsFullDocEdit] = useState(false);
  const [draftText, setDraftText] = useState(revision.content);
  const [commitMsg, setCommitMsg] = useState('');
  const [savedScrollRatio, setSavedScrollRatio] = useState(0);

  const scrollAreaRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const scan = revision.scanReport;
  const { paragraphs, built, selectedNums, selectedRanges, safeAnnIdx } = review;

  const enterFullDocEdit = () => {
    const scroller = scrollAreaRef.current;
    if (scroller && scroller.scrollHeight > scroller.clientHeight) {
      setSavedScrollRatio(scroller.scrollTop / (scroller.scrollHeight - scroller.clientHeight));
    } else {
      setSavedScrollRatio(0);
    }
    review.resetTransientUi();
    setDraftText(revision.content);
    setCommitMsg('');
    setIsFullDocEdit(true);
  };

  const handleImportFile = async (file: File) => {
    const text = await file.text();
    const cleaned = text.replace(/\r\n/g, '\n').trim();
    if (!cleaned) return;
    onSaveEdit(cleaned, `导入文件：${file.name}`);
    review.clearSelection();
    setIsFullDocEdit(false);
  };

  const handleExportMd = () => {
    const blob = new Blob([revision.content + '\n'], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `article-${versionTag}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const isDirty = draftText.trim() !== revision.content.trim();
  const isEmptyDoc = paragraphs.length === 0 && !isFullDocEdit;
  const showStatusStrip = paragraphs.length > 0;

  return (
    <VStack gap={0} style={{ flex: 1, minHeight: 0, width: '100%' }}>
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

      {/* Unified 52px Single Topbar — Fixed slots so Full-Doc <-> Paragraph never shifts button coordinates */}
      <div className="deai-pane-topbar">
        <HStack gap={1.5} vAlign="center" style={{ minWidth: 0, flex: 1 }}>
          {isFolderProject && (
            <span className="deai-tree-mobile-trigger">
              <Button
                label="目录"
                variant="secondary"
                icon={<Icon icon={FolderOpenIcon} size="sm" />}
                onClick={onOpenTreeDrawer}
              />
            </span>
          )}
          <Text type="body" weight="semibold" maxLines={1} style={{ minWidth: 0 }}>
            {docTitle}
          </Text>
          {paragraphs.length > 0 && (
            <span
              className="deai-meta-text deai-topbar-meta"
              style={{ whiteSpace: 'nowrap', flexShrink: 0 }}
            >
              {versionTag} · {paragraphs.length} 段 · {revision.charCount} 字
            </span>
          )}
        </HStack>

        <HStack gap={1.5} vAlign="center" style={{ flexShrink: 0 }}>
          {!isEmptyDoc && (
            <>
              <Button
                label={scan ? '重新检测' : '开始检测'}
                variant="primary"
                isLoading={isBusy}
                isDisabled={isFullDocEdit || paragraphs.length === 0}
                icon={<Icon icon={SparklesIcon} size="sm" />}
                onClick={onScanNow}
              />

              <span className="deai-mode-toggle-slot">
                <Button
                  label={isFullDocEdit ? '段落模式' : '全文编辑'}
                  variant={isFullDocEdit ? 'secondary' : 'ghost'}
                  icon={
                    <Icon icon={isFullDocEdit ? DocumentTextIcon : PencilSquareIcon} size="sm" />
                  }
                  onClick={() => {
                    if (isFullDocEdit) setIsFullDocEdit(false);
                    else enterFullDocEdit();
                  }}
                />
              </span>

              <DropdownMenu
                alignment="end"
                hasChevron={false}
                button={{
                  label: '更多操作',
                  variant: 'ghost',
                  isIconOnly: true,
                  icon: <Icon icon={EllipsisHorizontalIcon} size="sm" />,
                }}
                items={[
                  {
                    label: '导入本地文件',
                    icon: <Icon icon={ArrowUpTrayIcon} size="sm" />,
                    onClick: () => fileInputRef.current?.click(),
                  },
                  {
                    label: '导出 Markdown',
                    icon: <Icon icon={ArrowDownTrayIcon} size="sm" />,
                    isDisabled: paragraphs.length === 0,
                    onClick: handleExportMd,
                  },
                  { type: 'divider' },
                  {
                    label: '调整去味策略…',
                    icon: <Icon icon={AdjustmentsHorizontalIcon} size="sm" />,
                    onClick: onOpenPolicySettings,
                  },
                ]}
              />
            </>
          )}

          <span className="deai-desktop-only">
            <Button
              label={isInspectorOpen ? '收起侧栏' : '展开侧栏'}
              variant="ghost"
              icon={<Icon icon={ViewColumnsIcon} size="sm" />}
              onClick={onToggleInspector}
            />
          </span>
        </HStack>
      </div>

      {diskSyncBar}

      {/* Quiet, Slim 40px Status Strip — Identical height in Paragraph & Full-Doc mode (ZERO height shift!) */}
      {showStatusStrip && (
        <div className="deai-review-strip">
          <div className="deai-review-strip-left">
            {scan ? (
              <>
                <span
                  className="deai-review-dot"
                  data-met={scan.routing.targetMet ? 'true' : 'false'}
                />
                <span className="deai-review-label">{scan.routing.label}</span>
                <span className="deai-meta-text">
                  整段 {scan.summary.segmentAiProb.toFixed(2)} · 最高窗{' '}
                  {(scan.summary.windowMaxAiProb ?? 0).toFixed(2)}
                </span>
              </>
            ) : (
              <span className="deai-meta-text">
                点击段号可多选（支持 Shift 连选），点击段落文字直接原地修改
              </span>
            )}
          </div>

          {!isFullDocEdit && built.annotations.length > 0 && (
            <div className="deai-review-strip-right">
              <div className="deai-review-jumper">
                <IconButton
                  label="上一处批注"
                  tooltip="上一处批注"
                  size="sm"
                  variant="ghost"
                  icon={<Icon icon={ChevronUpIcon} size="sm" />}
                  onClick={() => review.jumpToAnnotation(-1)}
                />
                <button
                  type="button"
                  className="deai-strip-jump-count"
                  title="在右侧栏查看全部批注与问题"
                  onClick={onOpenReviewPanel}
                >
                  {safeAnnIdx + 1}/{built.annotations.length}
                </button>
                <IconButton
                  label="下一处批注"
                  tooltip="下一处批注"
                  size="sm"
                  variant="ghost"
                  icon={<Icon icon={ChevronDownIcon} size="sm" />}
                  onClick={() => review.jumpToAnnotation(1)}
                />
              </div>
            </div>
          )}

          {isFullDocEdit && (
            <span className="deai-meta-text">全文编辑 · 保存后自动生成新版本</span>
          )}
        </div>
      )}

      {/* Main Canvas: Pure Editorial Document OR Full-Height Writing Paper */}
      {isFullDocEdit ? (
        <ArticleEditorForm
          draftText={draftText}
          commitMessage={commitMsg}
          isDirty={isDirty}
          initialScrollRatio={savedScrollRatio}
          onChangeDraft={setDraftText}
          onChangeCommitMessage={setCommitMsg}
          onCancel={() => setIsFullDocEdit(false)}
          onSave={() => {
            onSaveEdit(draftText, commitMsg.trim() || '全文编辑正文');
            setIsFullDocEdit(false);
          }}
        />
      ) : (
        <div ref={scrollAreaRef} className="deai-scroll-area deai-doc-canvas">
          {revision.fidelityDiff && revision.fidelityDiff.summaryLines.length > 0 && (
            <div className="deai-fidelity-notice">
              <strong>保真核对提示：</strong>
              {revision.fidelityDiff.summaryLines.join('；')}
            </div>
          )}

          {paragraphs.length === 0 ? (
            <div className="deai-empty-hero">
              <Heading level={3}>当前文稿为空</Heading>
              <Text type="body" color="secondary" style={{ textAlign: 'center' }}>
                粘贴正文或导入 Markdown / TXT 文件，即可开始检测、智能去味与版本对比。
              </Text>
              <HStack gap={2} style={{ marginTop: 4 }}>
                <Button label="粘贴 / 编辑正文" variant="primary" onClick={enterFullDocEdit} />
                <Button
                  label="导入本地文件"
                  variant="secondary"
                  icon={<Icon icon={ArrowUpTrayIcon} size="sm" />}
                  onClick={() => fileInputRef.current?.click()}
                />
              </HStack>
            </div>
          ) : (
            <DocumentReaderStream
              review={review}
              scan={scan}
              windowThreshold={windowThreshold}
            />
          )}
        </div>
      )}

      {/* Clean Selection Footer (only visible when paragraphs are selected) */}
      {selectedNums.length > 0 && !isFullDocEdit && (
        <div className="deai-batch-footer">
          <HStack gap={2} vAlign="center" hAlign="between" style={{ flexWrap: 'wrap' }}>
            <Text type="body" weight="medium">
              已选 {selectedNums.length} 段（{formatParagraphRanges(selectedRanges)}）
            </Text>
            <HStack gap={1.5} style={{ flexWrap: 'wrap' }}>
              <Button label="清空" variant="ghost" onClick={review.clearSelection} />
              <Button
                label="批量添加批注"
                variant="secondary"
                icon={<Icon icon={ChatBubbleBottomCenterTextIcon} size="sm" />}
                onClick={() => review.startComposeNote(selectedNums)}
              />
              <Button
                label="发给助手精修"
                variant="secondary"
                icon={<Icon icon={SparklesIcon} size="sm" />}
                onClick={review.sendSelectionToAgent}
              />
              <Button
                label="引擎精修所选段"
                variant="primary"
                isLoading={isBusy}
                isDisabled={selectedRanges.length > 12}
                icon={<Icon icon={WrenchScrewdriverIcon} size="sm" />}
                onClick={review.patchSelectionViaEngine}
              />
            </HStack>
          </HStack>
        </div>
      )}
    </VStack>
  );
}
