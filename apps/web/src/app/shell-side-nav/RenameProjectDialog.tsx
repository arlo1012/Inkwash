import { useState } from 'react';
import { HStack, Layout, LayoutContent, LayoutFooter, VStack } from '@astryxdesign/core/Layout';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Button } from '@astryxdesign/core/Button';
import { TextInput } from '@astryxdesign/core/TextInput';

export interface RenameProjectDialogProps {
  project: { id: string; title: string } | null;
  onClose: () => void;
  onConfirm: (projectId: string, nextTitle: string) => void;
}

export function RenameProjectDialog({ project, onClose, onConfirm }: RenameProjectDialogProps) {
  const [title, setTitle] = useState(project?.title ?? '');
  const [trackedId, setTrackedId] = useState<string | null>(project?.id ?? null);

  if ((project?.id ?? null) !== trackedId) {
    setTrackedId(project?.id ?? null);
    setTitle(project?.title ?? '');
  }

  return (
    <Dialog
      isOpen={Boolean(project)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      purpose="form"
      width={440}
      maxHeight="calc(100dvh - 2rem)"
      padding={0}
    >
      <Layout
        header={
          <DialogHeader
            title="重命名文稿"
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
                label="文稿标题"
                value={title}
                onChange={setTitle}
                placeholder="输入新的文稿名称"
              />
            </VStack>
          </LayoutContent>
        }
        footer={
          <LayoutFooter hasDivider padding={3}>
            <HStack gap={2} hAlign="end">
              <Button label="取消" variant="secondary" onClick={onClose} />
              <Button
                label="保存"
                variant="primary"
                isDisabled={!title.trim()}
                onClick={() => {
                  if (project && title.trim()) {
                    onConfirm(project.id, title.trim());
                    onClose();
                  }
                }}
              />
            </HStack>
          </LayoutFooter>
        }
      />
    </Dialog>
  );
}
