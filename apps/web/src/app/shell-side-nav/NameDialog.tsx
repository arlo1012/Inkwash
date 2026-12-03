import { useState } from 'react';
import { HStack, Layout, LayoutContent, LayoutFooter, VStack } from '@astryxdesign/core/Layout';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Button } from '@astryxdesign/core/Button';
import { TextInput } from '@astryxdesign/core/TextInput';

export interface NameDialogRequest {
  /** Changes whenever a new request opens the dialog. */
  key: string;
  title: string;
  label: string;
  initialValue: string;
  confirmLabel?: string;
  onConfirm: (value: string) => void;
}

/** Small "enter a name" dialog (create / rename a project group). */
export function NameDialog({
  request,
  onClose,
}: {
  request: NameDialogRequest | null;
  onClose: () => void;
}) {
  const [value, setValue] = useState(request?.initialValue ?? '');
  const [trackedKey, setTrackedKey] = useState<string | null>(request?.key ?? null);

  if ((request?.key ?? null) !== trackedKey) {
    setTrackedKey(request?.key ?? null);
    setValue(request?.initialValue ?? '');
  }

  const submit = () => {
    if (!request || !value.trim()) return;
    request.onConfirm(value.trim());
    onClose();
  };

  return (
    <Dialog
      isOpen={Boolean(request)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      purpose="form"
      width={400}
      maxHeight="calc(100dvh - 2rem)"
      padding={0}
    >
      <Layout
        header={
          <DialogHeader
            title={request?.title ?? ''}
            hasDivider
            onOpenChange={(open) => {
              if (!open) onClose();
            }}
          />
        }
        content={
          <LayoutContent padding={4}>
            <VStack gap={3} hAlign="stretch">
              <TextInput
                label={request?.label ?? '名称'}
                value={value}
                onChange={setValue}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') submit();
                }}
              />
            </VStack>
          </LayoutContent>
        }
        footer={
          <LayoutFooter hasDivider padding={3}>
            <HStack gap={2} hAlign="end">
              <Button label="取消" variant="secondary" onClick={onClose} />
              <Button
                label={request?.confirmLabel ?? '保存'}
                variant="primary"
                isDisabled={!value.trim()}
                onClick={submit}
              />
            </HStack>
          </LayoutFooter>
        }
      />
    </Dialog>
  );
}
