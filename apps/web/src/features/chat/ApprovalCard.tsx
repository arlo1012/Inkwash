import { useMemo, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import type { ApprovalDecision, ToolCallRecord } from '@inkwash/core';
import { TOOL_LABELS } from './toolLabels';
import './ApprovalCard.css';

export interface ApprovalCardProps {
  pendingApproval: ToolCallRecord;
  /** Returns the current text of paragraphs `from..to` (1-based) for before/after preview. */
  getOriginalText: (from: number, to: number) => string;
  onResolveApproval: (decision: ApprovalDecision) => void;
}

interface PreviewBlock {
  label: string;
  before?: string;
  after?: string;
  note?: string;
}

function buildPreview(
  call: ToolCallRecord,
  getOriginalText: ApprovalCardProps['getOriginalText'],
): PreviewBlock[] {
  let args: Record<string, unknown> = {};
  try {
    args = JSON.parse(call.argsJson || '{}') as Record<string, unknown>;
  } catch {
    return [{ label: '参数', note: call.argsJson }];
  }
  if (call.name === 'replace_snippets' && Array.isArray(args.edits)) {
    return (args.edits as Array<{ paragraph?: number; oldText?: string; newText?: string }>).map(
      (edit, idx) => {
        const paragraph = Number(edit.paragraph ?? 0);
        const newText = String(edit.newText ?? '');
        return {
          label: paragraph > 0 ? `第 ${paragraph} 段 · 替换 #${idx + 1}` : `替换 #${idx + 1}`,
          before: String(edit.oldText ?? ''),
          after: newText === '' ? '（删除该片段）' : newText,
          ...(idx === 0 && typeof args.summary === 'string' && args.summary.trim()
            ? { note: args.summary.trim() }
            : {}),
        };
      },
    );
  }
  if (call.name === 'revert_paragraphs' && Array.isArray(args.paragraphs)) {
    const nums = (args.paragraphs as unknown[])
      .map((n) => Number(n))
      .filter((n) => Number.isSafeInteger(n) && n >= 1)
      .sort((a, b) => a - b);
    return [
      {
        label: nums.length ? `复原第 ${nums.join('、')} 段` : '按段复原历史版本',
        before: nums.length ? nums.map((n) => `[P${n}] ${getOriginalText(n, n)}`).join('\n\n') : '',
        note: [
          typeof args.summary === 'string' && args.summary.trim() ? args.summary.trim() : null,
          typeof args.targetRevisionId === 'string' && args.targetRevisionId.trim()
            ? `目标版本：${args.targetRevisionId.trim()}`
            : '目标版本：自动匹配最近更优/改前祖先版本',
        ]
          .filter(Boolean)
          .join('；'),
      },
    ];
  }
  if (call.name === 'patch_paragraphs' && Array.isArray(args.patches)) {
    return (args.patches as Array<{ from?: number; to?: number; newText?: string }>).map((p) => {
      const from = Number(p.from ?? 0);
      const to = Number(p.to ?? p.from ?? 0);
      return {
        label: from === to ? `第 ${from} 段` : `第 ${from}–${to} 段`,
        before: from > 0 ? getOriginalText(from, to) : '',
        after: String(p.newText ?? ''),
      };
    });
  }
  if (call.name === 'replace_article') {
    return [
      {
        label: '全篇替换',
        after: typeof args.content === 'string' ? args.content : '',
        note: typeof args.summary === 'string' ? args.summary : undefined,
      },
    ];
  }
  if (call.name === 'run_inkwash_patch' && Array.isArray(args.segments)) {
    return (
      args.segments as Array<{
        from?: number;
        to?: number;
        repairNotes?: string;
        sourceReference?: string;
      }>
    ).map((s) => {
      const from = Number(s.from ?? 0);
      const to = Number(s.to ?? s.from ?? 0);
      const noteParts: string[] = [];
      if (typeof s.repairNotes === 'string' && s.repairNotes.trim()) {
        noteParts.push(`保真要点：${s.repairNotes.trim()}`);
      }
      if (typeof s.sourceReference === 'string' && s.sourceReference.trim()) {
        noteParts.push(`已附带保真参考（${s.sourceReference.trim().length} 字）`);
      }
      return {
        label: from === to ? `第 ${from} 段` : `第 ${from}–${to} 段`,
        before: getOriginalText(from, to),
        ...(noteParts.length ? { note: noteParts.join('；') } : {}),
      };
    });
  }
  if (call.name === 'run_inkwash_rewrite') {
    return [
      {
        label: '整章精修',
        note:
          `${args.force ? '强制改写；' : ''}${typeof args.reason === 'string' ? args.reason : ''}` ||
          '对全文调用精修引擎',
      },
    ];
  }
  return [{ label: '参数', note: JSON.stringify(args, null, 2) }];
}

/** Step-mode approval with a full, readable preview of what will change (A09). */
export function ApprovalCard({
  pendingApproval,
  getOriginalText,
  onResolveApproval,
}: ApprovalCardProps) {
  const [rejectNote, setRejectNote] = useState('');
  const blocks = useMemo(
    () => buildPreview(pendingApproval, getOriginalText),
    [getOriginalText, pendingApproval],
  );

  return (
    <div className="inkwash-approval">
      <HStack gap={1.5} vAlign="center" hAlign="between">
        <Text type="body" weight="semibold">
          待审批：{TOOL_LABELS[pendingApproval.name] ?? pendingApproval.name}
        </Text>
        <span className="inkwash-meta-text">步进模式</span>
      </HStack>
      <div className="inkwash-approval-preview">
        {blocks.map((b, i) => (
          <div key={i} className="inkwash-approval-block">
            <div className="inkwash-section-kicker">{b.label}</div>
            {b.before !== undefined && b.before !== '' && (
              <div className="inkwash-approval-text" data-kind="before">
                {b.before}
              </div>
            )}
            {b.after !== undefined && (
              <div className="inkwash-approval-text" data-kind="after">
                {b.after}
              </div>
            )}
            {b.note && <pre className="inkwash-approval-note">{b.note}</pre>}
          </div>
        ))}
      </div>
      <VStack gap={1.5}>
        <TextInput
          label="驳回意见（可选）"
          isLabelHidden
          size="sm"
          placeholder="驳回时可补充意见，例如：第 4 段保留原对话"
          value={rejectNote}
          onChange={setRejectNote}
        />
        <HStack gap={1} style={{ flexWrap: 'wrap' }}>
          <Button
            label="批准"
            size="sm"
            variant="primary"
            onClick={() => {
              setRejectNote('');
              onResolveApproval({ approved: true });
            }}
          />
          <Button
            label="批准并切换为自动"
            size="sm"
            variant="secondary"
            onClick={() => {
              setRejectNote('');
              onResolveApproval({ approved: true, switchToAuto: true });
            }}
          />
          <Button
            label="驳回"
            size="sm"
            variant="ghost"
            onClick={() => {
              const note = rejectNote.trim();
              setRejectNote('');
              onResolveApproval({ approved: false, ...(note ? { userNote: note } : {}) });
            }}
          />
        </HStack>
      </VStack>
    </div>
  );
}
