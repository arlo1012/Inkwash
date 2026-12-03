import { useState } from 'react';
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
import { DataTableFrame, TableLoadingSkeleton } from '../../../components/DataTableFrame';
import { fetchAdminLogs } from '../../../infra/api/admin';
import { useDebouncedValue } from '../../../shared/async';
import { formatTime, OPERATION_LABELS } from '../../../shared/format';
import { useSwrData } from '../../../shared/swrCache';
import { AdminTabHeader, useAdminRefreshToken } from '../AdminLayout';

export function LogsTab() {
  const showToast = useToast();
  const refreshToken = useAdminRefreshToken();

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(30);
  const [filterUserId, setFilterUserId] = useState('');
  const [filterModelId, setFilterModelId] = useState('');
  const [filterOp, setFilterOp] = useState('all');
  const [filterStatus, setFilterStatus] = useState('all');

  const debouncedUserId = useDebouncedValue(filterUserId, 300);
  const debouncedModelId = useDebouncedValue(filterModelId, 300);
  const trimmedUserId = debouncedUserId.trim();
  const trimmedModelId = debouncedModelId.trim();
  const cacheKey = `admin:logs:${trimmedUserId}:${trimmedModelId}:${filterOp}:${filterStatus}:${page}:${pageSize}`;

  const { data, isInitialLoading, reload } = useSwrData<{
    items: CallLogItem[];
    total: number;
  }>(
    cacheKey,
    (signal) =>
      fetchAdminLogs({
        userId: trimmedUserId || undefined,
        modelId: trimmedModelId || undefined,
        operation: filterOp === 'all' ? undefined : filterOp,
        status: filterStatus === 'all' ? undefined : filterStatus,
        limit: pageSize,
        offset: (Math.max(1, page) - 1) * pageSize,
        signal,
      }),
    [refreshToken],
    {
      onError: (err) => {
        showToast({
          body: err instanceof Error ? err.message : '加载日志失败',
          uniqueID: 'adm-log-err',
        });
      },
    },
  );

  const logs = data?.items ?? [];
  const total = data?.total ?? 0;

  const hasActiveFilters =
    Boolean(filterUserId.trim()) ||
    Boolean(filterModelId.trim()) ||
    filterOp !== 'all' ||
    filterStatus !== 'all';

  const handleApply = () => {
    setPage(1);
    void reload();
  };

  const handleReset = () => {
    setFilterUserId('');
    setFilterModelId('');
    setFilterOp('all');
    setFilterStatus('all');
    setPage(1);
  };

  const columns: TableColumn<CallLogItem>[] = [
    {
      key: 'createdAt',
      header: '时间',
      width: pixel(168),
      renderCell: (l) => (
        <Text type="supporting" color="secondary">
          {formatTime(l.createdAt)}
        </Text>
      ),
    },
    {
      key: 'userName',
      header: '用户',
      width: proportional(1.2, { minWidth: 180 }),
      renderCell: (l) => (
        <VStack gap={0}>
          <Text type="supporting" weight="medium" maxLines={1}>
            {l.userName ?? l.userId ?? '匿名'}
          </Text>
          {l.userEmail && (
            <Text type="supporting" color="secondary" maxLines={1}>
              {l.userEmail}
            </Text>
          )}
        </VStack>
      ),
    },
    {
      key: 'modelName',
      header: '模型 / 操作',
      width: proportional(1.3, { minWidth: 190 }),
      renderCell: (l) => (
        <VStack gap={0.5}>
          <Text type="supporting" weight="medium" maxLines={1}>
            {l.modelName ?? l.modelId ?? '—'}
          </Text>
          <HStack gap={1} vAlign="center">
            <Token size="sm" color="gray" label={OPERATION_LABELS[l.operation] ?? l.operation} />
          </HStack>
        </VStack>
      ),
    },
    {
      key: 'inputChars',
      header: '字数 (入/出)',
      width: pixel(116),
      align: 'end',
      renderCell: (l) => (
        <Text type="supporting">
          {l.inputChars} / {l.outputChars}
        </Text>
      ),
    },
    {
      key: 'totalTokens',
      header: 'Tokens (入/出)',
      width: pixel(172),
      align: 'end',
      renderCell: (l) => (
        <VStack gap={0} hAlign="end">
          <Text type="supporting">
            {l.inputTokens} / {l.outputTokens}
          </Text>
          <Text type="supporting" color="secondary">
            {l.tokenSource === 'upstream' ? '上游真实' : '本地估算'}
          </Text>
        </VStack>
      ),
    },
    {
      key: 'creditsCharged',
      header: '积分',
      width: pixel(80),
      align: 'end',
      renderCell: (l) => (
        <Text type="supporting" weight="semibold">
          {l.creditsCharged}
        </Text>
      ),
    },
    {
      key: 'elapsedMs',
      header: '耗时 (排队/总)',
      width: pixel(136),
      align: 'end',
      renderCell: (l) => (
        <Text type="supporting" color="secondary">
          {l.queueWaitMs} / {l.elapsedMs} ms
        </Text>
      ),
    },
    {
      key: 'status',
      header: '状态',
      width: pixel(140),
      renderCell: (l) => (
        <HStack gap={1.5} vAlign="center">
          <StatusDot
            variant={l.status === 'ok' ? 'success' : l.status === 'cancelled' ? 'neutral' : 'error'}
            label={l.status === 'ok' ? '成功' : `${l.httpStatus}`}
          />
          <Text type="supporting" maxLines={1}>
            {l.status === 'ok' ? '200 OK' : `${l.httpStatus} ${l.errorCode ?? l.status}`}
          </Text>
        </HStack>
      ),
    },
  ];

  return (
    <>
      <AdminTabHeader
        title="调用日志"
        description="仅保留字数、Token、耗时与积分等审计元数据，不落盘任何文稿正文。"
      />

      <DataTableFrame
        toolbar={
          <>
            <HStack gap={2} vAlign="center" wrap="wrap">
              <TextInput
                size="sm"
                label="按用户 ID 筛选"
                isLabelHidden
                hasClear
                placeholder="用户 ID"
                value={filterUserId}
                onChange={(v) => {
                  setFilterUserId(v);
                  setPage(1);
                }}
                onEnter={handleApply}
                width={200}
              />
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
                width={150}
              />
              <Selector
                size="sm"
                label="按操作类型筛选"
                isLabelHidden
                width={130}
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
                label="按状态筛选"
                isLabelHidden
                width={112}
                value={filterStatus}
                options={[
                  { value: 'all', label: '全部状态' },
                  { value: 'ok', label: '成功' },
                  { value: 'error', label: '失败' },
                  { value: 'cancelled', label: '已取消' },
                ]}
                onChange={(v) => {
                  setFilterStatus(String(v ?? 'all'));
                  setPage(1);
                }}
              />
              <Button size="sm" label="筛选" variant="primary" onClick={handleApply} />
              {hasActiveFilters && (
                <Button size="sm" label="重置" variant="ghost" onClick={handleReset} />
              )}
            </HStack>
            <Text type="supporting" color="secondary">
              仅元数据，不落盘正文
            </Text>
          </>
        }
        footerSummary={`共 ${total.toLocaleString()} 条调用日志`}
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
            isInitialLoading ? (
              <TableLoadingSkeleton />
            ) : (
              <EmptyState
                title={hasActiveFilters ? '当前筛选条件无日志' : '暂无调用日志'}
                description={
                  hasActiveFilters
                    ? '可尝试放宽模型或状态筛选条件。'
                    : '每次检测与改写完成后将自动记录元数据流水。'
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
    </>
  );
}

export default LogsTab;
