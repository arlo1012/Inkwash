import { useState } from 'react';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Text } from '@astryxdesign/core/Text';
import { Button } from '@astryxdesign/core/Button';
import { Badge } from '@astryxdesign/core/Badge';
import { Card } from '@astryxdesign/core/Card';
import { TextInput } from '@astryxdesign/core/TextInput';
import type { ApprovalDecision, ToolCallRecord } from '@deai-studio/core';
import { TOOL_LABELS } from './toolLabels';

export interface ApprovalCardProps {
  pendingApproval: ToolCallRecord;
  onResolveApproval: (decision: ApprovalDecision) => void;
}

export function ApprovalCard({ pendingApproval, onResolveApproval }: ApprovalCardProps) {
  const [rejectNote, setRejectNote] = useState('');

  return (
    <div style={{ padding: '10px 14px', borderBottom: '1px solid var(--color-border-subtle)' }}>
      <Card padding={3}>
        <VStack gap={2} hAlign="stretch">
          <HStack gap={1.5} vAlign="center" hAlign="between">
            <Badge variant="warning" label="步进审批暂停" />
            <Text type="body" weight="semibold">
              {TOOL_LABELS[pendingApproval.name]}
            </Text>
          </HStack>
          <span className="deai-meta-text" style={{ wordBreak: 'break-word' }}>
            参数预览：{pendingApproval.argsJson.slice(0, 160)}
            {pendingApproval.argsJson.length > 160 ? '…' : ''}
          </span>
          <TextInput
            label="驳回意见（可选）"
            isLabelHidden
            placeholder="若要驳回，可补充指导意见（例如：第 4 段保留原对话）"
            value={rejectNote}
            onChange={setRejectNote}
          />
          <HStack gap={1.5} style={{ flexWrap: 'wrap' }}>
            <Button
              label="批准执行"
              variant="primary"
              onClick={() => {
                setRejectNote('');
                onResolveApproval({ approved: true });
              }}
            />
            <Button
              label="批准并切全自动"
              variant="secondary"
              onClick={() => {
                setRejectNote('');
                onResolveApproval({ approved: true, switchToAuto: true });
              }}
            />
            <Button
              label="驳回"
              variant="ghost"
              onClick={() => {
                const note = rejectNote.trim();
                setRejectNote('');
                onResolveApproval({ approved: false, ...(note ? { userNote: note } : {}) });
              }}
            />
          </HStack>
        </VStack>
      </Card>
    </div>
  );
}
