import type { ReactNode } from 'react';
import { SparklesIcon, TrashIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack } from '@astryxdesign/core/Layout';
import { Text } from '@astryxdesign/core/Text';

export interface RightInspectorPaneProps {
  isAgentRunning: boolean;
  hasChatTurns: boolean;
  onClearChat: () => void;
  onClose: () => void;
  children: ReactNode;
}

/**
 * Right sidebar: the AI assistant only. Review items (AI issues and author notes) live in
 * the document's page margin, so there is no duplicate review list here.
 */
export function RightInspectorPane({
  isAgentRunning,
  hasChatTurns,
  onClearChat,
  onClose,
  children,
}: RightInspectorPaneProps) {
  return (
    <div className="deai-inspector-shell">
      <div className="deai-pane-topbar deai-inspector-topbar">
        <HStack gap={1.5} vAlign="center" style={{ minWidth: 0 }}>
          <Icon icon={SparklesIcon} size="sm" />
          <Text type="body" weight="semibold">
            AI 助手
          </Text>
          {isAgentRunning && <span className="deai-running-dot" aria-label="执行中" />}
        </HStack>

        <HStack gap={0.5} vAlign="center" style={{ flexShrink: 0 }}>
          {hasChatTurns && (
            <IconButton
              label="清空对话"
              tooltip="清空对话"
              size="sm"
              variant="ghost"
              icon={<Icon icon={TrashIcon} size="sm" />}
              isDisabled={isAgentRunning}
              onClick={onClearChat}
            />
          )}
          <span className="deai-desktop-only">
            <IconButton
              label="收起助手"
              tooltip="收起助手"
              size="sm"
              variant="ghost"
              icon={<Icon icon={XMarkIcon} size="sm" />}
              onClick={onClose}
            />
          </span>
        </HStack>
      </div>

      <div className="deai-inspector-single-body">
        <div className="deai-inspector-tabpane">{children}</div>
      </div>
    </div>
  );
}
