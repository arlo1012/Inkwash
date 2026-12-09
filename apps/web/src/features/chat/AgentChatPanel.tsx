import { memo, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowPathIcon,
  ArrowUpIcon,
  Bars3Icon,
  BoltIcon,
  CheckIcon,
  ClipboardDocumentIcon,
  ListBulletIcon,
  PencilIcon,
  PlusIcon,
  ShieldCheckIcon,
  SparklesIcon,
  StopIcon,
  TrashIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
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
import { ApprovalCard } from './ApprovalCard';
import { InkwashWelcome, ReasoningBlock, ToolCallGroup } from './AssistantParts';
import { sortedThreads, type ChatBook } from './chatThreads';
import { InkwashModelSelector } from './InkwashModelSelector';
import { SimpleMarkdown } from './SimpleMarkdown';
import { toThreadMessage, type NativeThreadPart } from './useInkwashChatRuntime';
import { useStableCallbacks } from '../../lib/useStableCallbacks';
import './AgentChatPanel.css';

export interface AgentChatPanelProps {
  turns: ChatTurn[];
  book: ChatBook;
  hasActiveDocument?: boolean;
  isRunning: boolean;
  isBusy: boolean;
  policy: InkwashPolicyConfig;
  executionMode: AgentExecutionMode;
  activeProfile: ProviderProfile;
  profiles: ProviderProfile[];
  pendingApproval: ToolCallRecord | null;
  draft: string;
  onDraftChange: (value: string) => void;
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

const AgentChatPanelInner = memo(function AgentChatPanelInner(props: AgentChatPanelProps) {
  const {
    turns,
    book,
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
    isHistoryOpen,
    onCloseHistory,
    getOriginalText,
    onSendMessage,
    onRerun,
    onStop,
    onNewThread,
    onSwitchThread,
    onRenameThread,
    onDeleteThread,
    onSelectModel,
    onChangeProfileParameters,
    onOpenProviderSettings,
    onOpenPolicySettings,
    onToggleExecutionMode,
    onInspectRevisionDiff,
    onResolveApproval,
  } = props;
  const hasActiveDocument = props.hasActiveDocument ?? true;
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const taRef = useRef<HTMLTextAreaElement | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameVal, setRenameVal] = useState('');

  const lastAssistantId = useMemo(() => {
    const last = turns.at(-1);
    return last?.role === 'assistant' ? last.id : null;
  }, [turns]);

  const toolsById = useMemo(() => {
    const map = new Map<string, ToolCallRecord>();
    for (const t of turns) for (const tc of t.toolCalls) map.set(tc.id, tc);
    return map;
  }, [turns]);

  const threads = useMemo(() => sortedThreads(book), [book]);

  useEffect(() => {
    if (!focusToken) return;
    requestAnimationFrame(() => {
      const ta = taRef.current;
      if (!ta) return;
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
    });
  }, [focusToken]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 140;
    if (nearBottom || isRunning) {
      el.scrollTop = el.scrollHeight;
    }
  }, [turns, isRunning]);

  const hasContext = contextNums.length > 0;
  const contextLabel = hasContext ? formatParagraphRanges(mergeParagraphNumbers(contextNums)) : '';
  const canSend = hasActiveDocument && !isRunning && draft.trim().length > 0;

  const submitPrompt = (text: string) => {
    const clean = text.trim();
    if (!clean || isRunning || !hasActiveDocument) return;
    onDraftChange('');
    onSendMessage(clean);
  };

  const quickActions = hasContext
    ? [
        {
          label: '精修所选',
          icon: SparklesIcon,
          prompt:
            '请针对所选段落去除异味并自然润色：保留情节、人物、专名与数字，只改表达，改完后复检。',
        },
        {
          label: '解释问题',
          icon: ListBulletIcon,
          prompt:
            '请先读取所选段落，说明它们为什么读起来有生硬感或异味，给出具体修改思路，先不要动手修改。',
        },
      ]
    : [
        {
          label: '检测',
          icon: BoltIcon,
          prompt: '请先调用 scan_article 对当前正文做完整检测，并按当前模式给我下一步建议。',
        },
        {
          label: '自动处理',
          icon: SparklesIcon,
          prompt: `请严格按照当前模式（${policy.inkwashMode}）与档位（${policy.targetLevel}）执行多轮检测与优化，每轮反馈结果并复检直到达标。`,
        },
        {
          label: '核对硬伤',
          icon: ShieldCheckIcon,
          prompt:
            '请读取当前文章并重点核查时段锚点、第三人称旁白引号、专名数字与说话人归属硬伤；只修真实硬伤不顺手润色，修后复检确认。',
        },
      ];

  if (isHistoryOpen) {
    return (
      <div className="iw-chat-root iw-chat-history">
        <div className="iw-chat-history-head">
          <button
            type="button"
            className="iw-chat-outline-btn"
            disabled={isRunning}
            onClick={() => {
              onNewThread();
              onCloseHistory();
            }}
          >
            <PlusIcon className="iw-ico-xs" />
            新建对话
          </button>
          <button type="button" className="iw-chat-ghost-btn" onClick={onCloseHistory}>
            返回
          </button>
        </div>
        <div className="iw-chat-history-list">
          {threads.map((t) => {
            const active = t.id === book.activeThreadId;
            return (
              <div key={t.id} className="iw-chat-thread-row" data-active={active ? 'true' : 'false'}>
                {renamingId === t.id ? (
                  <form
                    className="iw-chat-rename-form"
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (renameVal.trim()) onRenameThread(t.id, renameVal.trim());
                      setRenamingId(null);
                    }}
                  >
                    <input
                      value={renameVal}
                      onChange={(e) => setRenameVal(e.target.value)}
                      autoFocus
                      onBlur={() => setRenamingId(null)}
                    />
                  </form>
                ) : (
                  <button
                    type="button"
                    className="iw-chat-thread-btn iw-truncate"
                    disabled={isRunning}
                    onClick={() => {
                      onSwitchThread(t.id);
                      onCloseHistory();
                    }}
                  >
                    {t.title || '新对话'}
                  </button>
                )}
                <div className="iw-chat-thread-ops">
                  <button
                    type="button"
                    className="iw-chat-icon-btn"
                    title="重命名"
                    onClick={() => {
                      setRenamingId(t.id);
                      setRenameVal(t.title || '');
                    }}
                  >
                    <PencilIcon className="iw-ico-xs" />
                  </button>
                  <button
                    type="button"
                    className="iw-chat-icon-btn"
                    title="删除对话"
                    disabled={isRunning && active}
                    onClick={() => onDeleteThread(t.id)}
                  >
                    <TrashIcon className="iw-ico-xs" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <div className="iw-chat-root">
      <div ref={scrollRef} className="iw-chat-scroll">
        {turns.length === 0 ? (
          <InkwashWelcome policy={policy} onOpenPolicySettings={onOpenPolicySettings} />
        ) : (
          turns.map((turn, idx) => {
            const msg = toThreadMessage(turn, isRunning && turn.id === lastAssistantId);
            if (turn.role === 'user') {
              return (
                <div key={turn.id} className="iw-msg iw-msg-user">
                  <div className="iw-msg-bubble">{turn.content}</div>
                </div>
              );
            }
            const parts = Array.isArray(msg.content) ? msg.content : [];
            const prevUser = idx > 0 && turns[idx - 1]?.role === 'user' ? turns[idx - 1] : null;
            const grouped: Array<
              | { kind: 'single'; part: NativeThreadPart; key: string }
              | { kind: 'tools'; parts: Array<Extract<NativeThreadPart, { type: 'tool-call' }>>; key: string }
            > = [];
            for (let pIdx = 0; pIdx < parts.length; pIdx += 1) {
              const part = parts[pIdx]!;
              if (part.type === 'tool-call') {
                const prev = grouped.at(-1);
                if (prev?.kind === 'tools') {
                  prev.parts.push(part);
                } else {
                  grouped.push({ kind: 'tools', parts: [part], key: `tg_${part.toolCallId}` });
                }
              } else {
                grouped.push({ kind: 'single', part, key: part.id ?? `${part.type}_${pIdx}` });
              }
            }
            return (
              <div key={turn.id} className="iw-msg iw-msg-assistant">
                {grouped.map((entry) => {
                  if (entry.kind === 'tools') {
                    return (
                      <ToolCallGroup
                        key={entry.key}
                        parts={entry.parts}
                        toolsById={toolsById}
                        onInspectRevisionDiff={onInspectRevisionDiff}
                      />
                    );
                  }
                  const { part } = entry;
                  if (part.type === 'reasoning') {
                    return <ReasoningBlock key={entry.key} part={part} />;
                  }
                  if (part.type === 'text') {
                    return <SimpleMarkdown key={entry.key} text={part.text} />;
                  }
                  return null;
                })}
                {turn.error && <div className="iw-msg-error">{turn.error}</div>}
                {turn.linkedRevisionIds.length > 0 && (
                  <div className="iw-msg-revs">
                    <span>本轮产生 {turn.linkedRevisionIds.length} 个新版本：</span>
                    {turn.linkedRevisionIds.map((rid, i) => (
                      <button
                        key={rid}
                        type="button"
                        className="iw-chat-outline-btn"
                        onClick={() => onInspectRevisionDiff(rid)}
                      >
                        {turn.linkedRevisionIds.length > 1 ? `查看改动 ${i + 1}` : '查看改动'}
                      </button>
                    ))}
                  </div>
                )}
                {!isRunning && (
                  <div className="iw-msg-actions">
                    {turn.content.trim() && (
                      <button
                        type="button"
                        className="iw-chat-icon-btn"
                        title="复制回复"
                        onClick={() => {
                          void navigator.clipboard?.writeText(turn.content);
                          setCopiedId(turn.id);
                          window.setTimeout(() => setCopiedId(null), 1500);
                        }}
                      >
                        {copiedId === turn.id ? (
                          <CheckIcon className="iw-ico-xs" />
                        ) : (
                          <ClipboardDocumentIcon className="iw-ico-xs" />
                        )}
                      </button>
                    )}
                    {prevUser && (
                      <button
                        type="button"
                        className="iw-chat-icon-btn"
                        title="重新生成"
                        onClick={() => onRerun(turns.slice(0, idx - 1), prevUser.content)}
                      >
                        <ArrowPathIcon className="iw-ico-xs" />
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      <div className="iw-chat-footer">
        {pendingApproval && (
          <ApprovalCard
            pendingApproval={pendingApproval}
            getOriginalText={getOriginalText}
            onResolveApproval={onResolveApproval}
          />
        )}
        {hasContext && (
          <div className="iw-chat-ctx-chip">
            <span className="iw-truncate" title="发送时会附带这些段落，并限制助手只修改它们">
              附带所选 {contextLabel}（{contextNums.length} 段）· 仅允许修改这些段落
            </span>
            <button type="button" className="iw-chat-icon-btn" aria-label="移除附带段落" onClick={onClearContext}>
              <XMarkIcon className="iw-ico-xs" />
            </button>
          </div>
        )}
        <div className="iw-chat-quick">
          {quickActions.map((a) => (
            <button
              key={a.label}
              type="button"
              className="iw-chat-pill"
              disabled={!hasActiveDocument || isRunning || (isBusy && !hasContext)}
              onClick={() => submitPrompt(a.prompt)}
            >
              <a.icon className="iw-ico-xs" />
              {a.label}
            </button>
          ))}
        </div>

        <div className="iw-composer">
          <textarea
            ref={taRef}
            className="iw-composer-ta"
            rows={2}
            value={draft}
            disabled={!hasActiveDocument}
            placeholder={
              !hasActiveDocument
                ? '先打开一个文稿…'
                : hasContext
                  ? `针对 ${contextLabel} 输入要求…`
                  : isBusy && !isRunning
                    ? '引擎任务进行中…'
                    : '输入优化要求…'
            }
            onChange={(e) => onDraftChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submitPrompt(draft);
              }
            }}
          />
          <div className="iw-composer-bar">
            <div className="iw-composer-left">
              <InkwashModelSelector
                profiles={profiles}
                activeProfile={activeProfile}
                onSelect={onSelectModel}
                onChangeEffort={onChangeProfileParameters}
                onManageProviders={onOpenProviderSettings}
              />
              <button
                type="button"
                className="iw-chat-ghost-btn"
                title={
                  executionMode === 'auto'
                    ? '助手改稿无需确认；点击切换为逐步审批'
                    : '每次改稿前都需你批准；点击切换为自动执行'
                }
                onClick={() => onToggleExecutionMode(executionMode === 'auto' ? 'step' : 'auto')}
              >
                <Bars3Icon className="iw-ico-xs" />
                {executionMode === 'auto' ? '自动执行' : '逐步审批'}
              </button>
            </div>
            {isRunning ? (
              <button type="button" className="iw-send-btn iw-stop-btn" title="停止生成" onClick={onStop}>
                <StopIcon className="iw-ico-sm" />
              </button>
            ) : (
              <button
                type="button"
                className="iw-send-btn"
                disabled={!canSend}
                title="发送"
                onClick={() => submitPrompt(draft)}
              >
                <ArrowUpIcon className="iw-ico-sm" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
});

export function AgentChatPanel(props: AgentChatPanelProps) {
  return <AgentChatPanelInner {...useStableCallbacks(props)} />;
}
