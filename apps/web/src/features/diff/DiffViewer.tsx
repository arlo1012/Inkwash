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
import { Badge } from '@astryxdesign/core/Badge';
import { Card } from '@astryxdesign/core/Card';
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

  return (
    <div className="inkwash-diff-root">
      {/* Comparison Strip */}
      <div className="inkwash-sub-strip" role="region" aria-label="版本对比控制">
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

          <button
            type="button"
            className="inkwash-act"
            data-icon-only="true"
            aria-label="交换左右对比版本"
            title="交换左右版本"
            onClick={() => onChangeCompare(targetRev.id, baseRev.id)}
          >
            <ArrowsRightLeftIcon aria-hidden />
          </button>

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

        <div className="inkwash-sub-strip-group" style={{ flexShrink: 0 }}>
          {diskRev && headRev && (
            <button
              type="button"
              className="inkwash-act"
              data-active={baseRev.id === DISK_VIRTUAL_REVISION_ID ? 'true' : undefined}
              title="与本地磁盘文件对比"
              onClick={() => onChangeCompare(DISK_VIRTUAL_REVISION_ID, headRev.id)}
            >
              <FolderArrowDownIcon aria-hidden />
              <span>磁盘</span>
            </button>
          )}

          <div className="inkwash-diff-jumper">
            <button
              type="button"
              className="inkwash-diff-jump-btn"
              aria-label="上一处变更"
              title="上一处变更"
              disabled={navigableHunks.length === 0}
              onClick={() => jumpToChange(-1)}
            >
              <ChevronUpIcon aria-hidden />
            </button>
            <span className="inkwash-diff-jump-count">
              {navigableHunks.length > 0 ? `${safeCursor + 1}/${navigableHunks.length}` : '0/0'}
            </span>
            <button
              type="button"
              className="inkwash-diff-jump-btn"
              aria-label="下一处变更"
              title="下一处变更"
              disabled={navigableHunks.length === 0}
              onClick={() => jumpToChange(1)}
            >
              <ChevronDownIcon aria-hidden />
            </button>
          </div>

          <div className="inkwash-seg-track" role="tablist" aria-label="对比视图">
            {(
              [
                ['split', '双栏'],
                ['unified', '内联'],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                role="tab"
                aria-selected={layoutMode === val}
                data-active={layoutMode === val ? 'true' : undefined}
                className="inkwash-seg-item"
                onClick={() => setLayoutMode(val)}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="inkwash-seg-track" role="tablist" aria-label="变更筛选">
            <button
              type="button"
              role="tab"
              aria-selected={effectiveFilter === 'all'}
              data-active={effectiveFilter === 'all' ? 'true' : undefined}
              className="inkwash-seg-item"
              onClick={() => {
                setFilterMode('all');
                setChangeCursor(0);
              }}
            >
              全部
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={effectiveFilter === 'changed'}
              data-active={effectiveFilter === 'changed' ? 'true' : undefined}
              className="inkwash-seg-item"
              onClick={() => {
                setFilterMode('changed');
                setChangeCursor(0);
              }}
            >
              变更 {changedHunks.length}
            </button>
            {regressedHunks.length > 0 && (
              <button
                type="button"
                role="tab"
                aria-selected={effectiveFilter === 'regressed'}
                data-active={effectiveFilter === 'regressed' ? 'true' : undefined}
                className="inkwash-seg-item"
                onClick={() => {
                  setFilterMode('regressed');
                  setChangeCursor(0);
                }}
              >
                退化 {regressedHunks.length}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Dense Single-Line Metric Summary Bar */}
      <div className="inkwash-diff-summary-bar">
        <div className="inkwash-diff-metrics-inline">
          <span className="inkwash-diff-metric-item">
            变动 <strong>{diff.stats.changedHunks}</strong> 处
            <span>
              (<span className="inkwash-stat-pos">+{diff.stats.addedHunks}</span>/
              <span className="inkwash-stat-neg">-{diff.stats.removedHunks}</span>/~
              {diff.stats.modifiedHunks})
            </span>
          </span>
          <span className="inkwash-strip-sep" aria-hidden="true" />
          <span className="inkwash-diff-metric-item">
            相似度 <strong>{(diff.stats.overallSimilarity * 100).toFixed(1)}%</strong>
            <span>
              ({diff.stats.charDelta >= 0 ? `+${diff.stats.charDelta}` : diff.stats.charDelta} 字 ·{' '}
              {diff.stats.targetChars})
            </span>
          </span>
          <span className="inkwash-strip-sep" aria-hidden="true" />
          <span className="inkwash-diff-metric-item">
            异味{' '}
            {diff.stats.segAiBefore !== null && diff.stats.segAiAfter !== null ? (
              <>
                <strong>
                  {diff.stats.segAiBefore.toFixed(2)} → {diff.stats.segAiAfter.toFixed(2)}
                </strong>
                {segDelta !== null && (
                  <Badge
                    variant={segDelta <= -0.05 ? 'success' : segDelta >= 0.05 ? 'error' : 'neutral'}
                    label={
                      segDelta <= -0.05
                        ? `↓${Math.abs(segDelta).toFixed(2)}`
                        : segDelta >= 0.05
                          ? `↑${segDelta.toFixed(2)}`
                          : '持平'
                    }
                  />
                )}
              </>
            ) : (
              <span>待体检</span>
            )}
          </span>
          <span className="inkwash-strip-sep" aria-hidden="true" />
          <span
            className="inkwash-diff-metric-item"
            data-tone={regressedHunks.length > 0 ? 'danger' : 'ok'}
          >
            {regressedHunks.length > 0 ? (
              <>
                <ExclamationTriangleIcon aria-hidden />
                <strong>{regressedHunks.length} 处退化</strong>
              </>
            ) : (
              <>
                <CheckCircleIcon aria-hidden />
                <span>无退化</span>
              </>
            )}
          </span>
        </div>

        <div className="inkwash-sub-strip-group" style={{ flexShrink: 0 }}>
          {regressedHunks.length > 0 ? (
            canRevert ? (
              <button
                type="button"
                className="inkwash-act"
                data-tone="primary"
                onClick={handleRevertAllRegressed}
              >
                <ArrowUturnLeftIcon aria-hidden />
                <span>复原退化 ({regressedHunks.length})</span>
              </button>
            ) : (
              headRev &&
              targetRev.id !== headRev.id && (
                <button
                  type="button"
                  className="inkwash-act"
                  data-tone="subtle"
                  onClick={() => onChangeCompare(baseRev.id, headRev.id)}
                >
                  切到最新复原
                </button>
              )
            )
          ) : (
            <span className="inkwash-diff-hint-inline">
              {canRevert
                ? '点「»」单段复原'
                : targetRev.id !== project.headRevisionId
                  ? '右侧切为最新版可单段复原'
                  : '任务进行中'}
            </span>
          )}
        </div>
      </div>

      <div className="inkwash-diff-scroll">
        {diff.fidelityDiff.summaryLines.length > 0 && (
          <div className="inkwash-diff-inline-warn" role="status">
            <ExclamationTriangleIcon aria-hidden />
            <span>
              <strong>保真预警 ({diff.fidelityDiff.summaryLines.length})：</strong>
              {diff.fidelityDiff.summaryLines.join('；')}
            </span>
          </div>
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
      </div>
    </div>
  );
}
