import { useState } from 'react';
import { CheckIcon, PencilIcon, SparklesIcon, TrashIcon } from '@heroicons/react/24/outline';
import { describeAiItem, formatShortRange, itemToRange, type ReviewItem } from './annotations';
import { ActionConfirmPopover } from './ActionConfirmPopover';
import { NoteEditorBox } from './NoteEditorBox';
import type { ArticleReviewController } from './useArticleReviewState';
import './ReviewBalloon.css';
import './editor.css';

function formatNoteTime(iso: string): { short: string; full: string } {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return { short: '', full: '' };
  const date = new Date(ts);
  const full = date.toLocaleString();
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 10) return { short: '刚刚', full };
  if (diffSec < 60) return { short: `${diffSec}秒前`, full };
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return { short: `${diffMin}分钟前`, full };
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return { short: `${diffHr}小时前`, full };
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay <= 7) return { short: `${diffDay}天前`, full };
  return { short: `${date.getMonth() + 1}/${date.getDate()}`, full };
}

export interface ReviewBalloonProps {
  item: ReviewItem;
  review: ArticleReviewController;
  isActive: boolean;
  onHover?: (item: ReviewItem | null) => void;
}

export function itemSeverity(item: ReviewItem): 'warn' | 'hot' | 'note' {
  return item.kind === 'ai' ? item.severity : 'note';
}

/** Word-style comment balloon for one AI issue or author note (lives in the page margin). */
export function ReviewBalloon({ item, review, isActive, onHover }: ReviewBalloonProps) {
  const [isEditing, setIsEditing] = useState(false);
  const allSelected = item.nums.every((n) => review.isSelected(n));
  const isResolved = item.kind === 'note' && item.note.resolved;
  const noteTime = item.kind === 'note' ? formatNoteTime(item.note.updatedAt) : null;

  const toggleSelect = () => {
    if (allSelected) review.removeFromSelection(item.nums);
    else review.addToSelection(item.nums);
  };

  return (
    <article
      id={`margin-item-${item.id}`}
      className="inkwash-balloon"
      data-kind={item.kind}
      data-severity={itemSeverity(item)}
      data-active={isActive ? 'true' : 'false'}
      data-resolved={isResolved ? 'true' : 'false'}
      onMouseEnter={() => onHover?.(item)}
      onMouseLeave={() => onHover?.(null)}
      onClick={() => {
        if (!isActive) review.focusItem(item.id);
      }}
    >
      <header className="inkwash-balloon-head">
        <button
          type="button"
          className="inkwash-balloon-range"
          data-checked={allSelected ? 'true' : 'false'}
          title={allSelected ? '从选区移除这些段落' : '把这些段落加入选区（可批量操作）'}
          onClick={(e) => {
            e.stopPropagation();
            toggleSelect();
          }}
        >
          <span className="inkwash-balloon-mark" aria-hidden>
            <span className="inkwash-balloon-dot" />
            <span className="inkwash-balloon-check">
              <CheckIcon />
            </span>
          </span>
          {formatShortRange(item.from, item.to)}
        </button>
        {item.kind === 'ai' ? (
          <span className="inkwash-balloon-tag" data-severity={item.severity}>
            异味 {item.maxAiProb !== null ? item.maxAiProb.toFixed(2) : ''}
          </span>
        ) : (
          <span className="inkwash-balloon-head-right">
            {isActive && noteTime?.short && (
              <time
                className="inkwash-balloon-time"
                dateTime={item.note.updatedAt}
                title={noteTime.full}
              >
                {noteTime.short}
              </time>
            )}
            <span className="inkwash-balloon-tag" data-severity="note">
              {isResolved ? '已解决' : item.anchor === 'fuzzy' ? '原文已改' : '批注'}
            </span>
          </span>
        )}
      </header>

      {item.kind === 'ai' ? (
        <p className="inkwash-balloon-text" title={describeAiItem(item) || '局部异味偏高'}>
          {describeAiItem(item) || '局部异味偏高'}
        </p>
      ) : isEditing ? (
        <NoteEditorBox
          initialValue={item.note.body}
          onCancel={() => setIsEditing(false)}
          onSubmit={(v) => {
            review.updateNote(item.note.id, v);
            setIsEditing(false);
          }}
        />
      ) : (
        <>
          {item.note.quote && (
            <blockquote className="inkwash-balloon-quote">「{item.note.quote}」</blockquote>
          )}
          <p className="inkwash-balloon-text inkwash-balloon-note">{item.note.body}</p>
        </>
      )}

      {isActive && !isEditing && (
        <footer className="inkwash-balloon-actions" onClick={(e) => e.stopPropagation()}>
          {item.kind === 'ai' ? (
            <>
              <ActionConfirmPopover
                disabled={review.isLocked}
                title="确认定修该处异味？"
                description={`将调用去味引擎定点精修 ${formatShortRange(item.from, item.to)}。`}
                confirmLabel="确认定修"
                placement="below"
                alignment="start"
                onConfirm={() => review.patchViaEngine([itemToRange(item)])}
              >
                {(triggerProps) => (
                  <button
                    type="button"
                    {...triggerProps}
                    className="inkwash-balloon-btn"
                    data-tone="subtle"
                    title="用精修引擎定点精修这些段落"
                    disabled={review.isLocked}
                  >
                    定修
                  </button>
                )}
              </ActionConfirmPopover>
              <button
                type="button"
                className="inkwash-balloon-btn"
                title="带上这些段落问助手"
                onClick={() => review.askAgentWithNote(item)}
              >
                <SparklesIcon aria-hidden />
                助手
              </button>
              <button
                type="button"
                className="inkwash-balloon-btn"
                title="在原位直接修改这些段落（也可双击正文）"
                disabled={review.isLocked}
                onClick={() => review.startEdit(item.from, item.to)}
              >
                修改
              </button>
              <button
                type="button"
                className="inkwash-balloon-btn"
                title="对这些段落写批注"
                onClick={() => review.startCompose(item.from, item.to)}
              >
                批注
              </button>
            </>
          ) : (
            <>
              {!isResolved && (
                <button
                  type="button"
                  className="inkwash-balloon-btn"
                  data-tone="subtle"
                  title="按这条批注让助手修改对应段落"
                  onClick={() => review.askAgentWithNote(item)}
                >
                  <SparklesIcon aria-hidden />
                  助手
                </button>
              )}
              <button
                type="button"
                className="inkwash-balloon-btn"
                title={isResolved ? '重新打开这条批注' : '标记为已解决'}
                onClick={() => review.setNoteResolved(item.note.id, !isResolved)}
              >
                {isResolved ? '重开' : '解决'}
              </button>
              <span className="inkwash-balloon-actions-spacer" />
              <button
                type="button"
                className="inkwash-balloon-btn"
                data-icon-only="true"
                aria-label="编辑批注"
                title="编辑批注"
                onClick={() => setIsEditing(true)}
              >
                <PencilIcon aria-hidden />
              </button>
              <button
                type="button"
                className="inkwash-balloon-btn"
                data-icon-only="true"
                aria-label="删除批注"
                title="删除批注"
                onClick={() => review.deleteNote(item.note.id)}
              >
                <TrashIcon aria-hidden />
              </button>
            </>
          )}
        </footer>
      )}
    </article>
  );
}
