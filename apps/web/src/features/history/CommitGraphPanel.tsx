import { useMemo, useRef, useState } from 'react';
import {
  ArrowDownTrayIcon,
  ArrowsRightLeftIcon,
  ArrowUpTrayIcon,
  ArrowUturnLeftIcon,
  MagnifyingGlassIcon,
} from '@heroicons/react/24/outline';
import { Toolbar } from '@astryxdesign/core/Toolbar';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import {
  pixel,
  proportional,
  Table,
  type TableColumn,
  type TablePlugin,
} from '@astryxdesign/core/Table';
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
  getRootRevision,
  type RevisionActor,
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

const ACTOR_LABELS: Record<
  RevisionActor,
  { label: string; variant: 'neutral' | 'info' | 'success' | 'warning' | 'purple' | 'blue' }
> = {
  user: { label: '手工编辑', variant: 'neutral' },
  format: { label: '格式化', variant: 'info' },
  'agent-self-fix': { label: '助手改写', variant: 'blue' },
  'agent-trim': { label: '结构精简', variant: 'purple' },
  'agent-verify': { label: '硬伤修复', variant: 'success' },
  'engine-rewrite': { label: '整章精修', variant: 'warning' },
  'engine-patch': { label: '定点精修', variant: 'warning' },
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

interface HistoryRow extends Record<string, unknown> {
  id: string;
  tag: string;
  isCurrent: boolean;
  message: string;
  actor: RevisionActor;
  chars: number;
  score: string;
  time: string;
}

const historyColumns: TableColumn<HistoryRow>[] = [
  {
    key: 'tag',
    header: '版本',
    width: pixel(112),
    renderCell: (r) => (
      <HStack gap={1} vAlign="center">
        <Badge variant={r.isCurrent ? 'blue' : 'neutral'} label={r.tag} />
        {r.isCurrent && <Badge variant="success" label="当前" />}
      </HStack>
    ),
  },
  { key: 'message', header: '修改说明', width: proportional(1, { minWidth: 120 }) },
  {
    key: 'actor',
    header: '来源',
    width: pixel(108),
    renderCell: (r) => {
      const actor = ACTOR_LABELS[r.actor];
      return <Badge variant={actor.variant} label={actor.label} />;
    },
  },
  { key: 'chars', header: '字数', width: pixel(72), align: 'end' },
  { key: 'score', header: '异味指数', width: pixel(76), align: 'end' },
  { key: 'time', header: '记录时间', width: pixel(112), align: 'end' },
];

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

  const isCompactList = allRevisions.length <= 4;

  const tableRows = useMemo<HistoryRow[]>(
    () =>
      rows.map((rev) => ({
        id: rev.id,
        tag: formatVersionTag(rev, versionMap),
        isCurrent: rev.id === project.headRevisionId,
        message: rev.message,
        actor: rev.actor,
        chars: rev.charCount,
        score: rev.scanReport ? rev.scanReport.summary.segmentAiProb.toFixed(2) : '—',
        time: formatCompactTime(rev.createdAt),
      })),
    [project.headRevisionId, rows, versionMap],
  );

  // Click / Enter on a row selects it for the preview below; the selected row is marked.
  const selectedIdRef = useRef(selectedRev.id);
  selectedIdRef.current = selectedRev.id;
  const rowPlugins = useMemo<Record<string, TablePlugin<HistoryRow>>>(
    () => ({
      selectRow: {
        rowModel: 'flat',
        transformBodyRow: (props, item) => ({
          ...props,
          htmlProps: {
            ...props.htmlProps,
            tabIndex: 0,
            'aria-selected': item.id === selectedIdRef.current,
            'data-selected': item.id === selectedIdRef.current ? 'true' : 'false',
            className: 'inkwash-history-row',
            onClick: () => setSelectedRevId(item.id),
            onKeyDown: (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                setSelectedRevId(item.id);
              }
            },
          },
        }),
      },
    }),
    // Re-create when the selection changes so rows re-render with the new mark.
    [selectedRev.id],
  );

  return (
    <div className="inkwash-history-split">
      {/* Top Toolbar */}
      <Toolbar
        label="修改历史工具栏"
        className="inkwash-sub-toolbar"
        startContent={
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
            <span className="inkwash-meta-text" style={{ fontVariantNumeric: 'tabular-nums' }}>
              共 {allRevisions.length} 条记录
              {search.trim() ? `（匹配 ${rows.length} 条）` : ''}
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

      {/* Top pane: change history (Astryx Table; a row plugin makes rows selectable) */}
      <div className="inkwash-history-table" data-compact={isCompactList ? 'true' : 'false'}>
        <Table<HistoryRow>
          aria-label="单文件修改历史"
          data={tableRows}
          idKey="id"
          columns={historyColumns}
          density="compact"
          textOverflow="truncate"
          hasHover
          plugins={rowPlugins}
          emptyState={<EmptyState title="未找到匹配的历史记录" isCompact />}
        />
      </div>

      {/* Bottom Pane: Linked Change Preview of Selected Version */}
      <div className="inkwash-history-preview">
        <Toolbar
          label="变更预览工具栏"
          className="inkwash-sub-toolbar"
          startContent={
            <HStack gap={2} vAlign="center" style={{ flexWrap: 'wrap' }}>
              <Text type="body" weight="semibold">
                {parentTag ? `变更预览：${parentTag} → ${selectedTag}` : `初始记录：${selectedTag}`}
              </Text>
              <span className="inkwash-meta-text" style={{ fontVariantNumeric: 'tabular-nums' }}>
                {previewDiff
                  ? `${previewDiff.stats.changedHunks} 处变动 · ${selectedRev.charCount} 字`
                  : `${selectedRev.charCount} 字`}
              </span>
            </HStack>
          }
          endContent={
            <HStack gap={2} vAlign="center" style={{ flexWrap: 'wrap' }}>
              {selectedRev.id !== project.headRevisionId && (
                <Button
                  label="恢复此版本"
                  variant="secondary"
                  isDisabled={isBusy}
                  icon={<Icon icon={ArrowUturnLeftIcon} size="sm" />}
                  onClick={() => {
                    if (!isBusy) onRestoreRevision(selectedRev.id);
                  }}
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
          }
        />

        {parentRev && previewDiff && (
          <div className="inkwash-history-preview-scroll">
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
              canRevert={Boolean(
                !isBusy && onRevertHunk && selectedRev.id === project.headRevisionId,
              )}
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
        )}
      </div>
    </div>
  );
}
