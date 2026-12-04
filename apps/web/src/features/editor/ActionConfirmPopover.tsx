import { useState, type ReactNode } from 'react';
import { Popover, type PopoverTriggerRenderProps } from '@astryxdesign/core/Popover';

export interface ActionConfirmPopoverProps {
  title: string;
  description?: string;
  confirmLabel?: string;
  placement?: 'below' | 'above';
  alignment?: 'start' | 'end';
  disabled?: boolean;
  onConfirm: () => void;
  children: (triggerProps: PopoverTriggerRenderProps) => ReactNode;
}

export function ActionConfirmPopover({
  title,
  description,
  confirmLabel = '确认',
  placement = 'below',
  alignment = 'start',
  disabled = false,
  onConfirm,
  children,
}: ActionConfirmPopoverProps) {
  const [open, setOpen] = useState(false);
  const effectiveOpen = open && !disabled;

  return (
    <Popover
      label={title}
      placement={placement}
      alignment={alignment}
      padding={2}
      isOpen={effectiveOpen}
      onOpenChange={(next) => {
        if (!disabled) setOpen(next);
      }}
      isEnabled={!disabled}
      content={
        <div className="inkwash-confirm-popover">
          <div className="inkwash-confirm-title">{title}</div>
          {description && <div className="inkwash-confirm-desc">{description}</div>}
          <div className="inkwash-confirm-actions">
            <button type="button" className="inkwash-act" onClick={() => setOpen(false)}>
              取消
            </button>
            <button
              type="button"
              className="inkwash-act"
              data-tone="primary"
              onClick={() => {
                setOpen(false);
                onConfirm();
              }}
            >
              {confirmLabel}
            </button>
          </div>
        </div>
      }
    >
      {children}
    </Popover>
  );
}
