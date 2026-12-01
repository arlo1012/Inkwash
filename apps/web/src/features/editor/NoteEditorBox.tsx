import { useEffect, useRef, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { HStack } from '@astryxdesign/core/Layout';
import './NoteEditorBox.css';

export interface NoteEditorBoxProps {
  initialValue?: string;
  placeholder?: string;
  submitLabel?: string;
  autoFocus?: boolean;
  onSubmit: (value: string) => void;
  onCancel: () => void;
}

/** Compact note textarea used by margin balloons and the review side panel. */
export function NoteEditorBox({
  initialValue = '',
  placeholder = '写下评价或修改要求…（Ctrl+Enter 保存，Esc 取消）',
  submitLabel = '保存',
  autoFocus = true,
  onSubmit,
  onCancel,
}: NoteEditorBoxProps) {
  const [value, setValue] = useState(initialValue);
  const ref = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (!autoFocus) return;
    const el = ref.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    el.setSelectionRange(el.value.length, el.value.length);
  }, [autoFocus]);

  const submit = () => {
    if (value.trim()) onSubmit(value);
  };

  return (
    <div className="inkwash-note-editor" onClick={(e) => e.stopPropagation()}>
      <textarea
        ref={ref}
        className="inkwash-note-textarea"
        aria-label="批注内容"
        placeholder={placeholder}
        value={value}
        rows={3}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
            e.preventDefault();
            submit();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            onCancel();
          }
        }}
      />
      <HStack gap={1} hAlign="end">
        <Button label="取消" size="sm" variant="ghost" onClick={onCancel} />
        <Button
          label={submitLabel}
          size="sm"
          variant="primary"
          isDisabled={!value.trim()}
          onClick={submit}
        />
      </HStack>
    </div>
  );
}
