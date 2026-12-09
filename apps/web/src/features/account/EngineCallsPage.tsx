import { useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Selector } from '@astryxdesign/core/Selector';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { pixel, proportional, type TableColumn } from '@astryxdesign/core/Table';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Token } from '@astryxdesign/core/Token';
import type { CallLogItem } from '@inkwash/core';
import { PagedTableView, usePagedTable } from '../../components/PagedTableView';
import { fetchAccountLogs } from '../../infra/api/account';
import { useDebouncedValue } from '../../shared/async';
import { formatDuration, formatTime, OPERATION_LABELS } from '../../shared/format';
import { AccountPageShell } from './AccountPageHeader';

const OP_OPTIONS = [
  { value: 'all', label: '全部操作' },
  { value: 'scan', label: '全文检测' },
  { value: 'surgical', label: '局部精修' },
  { value: 'surgical-batch', label: '批量精修' },
  { value: 'rewrite', label: '整章改写' },
];
const STATUS_OPTIONS = [
  { value: 'all', label: '全部状态' },
  { value: 'ok', label: '仅成功' },
  { value: 'error', label: '仅失败' },
  { value: 'cancelled', label: '已取消' },
];

const COLUMNS: TableColumn<CallLogItem>[] = [
  {
    key: 'createdAt',
    header: '调用时间',
    width: pixel(168),
    renderCell: (l) => <Text type="supporting" color="secondary" maxLines={1}>{formatTime(l.createdAt)}</Text>,
  },
  {
    key: 'modelId',
    header: '模型 / 接口',
    width: proportional(1.5, { minWidth: 220 }),
    renderCell: (l) => (
      <VStack gap={0.5}>
        <Text type="body" weight="semibold" maxLines={1}>{l.modelName ?? l.modelId ?? '默认模型'}</Text>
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
        <StatusDot variant={l.status === 'ok' ? 'success' : l.status === 'cancelled' ? 'warning' : 'error'} label={l.status} />
        <Text type="supporting" maxLines={1}>
          {l.status === 'ok' ? '成功' : l.status === 'cancelled' ? '已取消' : (l.errorCode ?? `HTTP ${l.httpStatus}`)}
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
        <Text type="supporting" weight="semibold">{l.totalTokens.toLocaleString()}</Text>
        <Text type="supporting" color="secondary">{l.inputTokens}/{l.outputTokens} · {l.tokenSource === 'upstream' ? '真实' : '估算'}</Text>
      </VStack>
    ),
  },
  {
    key: 'creditsCharged',
    header: '扣费',
    width: pixel(88),
    align: 'end',
    renderCell: (l) => <Text type="supporting" weight="semibold">{l.creditsCharged > 0 ? `-${l.creditsCharged}` : '0'}</Text>,
  },
  {
    key: 'elapsedMs',
    header: '耗时',
    width: pixel(88),
    align: 'end',
    renderCell: (l) => <Text type="supporting" color="secondary">{formatDuration(l.elapsedMs)}</Text>,
  },
];

export function EngineCallsPage() {
  const [filterModelId, setFilterModelId] = useState('');
  const [filterOp, setFilterOp] = useState('all');
  const [filterStatus, setFilterStatus] = useState('all');
  const trimmedModelId = useDebouncedValue(filterModelId, 300).trim();

  const table = usePagedTable<CallLogItem>({
    cacheKeyPrefix: 'account:logs',
    filterKey: `${trimmedModelId}:${filterOp}:${filterStatus}`,
    errorMessage: '加载引擎调用失败',
    errorToastId: 'pa-log-err',
    fetcher: ({ limit, offset, signal }) =>
      fetchAccountLogs({
        modelId: trimmedModelId || undefined,
        operation: filterOp === 'all' ? undefined : filterOp,
        status: filterStatus === 'all' ? undefined : filterStatus,
        limit,
        offset,
        signal,
      }),
  });

  const hasFilters = Boolean(filterModelId.trim()) || filterOp !== 'all' || filterStatus !== 'all';
  const reset = () => { setFilterModelId(''); setFilterOp('all'); setFilterStatus('all'); table.setPage(1); };

  return (
    <AccountPageShell
      title="引擎调用"
      description="检索全部检测、局部精修与整章改写记录（包含失败、取消及零扣费调用，仅保留元数据）。"
      isRefreshing={table.isRefreshing}
      onRefresh={() => void table.refresh()}
    >
      <PagedTableView
        items={table.items}
        total={table.total}
        columns={COLUMNS}
        idKey="id"
        page={table.page}
        pageSize={table.pageSize}
        onPageChange={table.setPage}
        onPageSizeChange={table.setPageSize}
        isInitialLoading={table.isInitialLoading}
        footerSummary={`共 ${table.total.toLocaleString()} 条引擎调用记录`}
        emptyTitle={hasFilters ? '没有匹配的调用日志' : '你还没有产生引擎调用记录'}
        emptyDescription={hasFilters ? '可放宽筛选条件或重置筛选后重新查询。' : '在工作台执行检测、局部精修或整章改写后，明细会显示在这里。'}
        emptyActions={hasFilters ? <Button label="重置筛选" variant="secondary" size="sm" onClick={reset} /> : undefined}
        toolbar={
          <>
            <HStack gap={2} vAlign="center" wrap="wrap">
              <TextInput size="sm" label="按模型 ID 筛选" isLabelHidden hasClear placeholder="按模型 ID 筛选" value={filterModelId} onChange={(v) => { setFilterModelId(v); table.setPage(1); }} onEnter={() => { table.setPage(1); void table.reload(); }} width={170} />
              <Selector size="sm" label="按操作类型筛选" isLabelHidden width={132} value={filterOp} options={OP_OPTIONS} onChange={(v) => { setFilterOp(String(v ?? 'all')); table.setPage(1); }} />
              <Selector size="sm" label="按调用状态筛选" isLabelHidden width={120} value={filterStatus} options={STATUS_OPTIONS} onChange={(v) => { setFilterStatus(String(v ?? 'all')); table.setPage(1); }} />
              <Button size="sm" label="查询" variant="secondary" onClick={() => { table.setPage(1); void table.reload(); }} />
              {hasFilters && <Button size="sm" label="重置" variant="ghost" onClick={reset} />}
            </HStack>
            <Text type="supporting" color="secondary">包含全部成功、失败及零扣费调用（仅元数据）</Text>
          </>
        }
      />
    </AccountPageShell>
  );
}

export default EngineCallsPage;
