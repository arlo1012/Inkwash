import type { ReactNode } from 'react';
import {
  ChatBubbleBottomCenterTextIcon,
  RectangleStackIcon,
  SparklesIcon,
  TrashIcon,
  ViewColumnsIcon,
} from '@heroicons/react/24/outline';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack } from '@astryxdesign/core/Layout';
import { Text } from '@astryxdesign/core/Text';

export type RightInspectorTab = 'review' | 'chat';

export interface RightInspectorPaneProps {
  showReviewTab: boolean;
  activeTab: RightInspectorTab;
  isSplitView: boolean;
  canSplitView: boolean;
  annotationCount: number;
  hasActiveReviewTask: boolean;
  isAgentRunning: boolean;
  hasChatTurns: boolean;
  onSelectTab: (tab: RightInspectorTab) => void;
  onToggleSplitView: () => void;
  onClearChat: () => void;
  reviewContent: ReactNode;
  chatContent: ReactNode;
}

export function RightInspectorPane({
  showReviewTab,
  activeTab,
  isSplitView,
  canSplitView,
  annotationCount,
  hasActiveReviewTask,
  isAgentRunning,
  hasChatTurns,
  onSelectTab,
  onToggleSplitView,
  onClearChat,
  reviewContent,
  chatContent,
}: RightInspectorPaneProps) {
  const effectiveSplit = showReviewTab && isSplitView && canSplitView;
  const effectiveTab: RightInspectorTab = showReviewTab ? activeTab : 'chat';

  return (
    <div className="deai-inspector-shell">
      {/* Unified 52px Sidebar Header */}
      <div className="deai-pane-topbar deai-inspector-topbar">
        {showReviewTab ? (
          effectiveSplit ? (
            <HStack gap={2} vAlign="center" style={{ minWidth: 0 }}>
              <Icon icon={ViewColumnsIcon} size="sm" />
              <Text type="body" weight="semibold">
                审阅与 AI 助手
              </Text>
              {annotationCount > 0 && (
                <span className="deai-tab-count">{annotationCount}</span>
              )}
            </HStack>
          ) : (
            <div className="deai-segmented-tabs" role="tablist" aria-label="右侧工作栏切换">
              <button
                type="button"
                role="tab"
                aria-selected={effectiveTab === 'review'}
                className="deai-seg-tab"
                data-active={effectiveTab === 'review' ? 'true' : 'false'}
                onClick={() => onSelectTab('review')}
              >
                <Icon icon={ChatBubbleBottomCenterTextIcon} size="sm" />
                <span>审阅</span>
                {(annotationCount > 0 || hasActiveReviewTask) && (
                  <span className="deai-tab-count">
                    {annotationCount > 0 ? annotationCount : '·'}
                  </span>
                )}
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={effectiveTab === 'chat'}
                className="deai-seg-tab"
                data-active={effectiveTab === 'chat' ? 'true' : 'false'}
                onClick={() => onSelectTab('chat')}
              >
                <Icon icon={SparklesIcon} size="sm" />
                <span>AI 助手</span>
                {isAgentRunning && <span className="deai-running-dot" aria-label="执行中" />}
              </button>
            </div>
          )
        ) : (
          <HStack gap={1.5} vAlign="center" style={{ minWidth: 0 }}>
            <Icon icon={SparklesIcon} size="sm" />
            <Text type="body" weight="semibold">
              AI 助手
            </Text>
          </HStack>
        )}

        <HStack gap={1} vAlign="center" style={{ flexShrink: 0 }}>
          {showReviewTab && canSplitView && (
            <IconButton
              label={effectiveSplit ? '合并为单栏标签' : '并排同时显示批注与助手'}
              tooltip={effectiveSplit ? '切换回单栏标签' : '并排显示批注与助手'}
              size="sm"
              variant="ghost"
              icon={<Icon icon={effectiveSplit ? RectangleStackIcon : ViewColumnsIcon} size="sm" />}
              onClick={onToggleSplitView}
            />
          )}

          {(effectiveSplit || effectiveTab === 'chat') && hasChatTurns && (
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
        </HStack>
      </div>

      {/* Body: Either single-tab pane OR clean dual-column split pane */}
      {effectiveSplit ? (
        <div className="deai-inspector-split-body">
          <div className="deai-inspector-split-col">
            <div className="deai-inspector-col-label">
              <span>批注与问题</span>
              {annotationCount > 0 && <span className="deai-meta-text">{annotationCount} 处</span>}
            </div>
            {reviewContent}
          </div>
          <div className="deai-inspector-split-col deai-inspector-split-chat">
            <div className="deai-inspector-col-label">
              <span>AI 助手</span>
              {isAgentRunning && <span className="deai-meta-text">执行中…</span>}
            </div>
            {chatContent}
          </div>
        </div>
      ) : (
        <div className="deai-inspector-single-body">
          {/* Keep both panes mounted so drafts survive tab switches (E03). */}
          {showReviewTab && (
            <div className="deai-inspector-tabpane" hidden={effectiveTab !== 'review'}>
              {reviewContent}
            </div>
          )}
          <div className="deai-inspector-tabpane" hidden={effectiveTab !== 'chat'}>
            {chatContent}
          </div>
        </div>
      )}
    </div>
  );
}
