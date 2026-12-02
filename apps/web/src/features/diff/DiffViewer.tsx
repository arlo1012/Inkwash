import { useMemo, useState } from 'react';
import {
  ArrowsRightLeftIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  FolderArrowDownIcon,
} from '@heroicons/react/24/outline';
import { Toolbar } from '@astryxdesign/core/Toolbar';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Selector } from '@astryxdesign/core/Selector';
import { Switch } from '@astryxdesign/core/Switch';
import { Text } from '@astryxdesign/core/Text';
import {
  applyHunkRevert,
  computeArticleDiff,
  createVirtualDiskRevision,
  DISK_VIRTUAL_REVISION_ID,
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
  const [onlyChanged, setOnlyChanged] = useState(false);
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
  const safeCursor = changedHunks.length > 0 ? Math.min(changeCursor, changedHunks.length - 1) : 0;
  const activeChangeHunkId = changedHunks[safeCursor]?.id ?? null;

  const jumpToChange = (delta: number) => {
    if (!changedHunks.length) return;
    const nextIdx = (safeCursor + delta + changedHunks.length) % changedHunks.length;
    setChangeCursor(nextIdx);
    const id = changedHunks[nextIdx]?.id;
    if (id) {
      document.getElementById(`diff-hunk-${id}`)?.scrollIntoView({
        behavior: 'smooth',
        block: 'center',
      });
    }
  };

  const visibleHunks = onlyChanged ? changedHunks : diff.hunks;

  const handleRevert = (hunk: ParagraphDiffHunk) => {
    // W11: only allow single-hunk restore when the right side is the current HEAD, otherwise
    // the generated full text would also roll back unrelated newer paragraphs.
    if (isBusy || targetRev.id !== project.headRevisionId) return;
    const reverted = applyHunkRevert(diff, [hunk.id]);
    const label = `采纳 ${baseTag} 的第 ${hunk.baseParagraphNumber ?? hunk.targetParagraphNumber ?? '?'} 段`;
    onRevertHunk(reverted, label);
  };

  return (
    <VStack gap={0} style={{ flex: 1, minHeight: 0, width: '100%' }}>
      {/* Comparison Toolbar */}
      <Toolbar
        label="版本对比工具栏"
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
                isDisabled={changedHunks.length === 0}
                icon={<Icon icon={ChevronUpIcon} size="sm" />}
                onClick={() => jumpToChange(-1)}
              />
              <span className="inkwash-mono" style={{ paddingInline: 4 }}>
                {changedHunks.length > 0 ? `${safeCursor + 1}/${changedHunks.length}` : '0/0'}
              </span>
              <IconButton
                label="下一处变更"
                tooltip="下一处变更"
                size="sm"
                variant="ghost"
                isDisabled={changedHunks.length === 0}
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

            <Switch label="仅看变更" value={onlyChanged} onChange={setOnlyChanged} />
          </HStack>
        }
      />

      {/* Compact Stats Strip */}
      <div className="inkwash-stats-bar">
        <span style={{ fontVariantNumeric: 'tabular-nums' }}>
          共 {diff.stats.changedHunks} 处变动 ·{' '}
          <span className="inkwash-stat-pos">+{diff.stats.addedHunks}</span> 新增 /{' '}
          <span className="inkwash-stat-neg">-{diff.stats.removedHunks}</span> 删除 / ~
          {diff.stats.modifiedHunks} 修改 · 字数{' '}
          {diff.stats.charDelta >= 0 ? `+${diff.stats.charDelta}` : diff.stats.charDelta} · 相似度{' '}
          {(diff.stats.overallSimilarity * 100).toFixed(1)}%
          {diff.stats.segAiBefore !== null && diff.stats.segAiAfter !== null && (
            <>
              {' '}
              · 异味 {diff.stats.segAiBefore.toFixed(2)} → {diff.stats.segAiAfter.toFixed(2)}
            </>
          )}
        </span>
        <span className="inkwash-meta-text">点击中间 » 可单独恢复左侧该段</span>
      </div>

      <div className="inkwash-scroll-area">
        <VStack gap={3} hAlign="stretch" style={{ width: '100%' }}>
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
            layoutMode={layoutMode}
            activeChangeHunkId={activeChangeHunkId}
            canRevert={!isBusy && targetRev.id === project.headRevisionId}
            onRevertSingleHunk={handleRevert}
          />
        </VStack>
      </div>
    </VStack>
  );
}
