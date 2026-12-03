import { useMemo, useRef, useState } from 'react';
import {
  ArrowDownTrayIcon,
  ArrowsRightLeftIcon,
  ArrowUpTrayIcon,
  ArrowUturnLeftIcon,
  ExclamationTriangleIcon,
  MagnifyingGlassIcon,
} from '@heroicons/react/24/outline';
import { Toolbar } from '@astryxdesign/core/Toolbar';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { useToast } from '@astryxdesign/core/Toast';
import { DropdownMenu } from '@astryxdesign/core/DropdownMenu';
import { Icon } from '@astryxdesign/core/Icon';
import { HStack } from '@astryxdesign/core/Layout';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import {
  applyHunkRevert,
  computeArticleDiff,
  ExportBundleV1Schema,
  findRegressedDiffHunks,
  getRootRevision,
  type RevisionActor,
  type RevisionNode,
  type WorkspaceProject,
} from '@inkwash/core';
import { IdeaDiffGrid } from '../diff/IdeaDiffGrid';
import { buildVersionNumberMap, formatVersionTag, listLinearRevisions } from './versionLabels';
import './CommitGraphPanel.css';

export interface CommitGraphPanelProps {
  project: WorkspaceProject;
  isBusy?: boolean;
  onRestoreRevision: (revisionId: string) => void;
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

function formatCompactTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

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
      {/* Top Toolbar */}
      <Toolbar
        label="修改历史工具栏"
        className="inkwash-sub-toolbar"
        startContent={
          <HStack gap={2} vAlign="center" style={{ flexWrap: 'wrap', flex: 1, minWidth: 0 }}>
            <div style={{ minWidth: 180, flex: '0 1 240px' }}>
              <TextInput
                label="搜索历史记录"
                isLabelHidden
                size="sm"
                hasClear
                startIcon={MagnifyingGlassIcon}
                placeholder="搜索版本号或说明…"
                value={search}
                onChange={setSearch}
              />
            </div>

            <SegmentedControl
              label="来源筛选"
              size="sm"
              value={actorFilter}
              onChange={(v) => {
                if (v === 'all' || v === 'engine' || v === 'agent' || v === 'manual') {
                  setActorFilter(v);
                }
              }}
            >
              <SegmentedControlItem value="all" label="全部" />
              <SegmentedControlItem value="engine" label="引擎" />
              <SegmentedControlItem value="agent" label="助手" />
              <SegmentedControlItem value="manual" label="手工" />
            </SegmentedControl>

            <span className="inkwash-meta-text" style={{ fontVariantNumeric: 'tabular-nums' }}>
              {allRevisions.length} 版 · {scannedCount} 次体检
              {search.trim() || actorFilter !== 'all' ? ` · 匹配 ${timelineItems.length}` : ''}
            </span>
          </HStack>
        }
        endContent={
          <HStack gap={1} vAlign="center">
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
            <DropdownMenu
              alignment="end"
              button={{
                label: '备份',
                size: 'sm',
                variant: 'ghost',
              }}
              items={[
                {
                  label: '导入记录',
                  icon: <Icon icon={ArrowUpTrayIcon} size="sm" />,
                  onClick: () => importRef.current?.click(),
                },
                {
                  label: '导出记录',
                  icon: <Icon icon={ArrowDownTrayIcon} size="sm" />,
                  onClick: handleExportBundle,
                },
              ]}
            />
          </HStack>
        }
      />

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
                        <Badge variant={item.isCurrent ? 'blue' : 'neutral'} label={item.tag} />
                        {item.isCurrent && <Badge variant="success" label="当前" />}
                        <Badge variant={actor.variant} label={actor.label} />
                        {item.rev.warnings.length > 0 && (
                          <Badge variant="warning" label={`${item.rev.warnings.length} 提醒`} />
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
        <Toolbar
          label="变更预览工具栏"
          className="inkwash-sub-toolbar"
          startContent={
            <HStack gap={1.5} vAlign="center" style={{ flexWrap: 'wrap' }}>
              <Text type="body" weight="semibold">
                {parentTag ? `变更预览：${parentTag} → ${selectedTag}` : `初始记录：${selectedTag}`}
              </Text>
              <span className="inkwash-meta-text" style={{ fontVariantNumeric: 'tabular-nums' }}>
                {previewDiff
                  ? `${previewDiff.stats.changedHunks} 处变动 · ${selectedRev.charCount} 字`
                  : `${selectedRev.charCount} 字`}
              </span>
              {previewRegressed.length > 0 && (
                <Badge variant="error" label={`${previewRegressed.length} 处绿转红退化`} />
              )}
            </HStack>
          }
          endContent={
            <HStack gap={1.5} vAlign="center" style={{ flexWrap: 'wrap' }}>
              {previewRegressed.length > 0 && canRevertPreview && previewDiff && onRevertHunk && (
                <Button
                  label={`一键复原退化段 (${previewRegressed.length})`}
                  size="sm"
                  variant="primary"
                  icon={<Icon icon={ExclamationTriangleIcon} size="sm" />}
                  onClick={() => {
                    const reverted = applyHunkRevert(
                      previewDiff,
                      previewRegressed.map((h) => h.id),
                    );
                    onRevertHunk(reverted, `一键复原 ${previewRegressed.length} 处退化段落`);
                  }}
                />
              )}
              {selectedRev.id !== project.headRevisionId && (
                <>
                  <Button
                    label="与当前对比"
                    size="sm"
                    variant="ghost"
                    icon={<Icon icon={ArrowsRightLeftIcon} size="sm" />}
                    onClick={() => onSelectCompare(selectedRev.id, project.headRevisionId)}
                  />
                  <Button
                    label="恢复此版本"
                    size="sm"
                    variant="secondary"
                    isDisabled={isBusy}
                    icon={<Icon icon={ArrowUturnLeftIcon} size="sm" />}
                    onClick={() => {
                      if (!isBusy) onRestoreRevision(selectedRev.id);
                    }}
                  />
                </>
              )}
              {parentRev && (
                <Button
                  label="全屏对比"
                  size="sm"
                  variant={
                    previewRegressed.length > 0 && canRevertPreview ? 'secondary' : 'primary'
                  }
                  icon={<Icon icon={ArrowsRightLeftIcon} size="sm" />}
                  onClick={() => onSelectCompare(parentRev.id, selectedRev.id)}
                />
              )}
            </HStack>
          }
        />

        {parentRev && previewDiff ? (
          <div className="inkwash-history-preview-scroll">
            {previewHunks.length > previewLimit && (
              <div style={{ marginBottom: 12 }}>
                <Banner
                  status="info"
                  title={`本次共 ${previewHunks.length} 处变动，预览先显示前 ${previewLimit} 处`}
                  description="完整内容可用「全屏对比」查看，或在下方展开全部。"
                />
              </div>
            )}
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
              <HStack hAlign="center" style={{ padding: 12 }}>
                <Button
                  label={`显示其余 ${previewHunks.length - previewLimit} 处`}
                  variant="secondary"
                  onClick={() => setPreviewLimit(Number.POSITIVE_INFINITY)}
                />
              </HStack>
            )}
          </div>
        ) : (
          <div className="inkwash-history-preview-scroll">
            <div className="inkwash-history-initial-note">
              <Text type="body" color="secondary">
                这是当前文稿的初始基准版本（{selectedTag}，共 {selectedRev.paragraphCount} 段 /{' '}
                {selectedRev.charCount} 字）。选择后续版本即可对比每一步的段落差异与异味变化。
              </Text>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
