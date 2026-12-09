import { useState, type FC } from 'react';
import {
  ArrowsRightLeftIcon,
  CheckCircleIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  ExclamationCircleIcon,
  SparklesIcon,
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
  const sec = Math.max(0.1, (end - timing.startedAt) / 1000);
  return `${sec.toFixed(1)}s`;
}

export const ReasoningBlock: FC<{
  part: Extract<NativeThreadPart, { type: 'reasoning' }>;
}> = ({ part }) => {
  const isRunning = part.status?.type === 'running';
  const [open, setOpen] = useState(isRunning);
  const dur = formatDuration(part.timing);
  return (
    <div className="iw-chat-fold" data-running={isRunning ? 'true' : 'false'}>
      <button type="button" className="iw-chat-fold-trigger" onClick={() => setOpen((v) => !v)}>
        {open ? <ChevronDownIcon className="iw-ico-xs" /> : <ChevronRightIcon className="iw-ico-xs" />}
        <SparklesIcon className="iw-ico-xs" />
        <span>{isRunning ? '思考中…' : '思考过程'}</span>
        {dur && <span className="iw-chat-muted">{dur}</span>}
      </button>
      {open && <pre className="iw-chat-reasoning-body">{part.text}</pre>}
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
          {open ? <ChevronDownIcon className="iw-ico-xs" /> : <ChevronRightIcon className="iw-ico-xs" />}
          {status === 'succeeded' ? (
            <CheckCircleIcon className="iw-ico-xs iw-status-ok" />
          ) : status === 'failed' || status === 'rejected' ? (
            <ExclamationCircleIcon className="iw-ico-xs iw-status-err" />
          ) : (
            <ClockIcon className="iw-ico-xs iw-status-run" />
          )}
          <span className="iw-chat-tool-name">{label}</span>
          {record?.summary && <span className="iw-chat-tool-summary iw-truncate">{record.summary}</span>}
          {dur && <span className="iw-chat-muted">{dur}</span>}
        </button>
        {record?.createdRevisionId && (
          <button
            type="button"
            className="iw-chat-ghost-btn"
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
