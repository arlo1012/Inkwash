import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Selector } from '@astryxdesign/core/Selector';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { pixel, proportional, Table, type TableColumn } from '@astryxdesign/core/Table';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useToast } from '@astryxdesign/core/Toast';
import { Token } from '@astryxdesign/core/Token';
import type { CallLogItem } from '@inkwash/core';
import { DataTableFrame } from '../../components/DataTableFrame';
import { fetchAccountLogs } from '../../infra/api/account';
import { isAbortError, useDebouncedValue } from '../../shared/async';
import { formatDuration, formatTime, OPERATION_LABELS } from '../../shared/format';
import { AccountPageShell } from './AccountPageHeader';

export function EngineCallsPage() {
  const showToast = useToast();

  const [logs, setLogs] = useState<CallLogItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(30);
  const [filterModelId, setFilterModelId] = useState('');
  const [filterOp, setFilterOp] = useState('all');
  const [filterStatus, setFilterStatus] = useState('all');
  const [isRefreshing, setIsRefreshing] = useState(false);

  const debouncedModelId = useDebouncedValue(filterModelId, 300);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => abortRef.current?.abort();
  }, []);

  const loadLogs = useCallback(
    async (
      nextPage = page,
      nextPageSize = pageSize,
      filters?: { modelId?: string; op?: string; status?: string },
    ) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const activeModelId = (filters?.modelId ?? debouncedModelId).trim();
      const activeOp = filters?.op ?? filterOp;
      const activeStatus = filters?.status ?? filterStatus;
      try {
        const res = await fetchAccountLogs({
          modelId: activeModelId || undefined,
          operation: activeOp === 'all' ? undefined : activeOp,
          status: activeStatus === 'all' ? undefined : activeStatus,
          limit: nextPageSize,
          offset: (Math.max(1, nextPage) - 1) * nextPageSize,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setLogs(res.items);
        setTotal(res.total);
      } catch (err) {
        if (isAbortError(err) || controller.signal.aborted) return;
        showToast({
          body: err instanceof Error ? err.message : '加载引擎调用失败',
          uniqueID: 'pa-log-err',
        });
      }
    },
    [debouncedModelId, filterOp, filterStatus, page, pageSize, showToast],
  );

  useEffect(() => {
    void loadLogs(page, pageSize);
  }, [loadLogs, page, pageSize]);

  const handleRefresh = async () => {
    setIsRefreshing(true);
    try {
      await loadLogs(page, pageSize, {
        modelId: filterModelId,
        op: filterOp,
        status: filterStatus,
      });
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleApply = () => {
    setPage(1);
    void loadLogs(1, pageSize, { modelId: filterModelId, op: filterOp, status: filterStatus });
  };

  const handleReset = () => {
    setFilterModelId('');
    setFilterOp('all');
    setFilterStatus('all');
    setPage(1);
    void loadLogs(1, pageSize, { modelId: '', op: 'all', status: 'all' });
  };

  const hasActiveFilters =
    Boolean(filterModelId.trim()) || filterOp !== 'all' || filterStatus !== 'all';

  const columns: TableColumn<CallLogItem>[] = [
    {
      key: 'createdAt',
      header: '调用时间',
      width: pixel(168),
      renderCell: (l) => (
        <Text type="supporting" color="secondary" maxLines={1}>
          {formatTime(l.createdAt)}
        </Text>
      ),
    },
    {
      key: 'modelId',
      header: '模型 / 接口',
      width: proportional(1.5, { minWidth: 220 }),
      renderCell: (l) => (
        <VStack gap={0.5}>
          <Text type="body" weight="semibold" maxLines={1}>
            {l.modelName ?? l.modelId ?? '默认模型'}
          </Text>
          <HStack gap={1.5} vAlign="center">
            <Token size="sm" color="gray" label={OPERATION_LABELS[l.operation] ?? l.operation} />
            <Text type="supporting" color="secondary" maxLines={1}>
              {l.inputChars.toLocaleString()} → {l.outputChars.toLocaleString()} 字
            </Text>
          </HStack>
        </VStack>
      ),
    },
    {
      key: 'status',
      header: '状态',
      width: pixel(136),
      renderCell: (l) => (
        <HStack gap={1.5} vAlign="center">
          <StatusDot
            variant={l.status === 'ok' ? 'success' : l.status === 'cancelled' ? 'warning' : 'error'}
            label={l.status}
          />
          <Text type="supporting" maxLines={1}>
            {l.status === 'ok'
              ? '成功'
              : l.status === 'cancelled'
                ? '已取消'
                : (l.errorCode ?? `HTTP ${l.httpStatus}`)}
          </Text>
        </HStack>
      ),
    },
    {
      key: 'totalTokens',
      header: 'Token (入/出)',
      width: pixel(172),
      align: 'end',
      renderCell: (l) => (
        <VStack gap={0} hAlign="end">
          <Text type="supporting" weight="semibold">
            {l.totalTokens.toLocaleString()}
          </Text>
          <Text type="supporting" color="secondary">
            {l.inputTokens}/{l.outputTokens} · {l.tokenSource === 'upstream' ? '真实' : '估算'}
          </Text>
        </VStack>
      ),
    },
    {
      key: 'creditsCharged',
      header: '扣费',
      width: pixel(88),
      align: 'end',
      renderCell: (l) => (
        <Text type="supporting" weight="semibold">
          {l.creditsCharged > 0 ? `-${l.creditsCharged}` : '0'}
        </Text>
      ),
    },
    {
      key: 'elapsedMs',
      header: '耗时',
      width: pixel(88),
      align: 'end',
      renderCell: (l) => (
        <Text type="supporting" color="secondary">
          {formatDuration(l.elapsedMs)}
        </Text>
      ),
    },
  ];

  return (
    <AccountPageShell
      title="引擎调用"
      description="检索全部检测、局部精修与整章改写记录（包含失败、取消及零扣费调用，仅保留元数据）。"
      isRefreshing={isRefreshing}
      onRefresh={() => void handleRefresh()}
    >
      <DataTableFrame
        toolbar={
          <>
            <HStack gap={2} vAlign="center" wrap="wrap">
              <TextInput
                size="sm"
                label="按模型 ID 筛选"
                isLabelHidden
                hasClear
                placeholder="按模型 ID 筛选"
                value={filterModelId}
                onChange={(v) => {
                  setFilterModelId(v);
                  setPage(1);
                }}
                onEnter={handleApply}
                width={170}
              />
              <Selector
                size="sm"
                label="按操作类型筛选"
                isLabelHidden
                width={132}
                value={filterOp}
                options={[
                  { value: 'all', label: '全部操作' },
                  { value: 'scan', label: '全文检测' },
                  { value: 'surgical', label: '局部精修' },
                  { value: 'surgical-batch', label: '批量精修' },
                  { value: 'rewrite', label: '整章改写' },
                ]}
                onChange={(v) => {
                  setFilterOp(String(v ?? 'all'));
                  setPage(1);
                }}
              />
              <Selector
                size="sm"
                label="按调用状态筛选"
                isLabelHidden
                width={120}
                value={filterStatus}
                options={[
                  { value: 'all', label: '全部状态' },
                  { value: 'ok', label: '仅成功' },
                  { value: 'error', label: '仅失败' },
                  { value: 'cancelled', label: '已取消' },
                ]}
                onChange={(v) => {
                  setFilterStatus(String(v ?? 'all'));
                  setPage(1);
                }}
              />
              <Button size="sm" label="查询" variant="secondary" onClick={handleApply} />
              {hasActiveFilters && (
                <Button size="sm" label="重置" variant="ghost" onClick={handleReset} />
              )}
            </HStack>
            <Text type="supporting" color="secondary">
              包含全部成功、失败及零扣费调用（仅元数据）
            </Text>
          </>
        }
        footerSummary={`共 ${total.toLocaleString()} 条引擎调用记录`}
        pagination={{
          page,
          pageSize,
          totalItems: total,
          pageSizeOptions: [20, 30, 50, 100],
          onPageChange: setPage,
          onPageSizeChange: setPageSize,
        }}
      >
        <Table
          data={logs}
          columns={columns}
          idKey="id"
          density="compact"
          dividers="rows"
          hasHover
          emptyState={
            <EmptyState
              title={hasActiveFilters ? '没有匹配的调用日志' : '你还没有产生引擎调用记录'}
              description={
                hasActiveFilters
                  ? '可放宽筛选条件或重置筛选后重新查询。'
                  : '在工作台执行检测、局部精修或整章改写后，明细会显示在这里。'
              }
              actions={
                hasActiveFilters ? (
                  <Button label="重置筛选" variant="secondary" size="sm" onClick={handleReset} />
                ) : undefined
              }
              isCompact
            />
          }
        />
      </DataTableFrame>
    </AccountPageShell>
  );
}

export default EngineCallsPage;
