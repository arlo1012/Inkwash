import { useMemo, useState } from 'react';
import {
  ArrowsRightLeftIcon,
  ArrowUturnLeftIcon,
  CheckCircleIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  ExclamationTriangleIcon,
  FolderArrowDownIcon,
} from '@heroicons/react/24/outline';
import { Toolbar } from '@astryxdesign/core/Toolbar';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Selector } from '@astryxdesign/core/Selector';
import { Text } from '@astryxdesign/core/Text';
import {
  applyHunkRevert,
  computeArticleDiff,
  createVirtualDiskRevision,
  DISK_VIRTUAL_REVISION_ID,
  findRegressedDiffHunks,
  getRootRevision,
  type ParagraphDiffHunk,
  type RevisionNode,
  type WorkspaceProject,
} from '@inkwash/core';
import {
  buildVersionNumberMap,
  formatRevisionOptionLabel,
  formatVersionTag,
  listLinearRevisions,
} from '../history/versionLabels';
import { IdeaDiffGrid } from './IdeaDiffGrid';
import './DiffViewer.css';

export interface DiffViewerProps {
  project: WorkspaceProject;
  baseRevisionId: string;
  targetRevisionId: string;
  diskContent?: string | null;
  isBusy?: boolean;
  onChangeCompare: (baseId: string, targetId: string) => void;
  onRevertHunk: (revertedContent: string, hunkLabel: string) => void;
}

type DiffFilterMode = 'all' | 'changed' | 'regressed';

export function DiffViewer({
  project,
  baseRevisionId,
  targetRevisionId,
  diskContent = null,
  isBusy = false,
  onChangeCompare,
  onRevertHunk,
}: DiffViewerProps) {
  const [layoutMode, setLayoutMode] = useState<'split' | 'unified'>('split');
  const [filterMode, setFilterMode] = useState<DiffFilterMode>('all');
  const [changeCursor, setChangeCursor] = useState(0);

  const versionMap = useMemo(() => buildVersionNumberMap(project), [project]);
  const allRevs = useMemo(() => listLinearRevisions(project), [project]);

  const diskRev = useMemo(
    () => (diskContent !== null ? createVirtualDiskRevision(diskContent) : null),
    [diskContent],
  );

  const resolveRev = (id: string, fallback: RevisionNode | undefined): RevisionNode | undefined => {
    if (id === DISK_VIRTUAL_REVISION_ID && diskRev) return diskRev;
    return project.revisions[id] ?? fallback;
  };

  const rootRev = getRootRevision(project);
  const headRev = project.revisions[project.headRevisionId] ?? allRevs[0];
  const targetRev = resolveRev(targetRevisionId, headRev);
  const fallbackBase =
    (targetRev?.parentId ? project.revisions[targetRev.parentId] : undefined) ?? rootRev;
  const baseRev = resolveRev(baseRevisionId, fallbackBase);

  const revOptions = useMemo(() => {
    const list = allRevs.map((r) => ({
      value: r.id,
      label: formatRevisionOptionLabel(r, versionMap),
      description: `${r.charCount} 字${r.scanReport ? ` · 异味 ${r.scanReport.summary.segmentAiProb.toFixed(2)}` : ''}`,
    }));
    if (diskRev) {
      list.unshift({
        value: DISK_VIRTUAL_REVISION_ID,
        label: '磁盘文件 · 本地当前内容',
        description: `${diskRev.charCount} 字`,
      });
    }
    return list;
  }, [allRevs, diskRev, versionMap]);

  const diff = useMemo(() => {
    if (!baseRev || !targetRev) return null;
    return computeArticleDiff(baseRev, targetRev, project.knownEntities);
  }, [baseRev, targetRev, project.knownEntities]);

  const regressedHunks = useMemo(() => (diff ? findRegressedDiffHunks(diff) : []), [diff]);

  if (!baseRev || !targetRev || !diff) {
    return (
      <div className="inkwash-scroll-area">
        <div className="inkwash-reading-shell">
          <Card padding={6}>
            <Text type="body" color="secondary">
              至少存在一个版本记录后可查看差异对比。
            </Text>
          </Card>
        </div>
      </div>
    );
  }

  const baseTag = formatVersionTag(baseRev, versionMap);
  const targetTag = formatVersionTag(targetRev, versionMap);
  const changedHunks = diff.hunks.filter((h) => h.status !== 'unchanged');
  const regressedIdSet = new Set(regressedHunks.map((h) => h.id));
  const effectiveFilter: DiffFilterMode =
    filterMode === 'regressed' && regressedHunks.length === 0 ? 'changed' : filterMode;
  const navigableHunks = effectiveFilter === 'regressed' ? regressedHunks : changedHunks;
  const safeCursor =
    navigableHunks.length > 0 ? Math.min(changeCursor, navigableHunks.length - 1) : 0;
  const activeChangeHunkId = navigableHunks[safeCursor]?.id ?? null;

  const jumpToChange = (delta: number) => {
    if (!navigableHunks.length) return;
    const nextIdx = (safeCursor + delta + navigableHunks.length) % navigableHunks.length;
    setChangeCursor(nextIdx);
    const id = navigableHunks[nextIdx]?.id;
    if (id) {
      document.getElementById(`diff-hunk-${id}`)?.scrollIntoView({
        behavior: 'smooth',
        block: 'center',
      });
    }
  };

  const visibleHunks =
    effectiveFilter === 'regressed'
      ? regressedHunks
      : effectiveFilter === 'changed'
        ? changedHunks
        : diff.hunks;

  const canRevert = !isBusy && targetRev.id === project.headRevisionId;

  const handleRevert = (hunk: ParagraphDiffHunk) => {
    // Only allow single-hunk restore when the right side is the current HEAD, otherwise
    // the generated full text would also roll back unrelated newer paragraphs.
    if (!canRevert) return;
    const reverted = applyHunkRevert(diff, [hunk.id]);
    const label = `采纳 ${baseTag} 的第 ${hunk.baseParagraphNumber ?? hunk.targetParagraphNumber ?? '?'} 段`;
    onRevertHunk(reverted, label);
  };

  const handleRevertAllRegressed = () => {
    if (!canRevert || regressedHunks.length === 0) return;
    const reverted = applyHunkRevert(
      diff,
      regressedHunks.map((h) => h.id),
    );
    const nums = regressedHunks
      .map((h) => h.targetParagraphNumber ?? h.baseParagraphNumber)
      .filter((n): n is number => n !== null);
    const label =
      nums.length > 0
        ? `一键复原 ${nums.length} 处绿段退化（P${nums.join('/P')}）`
        : `一键复原 ${regressedHunks.length} 处退化段落`;
    onRevertHunk(reverted, label);
  };

  const segDelta =
    diff.stats.segAiBefore !== null && diff.stats.segAiAfter !== null
      ? diff.stats.segAiAfter - diff.stats.segAiBefore
      : null;
  const regressedParaSummary = regressedHunks
    .map(
      (h) =>
        `P${h.targetParagraphNumber ?? h.baseParagraphNumber ?? '?'} (${(h.aiProbBefore ?? 0).toFixed(2)}→${(h.aiProbAfter ?? 0).toFixed(2)})`,
    )
    .join('、');

  return (
    <div className="inkwash-diff-root">
      {/* Comparison Toolbar */}
      <Toolbar
        label="版本对比工具栏"
        size="sm"
        className="inkwash-sub-toolbar"
        startContent={
          <div className="inkwash-diff-pair">
            <div className="inkwash-diff-selector">
              <Selector
                label="基线版本（左侧）"
                isLabelHidden
                size="sm"
                value={baseRev.id}
                options={revOptions}
                onChange={(v) => {
                  if (v) onChangeCompare(v, targetRev.id);
                }}
              />
            </div>

            <IconButton
              label="交换左右对比版本"
              tooltip="交换左右版本"
              size="sm"
              variant="ghost"
              icon={<Icon icon={ArrowsRightLeftIcon} size="sm" />}
              onClick={() => onChangeCompare(targetRev.id, baseRev.id)}
            />

            <div className="inkwash-diff-selector">
              <Selector
                label="目标版本（右侧）"
                isLabelHidden
                size="sm"
                value={targetRev.id}
                options={revOptions}
                onChange={(v) => {
                  if (v) onChangeCompare(baseRev.id, v);
                }}
              />
            </div>
          </div>
        }
        endContent={
          <HStack gap={1.5} vAlign="center" style={{ flexWrap: 'wrap' }}>
            {diskRev && headRev && (
              <Button
                label="与磁盘对比"
                size="sm"
                variant={baseRev.id === DISK_VIRTUAL_REVISION_ID ? 'secondary' : 'ghost'}
                icon={<Icon icon={FolderArrowDownIcon} size="sm" />}
                onClick={() => onChangeCompare(DISK_VIRTUAL_REVISION_ID, headRev.id)}
              />
            )}

            <HStack gap={0.5} vAlign="center">
              <IconButton
                label="上一处变更"
                tooltip="上一处变更"
                size="sm"
                variant="ghost"
                isDisabled={navigableHunks.length === 0}
                icon={<Icon icon={ChevronUpIcon} size="sm" />}
                onClick={() => jumpToChange(-1)}
              />
              <span className="inkwash-mono" style={{ paddingInline: 4 }}>
                {navigableHunks.length > 0 ? `${safeCursor + 1}/${navigableHunks.length}` : '0/0'}
              </span>
              <IconButton
                label="下一处变更"
                tooltip="下一处变更"
                size="sm"
                variant="ghost"
                isDisabled={navigableHunks.length === 0}
                icon={<Icon icon={ChevronDownIcon} size="sm" />}
                onClick={() => jumpToChange(1)}
              />
            </HStack>

            <SegmentedControl
              label="对比视图"
              size="sm"
              value={layoutMode}
              onChange={(v) => {
                if (v === 'split' || v === 'unified') setLayoutMode(v);
              }}
            >
              <SegmentedControlItem value="split" label="双栏" />
              <SegmentedControlItem value="unified" label="内联" />
            </SegmentedControl>

            <SegmentedControl
              label="变更筛选"
              size="sm"
              value={effectiveFilter}
              onChange={(v) => {
                if (v === 'all' || v === 'changed' || v === 'regressed') {
                  setFilterMode(v);
                  setChangeCursor(0);
                }
              }}
            >
              <SegmentedControlItem value="all" label="全部" />
              <SegmentedControlItem value="changed" label={`变更 ${changedHunks.length}`} />
              {regressedHunks.length > 0 && (
                <SegmentedControlItem value="regressed" label={`退化 ${regressedHunks.length}`} />
              )}
            </SegmentedControl>
          </HStack>
        }
      />

      {/* Modern Metric Summary Strip */}
      <div className="inkwash-diff-summary-strip">
        <div className="inkwash-diff-kpi-grid">
          <div className="inkwash-diff-kpi">
            <span className="inkwash-diff-kpi-label">段落变动</span>
            <div className="inkwash-diff-kpi-value">
              <span>{diff.stats.changedHunks} 处</span>
              <span className="inkwash-diff-kpi-sub">
                <span className="inkwash-stat-pos">+{diff.stats.addedHunks}</span>
                {' / '}
                <span className="inkwash-stat-neg">-{diff.stats.removedHunks}</span>
                {' / '}~{diff.stats.modifiedHunks}
              </span>
            </div>
          </div>

          <div className="inkwash-diff-kpi">
            <span className="inkwash-diff-kpi-label">篇幅与相似度</span>
            <div className="inkwash-diff-kpi-value">
              <span>{(diff.stats.overallSimilarity * 100).toFixed(1)}%</span>
              <span className="inkwash-diff-kpi-sub">
                {diff.stats.charDelta >= 0 ? `+${diff.stats.charDelta}` : diff.stats.charDelta} 字（
                {diff.stats.targetChars}）
              </span>
            </div>
          </div>

          <div className="inkwash-diff-kpi">
            <span className="inkwash-diff-kpi-label">整段异味对比</span>
            <div className="inkwash-diff-kpi-value">
              {diff.stats.segAiBefore !== null && diff.stats.segAiAfter !== null ? (
                <>
                  <span>
                    {diff.stats.segAiBefore.toFixed(2)} → {diff.stats.segAiAfter.toFixed(2)}
                  </span>
                  {segDelta !== null && (
                    <Badge
                      variant={
                        segDelta <= -0.05 ? 'success' : segDelta >= 0.05 ? 'error' : 'neutral'
                      }
                      label={
                        segDelta <= -0.05
                          ? `↓ 降 ${Math.abs(segDelta).toFixed(2)}`
                          : segDelta >= 0.05
                            ? `↑ 升 ${segDelta.toFixed(2)}`
                            : '持平'
                      }
                    />
                  )}
                </>
              ) : (
                <span className="inkwash-diff-kpi-sub">待体检对比</span>
              )}
            </div>
          </div>

          <div className="inkwash-diff-kpi" data-tone={regressedHunks.length > 0 ? 'danger' : 'ok'}>
            <span className="inkwash-diff-kpi-label">绿段守护状态</span>
            <div className="inkwash-diff-kpi-value">
              {regressedHunks.length > 0 ? (
                <>
                  <Icon icon={ExclamationTriangleIcon} size="sm" />
                  <span>{regressedHunks.length} 处退化</span>
                </>
              ) : (
                <>
                  <Icon icon={CheckCircleIcon} size="sm" />
                  <span>无绿转红退化</span>
                </>
              )}
            </div>
          </div>
        </div>

        <div className="inkwash-diff-hint-row">
          <span className="inkwash-meta-text">
            {canRevert
              ? '点击中间「»」可单段复原左侧版本，其余改动不受影响'
              : targetRev.id !== project.headRevisionId
                ? '当前右侧为历史版本；切换右侧为最新版本后即可单段复原'
                : '任务进行中，完成后可单段复原'}
          </span>
        </div>
      </div>

      <div className="inkwash-diff-scroll">
        <VStack gap={2} hAlign="stretch" style={{ width: '100%' }}>
          {regressedHunks.length > 0 && (
            <div className="inkwash-diff-rescue-bar" role="alert">
              <div className="inkwash-diff-rescue-info">
                <div className="inkwash-diff-rescue-title">
                  <Icon icon={ExclamationTriangleIcon} size="sm" />
                  <span>检测到 {regressedHunks.length} 处原绿段出现 AI 味严重退化</span>
                </div>
                <span className="inkwash-meta-text">
                  退化段落：{regressedParaSummary}。建议直接复原退化段，保留其他正常修改。
                </span>
              </div>
              <HStack gap={1.5} vAlign="center" style={{ flexShrink: 0, flexWrap: 'wrap' }}>
                {canRevert ? (
                  <Button
                    label={`一键复原全部退化段 (${regressedHunks.length})`}
                    size="sm"
                    variant="primary"
                    icon={<Icon icon={ArrowUturnLeftIcon} size="sm" />}
                    onClick={handleRevertAllRegressed}
                  />
                ) : (
                  headRev &&
                  targetRev.id !== headRev.id && (
                    <Button
                      label="切到最新对比以便复原"
                      size="sm"
                      variant="secondary"
                      onClick={() => onChangeCompare(baseRev.id, headRev.id)}
                    />
                  )
                )}
              </HStack>
            </div>
          )}

          {diff.fidelityDiff.summaryLines.length > 0 && (
            <Banner
              status="warning"
              title={`此对比区间存在 ${diff.fidelityDiff.summaryLines.length} 项保真差异预警`}
              description={diff.fidelityDiff.summaryLines.join('；')}
            />
          )}

          <IdeaDiffGrid
            baseRev={baseRev}
            targetRev={targetRev}
            baseLabel={baseTag}
            targetLabel={targetTag}
            hunks={visibleHunks}
            regressedHunkIds={regressedIdSet}
            layoutMode={layoutMode}
            activeChangeHunkId={activeChangeHunkId}
            canRevert={canRevert}
            onRevertSingleHunk={handleRevert}
          />
        </VStack>
      </div>
    </div>
  );
}
