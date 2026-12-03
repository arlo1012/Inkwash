import { Avatar } from '@astryxdesign/core/Avatar';
import { Button } from '@astryxdesign/core/Button';
import { Dialog } from '@astryxdesign/core/Dialog';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Heading, Text } from '@astryxdesign/core/Text';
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
      padding={5}
    >
      <VStack gap={4}>
        <HStack gap={3} vAlign="center">
          <Avatar
            src={target.avatarUrl ?? undefined}
            name={target.name}
            size="md"
            tooltip={false}
          />
          <VStack gap={0.5}>
            <Heading level={4}>调整积分：{target.name}</Heading>
            <Text type="supporting" color="secondary">
              当前余额 {target.creditBalance.toLocaleString()} 积分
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
      </VStack>
    </Dialog>
  );
}
