import { useEffect, useLayoutEffect, useMemo, useRef, type ClipboardEvent } from 'react';
import { CheckIcon } from '@heroicons/react/24/outline';
import { Badge } from '@astryxdesign/core/Badge';
import { HStack } from '@astryxdesign/core/Layout';
import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';
import { TextInput } from '@astryxdesign/core/TextInput';
import {
  createParagraphElement,
  pastePlainTextIntoEditable,
  placeCaretAtEnd,
  populateEditableRoot,
  serializeEditableRoot,
} from './paragraphEditable';
import './editor.css';
import './ArticleEditorForm.css';

export interface ArticleEditorFormProps {
  draftText: string;
  commitMessage: string;
  isDirty: boolean;
  showNumbers?: boolean;
  initialScrollRatio?: number;
  onScrollRatioChange?: (ratio: number) => void;
  onChangeDraft: (val: string) => void;
  onChangeCommitMessage: (val: string) => void;
  onPasteDetected?: () => void;
  onCancel: () => void;
  onSave: () => void;
}

/**
 * Full-viewport-height paragraph editor.
 * Shares the exact scroll stage, grid width, paragraph indentation, gap, and line numbers
 * of DocumentCanvas so switching between edit and review does not jump.
 */
export function ArticleEditorForm({
  draftText,
  commitMessage,
  isDirty,
  showNumbers = true,
  initialScrollRatio = 0,
  onScrollRatioChange,
  onChangeDraft,
  onChangeCommitMessage,
  onPasteDetected,
  onCancel,
  onSave,
}: ArticleEditorFormProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<HTMLDivElement | null>(null);
  const lastEmittedRef = useRef<string | null>(null);
  const isComposingRef = useRef(false);
  const hasRestoredScrollRef = useRef(false);
  const initialRatioRef = useRef(initialScrollRatio);
  const debounceTimerRef = useRef<number | null>(null);
  const paraCount = useMemo(() => {
    let count = 0;
    let hasNonWs = false;
    for (let i = 0; i < draftText.length; i += 1) {
      const code = draftText.charCodeAt(i);
      if (code === 10) {
        if (hasNonWs) {
          count += 1;
          hasNonWs = false;
        }
      } else if (code !== 13 && code !== 32 && code !== 9 && code !== 12288) {
        hasNonWs = true;
      }
    }
    if (hasNonWs) count += 1;
    return count;
  }, [draftText]);
  const charCount = draftText.trim().length;
  const isEmpty = charCount === 0;

  useEffect(() => {
    return () => {
      if (debounceTimerRef.current !== null) window.clearTimeout(debounceTimerRef.current);
    };
  }, []);

  useLayoutEffect(() => {
    const stage = stageRef.current;
    const editor = editorRef.current;
    if (!stage || !editor) return;

    if (lastEmittedRef.current !== draftText) {
      populateEditableRoot(editor, draftText);
      lastEmittedRef.current = draftText;
    }

    if (!hasRestoredScrollRef.current) {
      hasRestoredScrollRef.current = true;
      try {
        document.execCommand('defaultParagraphSeparator', false, 'p');
      } catch {
        // Ignore in browsers where defaultParagraphSeparator is unsupported.
      }
      const ratio = initialRatioRef.current;
      if (ratio > 0 && stage.scrollHeight > stage.clientHeight) {
        stage.scrollTop = Math.round((stage.scrollHeight - stage.clientHeight) * ratio);
      }
      editor.focus({ preventScroll: true });
    }
  }, [draftText]);

  const flushDomSync = () => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    const editor = editorRef.current;
    if (!editor || isComposingRef.current) return;
    if (editor.childElementCount === 0 && (editor.textContent ?? '').trim() === '') {
      editor.replaceChildren(createParagraphElement(''));
      placeCaretAtEnd(editor.firstElementChild as HTMLElement);
    }
    const next = serializeEditableRoot(editor);
    lastEmittedRef.current = next;
    if (next !== draftText) {
      onChangeDraft(next);
    }
  };

  const scheduleDomSync = () => {
    if (isComposingRef.current) return;
    // Fast immediate sync for short docs; debounce 120ms for large drafts (>20k chars) to eliminate keystroke lag.
    if (draftText.length < 20_000) {
      flushDomSync();
      return;
    }
    if (debounceTimerRef.current !== null) window.clearTimeout(debounceTimerRef.current);
    debounceTimerRef.current = window.setTimeout(flushDomSync, 120);
  };

  const handlePaste = (e: ClipboardEvent<HTMLDivElement>) => {
    const editor = editorRef.current;
    if (!editor) return;
    e.preventDefault();
    onPasteDetected?.();
    const plain = e.clipboardData?.getData('text/plain') ?? '';
    pastePlainTextIntoEditable(editor, plain);
    flushDomSync();
  };

  return (
    <div className="inkwash-full-editor-shell">
      <div
        ref={stageRef}
        className="inkwash-full-editor-stage"
        onScroll={(e) => {
          if (!onScrollRatioChange) return;
          const el = e.currentTarget;
          const maxScroll = el.scrollHeight - el.clientHeight;
          onScrollRatioChange(maxScroll > 0 ? el.scrollTop / maxScroll : 0);
        }}
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) {
            e.preventDefault();
            editorRef.current?.focus({ preventScroll: true });
          }
        }}
      >
        <div className="inkwash-full-editor-paper">
          <div
            ref={editorRef}
            className="inkwash-ce-doc"
            contentEditable
            suppressContentEditableWarning
            role="textbox"
            aria-multiline="true"
            aria-label="全文正文编辑"
            data-numbers={showNumbers ? 'true' : 'false'}
            data-empty={isEmpty ? 'true' : 'false'}
            data-placeholder="粘贴或输入待优化的中文文章（回车分段）…"
            onInput={(e) => {
              if (!e.nativeEvent.isComposing) scheduleDomSync();
            }}
            onBlur={flushDomSync}
            onCompositionStart={() => {
              isComposingRef.current = true;
            }}
            onCompositionEnd={() => {
              isComposingRef.current = false;
              flushDomSync();
            }}
            onPaste={handlePaste}
            onDrop={(e) => e.preventDefault()}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
                e.preventDefault();
                flushDomSync();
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
          <Button label="返回" size="sm" variant="ghost" onClick={onCancel} />
          <Button
            label="保存"
            tooltip="保存为新版本（Ctrl+S）"
            size="sm"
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
