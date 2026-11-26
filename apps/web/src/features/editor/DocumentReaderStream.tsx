import { useEffect, useLayoutEffect, useRef } from 'react';
import { ChatBubbleBottomCenterTextIcon } from '@heroicons/react/24/outline';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { Icon } from '@astryxdesign/core/Icon';
import type { ParagraphBlock, ScanReport } from '@deai-studio/core';
import type { DocumentRun } from './annotations';
import { sliceParagraphHighlights } from './highlight';
import type { ArticleReviewController } from './useArticleReviewState';

export interface DocumentReaderStreamProps {
  review: ArticleReviewController;
  scan: ScanReport | null;
  windowThreshold: number;
}

function SeamlessInlineTextarea({
  value,
  onChange,
  onSave,
  onCancel,
}: {
  value: string;
  onChange: (val: string) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const ref = useRef<HTMLTextAreaElement | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [value]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    const len = el.value.length;
    el.setSelectionRange(len, len);
  }, []);

  return (
    <textarea
      ref={ref}
      className="deai-inline-para-textarea deai-inline-para-active"
      aria-label="原地编辑当前段落"
      rows={1}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && (e.key === 'Enter' || e.key.toLowerCase() === 's')) {
          e.preventDefault();
          onSave();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          onCancel();
        }
      }}
    />
  );
}

/**
 * Pure, distraction-free editorial document canvas (Scheme A).
 * - Compact, book-like paragraph spacing (zero bloated gaps)
 * - Always-visible aligned paragraph numbers; Astryx CheckboxInput appears only on hover/selection
 * - Quiet 2.5px left accent line + slim right-edge marker pills that sync 2-way with the Right Inspector
 * - Zero heavy floating cards, zero SVG wires, zero height jump on inline edit
 */
export function DocumentReaderStream({
  review,
  scan,
  windowThreshold,
}: DocumentReaderStreamProps) {
  const selectedSet = new Set(review.selectedNums);
  const composeSet = new Set(review.composeNoteParagraphs ?? []);

  const renderParagraph = (
    blk: ParagraphBlock,
    opts?: {
      annotation?: Extract<DocumentRun, { kind: 'annotated' }>['annotation'];
      isFirstInAnnotation?: boolean;
    },
  ) => {
    const ann = opts?.annotation;
    const isEditing = review.editingParaNum === blk.number;
    const isSelected = selectedSet.has(blk.number);
    const isComposing = composeSet.has(blk.number);
    const isAnnotated = Boolean(ann);
    const isAnnActive = ann ? ann.id === review.activeAnnotationId : false;

    const slices =
      isAnnotated && scan
        ? sliceParagraphHighlights(
            blk.text,
            blk.start,
            review.leadingWs,
            scan.windows,
            windowThreshold,
          )
        : [{ text: blk.text, severity: 'none' as const }];

    return (
      <div
        key={blk.number}
        id={`doc-para-${blk.number}`}
        className="deai-doc-para-row"
        data-selected={isSelected ? 'true' : 'false'}
        data-composing={isComposing ? 'true' : 'false'}
        data-editing={isEditing ? 'true' : 'false'}
      >
        {/* Left Gutter: Astryx CheckboxInput (visible ONLY on hover/checked) + Always-visible paragraph number */}
        <div
          className="deai-doc-para-gutter"
          onClick={(e) => {
            if (e.shiftKey) {
              e.preventDefault();
              review.handleSelectParagraphClick(blk.number, true);
            }
          }}
        >
          <div className="deai-doc-para-cb" data-checked={isSelected ? 'true' : 'false'}>
            <CheckboxInput
              label={`勾选第 ${blk.number} 段`}
              isLabelHidden
              size="sm"
              value={isSelected}
              onChange={(_checked, ev) => {
                const shift = (ev.nativeEvent as MouseEvent | undefined)?.shiftKey ?? false;
                review.handleSelectParagraphClick(blk.number, shift);
              }}
            />
          </div>
          <button
            type="button"
            className="deai-doc-para-num"
            title="点击勾选该段，按住 Shift 可连选多段"
            onClick={(e) => {
              e.stopPropagation();
              review.handleSelectParagraphClick(blk.number, e.shiftKey);
            }}
          >
            {blk.number}
          </button>
        </div>

        {/* Center Prose Column */}
        <div className="deai-doc-para-content">
          {isEditing ? (
            <SeamlessInlineTextarea
              value={review.editingParaDraft}
              onChange={review.setEditingParaDraft}
              onSave={review.saveParagraphEdit}
              onCancel={review.cancelParagraphEdit}
            />
          ) : (
            <p
              className="deai-doc-para-text"
              title="点击文字原地编辑（保存在右侧栏）；点击段号可多选"
              onClick={() => review.startParagraphEdit(blk)}
            >
              {slices.map((sl, idx) =>
                sl.severity === 'none' ? (
                  <span key={idx}>{sl.text}</span>
                ) : (
                  <mark
                    key={idx}
                    className={
                      sl.severity === 'hot' ? 'deai-hot-window-mark' : 'deai-warn-window-mark'
                    }
                    title={
                      sl.aiProb !== undefined
                        ? `局部 AI 概率 ${sl.aiProb.toFixed(2)}`
                        : undefined
                    }
                  >
                    {sl.text}
                  </mark>
                ),
              )}
            </p>
          )}
        </div>

        {/* Slim Right-Edge Quiet Marker Slot (never overlaps prose!) */}
        <div className="deai-doc-para-trail">
          {ann && opts?.isFirstInAnnotation ? (
            <button
              type="button"
              className="deai-doc-marker-pill"
              data-severity={ann.severity}
              data-active={isAnnActive ? 'true' : 'false'}
              title="点击在右侧栏查看或编辑此批注"
              onClick={(e) => {
                e.stopPropagation();
                review.focusAnnotation(ann.id, { scrollCard: true, openPanel: true });
              }}
            >
              <span className="deai-doc-marker-dot" data-severity={ann.severity} />
              {ann.hasAiIssue && ann.maxAiProb !== null && ann.maxAiProb >= 0.05 ? (
                <span>{ann.maxAiProb.toFixed(2)}</span>
              ) : (
                <span>批注</span>
              )}
              {ann.hasAiIssue && ann.userNote && (
                <Icon icon={ChatBubbleBottomCenterTextIcon} size="sm" />
              )}
            </button>
          ) : !isAnnotated && !isEditing ? (
            <button
              type="button"
              className="deai-quick-note-trigger"
              title="在右侧栏为此段添加批注"
              onClick={(e) => {
                e.stopPropagation();
                review.startComposeNote([blk.number]);
              }}
            >
              + 批注
            </button>
          ) : null}
        </div>
      </div>
    );
  };

  return (
    <div className="deai-editorial-sheet">
      {review.built.runs.map((run) => {
        if (run.kind === 'clean') {
          return (
            <div key={run.id} className="deai-doc-clean-group">
              {run.blocks.map((blk) => renderParagraph(blk))}
            </div>
          );
        }

        const ann = run.annotation;
        const isActive = ann.id === review.activeAnnotationId;
        return (
          <div
            key={run.id}
            id={`word-ann-${ann.id}`}
            className="deai-doc-annotated-group"
            data-severity={ann.severity}
            data-active={isActive ? 'true' : 'false'}
            onClick={() => review.focusAnnotation(ann.id, { scrollCard: true })}
          >
            {run.blocks.map((blk, idx) =>
              renderParagraph(blk, { annotation: ann, isFirstInAnnotation: idx === 0 }),
            )}
          </div>
        );
      })}
    </div>
  );
}
