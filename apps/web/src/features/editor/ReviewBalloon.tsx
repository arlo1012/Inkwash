import { useState } from 'react';
import {
  ArrowUturnLeftIcon,
  ChatBubbleLeftEllipsisIcon,
  CheckIcon,
  PencilIcon,
  SparklesIcon,
  TrashIcon,
  WrenchScrewdriverIcon,
} from '@heroicons/react/24/outline';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { Timestamp } from '@astryxdesign/core/Timestamp';
import { describeAiItem, formatShortRange, itemToRange, type ReviewItem } from './annotations';
import { NoteEditorBox } from './NoteEditorBox';
import type { ArticleReviewController } from './useArticleReviewState';

export interface ReviewBalloonProps {
  item: ReviewItem;
  review: ArticleReviewController;
  isActive: boolean;
  variant: 'margin' | 'panel';
}

/** Word-style comment balloon for one AI issue or author note. */
export function ReviewBalloon({ item, review, isActive, variant }: ReviewBalloonProps) {
  const [isEditing, setIsEditing] = useState(false);
  const allSelected = item.nums.every((n) => review.isSelected(n));
  const isResolved = item.kind === 'note' && item.note.resolved;

  const toggleSelect = () => {
    if (allSelected) review.removeFromSelection(item.nums);
    else review.addToSelection(item.nums);
  };

  return (
    <article
      id={variant === 'panel' ? `panel-item-${item.id}` : `margin-item-${item.id}`}
      className="deai-balloon"
      data-variant={variant}
      data-kind={item.kind}
      data-severity={item.kind === 'ai' ? item.severity : 'note'}
      data-active={isActive ? 'true' : 'false'}
      data-resolved={isResolved ? 'true' : 'false'}
      onClick={() =>
        review.focusItem(item.id, {
          scrollDoc: variant === 'panel',
          scrollPanel: variant === 'margin',
        })
      }
    >
      <header className="deai-balloon-head">
        <button
          type="button"
          className="deai-balloon-range"
          data-checked={allSelected ? 'true' : 'false'}
          title={allSelected ? '取消选中这些段落' : '选中这些段落'}
          onClick={(e) => {
            e.stopPropagation();
            toggleSelect();
          }}
        >
          <span className="deai-balloon-check" aria-hidden>
            {allSelected ? <Icon icon={CheckIcon} size="sm" /> : null}
          </span>
          {formatShortRange(item.from, item.to)}
        </button>
        {item.kind === 'ai' ? (
          <span className="deai-balloon-tag" data-severity={item.severity}>
            AI {item.maxAiProb !== null ? item.maxAiProb.toFixed(2) : ''}
          </span>
        ) : (
          <span className="deai-balloon-tag" data-severity="note">
            {isResolved ? '已解决' : item.anchor === 'fuzzy' ? '批注 · 段落已改' : '批注'}
          </span>
        )}
      </header>

      {item.kind === 'ai' ? (
        <p className="deai-balloon-text">{describeAiItem(item) || 'AI 概率偏高'}</p>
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
            <blockquote className="deai-balloon-quote">{item.note.quote}</blockquote>
          )}
          <p className="deai-balloon-text deai-balloon-note">{item.note.body}</p>
          <span className="deai-balloon-time">
            <Timestamp value={item.note.updatedAt} format="relative" />
          </span>
        </>
      )}

      {isActive && !isEditing && (
        <footer className="deai-balloon-actions" onClick={(e) => e.stopPropagation()}>
          {item.kind === 'ai' ? (
            <>
              <IconButton
                label="添加批注"
                tooltip="对这些段落写批注"
                size="sm"
                variant="ghost"
                icon={<Icon icon={ChatBubbleLeftEllipsisIcon} size="sm" />}
                onClick={() => review.startCompose(item.from, item.to)}
              />
              <IconButton
                label="问助手"
                tooltip="带上这些段落问 AI 助手"
                size="sm"
                variant="ghost"
                icon={<Icon icon={SparklesIcon} size="sm" />}
                onClick={() => review.askAgentWithNote(item)}
              />
              <IconButton
                label="引擎精修"
                tooltip="用去味引擎精修这些段落"
                size="sm"
                variant="ghost"
                isDisabled={review.isLocked}
                icon={<Icon icon={WrenchScrewdriverIcon} size="sm" />}
                onClick={() => review.patchViaEngine([itemToRange(item)])}
              />
              <IconButton
                label="编辑段落"
                tooltip="直接编辑这些段落"
                size="sm"
                variant="ghost"
                isDisabled={review.isLocked}
                icon={<Icon icon={PencilIcon} size="sm" />}
                onClick={() => review.startEdit(item.from, item.to)}
              />
            </>
          ) : (
            <>
              {!isResolved && (
                <IconButton
                  label="按批注让助手修改"
                  tooltip="按这条批注让 AI 助手修改"
                  size="sm"
                  variant="ghost"
                  icon={<Icon icon={SparklesIcon} size="sm" />}
                  onClick={() => review.askAgentWithNote(item)}
                />
              )}
              <IconButton
                label="编辑批注"
                tooltip="编辑批注"
                size="sm"
                variant="ghost"
                icon={<Icon icon={PencilIcon} size="sm" />}
                onClick={() => setIsEditing(true)}
              />
              <IconButton
                label={isResolved ? '重新打开' : '标记已解决'}
                tooltip={isResolved ? '重新打开' : '标记已解决'}
                size="sm"
                variant="ghost"
                icon={<Icon icon={isResolved ? ArrowUturnLeftIcon : CheckIcon} size="sm" />}
                onClick={() => review.setNoteResolved(item.note.id, !isResolved)}
              />
              <IconButton
                label="删除批注"
                tooltip="删除批注"
                size="sm"
                variant="ghost"
                icon={<Icon icon={TrashIcon} size="sm" />}
                onClick={() => review.deleteNote(item.note.id)}
              />
            </>
          )}
        </footer>
      )}
    </article>
  );
}
