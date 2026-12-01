import { useState } from 'react';
import { CheckIcon, PencilIcon, SparklesIcon, TrashIcon } from '@heroicons/react/24/outline';
import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { Timestamp } from '@astryxdesign/core/Timestamp';
import { describeAiItem, formatShortRange, itemToRange, type ReviewItem } from './annotations';
import { NoteEditorBox } from './NoteEditorBox';
import type { ArticleReviewController } from './useArticleReviewState';
import './ReviewBalloon.css';
import './editor.css';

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
              <Icon icon={CheckIcon} size="sm" />
            </span>
          </span>
          {formatShortRange(item.from, item.to)}
        </button>
        {item.kind === 'ai' ? (
          <span className="inkwash-balloon-tag" data-severity={item.severity}>
            异味 {item.maxAiProb !== null ? item.maxAiProb.toFixed(2) : ''}
          </span>
        ) : (
          <span className="inkwash-balloon-tag" data-severity="note">
            {isResolved ? '已解决' : item.anchor === 'fuzzy' ? '批注 · 原文已改' : '批注'}
          </span>
        )}
      </header>

      {item.kind === 'ai' ? (
        <p className="inkwash-balloon-text">{describeAiItem(item) || '局部异味偏高'}</p>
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
          {isActive && (
            <span className="inkwash-balloon-time">
              <Timestamp value={item.note.updatedAt} format="relative" />
            </span>
          )}
        </>
      )}

      {isActive && !isEditing && (
        <footer className="inkwash-balloon-actions" onClick={(e) => e.stopPropagation()}>
          {item.kind === 'ai' ? (
            <>
              <Button
                label="精修"
                size="sm"
                variant="secondary"
                tooltip="用精修引擎定点精修这些段落"
                isDisabled={review.isLocked}
                onClick={() => review.patchViaEngine([itemToRange(item)])}
              />
              <Button
                label="问助手"
                size="sm"
                variant="ghost"
                tooltip="带上这些段落问助手"
                onClick={() => review.askAgentWithNote(item)}
              />
              <Button
                label="修改"
                size="sm"
                variant="ghost"
                tooltip="在原位直接修改这些段落（也可双击正文）"
                isDisabled={review.isLocked}
                onClick={() => review.startEdit(item.from, item.to)}
              />
              <Button
                label="批注"
                size="sm"
                variant="ghost"
                tooltip="对这些段落写批注"
                onClick={() => review.startCompose(item.from, item.to)}
              />
            </>
          ) : (
            <>
              {!isResolved && (
                <Button
                  label="让助手改"
                  size="sm"
                  variant="secondary"
                  tooltip="按这条批注让助手修改对应段落"
                  icon={<Icon icon={SparklesIcon} size="sm" />}
                  onClick={() => review.askAgentWithNote(item)}
                />
              )}
              <Button
                label={isResolved ? '重新打开' : '解决'}
                size="sm"
                variant="ghost"
                onClick={() => review.setNoteResolved(item.note.id, !isResolved)}
              />
              <IconButton
                label="编辑批注"
                tooltip="编辑批注"
                size="sm"
                variant="ghost"
                icon={<Icon icon={PencilIcon} size="sm" />}
                onClick={() => setIsEditing(true)}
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
