import {
  ArrowPathRoundedSquareIcon,
  ChatBubbleLeftEllipsisIcon,
  ChevronDownIcon,
  PencilSquareIcon,
  SparklesIcon,
  WrenchScrewdriverIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import { DropdownMenu } from '@astryxdesign/core/DropdownMenu';
import { Toolbar } from '@astryxdesign/core/Toolbar';
import type { InkwashPolicyConfig, ParagraphRange } from '@inkwash/core';
import type { ArticleReviewController, EditingState } from './useArticleReviewState';

export interface SelectionActionDockProps {
  editing: EditingState | null;
  selectedNums: number[];
  selectedRanges: ParagraphRange[];
  selectedChars?: number;
  rangeSummary: string;
  problemCount: number;
  isBusy: boolean;
  policy?: InkwashPolicyConfig;
  review: ArticleReviewController;
  onRewriteSection?: (range: ParagraphRange) => void;
}

export function SelectionActionDock({
  editing,
  selectedNums,
  selectedRanges,
  selectedChars = 0,
  rangeSummary,
  problemCount,
  isBusy,
  policy,
  review,
  onRewriteSection,
}: SelectionActionDockProps) {
  const isContiguous = selectedRanges.length === 1;
  const canSectionDeepRewrite =
    isContiguous &&
    Boolean(onRewriteSection) &&
    policy?.inkwashMode !== 'llm-only' &&
    (selectedNums.length >= 3 || selectedChars >= 400);
  const editDelta = editing ? editing.draft.trim().length - editing.original.trim().length : 0;

  return (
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
                  label: `选中全部问题段（${problemCount}）`,
                  isDisabled: problemCount === 0,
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
              disabled={!editing.draft.trim() || editing.draft.trim() === editing.original.trim()}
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
            <span className="inkwash-toolbar-sep" role="separator" aria-orientation="vertical" />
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
                title={selectedRanges.length > 12 ? '一次最多 12 个不连续区间' : '定点精修所选段落'}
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
              {canSectionDeepRewrite && onRewriteSection && selectedRanges[0] && (
                <button
                  type="button"
                  className="inkwash-act"
                  disabled={isBusy}
                  title="对所选连续区段执行完整两阶段（Pass 1 + 多轮滑窗）深度整洗，区间外绿段逐字不动"
                  onClick={() => {
                    onRewriteSection(selectedRanges[0]!);
                    review.clearSelection();
                  }}
                >
                  <ArrowPathRoundedSquareIcon aria-hidden />
                  <span>区段深洗</span>
                </button>
              )}
            </div>
          </div>
        )
      }
    />
  );
}
