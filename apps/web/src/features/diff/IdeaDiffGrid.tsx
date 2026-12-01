import { ChevronDoubleRightIcon } from '@heroicons/react/24/outline';
import { Badge } from '@astryxdesign/core/Badge';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { Text } from '@astryxdesign/core/Text';
import type { InlineDiffToken, ParagraphDiffHunk, RevisionNode } from '@inkwash/core';
import './IdeaDiffGrid.css';

export interface IdeaDiffGridProps {
  baseRev: RevisionNode;
  targetRev: RevisionNode;
  baseLabel?: string;
  targetLabel?: string;
  hunks: ParagraphDiffHunk[];
  layoutMode: 'split' | 'unified';
  activeChangeHunkId: string | null;
  canRevert?: boolean;
  onRevertSingleHunk?: (hunk: ParagraphDiffHunk) => void;
}

function renderTokens(tokens: InlineDiffToken[], mode: 'both' | 'before' | 'after') {
  return tokens.map((tok, idx) => {
    if (tok.kind === 'equal') return <span key={idx}>{tok.value}</span>;
    if (tok.kind === 'delete') {
      if (mode === 'after') return null;
      return (
        <del key={idx} className="inkwash-diff-del">
          {tok.value}
        </del>
      );
    }
    if (mode === 'before') return null;
    return (
      <ins key={idx} className="inkwash-diff-ins">
        {tok.value}
      </ins>
    );
  });
}

export function IdeaDiffGrid({
  baseRev,
  targetRev,
  baseLabel,
  targetLabel,
  hunks,
  layoutMode,
  activeChangeHunkId,
  canRevert = true,
  onRevertSingleHunk,
}: IdeaDiffGridProps) {
  const leftTag = baseLabel ?? '旧版';
  const rightTag = targetLabel ?? '新版';

  if (hunks.length === 0) {
    return (
      <div className="inkwash-diff-empty">
        <Text type="body" color="secondary">
          所选两个版本内容完全一致，暂无差异变更。
        </Text>
      </div>
    );
  }

  if (layoutMode === 'unified') {
    return (
      <div className="inkwash-diff-frame">
        <div className="inkwash-diff-unified-header">
          <Badge variant="neutral" label={leftTag} />
          <span className="inkwash-mono">→</span>
          <Badge variant="info" label={rightTag} />
          <Text type="body" color="secondary">
            {targetRev.message}
          </Text>
        </div>
        {hunks.map((hunk) => {
          const isFocused = hunk.id === activeChangeHunkId;
          return (
            <div
              key={hunk.id}
              id={`diff-hunk-${hunk.id}`}
              className="inkwash-diff-unified-row"
              data-status={hunk.status}
              data-focused={isFocused ? 'true' : 'false'}
            >
              <div className="inkwash-diff-gutter-nums">
                <span>{hunk.baseParagraphNumber ? `P${hunk.baseParagraphNumber}` : '·'}</span>
                <span>{hunk.targetParagraphNumber ? `P${hunk.targetParagraphNumber}` : '·'}</span>
              </div>
              <div className="inkwash-diff-cell-body">
                <p className="inkwash-prose-text">{renderTokens(hunk.inlineTokens, 'both')}</p>
              </div>
              <div className="inkwash-diff-unified-action">
                {canRevert && hunk.status !== 'unchanged' && onRevertSingleHunk && (
                  <IconButton
                    label="采纳左侧该段（恢复此段内容）"
                    tooltip="采纳左侧该段"
                    size="sm"
                    variant="ghost"
                    icon={<Icon icon={ChevronDoubleRightIcon} size="sm" />}
                    onClick={() => onRevertSingleHunk(hunk)}
                  />
                )}
              </div>
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <div className="inkwash-diff-frame">
      {/* Split Column Header */}
      <div className="inkwash-diff-split-header">
        <div className="inkwash-diff-pane-title">
          <Badge variant="neutral" label={leftTag} />
          <span className="inkwash-diff-title-text">{baseRev.message}</span>
          <span
            className="inkwash-mono"
            style={{ color: 'var(--color-text-secondary)', flexShrink: 0 }}
          >
            {baseRev.charCount} 字
          </span>
        </div>
        <div className="inkwash-diff-gutter-head" aria-hidden="true" />
        <div className="inkwash-diff-pane-title">
          <Badge variant="info" label={rightTag} />
          <span className="inkwash-diff-title-text">{targetRev.message}</span>
          <span
            className="inkwash-mono"
            style={{ color: 'var(--color-text-secondary)', flexShrink: 0 }}
          >
            {targetRev.charCount} 字
          </span>
        </div>
      </div>

      {/* Synchronized 3-column Diff Rows */}
      {hunks.map((hunk) => {
        const isFocused = hunk.id === activeChangeHunkId;
        const isChanged = hunk.status !== 'unchanged';
        return (
          <div
            key={hunk.id}
            id={`diff-hunk-${hunk.id}`}
            className="inkwash-diff-split-row"
            data-status={hunk.status}
            data-focused={isFocused ? 'true' : 'false'}
          >
            {/* Left Base Pane */}
            <div className="inkwash-diff-side-pane" data-side="base" data-status={hunk.status}>
              <div className="inkwash-diff-line-no">
                <span>{hunk.baseParagraphNumber ? `P${hunk.baseParagraphNumber}` : ''}</span>
                {hunk.aiProbBefore !== null && (
                  <span className="inkwash-diff-score" title="旧版异味指数">
                    {hunk.aiProbBefore.toFixed(2)}
                  </span>
                )}
              </div>
              <div className="inkwash-diff-cell-body">
                {hunk.status === 'added' ? (
                  <div className="inkwash-diff-placeholder-hatch" aria-label="新增段落空槽" />
                ) : (
                  <p className="inkwash-prose-text">{renderTokens(hunk.inlineTokens, 'before')}</p>
                )}
              </div>
            </div>

            {/* Center Action Gutter (`»` Accept Left / Restore Single Paragraph) */}
            <div className="inkwash-diff-center-gutter" data-status={hunk.status}>
              {canRevert && isChanged && onRevertSingleHunk && (
                <IconButton
                  label="采纳左侧该段（恢复此段内容）"
                  tooltip="采纳左侧该段"
                  size="sm"
                  variant="ghost"
                  icon={<Icon icon={ChevronDoubleRightIcon} size="sm" />}
                  onClick={() => onRevertSingleHunk(hunk)}
                />
              )}
            </div>

            {/* Right Target Pane */}
            <div className="inkwash-diff-side-pane" data-side="target" data-status={hunk.status}>
              <div className="inkwash-diff-line-no">
                <span>{hunk.targetParagraphNumber ? `P${hunk.targetParagraphNumber}` : ''}</span>
                {hunk.aiProbAfter !== null && (
                  <span className="inkwash-diff-score" title="新版异味指数">
                    {hunk.aiProbAfter.toFixed(2)}
                  </span>
                )}
              </div>
              <div className="inkwash-diff-cell-body">
                {hunk.status === 'removed' ? (
                  <div className="inkwash-diff-placeholder-hatch" aria-label="已删除段落空槽" />
                ) : (
                  <p className="inkwash-prose-text">{renderTokens(hunk.inlineTokens, 'after')}</p>
                )}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
