import { useEffect, useRef } from 'react';
import { CheckIcon } from '@heroicons/react/24/outline';
import { Badge } from '@astryxdesign/core/Badge';
import { HStack } from '@astryxdesign/core/Layout';
import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';
import { TextInput } from '@astryxdesign/core/TextInput';
import { parseParagraphs } from '@inkwash/core';
import './editor.css';
import './ArticleEditorForm.css';

export interface ArticleEditorFormProps {
  draftText: string;
  commitMessage: string;
  isDirty: boolean;
  initialScrollRatio?: number;
  onChangeDraft: (val: string) => void;
  onChangeCommitMessage: (val: string) => void;
  onPasteDetected?: () => void;
  onCancel: () => void;
  onSave: () => void;
}

/**
 * Full-viewport-height Stone writing-paper editor.
 * Framed cleanly on the soft body surface with generous page margins and 16px/1.9 prose rhythm.
 */
export function ArticleEditorForm({
  draftText,
  commitMessage,
  isDirty,
  initialScrollRatio = 0,
  onChangeDraft,
  onChangeCommitMessage,
  onPasteDetected,
  onCancel,
  onSave,
}: ArticleEditorFormProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const paraCount = parseParagraphs(draftText.replace(/\r\n/g, '\n')).length;
  const charCount = draftText.trim().length;

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.focus();
    if (initialScrollRatio > 0 && el.scrollHeight > el.clientHeight) {
      el.scrollTop = Math.round((el.scrollHeight - el.clientHeight) * initialScrollRatio);
    }
  }, [initialScrollRatio]);

  return (
    <div className="inkwash-full-editor-shell">
      <div className="inkwash-full-editor-stage">
        <div className="inkwash-full-editor-paper">
          <textarea
            ref={textareaRef}
            className="inkwash-full-editor-textarea"
            aria-label="全文正文编辑"
            placeholder="粘贴或输入待优化的中文文章（以空行分段）…"
            value={draftText}
            onChange={(e) => onChangeDraft(e.target.value)}
            onPaste={() => onPasteDetected?.()}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
                e.preventDefault();
                if (isDirty && charCount >= 10) onSave();
              } else if (e.key === 'Escape' && !isDirty) {
                e.preventDefault();
                onCancel();
              }
            }}
          />
        </div>
      </div>

      <div className="inkwash-full-editor-footer">
        <HStack gap={2} vAlign="center" style={{ flexWrap: 'wrap' }}>
          <span className="inkwash-meta-text">
            {paraCount} 段 · {charCount} 字
          </span>
          {isDirty && <Badge variant="warning" label="有未保存修改 · Ctrl+S 快速保存" />}
        </HStack>

        <HStack
          gap={2}
          vAlign="center"
          style={{ flexWrap: 'wrap', flex: '0 1 560px', justifyContent: 'flex-end' }}
        >
          <div style={{ flex: '1 1 220px', maxWidth: 300 }}>
            <TextInput
              label="修改备注（可选）"
              isLabelHidden
              size="sm"
              placeholder="修改备注（可选），如：润色第 10 段"
              value={commitMessage}
              onChange={onChangeCommitMessage}
            />
          </div>
          <Button label="返回" variant="ghost" onClick={onCancel} />
          <Button
            label="保存新版本"
            variant="primary"
            icon={<Icon icon={CheckIcon} size="sm" />}
            isDisabled={!isDirty || charCount < 10}
            onClick={onSave}
          />
        </HStack>
      </div>
    </div>
  );
}
