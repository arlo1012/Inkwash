import { memo, useEffect, useMemo, useRef, type FC } from 'react';
import { AssistantRuntimeProvider, useAui, useAuiState } from '@assistant-ui/react';
import {
  ListChecksIcon,
  ShieldCheckIcon,
  SparklesIcon,
  WandSparklesIcon,
  XIcon,
} from 'lucide-react';
import {
  formatParagraphRanges,
  mergeParagraphNumbers,
  type AgentExecutionMode,
  type ApprovalDecision,
  type ChatTurn,
  type InkwashPolicyConfig,
  type ProviderProfile,
  type ToolCallRecord,
} from '@inkwash/core';
import { Thread } from '@/components/assistant-ui/elements/thread.aui';
import { ThreadList } from '@/components/assistant-ui/elements/thread-list.aui';
import { Button } from '@/components/ui/button';
import { TooltipProvider } from '@/components/ui/tooltip';
import { ApprovalCard } from './ApprovalCard';
import {
  AssistantMessageFooter,
  ChatTurnLookupContext,
  InkwashToolFallback,
  InkwashWelcome,
  type ChatTurnLookup,
} from './AssistantParts';
import type { ChatBook } from './chatThreads';
import { InkwashModelSelector } from './InkwashModelSelector';
import { useInkwashChatRuntime } from './useInkwashChatRuntime';
import { useStableCallbacks } from '../../lib/useStableCallbacks';

export interface AgentChatPanelProps {
  turns: ChatTurn[];
  /** Every conversation for the open document. */
  book: ChatBook;
  hasActiveDocument?: boolean;
  isRunning: boolean;
  isBusy: boolean;
  policy: InkwashPolicyConfig;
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
  isHistoryOpen: boolean;
  onCloseHistory: () => void;
  getOriginalText: (from: number, to: number) => string;
  onSendMessage: (message: string) => void;
  onRerun: (baseTurns: ChatTurn[], userText: string) => void;
  onStop: () => void;
  onNewThread: () => void;
  onSwitchThread: (threadId: string) => void;
  onRenameThread: (threadId: string, title: string) => void;
  onDeleteThread: (threadId: string) => void;
  onSelectModel: (profileId: string, modelId: string) => void;
  onChangeProfileParameters: (profileId: string, parameters: ProviderProfile['parameters']) => void;
  onOpenProviderSettings: () => void;
  onOpenPolicySettings: () => void;
  onToggleExecutionMode: (mode: AgentExecutionMode) => void;
  onInspectRevisionDiff: (revisionId: string) => void;
  onResolveApproval: (decision: ApprovalDecision) => void;
}

/**
 * Keeps the assistant-ui composer and the parent's draft in sync: the parent can prefill
 * (「问助手」) and focus it, and typed text survives the panel being unmounted.
 */
const ComposerBridge: FC<{
  draft: string;
  focusToken: number;
  onDraftChange: (v: string) => void;
}> = ({ draft, focusToken, onDraftChange }) => {
  const aui = useAui();
  const text = useAuiState((s) => s.composer.text);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  /** Text we pushed into the composer and are waiting to see reflected back; null = in sync. */
  const pendingRef = useRef<string | null>(null);

  // Parent → composer: only on mount (restore) and on an explicit prefill (focusToken).
  useEffect(() => {
    const want = draftRef.current;
    if (want === aui.composer().getState().text) return;
    pendingRef.current = want;
    aui.composer().setText(want);
  }, [aui, focusToken]);

  // Composer → parent: ignore stale values until our own push has landed.
  useEffect(() => {
    if (pendingRef.current !== null) {
      if (text !== pendingRef.current) return;
      pendingRef.current = null;
    }
    if (text !== draftRef.current) onDraftChange(text);
  }, [onDraftChange, text]);

  return null;
};

const AgentChatPanelInner = memo(function AgentChatPanelInner(props: AgentChatPanelProps) {
  const {
    turns,
    book,
    isRunning,
    isBusy,
    policy,
    draft,
    onDraftChange,
    contextNums,
    focusToken,
    isHistoryOpen,
    onCloseHistory,
    onSendMessage,
    onStop,
    onOpenPolicySettings,
    onInspectRevisionDiff,
  } = props;
  const hasActiveDocument = props.hasActiveDocument ?? true;
  const rootRef = useRef<HTMLDivElement | null>(null);

  const runtime = useInkwashChatRuntime({
    turns,
    book,
    isRunning,
    isSendDisabled: isRunning || !hasActiveDocument,
    onSend: onSendMessage,
    onRerun: props.onRerun,
    onCancel: onStop,
    onNewThread: props.onNewThread,
    onSwitchThread: props.onSwitchThread,
    onRenameThread: props.onRenameThread,
    onDeleteThread: props.onDeleteThread,
  });

  const lookup = useMemo<ChatTurnLookup>(() => {
    const turnsById = new Map<string, ChatTurn>();
    const toolsById = new Map<string, ToolCallRecord>();
    for (const t of turns) {
      turnsById.set(t.id, t);
      for (const tc of t.toolCalls) toolsById.set(tc.id, tc);
    }
    return { turnsById, toolsById, policy, onInspectRevisionDiff, onOpenPolicySettings };
  }, [onInspectRevisionDiff, onOpenPolicySettings, policy, turns]);

  // Picking or creating a conversation in the history list returns to the thread.
  const activeThreadId = book.activeThreadId;
  const lastThreadId = useRef(activeThreadId);
  useEffect(() => {
    if (lastThreadId.current === activeThreadId) return;
    lastThreadId.current = activeThreadId;
    if (isHistoryOpen) onCloseHistory();
  }, [activeThreadId, isHistoryOpen, onCloseHistory]);

  useEffect(() => {
    if (!focusToken) return;
    requestAnimationFrame(() => {
      const ta = rootRef.current?.querySelector<HTMLTextAreaElement>('textarea');
      if (!ta) return;
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
    });
  }, [focusToken]);

  const hasContext = contextNums.length > 0;
  const contextLabel = hasContext ? formatParagraphRanges(mergeParagraphNumbers(contextNums)) : '';

  // Slots for the official Thread; stable identities so the thread does not remount.
  const latest = useRef({ props, hasContext, contextLabel });
  latest.current = { props, hasContext, contextLabel };
  const components = useMemo(
    () => ({
      Welcome: InkwashWelcome,
      ToolFallback: InkwashToolFallback,
      AssistantMessageFooter,
      FooterExtra: () => <FooterExtra get={() => latest.current} />,
      ComposerExtra: () => <ComposerExtra get={() => latest.current} />,
    }),
    [],
  );

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ChatTurnLookupContext.Provider value={lookup}>
        <TooltipProvider delayDuration={300}>
          <div
            ref={rootRef}
            className="aui-root tw:flex tw:min-h-0 tw:w-full tw:flex-1 tw:flex-col"
          >
            <ComposerBridge draft={draft} focusToken={focusToken} onDraftChange={onDraftChange} />
            {isHistoryOpen ? (
              <div className="tw:flex tw:min-h-0 tw:flex-1 tw:flex-col tw:overflow-y-auto tw:p-3">
                <ThreadList />
              </div>
            ) : (
              <Thread
                components={components}
                autoFocus={false}
                placeholder={
                  !hasActiveDocument
                    ? '请先从左侧选择或打开一个文稿…'
                    : hasContext
                      ? `对 ${contextLabel} 提出要求…`
                      : isBusy && !isRunning
                        ? '引擎任务进行中…'
                        : '输入优化要求，或点上方快捷指令（Enter 发送，Shift+Enter 换行）'
                }
              />
            )}
          </div>
        </TooltipProvider>
      </ChatTurnLookupContext.Provider>
    </AssistantRuntimeProvider>
  );
});

/** Memoized: typing elsewhere or selecting paragraphs does not re-render the chat. */
export function AgentChatPanel(props: AgentChatPanelProps) {
  return <AgentChatPanelInner {...useStableCallbacks(props)} />;
}

type SlotState = { props: AgentChatPanelProps; hasContext: boolean; contextLabel: string };

/** Approval card, attached-paragraph chip and quick actions, docked above the composer. */
const FooterExtra: FC<{ get: () => SlotState }> = ({ get }) => {
  // Re-render with the thread so the latest props are read.
  useAuiState((s) => s.thread.isRunning);
  const { props, hasContext, contextLabel } = get();
  const { pendingApproval, isRunning, isBusy, contextNums, policy } = props;
  const hasActiveDocument = props.hasActiveDocument ?? true;

  const submit = (prompt: string) => {
    if (isRunning || !hasActiveDocument) return;
    props.onDraftChange('');
    props.onSendMessage(prompt);
  };

  const quickActions = hasContext
    ? [
        {
          label: '精修所选',
          icon: WandSparklesIcon,
          prompt:
            '请针对所选段落去除异味并自然润色：保留情节、人物、专名与数字，只改表达，改完后复检。',
        },
        {
          label: '解释问题',
          icon: SparklesIcon,
          prompt:
            '请先读取所选段落，说明它们为什么读起来有生硬感或异味，给出具体修改思路，先不要动手修改。',
        },
      ]
    : [
        {
          label: '检测',
          icon: SparklesIcon,
          prompt: '请先调用 scan_article 对当前正文做完整检测，并按当前模式给我下一步建议。',
        },
        {
          label: '自动处理',
          icon: WandSparklesIcon,
          prompt: `请严格按照当前模式（${policy.inkwashMode}）与档位（${policy.targetLevel}）执行多轮检测与优化，每轮反馈结果并复检直到达标。`,
        },
        {
          label: '核对硬伤',
          icon: ShieldCheckIcon,
          prompt:
            '请读取当前文章并重点核查时段锚点、第三人称旁白引号、专名数字与说话人归属硬伤；只修真实硬伤不顺手润色，修后复检确认。',
        },
      ];

  return (
    <div className="tw:flex tw:flex-col tw:gap-2">
      {pendingApproval && (
        <ApprovalCard
          pendingApproval={pendingApproval}
          getOriginalText={props.getOriginalText}
          onResolveApproval={props.onResolveApproval}
        />
      )}
      {hasContext && (
        <div className="tw:bg-muted tw:text-foreground tw:flex tw:items-center tw:justify-between tw:gap-2 tw:rounded-lg tw:px-3 tw:py-1.5 tw:text-xs">
          <span
            className="tw:min-w-0 tw:truncate"
            title="发送时会附带这些段落，并限制助手只修改它们"
          >
            附带所选 {contextLabel}（{contextNums.length} 段）· 仅允许修改这些段落
          </span>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="移除附带段落"
            onClick={props.onClearContext}
          >
            <XIcon />
          </Button>
        </div>
      )}
      <div className="tw:flex tw:flex-wrap tw:gap-1.5">
        {quickActions.map((a) => (
          <Button
            key={a.label}
            variant="outline"
            size="xs"
            className="tw:rounded-full tw:px-2.5"
            disabled={!hasActiveDocument || isRunning || (isBusy && !hasContext)}
            onClick={() => submit(a.prompt)}
          >
            <a.icon />
            {a.label}
          </Button>
        ))}
      </div>
    </div>
  );
};

/** Model + reasoning effort (official ModelSelector) and the approval-mode toggle. */
const ComposerExtra: FC<{ get: () => SlotState }> = ({ get }) => {
  useAuiState((s) => s.thread.isRunning);
  const { props } = get();
  const auto = props.executionMode === 'auto';
  return (
    <div className="tw:flex tw:min-w-0 tw:items-center tw:gap-1">
      <InkwashModelSelector
        profiles={props.profiles}
        activeProfile={props.activeProfile}
        onSelect={props.onSelectModel}
        onChangeEffort={props.onChangeProfileParameters}
        onManageProviders={props.onOpenProviderSettings}
      />
      <Button
        variant="ghost"
        size="sm"
        className="tw:text-muted-foreground tw:px-2"
        title={
          auto
            ? '助手改稿无需确认；点击切换为逐步审批（立即生效）'
            : '每次改稿前都需你批准；点击切换为自动执行（立即生效）'
        }
        onClick={() => props.onToggleExecutionMode(auto ? 'step' : 'auto')}
      >
        <ListChecksIcon />
        {auto ? '自动执行' : '逐步审批'}
      </Button>
    </div>
  );
};
