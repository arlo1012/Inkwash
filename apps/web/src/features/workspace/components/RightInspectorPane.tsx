import type { ReactNode } from 'react';
import {
  ChatBubbleLeftRightIcon,
  PencilSquareIcon,
  SparklesIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import { Toolbar } from '@astryxdesign/core/Toolbar';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack } from '@astryxdesign/core/Layout';
import { Text } from '@astryxdesign/core/Text';
import './RightInspectorPane.css';

export interface RightInspectorPaneProps {
  isAgentRunning: boolean;
  /** Title of the open conversation. */
  threadTitle: string;
  threadCount: number;
  isHistoryOpen: boolean;
  onToggleHistory: () => void;
  onNewThread: () => void;
  onClose: () => void;
  children: ReactNode;
}

/**
 * Right sidebar: the AI assistant only. Review items (AI issues and author notes) live in
 * the document's page margin, so there is no duplicate review list here.
 */
export function RightInspectorPane({
  isAgentRunning,
  threadTitle,
  threadCount,
  isHistoryOpen,
  onToggleHistory,
  onNewThread,
  onClose,
  children,
}: RightInspectorPaneProps) {
  return (
    <div className="inkwash-inspector-shell">
      <Toolbar
        label="助手标题栏"
        className="inkwash-pane-topbar"
        startContent={
          <HStack gap={1.5} vAlign="center" style={{ minWidth: 0, flex: 1 }}>
            <Icon icon={SparklesIcon} size="sm" />
            <Text type="body" weight="semibold" style={{ flexShrink: 0 }}>
              助手
            </Text>
            {isAgentRunning && <StatusDot variant="accent" label="执行中" isPulsing />}
            {!isHistoryOpen && (
              <span className="inkwash-inspector-thread-title" title={threadTitle}>
                {threadTitle}
              </span>
            )}
          </HStack>
        }
        endContent={
          <HStack gap={0.5} vAlign="center" style={{ flexShrink: 0 }}>
            <IconButton
              label="新对话"
              tooltip="新对话"
              size="sm"
              variant="ghost"
              icon={<Icon icon={PencilSquareIcon} size="sm" />}
              isDisabled={isAgentRunning}
              onClick={onNewThread}
            />
            <IconButton
              label={isHistoryOpen ? '返回当前对话' : `历史对话（${threadCount}）`}
              tooltip={isHistoryOpen ? '返回当前对话' : `历史对话（${threadCount}）`}
              size="sm"
              variant={isHistoryOpen ? 'secondary' : 'ghost'}
              icon={<Icon icon={ChatBubbleLeftRightIcon} size="sm" />}
              onClick={onToggleHistory}
            />
            <span className="inkwash-desktop-only">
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
        }
      />

      <div className="inkwash-inspector-single-body">
        <div className="inkwash-inspector-tabpane">{children}</div>
      </div>
    </div>
  );
}
