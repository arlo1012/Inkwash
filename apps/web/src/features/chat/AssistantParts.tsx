import { useState, type FC } from 'react';
import {
  ArrowsRightLeftIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ExclamationCircleIcon,
  LightBulbIcon,
} from '@heroicons/react/24/outline';
import {
  INKWASH_MODES,
  INKWASH_TARGET_LEVELS,
  type InkwashPolicyConfig,
  type ToolCallRecord,
} from '@inkwash/core';
import { TOOL_LABELS } from './toolLabels';
import type { NativeThreadPart } from './useInkwashChatRuntime';

function formatDuration(timing?: { startedAt: number; completedAt?: number }): string | null {
  if (!timing) return null;
  const end = timing.completedAt ?? Date.now();
  const sec = (end - timing.startedAt) / 1000;
  if (sec < 1) return '<1s';
  return sec < 10 ? `${sec.toFixed(1)}s` : `${Math.round(sec)}s`;
}

export const ReasoningBlock: FC<{
  part: Extract<NativeThreadPart, { type: 'reasoning' }>;
}> = ({ part }) => {
  const isRunning = part.status?.type === 'running';
  const [open, setOpen] = useState(isRunning);
  const dur = formatDuration(part.timing);
  const label = isRunning ? '思考中…' : dur ? `已思考 ${dur}` : '思考过程';
  return (
    <div className="iw-chat-fold" data-running={isRunning ? 'true' : 'false'}>
      <button type="button" className="iw-chat-fold-trigger" onClick={() => setOpen((v) => !v)}>
        <LightBulbIcon className="iw-ico-xs iw-chat-fold-ico" />
        <span className="iw-chat-fold-label">{label}</span>
        {open ? (
          <ChevronDownIcon className="iw-ico-xxs iw-chat-chev" />
        ) : (
          <ChevronRightIcon className="iw-ico-xxs iw-chat-chev" />
        )}
      </button>
      {open && <div className="iw-chat-reasoning-body">{part.text}</div>}
    </div>
  );
};

export const ToolCallBlock: FC<{
  part: Extract<NativeThreadPart, { type: 'tool-call' }>;
  record?: ToolCallRecord;
  onInspectRevisionDiff: (revisionId: string) => void;
}> = ({ part, record, onInspectRevisionDiff }) => {
  const [open, setOpen] = useState(false);
  const label = TOOL_LABELS[part.toolName] ?? part.toolName;
  const status = record?.status ?? (part.result !== undefined ? (part.isError ? 'failed' : 'succeeded') : 'running');
  const dur = formatDuration(part.timing);

  return (
    <div className="iw-chat-tool" data-status={status}>
      <div className="iw-chat-tool-head">
        <button type="button" className="iw-chat-tool-trigger" onClick={() => setOpen((v) => !v)}>
          {status === 'succeeded' ? (
            <CheckIcon className="iw-ico-xs iw-status-ok" />
          ) : status === 'failed' || status === 'rejected' ? (
            <ExclamationCircleIcon className="iw-ico-xs iw-status-err" />
          ) : (
            <span className="inkwash-act-spin iw-status-run" aria-hidden />
          )}
          <span className="iw-chat-tool-name">{label}</span>
          {record?.summary && <span className="iw-chat-tool-summary iw-truncate">{record.summary}</span>}
          {dur && <span className="iw-chat-muted">{dur}</span>}
          {open ? (
            <ChevronDownIcon className="iw-ico-xxs iw-chat-chev" />
          ) : (
            <ChevronRightIcon className="iw-ico-xxs iw-chat-chev" />
          )}
        </button>
        {record?.createdRevisionId && (
          <button
            type="button"
            className="iw-chat-diff-link"
            onClick={() => onInspectRevisionDiff(record.createdRevisionId!)}
          >
            <ArrowsRightLeftIcon className="iw-ico-xs" />
            查看对比
          </button>
        )}
      </div>
      {open && (
        <div className="iw-chat-tool-body">
          {part.argsText && part.argsText !== '{}' && (
            <details>
              <summary>参数</summary>
              <pre>{part.argsText}</pre>
            </details>
          )}
          {part.result && <pre className="iw-chat-tool-res">{part.result}</pre>}
        </div>
      )}
    </div>
  );
};

export const ToolCallGroup: FC<{
  parts: Array<Extract<NativeThreadPart, { type: 'tool-call' }>>;
  toolsById: Map<string, ToolCallRecord>;
  onInspectRevisionDiff: (revisionId: string) => void;
}> = ({ parts, toolsById, onInspectRevisionDiff }) => {
  const hasRunning = parts.some((p) => {
    const rec = toolsById.get(p.toolCallId);
    const st = rec?.status ?? (p.result !== undefined ? (p.isError ? 'failed' : 'succeeded') : 'running');
    return st === 'running' || st === 'awaiting_approval';
  });
  const [open, setOpen] = useState(hasRunning);

  if (parts.length === 1) {
    const p = parts[0]!;
    return (
      <ToolCallBlock
        part={p}
        record={toolsById.get(p.toolCallId)}
        onInspectRevisionDiff={onInspectRevisionDiff}
      />
    );
  }

  return (
    <div className="iw-chat-tool-group">
      <button type="button" className="iw-chat-fold-trigger" onClick={() => setOpen((v) => !v)}>
        <span className="iw-chat-fold-label">
          {hasRunning ? `正在执行 ${parts.length} 项操作` : `已执行 ${parts.length} 项操作`}
        </span>
        {open ? (
          <ChevronDownIcon className="iw-ico-xxs iw-chat-chev" />
        ) : (
          <ChevronRightIcon className="iw-ico-xxs iw-chat-chev" />
        )}
      </button>
      {open && (
        <div className="iw-chat-tool-group-list">
          {parts.map((p) => (
            <ToolCallBlock
              key={p.toolCallId}
              part={p}
              record={toolsById.get(p.toolCallId)}
              onInspectRevisionDiff={onInspectRevisionDiff}
            />
          ))}
        </div>
      )}
    </div>
  );
};

export const InkwashWelcome: FC<{
  policy: InkwashPolicyConfig;
  onOpenPolicySettings: () => void;
}> = ({ policy, onOpenPolicySettings }) => (
  <div className="iw-chat-welcome">
    <p className="iw-chat-welcome-title">文稿助手</p>
    <p className="iw-chat-welcome-sub">选中段落可定向修改，或直接发送指令。</p>
    <button type="button" className="iw-chat-link-btn" onClick={onOpenPolicySettings} title="点击调整策略">
      {INKWASH_MODES[policy.inkwashMode].shortLabel} · {INKWASH_TARGET_LEVELS[policy.targetLevel].shortLabel}
    </button>
  </div>
);
