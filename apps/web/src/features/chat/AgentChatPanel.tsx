import { useEffect, useRef } from 'react';
import {
  ShieldCheckIcon,
  SparklesIcon,
  WrenchScrewdriverIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import { Button } from '@astryxdesign/core/Button';
import { DropdownMenu } from '@astryxdesign/core/DropdownMenu';
import { Icon } from '@astryxdesign/core/Icon';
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
  formatParagraphRanges,
  mergeParagraphNumbers,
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
  isBusy: boolean;
  policy: DeaiPolicyConfig;
  executionMode: AgentExecutionMode;
  activeProfile: ProviderProfile;
  profiles: ProviderProfile[];
  pendingApproval: ToolCallRecord | null;
  /** Composer draft is owned by the parent so it survives tab switches (E03). */
  draft: string;
  onDraftChange: (value: string) => void;
  /** Paragraph numbers attached as context to the next message. */
  contextNums: number[];
  onClearContext: () => void;
  focusToken: number;
  getOriginalText: (from: number, to: number) => string;
  onSendMessage: (message: string) => void;
  onStop: () => void;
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
  isBusy,
  policy,
  executionMode,
  activeProfile,
  profiles,
  pendingApproval,
  draft,
  onDraftChange,
  contextNums,
  onClearContext,
  focusToken,
  getOriginalText,
  onSendMessage,
  onStop,
  onSelectProfile,
  onSelectModel,
  onOpenProviderSettings,
  onOpenPolicySettings,
  onToggleExecutionMode,
  onInspectRevisionDiff,
  onResolveApproval,
}: AgentChatPanelProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!focusToken) return;
    requestAnimationFrame(() => {
      const ta = rootRef.current?.querySelector<HTMLTextAreaElement>('textarea');
      if (!ta) return;
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
    });
  }, [focusToken]);

  const submitPrompt = (text: string) => {
    const clean = text.trim();
    if (!clean || isRunning) return;
    onDraftChange('');
    onSendMessage(clean);
  };

  const shortProviderName =
    activeProfile.name.length > 10 ? `${activeProfile.name.slice(0, 10)}…` : activeProfile.name;
  const shortModelName =
    activeProfile.model.length > 18 ? `${activeProfile.model.slice(0, 18)}…` : activeProfile.model;

  const modelQuickItems =
    activeProfile.availableModels.length > 1
      ? [
          { type: 'divider' as const },
          ...activeProfile.availableModels.slice(0, 8).map((m) => ({
            label: `${m.id === activeProfile.model ? '✓ ' : '　 '}${m.label}`,
            onClick: () => onSelectModel(m.id),
          })),
        ]
      : [];

  const hasContext = contextNums.length > 0;
  const contextLabel = hasContext ? formatParagraphRanges(mergeParagraphNumbers(contextNums)) : '';

  const quickActions = hasContext
    ? [
        {
          label: '精修所选',
          icon: WrenchScrewdriverIcon,
          prompt: '请针对所选段落去除 AI 味：保留情节、人物、专名与数字，只改表达，改完后复检。',
        },
        {
          label: '解释问题',
          icon: SparklesIcon,
          prompt:
            '请先读取所选段落，说明它们为什么读起来像 AI 写的，给出具体修改思路，先不要动手修改。',
        },
      ]
    : [
        {
          label: '体检诊断',
          icon: SparklesIcon,
          prompt: '请先调用 scan_article 对当前正文做完整检测，并按当前模式给我下一步建议。',
        },
        {
          label: '自动优化',
          icon: WrenchScrewdriverIcon,
          prompt: `请严格按照当前模式（${policy.deaiMode}）与档位（${policy.targetLevel}）执行多轮检测与去味优化，每轮反馈结果并复检直到达标。`,
        },
        {
          label: '核对硬伤',
          icon: ShieldCheckIcon,
          prompt:
            '请读取当前文章并重点核查时段锚点、第三人称旁白引号、专名数字与说话人归属硬伤；只修真实硬伤不顺手润色，修后复检确认。',
        },
      ];

  return (
    <div ref={rootRef} className="deai-chat-root">
      <ChatLayout
        style={{ flex: 1, minHeight: 0 }}
        composer={
          <VStack gap={1.5} style={{ width: '100%' }}>
            {pendingApproval && (
              <ApprovalCard
                pendingApproval={pendingApproval}
                getOriginalText={getOriginalText}
                onResolveApproval={onResolveApproval}
              />
            )}
            {hasContext && (
              <div
                className="deai-chat-context-chip"
                title="发送时会附带这些段落，并限制助手只修改它们"
              >
                <span>
                  附带所选 {contextLabel}（{contextNums.length} 段）· 仅允许修改这些段落
                </span>
                <button type="button" aria-label="移除附带段落" onClick={onClearContext}>
                  <Icon icon={XMarkIcon} size="sm" />
                </button>
              </div>
            )}
            <HStack gap={1} style={{ flexWrap: 'wrap', paddingInline: 4 }}>
              {quickActions.map((a) => (
                <Button
                  key={a.label}
                  label={a.label}
                  size="sm"
                  variant="secondary"
                  icon={<Icon icon={a.icon} size="sm" />}
                  isDisabled={isRunning || (isBusy && !hasContext)}
                  onClick={() => submitPrompt(a.prompt)}
                />
              ))}
            </HStack>
            <ChatComposer
              value={draft}
              onChange={onDraftChange}
              onSubmit={submitPrompt}
              onStop={onStop}
              isStopShown={isRunning}
              placeholder={
                hasContext ? `对 ${contextLabel} 提出要求…` : '输入优化要求，或点击上方快捷指令…'
              }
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
                        label: `管理模型供应商（当前 ${profiles.length} 个）…`,
                        onClick: onOpenProviderSettings,
                      },
                    ]}
                  />
                  <Button
                    label={executionMode === 'auto' ? '自动执行' : '逐步审批'}
                    size="sm"
                    variant="ghost"
                    tooltip={
                      executionMode === 'auto'
                        ? '助手改稿无需确认；点击切换为逐步审批（立即生效）'
                        : '每次改稿前都需你批准；点击切换为自动执行（立即生效）'
                    }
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
              在正文中选中文字或段落后点「问助手」，我会只针对这些段落工作；也可以直接用下方快捷指令处理全文。
            </Text>
            <button type="button" className="deai-subtle-link" onClick={onOpenPolicySettings}>
              当前策略：{DEAI_MODES[policy.deaiMode].shortLabel} ·{' '}
              {DEAI_TARGET_LEVELS[policy.targetLevel].shortLabel}（点击调整）
            </button>
          </div>
        ) : (
          <ChatMessageList>
            <ChatSystemMessage variant="divider">
              模型配置与密钥仅保存在本地浏览器
            </ChatSystemMessage>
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
    </div>
  );
}
