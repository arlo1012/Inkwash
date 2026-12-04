import {
  ChevronDownIcon,
  ChevronUpIcon,
  CursorArrowRaysIcon,
  LockClosedIcon,
  SparklesIcon,
  TrashIcon,
  WrenchScrewdriverIcon,
} from '@heroicons/react/24/outline';
import { Badge } from '@astryxdesign/core/Badge';
import { Icon } from '@astryxdesign/core/Icon';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Popover } from '@astryxdesign/core/Popover';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Text } from '@astryxdesign/core/Text';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import type {
  InkwashPolicyConfig,
  ParagraphRange,
  RevisionNode,
  RoutingRecommendation,
  ScanReport,
} from '@inkwash/core';
import type { BuiltReview, ReviewItem } from './annotations';
import type { ArticleReviewController } from './useArticleReviewState';

export type ReviewFilter = 'all' | 'ai' | 'note' | 'resolved';

export interface ReviewFilterChip {
  id: ReviewFilter;
  label: string;
  count: number;
}

export interface ReviewFilterBarProps {
  revision: RevisionNode;
  scan: ScanReport | null;
  liveRouting: RoutingRecommendation | null;
  policy: InkwashPolicyConfig;
  isBusy: boolean;
  busyLabel: string | null;
  busySlow: boolean;
  built: BuiltReview;
  effectiveFilter: ReviewFilter;
  filterChips: ReviewFilterChip[];
  marginItems: ReviewItem[];
  activeIdx: number;
  aiProblemNums: number[];
  aiProblemRanges: ParagraphRange[];
  review: ArticleReviewController;
  onSelectFilter: (next: ReviewFilter) => void;
  onRewriteViaEngine?: () => void;
}

export function ReviewFilterBar({
  revision,
  scan,
  liveRouting,
  policy,
  isBusy,
  busyLabel,
  busySlow,
  built,
  effectiveFilter,
  filterChips,
  marginItems,
  activeIdx,
  aiProblemNums,
  aiProblemRanges,
  review,
  onSelectFilter,
  onRewriteViaEngine,
}: ReviewFilterBarProps) {
  const itemCount = marginItems.length;
  const isSurgicalQuick =
    policy.inkwashMode === 'engine-auto' &&
    liveRouting?.route === 'surgical_only' &&
    aiProblemRanges.length > 0 &&
    aiProblemRanges.length <= 12;
  const showQuickAction =
    !isBusy &&
    Boolean(liveRouting) &&
    !liveRouting?.targetMet &&
    (aiProblemNums.length > 0 || policy.inkwashMode === 'engine-auto');
  const showFullRewriteEscape =
    !isBusy &&
    Boolean(onRewriteViaEngine) &&
    policy.inkwashMode !== 'llm-only' &&
    Boolean(scan) &&
    (!showQuickAction || policy.inkwashMode !== 'engine-auto' || isSurgicalQuick);
  const hasStripActions =
    built.orphanedNotes.length > 0 ||
    built.problemNums.length > 0 ||
    showQuickAction ||
    showFullRewriteEscape;

  return (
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
            <span className="inkwash-review-label inkwash-strip-ellipsis" title={liveRouting.label}>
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
            <Badge variant="warning" label={`保真 ${revision.fidelityDiff.summaryLines.length}`} />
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
                onClick={() => onSelectFilter(c.id)}
              >
                <span>{c.label}</span>
                <span className="inkwash-filter-count">{c.count}</span>
              </button>
            ))}
          </div>
        )}
        {built.items.length + built.resolvedNotes.length > 0 && hasStripActions && (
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
        {showQuickAction && (
          <button
            type="button"
            className="inkwash-act"
            data-tone="subtle"
            title={
              policy.inkwashMode === 'engine-auto'
                ? isSurgicalQuick
                  ? `对局部 ${aiProblemNums.length} 个异味段直接调用引擎定点精修（绿段不动）`
                  : '直接调用去味引擎执行整章重构与滑窗精修，不经由右侧助手'
                : `把全部 ${aiProblemNums.length} 个异味段交给助手处理`
            }
            onClick={() => {
              if (policy.inkwashMode === 'engine-auto') {
                if (isSurgicalQuick) {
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
                ? isSurgicalQuick
                  ? '定点精修'
                  : '整章引擎精修'
                : '交给助手'}
            </span>
          </button>
        )}
        {showFullRewriteEscape && onRewriteViaEngine && (
          <button
            type="button"
            className="inkwash-act"
            title="直接调用去味引擎执行整章重构与滑窗精修（生成独立版本，可随时对比或回退）"
            onClick={onRewriteViaEngine}
          >
            <WrenchScrewdriverIcon aria-hidden />
            <span>整章精修</span>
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
  );
}
