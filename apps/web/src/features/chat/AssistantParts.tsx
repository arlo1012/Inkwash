import { createContext, useContext, type FC } from 'react';
import { useAuiState, type ToolCallMessagePartComponent } from '@assistant-ui/react';
import { GitCompareArrowsIcon } from 'lucide-react';
import {
  INKWASH_MODES,
  INKWASH_TARGET_LEVELS,
  type ChatTurn,
  type InkwashPolicyConfig,
  type ToolCallRecord,
} from '@inkwash/core';
import { ToolFallback } from '@/components/assistant-ui/elements/tool-fallback.aui';
import { Button } from '@/components/ui/button';
import { TOOL_LABELS } from './toolLabels';

/** Gives the official components access to our records (tool results, linked versions). */
export interface ChatTurnLookup {
  turnsById: ReadonlyMap<string, ChatTurn>;
  toolsById: ReadonlyMap<string, ToolCallRecord>;
  policy: InkwashPolicyConfig;
  onInspectRevisionDiff: (revisionId: string) => void;
  onOpenPolicySettings: () => void;
}

export const ChatTurnLookupContext = createContext<ChatTurnLookup | null>(null);

function useLookup(): ChatTurnLookup {
  const ctx = useContext(ChatTurnLookupContext);
  if (!ctx) throw new Error('ChatTurnLookupContext missing');
  return ctx;
}

/** Official ToolFallback primitives with concise Chinese labels, status, and inline revision jump. */
export const InkwashToolFallback: ToolCallMessagePartComponent = (props) => {
  const { toolsById, onInspectRevisionDiff } = useLookup();
  const record = toolsById.get(props.toolCallId);
  const label = TOOL_LABELS[props.toolName as ToolCallRecord['name']] ?? props.toolName;
  const statusOverride =
    record?.status === 'awaiting_approval'
      ? ('awaiting_approval' as const)
      : record?.status === 'rejected'
        ? ('rejected' as const)
        : undefined;

  return (
    <ToolFallback.Root>
      <div className="tw:flex tw:min-w-0 tw:items-center tw:gap-1.5">
        <ToolFallback.Trigger
          toolName={label}
          summary={record?.summary}
          status={props.status}
          statusOverride={statusOverride}
          isError={props.isError}
          responseDeliveryStatus={props.responseDeliveryStatus}
          className="tw:flex-1"
        />
        {record?.createdRevisionId && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="tw:text-muted-foreground tw:hover:text-foreground tw:h-6 tw:shrink-0 tw:px-1.5 tw:text-xs"
            onClick={() => onInspectRevisionDiff(record.createdRevisionId!)}
          >
            <GitCompareArrowsIcon className="tw:size-3" />
            查看对比
          </Button>
        )}
      </div>
      <ToolFallback.Content>
        <ToolFallback.Error status={props.status} />
        <ToolFallback.Args argsText={props.argsText} />
        <ToolFallback.Result result={props.result as unknown} />
      </ToolFallback.Content>
    </ToolFallback.Root>
  );
};

/** Under each assistant message: the versions this turn created. */
export const AssistantMessageFooter: FC = () => {
  const id = useAuiState((s) => s.message.id);
  const { turnsById, onInspectRevisionDiff } = useLookup();
  const ids = turnsById.get(id)?.linkedRevisionIds ?? [];
  if (ids.length === 0) return null;
  return (
    <div className="tw:mt-2 tw:flex tw:flex-wrap tw:items-center tw:gap-1 tw:text-xs">
      <span className="tw:text-muted-foreground">本轮产生 {ids.length} 个新版本：</span>
      {ids.map((rid, i) => (
        <Button key={rid} variant="outline" size="xs" onClick={() => onInspectRevisionDiff(rid)}>
          {ids.length > 1 ? `查看改动 ${i + 1}` : '查看改动'}
        </Button>
      ))}
    </div>
  );
};

export const InkwashWelcome: FC = () => {
  const { policy, onOpenPolicySettings } = useLookup();
  return (
    <div className="tw:mb-6 tw:flex tw:flex-col tw:gap-2 tw:px-2">
      <p className="tw:text-foreground tw:text-lg tw:font-semibold">我可以帮你检测并优化当前文稿</p>
      <p className="tw:text-muted-foreground tw:text-sm tw:leading-relaxed">
        在正文中选中文字或段落后点「问助手」，我会只针对这些段落工作；也可以直接用下方快捷指令处理全文。
      </p>
      <Button
        variant="link"
        size="sm"
        className="tw:text-muted-foreground tw:h-auto tw:self-start tw:px-0"
        onClick={onOpenPolicySettings}
      >
        当前策略：{INKWASH_MODES[policy.inkwashMode].shortLabel} ·{' '}
        {INKWASH_TARGET_LEVELS[policy.targetLevel].shortLabel}（点击调整）
      </Button>
    </div>
  );
};
