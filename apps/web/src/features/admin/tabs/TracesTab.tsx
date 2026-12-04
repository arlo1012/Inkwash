import { useEffect, useState } from 'react';
import { ArrowDownTrayIcon, EyeIcon, TrashIcon } from '@heroicons/react/24/outline';
import { useImperativeAlertDialog } from '@astryxdesign/core/AlertDialog';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Divider } from '@astryxdesign/core/Divider';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Grid } from '@astryxdesign/core/Grid';
import { Icon } from '@astryxdesign/core/Icon';
import { HStack, Layout, LayoutContent, LayoutFooter, VStack } from '@astryxdesign/core/Layout';
import { Selector } from '@astryxdesign/core/Selector';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { pixel, proportional, Table, type TableColumn } from '@astryxdesign/core/Table';
import { Heading, Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useToast } from '@astryxdesign/core/Toast';
import { Token, type TokenColor } from '@astryxdesign/core/Token';
import {
  TRACE_PRESET_TAGS,
  TRACE_VERDICT_LABELS,
  type EditTraceDetail,
  type EditTraceSummaryItem,
  type TraceVerdict,
} from '@inkwash/core';
import { DataTableFrame, TableLoadingSkeleton } from '../../../components/DataTableFrame';
import {
  deleteAdminTrace,
  fetchAdminTraceDetail,
  fetchAdminTraces,
  getAdminTracesExportUrl,
} from '../../../infra/api/traces';
import { useDebouncedValue } from '../../../shared/async';
import { formatTime } from '../../../shared/format';
import { invalidateSwrCache, useSwrData } from '../../../shared/swrCache';
import { AdminTabHeader, useAdminRefreshToken } from '../AdminLayout';

const VERDICT_COLORS: Record<TraceVerdict, TokenColor> = {
  unresolved_internal: 'red',
  internal_green_external_fail: 'orange',
  dual_green_good: 'green',
  slow_or_stalled: 'yellow',
  fidelity_issue: 'purple',
  other: 'gray',
};

const ACTOR_LABELS: Record<string, string> = {
  user: '用户编辑',
  format: '排版格式化',
  'agent-self-fix': '助手自改',
  'agent-trim': '助手精简',
  'agent-verify': '助手保真修补',
  'engine-rewrite': '引擎整章',
  'engine-patch': '引擎局部',
  'hunk-revert': '片段回退',
  'disk-sync': '本地同步',
  import: '导入/初稿',
};

function formatDuration(sec: number): string {
  if (sec < 60) return `${sec}s`;
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  if (mins < 60) return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hrs}h ${remMins}m` : `${hrs}h`;
}

function formatProb(value: number | null): string {
  if (value === null) return '—';
  return `${(value * 100).toFixed(1)}%`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function downloadJsonFile(filename: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], {
    type: 'application/json;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function TracesTab() {
  const showToast = useToast();
  const confirmDialog = useImperativeAlertDialog();
  const refreshToken = useAdminRefreshToken();

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [filterQuery, setFilterQuery] = useState('');
  const [filterVerdict, setFilterVerdict] = useState<string>('all');
  const [filterTag, setFilterTag] = useState<string>('all');
  const [exporting, setExporting] = useState(false);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<EditTraceDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  const debouncedQuery = useDebouncedValue(filterQuery, 300).trim();
  const verdictParam = filterVerdict === 'all' ? undefined : (filterVerdict as TraceVerdict);
  const tagParam = filterTag === 'all' ? undefined : filterTag;

  const cacheKey = `admin:traces:${debouncedQuery}:${filterVerdict}:${filterTag}:${page}:${pageSize}`;
  const { data, isInitialLoading, reload } = useSwrData<{
    items: EditTraceSummaryItem[];
    total: number;
  }>(
    cacheKey,
    (signal) =>
      fetchAdminTraces({
        query: debouncedQuery || undefined,
        verdict: verdictParam,
        tag: tagParam,
        limit: pageSize,
        offset: (Math.max(1, page) - 1) * pageSize,
        signal,
      }),
    [refreshToken],
    {
      onError: (err) => {
        showToast({
          body: err instanceof Error ? err.message : '加载改造样本失败',
          uniqueID: 'adm-trace-err',
        });
      },
    },
  );

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    setLoadingDetail(true);
    void fetchAdminTraceDetail(selectedId)
      .then((res) => {
        if (!cancelled) setDetail(res);
      })
      .catch((err) => {
        if (!cancelled) {
          showToast({
            body: err instanceof Error ? err.message : '加载样本详情失败',
            uniqueID: 'adm-trace-detail-err',
          });
          setSelectedId(null);
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingDetail(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedId, showToast]);

  const items = data?.items ?? [];
  const total = data?.total ?? 0;

  const hasActiveFilters =
    Boolean(filterQuery.trim()) || filterVerdict !== 'all' || filterTag !== 'all';

  const handleApply = () => {
    setPage(1);
    void reload();
  };

  const handleReset = () => {
    setFilterQuery('');
    setFilterVerdict('all');
    setFilterTag('all');
    setPage(1);
  };

  const handleExportJsonl = async () => {
    setExporting(true);
    try {
      const url = getAdminTracesExportUrl({
        query: debouncedQuery || undefined,
        verdict: verdictParam,
        tag: tagParam,
        limit: 500,
      });
      const res = await fetch(url, { credentials: 'include' });
      if (!res.ok) {
        throw new Error(`导出失败 (${res.status})`);
      }
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = `inkwash-edit-traces-${new Date().toISOString().slice(0, 10)}.jsonl`;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(objUrl), 1500);
      showToast({ body: '已导出 JSONL 训练样本集', uniqueID: 'adm-trace-export' });
    } catch (err) {
      showToast({
        body: err instanceof Error ? err.message : '导出 JSONL 失败',
        uniqueID: 'adm-trace-export-err',
      });
    } finally {
      setExporting(false);
    }
  };

  const handleDelete = (item: EditTraceSummaryItem) => {
    confirmDialog.show({
      title: '删除该条改造记录？',
      description: `将永久删除「${item.projectTitle}」（${formatTime(item.createdAt)}）的完整轨迹数据，无法恢复。`,
      actionLabel: '确认删除',
      onAction: () => {
        confirmDialog.hide();
        void deleteAdminTrace(item.id)
          .then(() => {
            if (selectedId === item.id) setSelectedId(null);
            invalidateSwrCache('admin:traces:');
            void reload();
            showToast({ body: '已删除该条改造记录', uniqueID: 'adm-trace-del-ok' });
          })
          .catch((err) => {
            showToast({
              body: err instanceof Error ? err.message : '删除失败',
              uniqueID: 'adm-trace-del-err',
            });
          });
      },
    });
  };

  const columns: TableColumn<EditTraceSummaryItem>[] = [
    {
      key: 'createdAt',
      header: '上传时间',
      width: pixel(156),
      renderCell: (row) => (
        <Text type="supporting" color="secondary">
          {formatTime(row.createdAt)}
        </Text>
      ),
    },
    {
      key: 'projectTitle',
      header: '章节 / 上传者',
      width: proportional(1.3, { minWidth: 180 }),
      renderCell: (row) => (
        <VStack gap={0.5}>
          <Text type="supporting" weight="medium" maxLines={1}>
            {row.projectTitle}
          </Text>
          <Text type="supporting" color="secondary" maxLines={1}>
            {row.userName ?? row.userId ?? '匿名'}
            {row.modelId ? ` · ${row.modelId}` : ''}
          </Text>
        </VStack>
      ),
    },
    {
      key: 'verdict',
      header: '结论 / 朱雀结果',
      width: proportional(1.2, { minWidth: 170 }),
      renderCell: (row) => (
        <VStack gap={0.5}>
          <HStack gap={1}>
            <Token
              size="sm"
              color={VERDICT_COLORS[row.verdict]}
              label={TRACE_VERDICT_LABELS[row.verdict]}
            />
          </HStack>
          {row.zhuqueResult && (
            <Text type="supporting" color="secondary" maxLines={1}>
              朱雀：{row.zhuqueResult}
            </Text>
          )}
        </VStack>
      ),
    },
    {
      key: 'tags',
      header: '标签与备注',
      width: proportional(1.5, { minWidth: 200 }),
      renderCell: (row) => (
        <VStack gap={0.5}>
          {row.tags.length > 0 && (
            <HStack gap={1} wrap="wrap">
              {row.tags.slice(0, 3).map((tag) => (
                <Token key={tag} size="sm" color="gray" label={tag} />
              ))}
              {row.tags.length > 3 && (
                <Token size="sm" color="gray" label={`+${row.tags.length - 3}`} />
              )}
            </HStack>
          )}
          {row.note ? (
            <Text type="supporting" color="secondary" maxLines={2}>
              {row.note}
            </Text>
          ) : (
            row.tags.length === 0 && (
              <Text type="supporting" color="secondary">
                —
              </Text>
            )
          )}
        </VStack>
      ),
    },
    {
      key: 'stats',
      header: '版本 / 对话 / 耗时',
      width: pixel(150),
      renderCell: (row) => (
        <VStack gap={0}>
          <Text type="supporting">
            {row.revisionCount} 版 · {row.turnCount} 轮
          </Text>
          <Text type="supporting" color="secondary">
            {formatDuration(row.durationSec)} · {formatBytes(row.payloadBytes)}
          </Text>
        </VStack>
      ),
    },
    {
      key: 'scores',
      header: 'AI 分变化',
      width: pixel(148),
      renderCell: (row) => (
        <VStack gap={0}>
          <Text type="supporting">
            段 {formatProb(row.initialSegAi)} → {formatProb(row.finalSegAi)}
          </Text>
          <Text type="supporting" color="secondary">
            峰 {formatProb(row.initialWinMax)} → {formatProb(row.finalWinMax)}
          </Text>
        </VStack>
      ),
    },
    {
      key: 'actions',
      header: '操作',
      width: pixel(136),
      align: 'end',
      renderCell: (row) => (
        <HStack gap={1} hAlign="end">
          <Button
            size="sm"
            variant="secondary"
            label="详情"
            icon={<Icon icon={EyeIcon} size="sm" />}
            onClick={() => setSelectedId(row.id)}
          />
          <Button
            size="sm"
            variant="ghost"
            label="删除"
            icon={<Icon icon={TrashIcon} size="sm" />}
            onClick={() => handleDelete(row)}
          />
        </HStack>
      ),
    },
  ];

  return (
    <>
      <AdminTabHeader
        title="多轮改造样本库"
        description="由工作台手动上传的多轮改造记录（版本树、检测分数变化、保真告警与脱敏助手轨迹），支持一键导出 JSONL 供模型迭代分析。"
        action={
          <Button
            label={exporting ? '导出中…' : '导出当前筛选 JSONL'}
            variant="primary"
            size="sm"
            icon={<Icon icon={ArrowDownTrayIcon} size="sm" />}
            isLoading={exporting}
            isDisabled={exporting || total === 0}
            onClick={() => void handleExportJsonl()}
          />
        }
      />

      <DataTableFrame
        toolbar={
          <>
            <HStack gap={2} vAlign="center" wrap="wrap">
              <TextInput
                size="sm"
                label="搜索章节、备注或朱雀结果"
                isLabelHidden
                hasClear
                placeholder="搜索章节名 / 备注 / 朱雀结果 / 上传者"
                value={filterQuery}
                onChange={(v) => {
                  setFilterQuery(v);
                  setPage(1);
                }}
                onEnter={handleApply}
                width={260}
              />
              <Selector
                size="sm"
                label="按结论筛选"
                isLabelHidden
                width={176}
                value={filterVerdict}
                options={[
                  { value: 'all', label: '全部结论' },
                  ...(Object.keys(TRACE_VERDICT_LABELS) as TraceVerdict[]).map((k) => ({
                    value: k,
                    label: TRACE_VERDICT_LABELS[k],
                  })),
                ]}
                onChange={(v) => {
                  setFilterVerdict(String(v ?? 'all'));
                  setPage(1);
                }}
              />
              <Selector
                size="sm"
                label="按标签筛选"
                isLabelHidden
                width={170}
                value={filterTag}
                options={[
                  { value: 'all', label: '全部标签' },
                  ...TRACE_PRESET_TAGS.map((tag) => ({ value: tag, label: tag })),
                ]}
                onChange={(v) => {
                  setFilterTag(String(v ?? 'all'));
                  setPage(1);
                }}
              />
              <Button size="sm" label="筛选" variant="primary" onClick={handleApply} />
              {hasActiveFilters && (
                <Button size="sm" label="重置" variant="ghost" onClick={handleReset} />
              )}
            </HStack>
            <Text type="supporting" color="secondary">
              可在「系统与登录」切换上传权限开关
            </Text>
          </>
        }
        footerSummary={`共 ${total.toLocaleString()} 条改造记录`}
        pagination={{
          page,
          pageSize,
          totalItems: total,
          pageSizeOptions: [20, 30, 50],
          onPageChange: setPage,
          onPageSizeChange: setPageSize,
        }}
      >
        <Table
          data={items}
          columns={columns}
          idKey="id"
          density="compact"
          dividers="rows"
          hasHover
          emptyState={
            isInitialLoading ? (
              <TableLoadingSkeleton />
            ) : (
              <EmptyState
                title={hasActiveFilters ? '当前筛选条件无改造记录' : '暂无手动上传的改造记录'}
                description={
                  hasActiveFilters
                    ? '尝试放宽结论或标签条件再查看。'
                    : '在工作台完成多轮改造后，点击顶部「上传记录」按钮即可将完整轨迹收录到这里。'
                }
                actions={
                  hasActiveFilters ? (
                    <Button label="重置筛选" variant="secondary" size="sm" onClick={handleReset} />
                  ) : undefined
                }
                isCompact
              />
            )
          }
        />
      </DataTableFrame>

      {selectedId && (
        <Dialog
          isOpen
          onOpenChange={(open) => {
            if (!open) setSelectedId(null);
          }}
          purpose="form"
          width={860}
          maxHeight="min(860px, calc(100dvh - 2rem))"
        >
          <Layout
            header={
              <DialogHeader
                title={detail ? `改造轨迹详情：${detail.projectTitle}` : '正在加载改造轨迹…'}
                subtitle={
                  detail
                    ? `记录 ID: ${detail.id} · 上传于 ${formatTime(detail.createdAt)} · ${formatBytes(detail.payloadBytes)}`
                    : undefined
                }
                hasDivider
                onOpenChange={(open) => {
                  if (!open) setSelectedId(null);
                }}
              />
            }
            content={
              <LayoutContent padding={4}>
                {loadingDetail || !detail ? (
                  <VStack gap={3}>
                    <Skeleton height={28} width="50%" />
                    <Skeleton height={96} />
                    <Skeleton height={160} />
                  </VStack>
                ) : (
                  <VStack gap={4}>
                    <Card>
                      <VStack gap={3}>
                        <HStack gap={1.5} wrap="wrap" vAlign="center">
                          <Token
                            size="sm"
                            color={VERDICT_COLORS[detail.verdict]}
                            label={TRACE_VERDICT_LABELS[detail.verdict]}
                          />
                          {detail.zhuqueResult && (
                            <Token size="sm" color="blue" label={`朱雀：${detail.zhuqueResult}`} />
                          )}
                          {detail.payload.modelId && (
                            <Token
                              size="sm"
                              color="gray"
                              label={`引擎：${detail.payload.modelId}`}
                            />
                          )}
                          {detail.payload.assistantModel && (
                            <Token
                              size="sm"
                              color="gray"
                              label={`助手：${detail.payload.assistantModel}`}
                            />
                          )}
                          <Token
                            size="sm"
                            color="gray"
                            label={`策略：${detail.payload.policy.inkwashMode} / ${detail.payload.policy.targetLevel}`}
                          />
                        </HStack>

                        {detail.tags.length > 0 && (
                          <HStack gap={1} wrap="wrap">
                            {detail.tags.map((tag) => (
                              <Token key={tag} size="sm" color="gray" label={tag} />
                            ))}
                          </HStack>
                        )}

                        {detail.note && <Text type="supporting">备注：{detail.note}</Text>}

                        <Grid columns={{ minWidth: 150, max: 4, repeat: 'fit' }} gap={3}>
                          <VStack gap={0}>
                            <Text type="supporting" color="secondary">
                              版本数（主线 / 侧分支）
                            </Text>
                            <Text type="body" weight="medium">
                              {detail.payload.stats.revisionCount}（
                              {detail.payload.stats.mainLineCount} /{' '}
                              {detail.payload.stats.sideBranchCount}）
                            </Text>
                          </VStack>
                          <VStack gap={0}>
                            <Text type="supporting" color="secondary">
                              总耗时 / 工具耗时
                            </Text>
                            <Text type="body" weight="medium">
                              {formatDuration(detail.payload.stats.durationSec)} /{' '}
                              {formatDuration(
                                Math.round(detail.payload.stats.totalToolDurationMs / 1000),
                              )}
                            </Text>
                          </VStack>
                          <VStack gap={0}>
                            <Text type="supporting" color="secondary">
                              AI 分变化（段 / 峰窗）
                            </Text>
                            <Text type="body" weight="medium">
                              {formatProb(detail.payload.stats.initialSegAi)} →{' '}
                              {formatProb(detail.payload.stats.finalSegAi)}
                            </Text>
                            <Text type="supporting" color="secondary">
                              峰 {formatProb(detail.payload.stats.initialWinMax)} →{' '}
                              {formatProb(detail.payload.stats.finalWinMax)}
                            </Text>
                          </VStack>
                          <VStack gap={0}>
                            <Text type="supporting" color="secondary">
                              助手对话 / 工具 / Tokens
                            </Text>
                            <Text type="body" weight="medium">
                              {detail.payload.stats.turnCount} 轮 /{' '}
                              {detail.payload.stats.toolCallCount} 次
                            </Text>
                            <Text type="supporting" color="secondary">
                              {detail.payload.stats.totalInputTokens} 入 /{' '}
                              {detail.payload.stats.totalOutputTokens} 出
                            </Text>
                          </VStack>
                        </Grid>

                        {Object.keys(detail.payload.stats.toolCounts).length > 0 && (
                          <HStack gap={1} wrap="wrap">
                            {Object.entries(detail.payload.stats.toolCounts).map(
                              ([name, count]) => (
                                <Token
                                  key={name}
                                  size="sm"
                                  color="gray"
                                  label={`${name} ×${count}`}
                                />
                              ),
                            )}
                          </HStack>
                        )}
                      </VStack>
                    </Card>

                    <VStack gap={2}>
                      <Heading level={4} accessibilityLevel={2}>
                        多轮版本轨迹（{detail.payload.revisions.length} 版）
                      </Heading>
                      {detail.payload.revisions.map((rev, idx) => (
                        <Card key={rev.id}>
                          <VStack gap={1.5}>
                            <HStack hAlign="between" vAlign="center" wrap="wrap" gap={2}>
                              <HStack gap={1.5} vAlign="center" wrap="wrap">
                                <Token
                                  size="sm"
                                  color="gray"
                                  label={`#${idx + 1} ${rev.shortHash}`}
                                />
                                <Token
                                  size="sm"
                                  color={rev.isOnMainLine ? 'blue' : 'yellow'}
                                  label={
                                    rev.isOnMainLine
                                      ? `主线 · ${rev.branch}`
                                      : `分支 · ${rev.branch}`
                                  }
                                />
                                <Token
                                  size="sm"
                                  color="gray"
                                  label={ACTOR_LABELS[rev.actor] ?? rev.actor}
                                />
                                <Text type="supporting" weight="medium">
                                  {rev.message || '（无提交说明）'}
                                </Text>
                              </HStack>
                              <Text type="supporting" color="secondary">
                                {formatTime(rev.createdAt)} · {rev.paragraphCount} 段 ·{' '}
                                {rev.charCount} 字
                              </Text>
                            </HStack>

                            {rev.scanSummary && (
                              <HStack gap={2} wrap="wrap">
                                <Text type="supporting">
                                  段均值 {formatProb(rev.scanSummary.segmentAiProb)}
                                </Text>
                                <Text type="supporting">
                                  窗口峰值 {formatProb(rev.scanSummary.windowMaxAiProb)}
                                </Text>
                                <Text type="supporting" color="secondary">
                                  窗口通过率(&lt;0.5){' '}
                                  {formatProb(rev.scanSummary.windowPassRateLt05)}
                                </Text>
                                {rev.similarityFromParent !== null && (
                                  <Text type="supporting" color="secondary">
                                    与上版相似度 {(rev.similarityFromParent * 100).toFixed(1)}%
                                  </Text>
                                )}
                              </HStack>
                            )}

                            {rev.fidelityDiff && rev.fidelityDiff.summaryLines.length > 0 && (
                              <Text type="supporting" color="secondary">
                                保真提示：{rev.fidelityDiff.summaryLines.join('；')}
                              </Text>
                            )}

                            {rev.warnings.length > 0 && (
                              <Text type="supporting" color="secondary">
                                告警：{rev.warnings.join('；')}
                              </Text>
                            )}

                            <details>
                              <summary
                                style={{ cursor: 'pointer', fontSize: '0.82rem', opacity: 0.75 }}
                              >
                                展开正文快照（{rev.charCount} 字）
                              </summary>
                              <pre
                                style={{
                                  marginTop: 8,
                                  whiteSpace: 'pre-wrap',
                                  wordBreak: 'break-word',
                                  fontSize: '0.82rem',
                                  maxHeight: 240,
                                  overflow: 'auto',
                                  padding: 10,
                                  borderRadius: 6,
                                  background:
                                    'var(--astryx-color-bg-subtle, rgba(127,127,127,0.08))',
                                }}
                              >
                                {rev.content}
                              </pre>
                            </details>
                          </VStack>
                        </Card>
                      ))}
                    </VStack>

                    {detail.payload.chatTurns.length > 0 && (
                      <>
                        <Divider variant="subtle" />
                        <VStack gap={2}>
                          <Heading level={4} accessibilityLevel={2}>
                            助手对话与工具轨迹（{detail.payload.chatTurns.length} 轮）
                          </Heading>
                          {detail.payload.chatTurns.map((turn, idx) => (
                            <Card key={turn.id}>
                              <VStack gap={1.5}>
                                <HStack hAlign="between" vAlign="center" wrap="wrap" gap={2}>
                                  <HStack gap={1.5} vAlign="center">
                                    <Token
                                      size="sm"
                                      color={turn.role === 'user' ? 'blue' : 'gray'}
                                      label={`#${idx + 1} ${turn.role}`}
                                    />
                                    {(turn.inputTokens || turn.outputTokens) && (
                                      <Text type="supporting" color="secondary">
                                        {turn.inputTokens ?? 0} 入 / {turn.outputTokens ?? 0} 出
                                        tokens
                                      </Text>
                                    )}
                                  </HStack>
                                  <Text type="supporting" color="secondary">
                                    {formatTime(turn.createdAt)}
                                  </Text>
                                </HStack>
                                {turn.content && (
                                  <Text type="supporting" maxLines={4}>
                                    {turn.content}
                                  </Text>
                                )}
                                {turn.toolCalls.length > 0 && (
                                  <HStack gap={1} wrap="wrap">
                                    {turn.toolCalls.map((tc) => (
                                      <Token
                                        key={tc.id}
                                        size="sm"
                                        color={
                                          tc.status === 'failed' || tc.status === 'rejected'
                                            ? 'red'
                                            : tc.status === 'succeeded'
                                              ? 'green'
                                              : 'gray'
                                        }
                                        label={`${tc.name}${tc.durationMs !== undefined ? ` (${(tc.durationMs / 1000).toFixed(1)}s)` : ''}${tc.error ? ' !' : ''}`}
                                      />
                                    ))}
                                  </HStack>
                                )}
                                {turn.error && (
                                  <Text type="supporting" color="secondary">
                                    错误：{turn.error}
                                  </Text>
                                )}
                              </VStack>
                            </Card>
                          ))}
                        </VStack>
                      </>
                    )}
                  </VStack>
                )}
              </LayoutContent>
            }
            footer={
              <LayoutFooter hasDivider padding={3}>
                <HStack hAlign="between" vAlign="center" gap={2}>
                  <Button
                    label="下载单条 JSON"
                    variant="secondary"
                    size="sm"
                    icon={<Icon icon={ArrowDownTrayIcon} size="sm" />}
                    isDisabled={!detail}
                    onClick={() => {
                      if (!detail) return;
                      downloadJsonFile(`inkwash-trace-${detail.id}.json`, detail);
                    }}
                  />
                  <Button
                    label="关闭"
                    variant="primary"
                    size="sm"
                    onClick={() => setSelectedId(null)}
                  />
                </HStack>
              </LayoutFooter>
            }
          />
        </Dialog>
      )}

      {confirmDialog.element}
    </>
  );
}

export default TracesTab;
