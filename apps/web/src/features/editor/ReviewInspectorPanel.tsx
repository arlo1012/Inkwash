import { useMemo, useState } from 'react';
import {
  SparklesIcon,
  TrashIcon,
  WrenchScrewdriverIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Text } from '@astryxdesign/core/Text';
import { formatParagraphRanges, type ScanReport } from '@deai-studio/core';
import { formatShortRange, type ReviewItem } from './annotations';
import { NoteEditorBox } from './NoteEditorBox';
import { ReviewBalloon } from './ReviewBalloon';
import type { ArticleReviewController } from './useArticleReviewState';

type Filter = 'all' | 'ai' | 'note' | 'resolved';

export interface ReviewInspectorPanelProps {
  review: ArticleReviewController;
  scan: ScanReport | null;
  isBusy: boolean;
  hasContent: boolean;
  /** When the document margin is hidden, note composing happens here. */
  hostsComposer: boolean;
  onScanNow: () => void;
}

export function ReviewInspectorPanel({
  review,
  scan,
  isBusy,
  hasContent,
  hostsComposer,
  onScanNow,
}: ReviewInspectorPanelProps) {
  const [filter, setFilter] = useState<Filter>('all');
  const built = review.review;

  const visible: ReviewItem[] = useMemo(() => {
    if (filter === 'ai') return built.aiItems;
    if (filter === 'note') return built.noteItems;
    if (filter === 'resolved') return built.resolvedNotes;
    return built.items;
  }, [built, filter]);

  const chips: Array<{ id: Filter; label: string; count: number; hideWhenZero?: boolean }> = [
    { id: 'all', label: '全部', count: built.items.length },
    { id: 'ai', label: 'AI 问题', count: built.aiItems.length },
    { id: 'note', label: '我的批注', count: built.noteItems.length },
    { id: 'resolved', label: '已解决', count: built.resolvedNotes.length, hideWhenZero: true },
  ];

  const sel = review.selectedNums;

  return (
    <div className="deai-inspector-body">
      <div className="deai-review-summary">
        {scan ? (
          <div className="deai-review-summary-grid">
            <div>
              <span className="deai-meta-text">整段 AI</span>
              <strong data-tone={scan.summary.segmentAiProb >= 0.5 ? 'bad' : 'ok'}>
                {scan.summary.segmentAiProb.toFixed(2)}
              </strong>
            </div>
            <div>
              <span className="deai-meta-text">最高窗</span>
              <strong data-tone={(scan.summary.windowMaxAiProb ?? 0) >= 0.5 ? 'bad' : 'ok'}>
                {(scan.summary.windowMaxAiProb ?? 0).toFixed(2)}
              </strong>
            </div>
            <div>
              <span className="deai-meta-text">问题段</span>
              <strong>{built.problemNums.length}</strong>
            </div>
            <div className="deai-review-summary-route">
              <span
                className="deai-review-dot"
                data-met={scan.routing.targetMet ? 'true' : 'false'}
              />
              <span>{scan.routing.label}</span>
            </div>
          </div>
        ) : hasContent ? (
          <HStack gap={2} vAlign="center" hAlign="between">
            <Text type="body" color="secondary">
              当前版本尚未检测
            </Text>
            <Button
              label="开始检测"
              size="sm"
              variant="primary"
              isLoading={isBusy}
              isDisabled={isBusy}
              icon={<Icon icon={SparklesIcon} size="sm" />}
              onClick={onScanNow}
            />
          </HStack>
        ) : (
          <Text type="body" color="secondary">
            导入或粘贴文稿后，AI 检测问题与你的批注都会集中显示在这里。
          </Text>
        )}
      </div>

      {hasContent && (
        <div className="deai-inspector-subbar">
          <div className="deai-inspector-filters" role="tablist" aria-label="筛选">
            {chips
              .filter((c) => !(c.hideWhenZero && c.count === 0))
              .map((c) => (
                <button
                  key={c.id}
                  type="button"
                  role="tab"
                  aria-selected={filter === c.id}
                  className="deai-filter-chip"
                  data-active={filter === c.id ? 'true' : 'false'}
                  onClick={() => setFilter(c.id)}
                >
                  {c.label} {c.count}
                </button>
              ))}
          </div>
          {built.problemNums.length > 0 && (
            <button
              type="button"
              className="deai-inspector-select-all"
              onClick={review.selectAllProblems}
            >
              选中全部问题段
            </button>
          )}
        </div>
      )}

      {sel.length > 0 && (
        <div className="deai-panel-selbar">
          <span className="deai-panel-selbar-text">
            已选 {sel.length} 段 · {formatParagraphRanges(review.selectedRanges)}
          </span>
          <HStack gap={0.5} vAlign="center">
            <IconButton
              label="问助手"
              tooltip="带上所选段落问助手"
              size="sm"
              variant="ghost"
              icon={<Icon icon={SparklesIcon} size="sm" />}
              onClick={() => review.askAgent(sel)}
            />
            <IconButton
              label="引擎精修"
              tooltip="引擎精修所选段落"
              size="sm"
              variant="ghost"
              isDisabled={isBusy || review.selectedRanges.length > 12}
              icon={<Icon icon={WrenchScrewdriverIcon} size="sm" />}
              onClick={() => {
                review.patchViaEngine(review.selectedRanges);
                review.clearSelection();
              }}
            />
            <IconButton
              label="清除选择"
              tooltip="清除选择"
              size="sm"
              variant="ghost"
              icon={<Icon icon={XMarkIcon} size="sm" />}
              onClick={review.clearSelection}
            />
          </HStack>
        </div>
      )}

      {hostsComposer && review.compose && (
        <div className="deai-inspector-pinned-slot">
          <div className="deai-balloon" data-kind="compose" data-active="true" data-variant="panel">
            <header className="deai-balloon-head">
              <span className="deai-balloon-range">
                {formatShortRange(review.compose.from, review.compose.to)}
              </span>
              <span className="deai-balloon-tag" data-severity="note">
                新批注
              </span>
            </header>
            {review.compose.quote && (
              <blockquote className="deai-balloon-quote">{review.compose.quote}</blockquote>
            )}
            <NoteEditorBox onCancel={review.cancelCompose} onSubmit={review.commitCompose} />
          </div>
        </div>
      )}

      <div className="deai-inspector-scroll">
        {!hasContent ? null : visible.length === 0 ? (
          <div className="deai-inspector-empty">
            <VStack gap={1.5} hAlign="center">
              <Text type="body" weight="medium">
                {filter === 'all' ? (scan ? '全文无待处理问题' : '暂无批注') : '当前筛选下暂无条目'}
              </Text>
              <Text type="body" color="secondary" style={{ textAlign: 'center' }}>
                在正文中选中文字或拖动左侧段号选择段落，即可添加批注或发给助手。
              </Text>
            </VStack>
          </div>
        ) : (
          <div className="deai-inspector-list">
            {visible.map((item) => (
              <ReviewBalloon
                key={item.id}
                item={item}
                review={review}
                isActive={item.id === review.activeItemId}
                variant="panel"
              />
            ))}
          </div>
        )}

        {built.orphanedNotes.length > 0 && (filter === 'all' || filter === 'note') && (
          <div className="deai-orphan-section">
            <div className="deai-section-kicker">
              原段落已删除的批注（{built.orphanedNotes.length}）
            </div>
            {built.orphanedNotes.map((n) => (
              <div key={n.id} className="deai-orphan-note">
                <div className="deai-orphan-note-body">
                  {n.quote && <blockquote className="deai-balloon-quote">{n.quote}</blockquote>}
                  <p className="deai-balloon-text">{n.body}</p>
                  <span className="deai-meta-text">原位置 P{n.anchorFrom}</span>
                </div>
                <IconButton
                  label="删除批注"
                  tooltip="删除"
                  size="sm"
                  variant="ghost"
                  icon={<Icon icon={TrashIcon} size="sm" />}
                  onClick={() => review.deleteNote(n.id)}
                />
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
