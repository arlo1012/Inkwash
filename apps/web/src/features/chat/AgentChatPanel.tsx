import { useState } from 'react';
import {
  ShieldCheckIcon,
  SparklesIcon,
  TrashIcon,
  WrenchScrewdriverIcon,
} from '@heroicons/react/24/outline';
import { Button } from '@astryxdesign/core/Button';
import { DropdownMenu } from '@astryxdesign/core/DropdownMenu';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Text } from '@astryxdesign/core/Text';
import {
  ChatComposer,
  ChatComposerInput,
  ChatLayout,
  ChatMessageList,
  ChatSystemMessage,
} from '@astryxdesign/core/Chat';
import {
  DEAI_MODES,
  DEAI_TARGET_LEVELS,
  type AgentExecutionMode,
  type ApprovalDecision,
  type ChatTurn,
  type DeaiPolicyConfig,
  type ProviderProfile,
  type ToolCallRecord,
} from '@deai-studio/core';
import { ApprovalCard } from './ApprovalCard';
import { ChatTurnItem } from './ChatTurnItem';

export interface AgentChatPanelProps {
  turns: ChatTurn[];
  isRunning: boolean;
  policy: DeaiPolicyConfig;
  executionMode: AgentExecutionMode;
  activeProfile: ProviderProfile;
  profiles: ProviderProfile[];
  pendingApproval: ToolCallRecord | null;
  hideHeader?: boolean;
  onSendMessage: (message: string) => void;
  onStop: () => void;
  onClearChat: () => void;
  onSelectProfile: (profileId: string) => void;
  onSelectModel: (modelId: string) => void;
  onOpenProviderSettings: () => void;
  onOpenPolicySettings: () => void;
  onToggleExecutionMode: (mode: AgentExecutionMode) => void;
  onInspectRevisionDiff: (revisionId: string) => void;
  onResolveApproval: (decision: ApprovalDecision) => void;
}

export function AgentChatPanel({
  turns,
  isRunning,
  policy,
  executionMode,
  activeProfile,
  profiles,
  pendingApproval,
  hideHeader = false,
  onSendMessage,
  onStop,
  onClearChat,
  onSelectProfile,
  onSelectModel,
  onOpenProviderSettings,
  onOpenPolicySettings,
  onToggleExecutionMode,
  onInspectRevisionDiff,
  onResolveApproval,
}: AgentChatPanelProps) {
  const [composerValue, setComposerValue] = useState('');

  const submitPrompt = (text: string) => {
    const clean = text.trim();
    if (!clean || isRunning) return;
    setComposerValue('');
    onSendMessage(clean);
  };

  const shortProviderName =
    activeProfile.name.length > 10 ? `${activeProfile.name.slice(0, 10)}…` : activeProfile.name;
  const shortModelName =
    activeProfile.model.length > 18
      ? `${activeProfile.model.slice(0, 18)}…`
      : activeProfile.model;

  const modelQuickItems =
    activeProfile.availableModels.length > 1
      ? [
          { type: 'divider' as const },
          ...activeProfile.availableModels.slice(0, 6).map((m) => ({
            label: `${m.id === activeProfile.model ? '✓ ' : '　 '}切换模型：${m.label}`,
            onClick: () => onSelectModel(m.id),
          })),
        ]
      : [];

  return (
    <VStack gap={0} style={{ flex: 1, minHeight: 0, width: '100%' }}>
      {/* Unified 52px Pane Header (hidden when hosted inside RightInspectorPane) */}
      {!hideHeader && (
        <div className="deai-pane-topbar">
          <HStack gap={1.5} vAlign="center" style={{ minWidth: 0 }}>
            <Icon icon={SparklesIcon} size="sm" />
            <Text type="body" weight="semibold">
              AI 协作助手
            </Text>
          </HStack>

          {turns.length > 0 && (
            <IconButton
              label="清空对话"
              tooltip="清空对话"
              size="sm"
              variant="ghost"
              icon={<Icon icon={TrashIcon} size="sm" />}
              isDisabled={isRunning}
              onClick={onClearChat}
            />
          )}
        </div>
      )}

      {pendingApproval && (
        <ApprovalCard pendingApproval={pendingApproval} onResolveApproval={onResolveApproval} />
      )}

      <ChatLayout
        style={{ flex: 1, minHeight: 0 }}
        composer={
          <VStack gap={1.5} style={{ width: '100%' }}>
            <HStack gap={1} style={{ flexWrap: 'wrap', paddingInline: 4 }}>
              <Button
                label="体检诊断"
                size="sm"
                variant="secondary"
                icon={<Icon icon={SparklesIcon} size="sm" />}
                isDisabled={isRunning}
                onClick={() =>
                  submitPrompt('请先调用 scan_article 对当前正文做完整检测，并按当前模式给我下一步建议。')
                }
              />
              <Button
                label="自动优化"
                size="sm"
                variant="secondary"
                icon={<Icon icon={WrenchScrewdriverIcon} size="sm" />}
                isDisabled={isRunning}
                onClick={() =>
                  submitPrompt(
                    `请严格按照当前模式（${policy.deaiMode}）与档位（${policy.targetLevel}）执行多轮检测与去味优化，每轮反馈结果并复检直到达标。`,
                  )
                }
              />
              <Button
                label="核对硬伤"
                size="sm"
                variant="secondary"
                icon={<Icon icon={ShieldCheckIcon} size="sm" />}
                isDisabled={isRunning}
                onClick={() =>
                  submitPrompt(
                    '请读取当前文章并重点核查时段锚点、第三人称旁白引号、专名数字与说话人归属硬伤；只修真实硬伤不顺手润色，修后复检确认。',
                  )
                }
              />
            </HStack>

            <ChatComposer
              value={composerValue}
              onChange={setComposerValue}
              onSubmit={submitPrompt}
              onStop={onStop}
              isStopShown={isRunning}
              placeholder="输入优化要求，或点击上方快捷指令…"
              input={<ChatComposerInput />}
              footerActions={
                <HStack gap={1} vAlign="center" style={{ flexWrap: 'wrap' }}>
                  <DropdownMenu
                    button={{
                      label: `${shortProviderName} · ${shortModelName}`,
                      variant: 'ghost',
                      size: 'sm',
                    }}
                    items={[
                      ...profiles.map((p) => ({
                        label: `${p.id === activeProfile.id ? '✓ ' : '　 '}${p.name} · ${p.model}`,
                        onClick: () => onSelectProfile(p.id),
                      })),
                      ...modelQuickItems,
                      { type: 'divider' as const },
                      {
                        label: `管理多个模型供应商（当前 ${profiles.length} 个）…`,
                        onClick: onOpenProviderSettings,
                      },
                    ]}
                  />
                  <Button
                    label={executionMode === 'auto' ? '自动闭环' : '步进审批'}
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      onToggleExecutionMode(executionMode === 'auto' ? 'step' : 'auto')
                    }
                  />
                </HStack>
              }
            />
          </VStack>
        }
      >
        {turns.length === 0 ? (
          <div className="deai-chat-empty-state">
            <Text type="body" weight="semibold">
              我可以帮你检测并优化当前文稿
            </Text>
            <Text type="body" color="secondary">
              点击下方快捷指令开始，或在左侧正文勾选指定段落发给我定点精修。
            </Text>
            <button
              type="button"
              className="deai-subtle-link"
              onClick={onOpenPolicySettings}
            >
              当前策略：{DEAI_MODES[policy.deaiMode].shortLabel} ·{' '}
              {DEAI_TARGET_LEVELS[policy.targetLevel].shortLabel}（点击调整）
            </button>
          </div>
        ) : (
          <ChatMessageList>
            <ChatSystemMessage variant="divider">模型配置仅保存在本地浏览器</ChatSystemMessage>
            {turns.map((turn) => (
              <ChatTurnItem
                key={turn.id}
                turn={turn}
                modelName={`${activeProfile.name} · ${activeProfile.model}`}
                onInspectRevisionDiff={onInspectRevisionDiff}
              />
            ))}
          </ChatMessageList>
        )}
      </ChatLayout>
    </VStack>
  );
}
