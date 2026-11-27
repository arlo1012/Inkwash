import { useMemo, useRef, useState } from 'react';
import {
  ArrowDownTrayIcon,
  ArrowsRightLeftIcon,
  ArrowUpTrayIcon,
  ArrowUturnLeftIcon,
  MagnifyingGlassIcon,
} from '@heroicons/react/24/outline';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { DropdownMenu } from '@astryxdesign/core/DropdownMenu';
import { Icon } from '@astryxdesign/core/Icon';
import { HStack } from '@astryxdesign/core/Layout';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import {
  applyHunkRevert,
  computeArticleDiff,
  ExportBundleV1Schema,
  getRootRevision,
  type RevisionActor,
  type WorkspaceProject,
} from '@deai-studio/core';
import { IdeaDiffGrid } from '../diff/IdeaDiffGrid';
import { buildVersionNumberMap, formatVersionTag, listLinearRevisions } from './versionLabels';

export interface CommitGraphPanelProps {
  project: WorkspaceProject;
  onRestoreRevision: (revisionId: string) => void;
  onSelectCompare: (baseId: string, targetId: string) => void;
  onImportProjectBundle: (project: WorkspaceProject) => void;
  onRevertHunk?: (revertedContent: string, hunkLabel: string) => void;
}

const ACTOR_LABELS: Record<
  RevisionActor,
  { label: string; variant: 'neutral' | 'info' | 'success' | 'warning' | 'purple' | 'blue' }
> = {
  user: { label: '手工编辑', variant: 'neutral' },
  'agent-self-fix': { label: '助手改写', variant: 'blue' },
  'agent-trim': { label: '结构精简', variant: 'purple' },
  'agent-verify': { label: '硬伤修复', variant: 'success' },
  'engine-rewrite': { label: '整章去味', variant: 'warning' },
  'engine-patch': { label: '局部精修', variant: 'warning' },
  'hunk-revert': { label: '段落恢复', variant: 'info' },
  'disk-sync': { label: '磁盘同步', variant: 'info' },
  import: { label: '导入', variant: 'neutral' },
};

function formatCompactTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const PREVIEW_HUNK_LIMIT = 40;

export function CommitGraphPanel({
  project,
  onRestoreRevision,
  onSelectCompare,
  onImportProjectBundle,
  onRevertHunk,
}: CommitGraphPanelProps) {
  const [search, setSearch] = useState('');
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

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return allRevisions;
    return allRevisions.filter((rev) => {
      const tag = formatVersionTag(rev, versionMap).toLowerCase();
      return (
        rev.message.toLowerCase().includes(q) ||
        tag.includes(q) ||
        ACTOR_LABELS[rev.actor].label.toLowerCase().includes(q)
      );
    });
  }, [allRevisions, search, versionMap]);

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
  const previewHunks = useMemo(
    () =>
      !previewDiff
        ? []
        : previewDiff.stats.changedHunks > 0
          ? previewDiff.hunks.filter((h) => h.status !== 'unchanged')
          : previewDiff.hunks.slice(0, 6),
    [previewDiff],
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
      window.alert('导入失败：文件不是合法的 JSON。');
      return;
    }
    const parsed = ExportBundleV1Schema.safeParse(raw);
    if (!parsed.success) {
      window.alert('导入失败：这不是本工具导出的历史包，或版本不兼容。');
      return;
    }
    onImportProjectBundle(parsed.data.project);
  };

  const isCompactList = allRevisions.length <= 4;

  return (
    <div className="deai-history-split">
      {/* Top Toolbar */}
      <div className="deai-sub-toolbar">
        <HStack gap={2} vAlign="center" style={{ flexWrap: 'wrap', flex: 1, minWidth: 0 }}>
          <div style={{ minWidth: 200, flex: '0 1 280px' }}>
            <TextInput
              label="搜索历史记录"
              isLabelHidden
              size="sm"
              hasClear
              startIcon={MagnifyingGlassIcon}
              placeholder="搜索版本号或修改说明…"
              value={search}
              onChange={setSearch}
            />
          </div>
          <span className="deai-meta-text" style={{ fontVariantNumeric: 'tabular-nums' }}>
            共 {allRevisions.length} 条记录
            {search.trim() ? `（匹配 ${rows.length} 条）` : ''}
          </span>
        </HStack>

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
      </div>

      {/* Top Pane: Clean Linear Change History Table */}
      <div
        className="deai-history-table"
        data-compact={isCompactList ? 'true' : 'false'}
        role="table"
        aria-label="单文件修改历史"
      >
        <div className="deai-history-head" role="row">
          <span className="deai-hist-col-ver">版本</span>
          <span style={{ flex: 1, minWidth: 0 }}>修改说明</span>
          <span className="deai-hist-col-actor">来源</span>
          <span className="deai-hist-col-chars">字数</span>
          <span className="deai-hist-col-score">AI 概率</span>
          <span className="deai-hist-col-time">记录时间</span>
        </div>

        <div className="deai-history-rows">
          {rows.length === 0 ? (
            <div style={{ padding: '20px', textAlign: 'center' }}>
              <Text type="body" color="secondary">
                未找到匹配的历史记录。
              </Text>
            </div>
          ) : (
            rows.map((rev) => {
              const actor = ACTOR_LABELS[rev.actor];
              const isCurrent = rev.id === project.headRevisionId;
              const isSelected = rev.id === selectedRev.id;
              const tag = formatVersionTag(rev, versionMap);

              return (
                <div
                  key={rev.id}
                  role="row"
                  tabIndex={0}
                  title={`${tag} · ${formatCompactTime(rev.createdAt)} · ${rev.message}`}
                  className="deai-history-row"
                  data-selected={isSelected ? 'true' : 'false'}
                  onClick={() => setSelectedRevId(rev.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setSelectedRevId(rev.id);
                    }
                  }}
                >
                  <span className="deai-hist-col-ver">
                    <Badge variant={isCurrent ? 'blue' : 'neutral'} label={tag} />
                    {isCurrent && <Badge variant="success" label="当前" />}
                  </span>

                  <span className="deai-history-msg">{rev.message}</span>

                  <span className="deai-hist-col-actor">
                    <Badge variant={actor.variant} label={actor.label} />
                  </span>

                  <span className="deai-mono deai-hist-col-chars">{rev.charCount}</span>

                  <span className="deai-mono deai-hist-col-score">
                    {rev.scanReport ? rev.scanReport.summary.segmentAiProb.toFixed(2) : '—'}
                  </span>

                  <span className="deai-mono deai-hist-col-time">
                    {formatCompactTime(rev.createdAt)}
                  </span>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Bottom Pane: Linked Change Preview of Selected Version */}
      <div className="deai-history-preview">
        <div className="deai-sub-toolbar">
          <HStack gap={2} vAlign="center" style={{ flexWrap: 'wrap' }}>
            <Text type="body" weight="semibold">
              {parentTag ? `变更预览：${parentTag} → ${selectedTag}` : `初始记录：${selectedTag}`}
            </Text>
            <span className="deai-meta-text" style={{ fontVariantNumeric: 'tabular-nums' }}>
              {previewDiff
                ? `${previewDiff.stats.changedHunks} 处变动 · ${selectedRev.charCount} 字`
                : `${selectedRev.charCount} 字`}
            </span>
          </HStack>

          <HStack gap={2} vAlign="center" style={{ flexWrap: 'wrap' }}>
            {selectedRev.id !== project.headRevisionId && (
              <Button
                label="恢复此版本"
                variant="secondary"
                icon={<Icon icon={ArrowUturnLeftIcon} size="sm" />}
                onClick={() => onRestoreRevision(selectedRev.id)}
              />
            )}
            {parentRev && (
              <Button
                label="全屏双栏对比"
                variant="primary"
                icon={<Icon icon={ArrowsRightLeftIcon} size="sm" />}
                onClick={() => onSelectCompare(parentRev.id, selectedRev.id)}
              />
            )}
          </HStack>
        </div>

        {parentRev && previewDiff && (
          <div className="deai-history-preview-scroll">
            {previewHunks.length > previewLimit && (
              <Banner
                status="info"
                title={`本次共 ${previewHunks.length} 处变动，预览先显示前 ${previewLimit} 处`}
                description="完整内容可用「全屏双栏对比」查看，或在下方展开全部。"
              />
            )}
            <IdeaDiffGrid
              baseRev={parentRev}
              targetRev={selectedRev}
              baseLabel={parentTag ?? undefined}
              targetLabel={selectedTag}
              hunks={previewHunks.slice(0, previewLimit)}
              layoutMode="split"
              activeChangeHunkId={null}
              canRevert={Boolean(onRevertHunk && selectedRev.id === project.headRevisionId)}
              onRevertSingleHunk={
                onRevertHunk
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
        )}
      </div>
    </div>
  );
}
