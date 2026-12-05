import { useMemo, useRef, useState } from 'react';
import {
  ArrowDownTrayIcon,
  ArrowsRightLeftIcon,
  ArrowUpTrayIcon,
  ArrowUturnLeftIcon,
  ExclamationTriangleIcon,
  MagnifyingGlassIcon,
  TrashIcon,
  XMarkIcon,
} from '@heroicons/react/24/outline';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { useToast } from '@astryxdesign/core/Toast';
import {
  applyHunkRevert,
  computeArticleDiff,
  ExportBundleV1Schema,
  findRegressedDiffHunks,
  getRevisionLineage,
  getRootRevision,
  type RevisionActor,
  type RevisionNode,
  type WorkspaceProject,
} from '@inkwash/core';
import { formatCompactTime } from '../../shared/format';
import { ActionConfirmPopover } from '../editor/ActionConfirmPopover';
import { IdeaDiffGrid } from '../diff/IdeaDiffGrid';
import { buildVersionNumberMap, formatVersionTag, listLinearRevisions } from './versionLabels';
import './CommitGraphPanel.css';

export interface CommitGraphPanelProps {
  project: WorkspaceProject;
  isBusy?: boolean;
  onRestoreRevision: (revisionId: string) => void;
  onResetRevision?: (revisionId: string) => void;
  onSelectCompare: (baseId: string, targetId: string) => void;
  onImportProjectBundle: (project: WorkspaceProject) => void;
  onRevertHunk?: (revertedContent: string, hunkLabel: string) => void;
}

type ActorFilter = 'all' | 'engine' | 'agent' | 'manual';

const ACTOR_LABELS: Record<
  RevisionActor,
  {
    label: string;
    variant: 'neutral' | 'info' | 'success' | 'warning' | 'purple' | 'blue';
    group: Exclude<ActorFilter, 'all'>;
    dotTone: 'engine' | 'agent' | 'manual' | 'revert';
  }
> = {
  user: { label: '手工编辑', variant: 'neutral', group: 'manual', dotTone: 'manual' },
  format: { label: '格式化', variant: 'info', group: 'manual', dotTone: 'manual' },
  'agent-self-fix': { label: '助手改写', variant: 'blue', group: 'agent', dotTone: 'agent' },
  'agent-trim': { label: '结构精简', variant: 'purple', group: 'agent', dotTone: 'agent' },
  'agent-verify': { label: '硬伤修复', variant: 'success', group: 'agent', dotTone: 'agent' },
  'engine-rewrite': { label: '整章精修', variant: 'warning', group: 'engine', dotTone: 'engine' },
  'engine-patch': { label: '定点精修', variant: 'warning', group: 'engine', dotTone: 'engine' },
  'hunk-revert': { label: '段落恢复', variant: 'info', group: 'manual', dotTone: 'revert' },
  'disk-sync': { label: '磁盘同步', variant: 'info', group: 'manual', dotTone: 'manual' },
  import: { label: '导入', variant: 'neutral', group: 'manual', dotTone: 'manual' },
};

const ACTOR_TONE_MAP: Record<
  'neutral' | 'info' | 'success' | 'warning' | 'purple' | 'blue',
  string | undefined
> = {
  neutral: undefined,
  info: 'info',
  success: 'green',
  warning: 'amber',
  purple: 'purple',
  blue: 'blue',
};

function scoreTone(prob: number): 'green' | 'warn' | 'danger' {
  if (prob < 0.2) return 'green';
  if (prob < 0.5) return 'warn';
  return 'danger';
}

const PREVIEW_HUNK_LIMIT = 40;

interface TimelineItem {
  rev: RevisionNode;
  tag: string;
  isCurrent: boolean;
  charDelta: number | null;
  aiProb: number | null;
  aiDelta: number | null;
  time: string;
}

export function CommitGraphPanel({
  project,
  isBusy = false,
  onRestoreRevision,
  onResetRevision,
  onSelectCompare,
  onImportProjectBundle,
  onRevertHunk,
}: CommitGraphPanelProps) {
  const showToast = useToast();
  const [search, setSearch] = useState('');
  const [actorFilter, setActorFilter] = useState<ActorFilter>('all');
  const [selectedRevId, setSelectedRevId] = useState<string>(project.headRevisionId);
  /** Preview renders at most this many changed blocks until expanded (large rewrites). */
  const [previewLimit, setPreviewLimit] = useState(PREVIEW_HUNK_LIMIT);
  const [prevSelected, setPrevSelected] = useState(selectedRevId);
  if (prevSelected !== selectedRevId) {
    setPrevSelected(selectedRevId);
    setPreviewLimit(PREVIEW_HUNK_LIMIT);
  }
  const importRef = useRef<HTMLInputElement | null>(null);

  const versionMap = useMemo(() => buildVersionNumberMap(project), [project]);
  const allRevisions = useMemo(() => listLinearRevisions(project), [project]);

  const timelineItems = useMemo<TimelineItem[]>(() => {
    const q = search.trim().toLowerCase();
    return allRevisions
      .filter((rev) => {
        if (actorFilter !== 'all' && ACTOR_LABELS[rev.actor].group !== actorFilter) {
          return false;
        }
        if (!q) return true;
        const tag = formatVersionTag(rev, versionMap).toLowerCase();
        return (
          rev.message.toLowerCase().includes(q) ||
          tag.includes(q) ||
          ACTOR_LABELS[rev.actor].label.toLowerCase().includes(q)
        );
      })
      .map((rev) => {
        const parent = rev.parentId ? project.revisions[rev.parentId] : undefined;
        const aiProb = rev.scanReport?.summary.segmentAiProb ?? null;
        const parentAi = parent?.scanReport?.summary.segmentAiProb ?? null;
        return {
          rev,
          tag: formatVersionTag(rev, versionMap),
          isCurrent: rev.id === project.headRevisionId,
          charDelta: parent ? rev.charCount - parent.charCount : null,
          aiProb,
          aiDelta: aiProb !== null && parentAi !== null ? aiProb - parentAi : null,
          time: formatCompactTime(rev.createdAt),
        };
      });
  }, [actorFilter, allRevisions, project.headRevisionId, project.revisions, search, versionMap]);

  const scannedCount = useMemo(
    () => allRevisions.filter((r) => r.scanReport !== null).length,
    [allRevisions],
  );

  const effectiveSelectedId = project.revisions[selectedRevId]
    ? selectedRevId
    : project.headRevisionId;
  const selectedRev = project.revisions[effectiveSelectedId] ?? getRootRevision(project);
  const parentRev =
    (selectedRev.parentId ? project.revisions[selectedRev.parentId] : undefined) ?? null;

  const selectedTag = formatVersionTag(selectedRev, versionMap);
  const parentTag = parentRev ? formatVersionTag(parentRev, versionMap) : null;

  const previewDiff = useMemo(
    () => (parentRev ? computeArticleDiff(parentRev, selectedRev, project.knownEntities) : null),
    [parentRev, project.knownEntities, selectedRev],
  );
  const previewRegressed = useMemo(
    () => (previewDiff ? findRegressedDiffHunks(previewDiff) : []),
    [previewDiff],
  );
  const previewRegressedIds = useMemo(
    () => new Set(previewRegressed.map((h) => h.id)),
    [previewRegressed],
  );
  const previewHunks = useMemo(
    () =>
      !previewDiff
        ? []
        : previewDiff.stats.changedHunks > 0
          ? previewDiff.hunks.filter((h) => h.status !== 'unchanged')
          : previewDiff.hunks.slice(0, 6),
    [previewDiff],
  );

  const canRevertPreview = Boolean(
    !isBusy && onRevertHunk && selectedRev.id === project.headRevisionId,
  );
  const selectedLineageCount = useMemo(
    () => getRevisionLineage(project, selectedRev.id).length,
    [project, selectedRev.id],
  );
  const resetDiscardCount = Math.max(
    0,
    Object.keys(project.revisions).length - selectedLineageCount,
  );

  const handleExportBundle = () => {
    const payload = {
      schemaVersion: 1 as const,
      exportedAt: new Date().toISOString(),
      project,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `history-${project.title.replace(/[^\w\u4e00-\u9fa5-]+/gu, '_')}.json`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  };

  const handleImportBundle = async (file: File) => {
    let raw: unknown;
    try {
      raw = JSON.parse(await file.text());
    } catch {
      showToast({ body: '导入失败：文件不是合法的 JSON。', uniqueID: 'import-bundle-err' });
      return;
    }
    const parsed = ExportBundleV1Schema.safeParse(raw);
    if (!parsed.success) {
      showToast({
        body: '导入失败：这不是本工具导出的历史包，或版本不兼容。',
        uniqueID: 'import-bundle-err',
      });
      return;
    }
    onImportProjectBundle(parsed.data.project);
  };

  const handleTimelineKeyDown = (e: React.KeyboardEvent, idx: number) => {
    if (e.key === 'ArrowDown' && idx + 1 < timelineItems.length) {
      e.preventDefault();
      setSelectedRevId(timelineItems[idx + 1]!.rev.id);
    } else if (e.key === 'ArrowUp' && idx > 0) {
      e.preventDefault();
      setSelectedRevId(timelineItems[idx - 1]!.rev.id);
    }
  };

  const isCompactList = timelineItems.length <= 4;

  return (
    <div className="inkwash-history-split">
      {/* Top Filter Strip */}
      <div className="inkwash-sub-strip" role="region" aria-label="修改历史筛选">
        <div className="inkwash-sub-strip-group" style={{ flex: 1, overflow: 'hidden' }}>
          <label className="inkwash-inline-search" aria-label="搜索历史记录">
            <MagnifyingGlassIcon aria-hidden />
            <input
              type="text"
              placeholder="搜索版本号或说明…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            {search && (
              <button
                type="button"
                className="inkwash-inline-search-clear"
                aria-label="清空搜索"
                onClick={() => setSearch('')}
              >
                <XMarkIcon aria-hidden />
              </button>
            )}
          </label>

          <div className="inkwash-seg-track" role="tablist" aria-label="来源筛选">
            {(
              [
                ['all', '全部'],
                ['engine', '引擎'],
                ['agent', '助手'],
                ['manual', '手工'],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                role="tab"
                aria-selected={actorFilter === val}
                data-active={actorFilter === val ? 'true' : undefined}
                className="inkwash-seg-item"
                onClick={() => setActorFilter(val)}
              >
                {label}
              </button>
            ))}
          </div>

          <span
            className="inkwash-meta-text inkwash-history-count"
            style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}
          >
            {allRevisions.length} 版 · {scannedCount} 次体检
            {search.trim() || actorFilter !== 'all' ? ` · 匹配 ${timelineItems.length}` : ''}
          </span>
        </div>

        <div className="inkwash-sub-strip-group" style={{ flexShrink: 0 }}>
          <input
            ref={importRef}
            type="file"
            accept="application/json,.json"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleImportBundle(f);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            className="inkwash-act"
            title="导入历史记录包"
            onClick={() => importRef.current?.click()}
          >
            <ArrowUpTrayIcon aria-hidden />
            <span>导入</span>
          </button>
          <button
            type="button"
            className="inkwash-act"
            title="导出全部历史记录"
            onClick={handleExportBundle}
          >
            <ArrowDownTrayIcon aria-hidden />
            <span>导出</span>
          </button>
        </div>
      </div>

      {/* Top pane: Interactive Vertical Timeline */}
      <div
        className="inkwash-history-timeline-wrap"
        data-compact={isCompactList ? 'true' : 'false'}
      >
        {timelineItems.length === 0 ? (
          <div style={{ padding: 20 }}>
            <EmptyState title="未找到匹配的历史版本" isCompact />
          </div>
        ) : (
          <div className="inkwash-history-timeline" role="listbox" aria-label="单文件修改历史">
            {timelineItems.map((item, idx) => {
              const actor = ACTOR_LABELS[item.rev.actor];
              const isSelected = item.rev.id === selectedRev.id;
              return (
                <button
                  key={item.rev.id}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  data-selected={isSelected ? 'true' : 'false'}
                  data-current={item.isCurrent ? 'true' : 'false'}
                  className="inkwash-timeline-row"
                  onClick={() => setSelectedRevId(item.rev.id)}
                  onKeyDown={(e) => handleTimelineKeyDown(e, idx)}
                >
                  <div className="inkwash-timeline-rail" aria-hidden="true">
                    <span
                      className="inkwash-timeline-dot"
                      data-tone={item.isCurrent ? 'head' : actor.dotTone}
                    />
                    {idx < timelineItems.length - 1 && <span className="inkwash-timeline-line" />}
                  </div>

                  <div className="inkwash-timeline-main">
                    <div className="inkwash-timeline-lead">
                      <div className="inkwash-timeline-badges">
                        <span
                          className="inkwash-rev-tag"
                          data-kind="ver"
                          data-tone={item.isCurrent ? 'blue' : undefined}
                        >
                          {item.tag}
                        </span>
                        {item.isCurrent && (
                          <span className="inkwash-rev-tag" data-tone="green">
                            当前
                          </span>
                        )}
                        {!item.isCurrent && item.rev.branch.startsWith('引擎候选') && (
                          <span className="inkwash-rev-tag" data-tone="purple">
                            候选
                          </span>
                        )}
                        <span
                          className="inkwash-rev-tag"
                          data-tone={ACTOR_TONE_MAP[actor.variant]}
                        >
                          {actor.label}
                        </span>
                        {item.rev.warnings.length > 0 && (
                          <span className="inkwash-rev-tag" data-tone="amber">
                            {item.rev.warnings.length} 提醒
                          </span>
                        )}
                      </div>
                      <span className="inkwash-timeline-msg" title={item.rev.message}>
                        {item.rev.message}
                      </span>
                    </div>

                    <div className="inkwash-timeline-tail">
                      <div className="inkwash-timeline-metrics">
                        <span className="inkwash-timeline-chars">
                          {item.rev.charCount} 字
                          {item.charDelta !== null && item.charDelta !== 0 && (
                            <span
                              className="inkwash-timeline-delta"
                              data-dir={item.charDelta > 0 ? 'up' : 'down'}
                            >
                              {item.charDelta > 0 ? `+${item.charDelta}` : item.charDelta}
                            </span>
                          )}
                        </span>
                        {item.aiProb !== null ? (
                          <span
                            className="inkwash-timeline-score"
                            data-tone={scoreTone(item.aiProb)}
                            title={`整段异味 ${item.aiProb.toFixed(2)}`}
                          >
                            异味 {item.aiProb.toFixed(2)}
                            {item.aiDelta !== null && Math.abs(item.aiDelta) >= 0.03 && (
                              <span className="inkwash-timeline-score-delta">
                                {item.aiDelta < 0
                                  ? ` ↓${Math.abs(item.aiDelta).toFixed(2)}`
                                  : ` ↑${item.aiDelta.toFixed(2)}`}
                              </span>
                            )}
                          </span>
                        ) : (
                          <span className="inkwash-timeline-unscanned">未检</span>
                        )}
                      </div>
                      <span className="inkwash-timeline-time">{item.time}</span>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Bottom Pane: Linked Change Preview of Selected Version */}
      <div className="inkwash-history-preview">
        <div className="inkwash-sub-strip" data-surface="body" role="region" aria-label="变更预览">
          <div className="inkwash-sub-strip-group" style={{ flex: 1, overflow: 'hidden' }}>
            <span className="inkwash-review-label" style={{ whiteSpace: 'nowrap' }}>
              {parentTag ? `变更预览 ${parentTag} → ${selectedTag}` : `初始记录 ${selectedTag}`}
            </span>
            <span
              className="inkwash-meta-text"
              style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}
            >
              {previewDiff
                ? `${previewDiff.stats.changedHunks} 处变动 · ${selectedRev.charCount} 字`
                : `${selectedRev.charCount} 字`}
            </span>
            {previewRegressed.length > 0 && (
              <span className="inkwash-rev-tag" data-tone="danger">
                {previewRegressed.length} 处退化
              </span>
            )}
            {previewHunks.length > previewLimit && (
              <>
                <span className="inkwash-meta-text" style={{ fontSize: 11.5, whiteSpace: 'nowrap' }}>
                  · 先显前 {previewLimit} 处
                </span>
                <button
                  type="button"
                  className="inkwash-act"
                  onClick={() => setPreviewLimit(Number.POSITIVE_INFINITY)}
                >
                  展开全部
                </button>
              </>
            )}
          </div>

          <div className="inkwash-sub-strip-group" style={{ flexShrink: 0 }}>
            {previewRegressed.length > 0 && canRevertPreview && previewDiff && onRevertHunk && (
              <button
                type="button"
                className="inkwash-act"
                data-tone="primary"
                onClick={() => {
                  const reverted = applyHunkRevert(
                    previewDiff,
                    previewRegressed.map((h) => h.id),
                  );
                  onRevertHunk(reverted, `一键复原 ${previewRegressed.length} 处退化段落`);
                }}
              >
                <ExclamationTriangleIcon aria-hidden />
                <span>复原退化 ({previewRegressed.length})</span>
              </button>
            )}
            {selectedRev.id !== project.headRevisionId && (
              <>
                <button
                  type="button"
                  className="inkwash-act"
                  onClick={() => onSelectCompare(selectedRev.id, project.headRevisionId)}
                >
                  <ArrowsRightLeftIcon aria-hidden />
                  <span>对比当前</span>
                </button>
                <button
                  type="button"
                  className="inkwash-act"
                  disabled={isBusy}
                  title="把正文切换到该版本，保留所有历史记录"
                  onClick={() => {
                    if (!isBusy) onRestoreRevision(selectedRev.id);
                  }}
                >
                  <ArrowUturnLeftIcon aria-hidden />
                  <span>恢复</span>
                </button>
              </>
            )}
            {onResetRevision && resetDiscardCount > 0 && (
              <ActionConfirmPopover
                disabled={isBusy}
                placement="below"
                alignment="end"
                title={`回退历史至 ${selectedTag}？`}
                description={`将正文设为 ${selectedTag}，并永久删除其余 ${resetDiscardCount} 条后续/候选历史记录（不可撤销）。`}
                confirmLabel="确认回退"
                onConfirm={() => onResetRevision(selectedRev.id)}
              >
                {(triggerProps) => (
                  <button
                    type="button"
                    {...triggerProps}
                    className="inkwash-act"
                    disabled={isBusy}
                    title={`连同历史回退到 ${selectedTag}，删除其余 ${resetDiscardCount} 条记录`}
                  >
                    <TrashIcon aria-hidden />
                    <span>回退历史</span>
                  </button>
                )}
              </ActionConfirmPopover>
            )}
            {parentRev && (
              <button
                type="button"
                className="inkwash-act"
                data-tone={previewRegressed.length > 0 && canRevertPreview ? undefined : 'primary'}
                onClick={() => onSelectCompare(parentRev.id, selectedRev.id)}
              >
                <ArrowsRightLeftIcon aria-hidden />
                <span>全屏对比</span>
              </button>
            )}
          </div>
        </div>

        {parentRev && previewDiff ? (
          <div className="inkwash-history-preview-scroll">
            <IdeaDiffGrid
              baseRev={parentRev}
              targetRev={selectedRev}
              baseLabel={parentTag ?? undefined}
              targetLabel={selectedTag}
              hunks={previewHunks.slice(0, previewLimit)}
              regressedHunkIds={previewRegressedIds}
              layoutMode="split"
              activeChangeHunkId={null}
              canRevert={canRevertPreview}
              onRevertSingleHunk={
                onRevertHunk && !isBusy
                  ? (hunk) => {
                      const reverted = applyHunkRevert(previewDiff, [hunk.id]);
                      onRevertHunk(
                        reverted,
                        `恢复第 ${hunk.baseParagraphNumber ?? hunk.targetParagraphNumber ?? '?'} 段至 ${parentTag ?? '上一版'}`,
                      );
                    }
                  : undefined
              }
            />
            {previewHunks.length > previewLimit && (
              <div className="inkwash-history-expand-bar">
                <button
                  type="button"
                  className="inkwash-act"
                  data-tone="subtle"
                  onClick={() => setPreviewLimit(Number.POSITIVE_INFINITY)}
                >
                  显示其余 {previewHunks.length - previewLimit} 处
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="inkwash-history-preview-scroll">
            <div className="inkwash-history-initial-note">
              初始基准版本（{selectedTag} · {selectedRev.paragraphCount} 段 / {selectedRev.charCount}{' '}
              字），产生后续修改后可在此对比差异。
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
