import { Avatar } from '@astryxdesign/core/Avatar';
import { Button } from '@astryxdesign/core/Button';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { HStack, Layout, LayoutContent, LayoutFooter, VStack } from '@astryxdesign/core/Layout';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import type { AdminUserItem } from '@inkwash/core';

export interface UserCreditDialogProps {
  target: AdminUserItem;
  delta: string;
  note: string;
  saving: boolean;
  onDeltaChange: (v: string) => void;
  onNoteChange: (v: string) => void;
  onClose: () => void;
  onSubmit: () => void;
}

export function UserCreditDialog({
  target,
  delta,
  note,
  saving,
  onDeltaChange,
  onNoteChange,
  onClose,
  onSubmit,
}: UserCreditDialogProps) {
  return (
    <Dialog
      isOpen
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
            title={`调整积分：${target.name}`}
            subtitle={`当前余额 ${target.creditBalance.toLocaleString()} 积分`}
            hasDivider
            onOpenChange={(open) => {
              if (!open) onClose();
            }}
          />
        }
        content={
          <LayoutContent padding={4}>
            <VStack gap={4}>
              <HStack gap={3} vAlign="center">
                <Avatar
                  src={target.avatarUrl ?? undefined}
                  name={target.name}
                  size="md"
                  tooltip={false}
                />
                <VStack gap={0.5}>
                  <Text type="body" weight="semibold">
                    {target.name}
                  </Text>
                  <Text type="supporting" color="secondary">
                    {target.email ?? target.username ?? target.id}
                  </Text>
                </VStack>
              </HStack>

              <TextInput
                label="调整数量"
                placeholder="正数增加，负数扣减（例如 100 或 -50）"
                value={delta}
                onChange={onDeltaChange}
              />
              <TextInput
                label="备注说明"
                placeholder="例如：活动赠送 / 人工补发"
                value={note}
                onChange={onNoteChange}
              />
            </VStack>
          </LayoutContent>
        }
        footer={
          <LayoutFooter hasDivider padding={3}>
            <HStack hAlign="end" gap={2}>
              <Button label="取消" variant="secondary" onClick={onClose} />
              <Button
                label={saving ? '提交中…' : '确认调账'}
                variant="primary"
                isLoading={saving}
                isDisabled={saving}
                onClick={onSubmit}
              />
            </HStack>
          </LayoutFooter>
        }
      />
    </Dialog>
  );
}
