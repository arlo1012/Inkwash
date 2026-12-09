import { useState } from 'react';
import { useNavigate } from 'react-router';
import { Button } from '@astryxdesign/core/Button';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Selector } from '@astryxdesign/core/Selector';
import { pixel, proportional, type TableColumn } from '@astryxdesign/core/Table';
import { Text } from '@astryxdesign/core/Text';
import { Token, type TokenColor } from '@astryxdesign/core/Token';
import type { CreditLedgerItem, CreditLedgerKind } from '@inkwash/core';
import { PagedTableView, usePagedTable } from '../../components/PagedTableView';
import { fetchAccountLedger } from '../../infra/api/account';
import { formatDuration, formatTime, OPERATION_LABELS } from '../../shared/format';
import { AccountPageShell } from './AccountPageHeader';

const LEDGER_KIND_META: Record<CreditLedgerKind, { label: string; color: TokenColor }> = {
  signup_bonus: { label: '注册赠分', color: 'blue' },
  daily_checkin: { label: '每日签到', color: 'green' },
  usage_charge: { label: '调用扣费', color: 'gray' },
  admin_adjust: { label: '人工调账', color: 'orange' },
  refund: { label: '退款返还', color: 'teal' },
};

const LEDGER_KIND_OPTIONS = [
  { value: 'all', label: '全部类型' },
  ...Object.entries(LEDGER_KIND_META).map(([value, m]) => ({ value, label: m.label })),
];

const COLUMNS: TableColumn<CreditLedgerItem>[] = [
  {
    key: 'createdAt',
    header: '时间',
    width: pixel(168),
    renderCell: (row) => <Text type="supporting" color="secondary" maxLines={1}>{formatTime(row.createdAt)}</Text>,
  },
  {
    key: 'kind',
    header: '变更类型',
    width: pixel(116),
    renderCell: (row) => <Token size="sm" color={LEDGER_KIND_META[row.kind].color} label={LEDGER_KIND_META[row.kind].label} />,
  },
  {
    key: 'note',
    header: '摘要 / 关联引擎调用',
    width: proportional(2.1, { minWidth: 260 }),
    renderCell: (row) =>
      row.callLog ? (
        <VStack gap={0.5}>
          <HStack gap={1.5} vAlign="center" wrap="wrap">
            <Text type="supporting" weight="semibold" maxLines={1}>
              {row.callLog.modelName ?? row.callLog.modelId ?? '默认模型'}
            </Text>
            <Token size="sm" color="gray" label={OPERATION_LABELS[row.callLog.operation] ?? row.callLog.operation} />
            <Text type="supporting" color="secondary" maxLines={1}>
              {row.callLog.totalTokens.toLocaleString()} tok · {formatDuration(row.callLog.elapsedMs)}
            </Text>
          </HStack>
          {row.note && <Text type="supporting" color="secondary" maxLines={1}>{row.note}</Text>}
        </VStack>
      ) : (
        <Text type="supporting" maxLines={1}>{row.note || '—'}</Text>
      ),
  },
  {
    key: 'delta',
    header: '积分变动',
    width: pixel(108),
    align: 'end',
    renderCell: (row) => (
      <Text type="supporting" weight="semibold">
        {row.delta > 0 ? `+${row.delta.toLocaleString()}` : row.delta.toLocaleString()}
      </Text>
    ),
  },
  {
    key: 'balanceAfter',
    header: '结余积分',
    width: pixel(108),
    align: 'end',
    renderCell: (row) => <Text type="supporting" color="secondary">{row.balanceAfter.toLocaleString()}</Text>,
  },
];

export function CreditLedgerPage() {
  const navigate = useNavigate();
  const [filterKind, setFilterKind] = useState('all');

  const table = usePagedTable<CreditLedgerItem>({
    cacheKeyPrefix: 'account:ledger',
    filterKey: filterKind,
    errorMessage: '加载积分流水失败',
    errorToastId: 'pa-led-err',
    fetcher: ({ limit, offset, signal }) =>
      fetchAccountLedger({
        kind: filterKind === 'all' ? undefined : (filterKind as CreditLedgerKind),
        limit,
        offset,
        signal,
      }),
  });

  return (
    <AccountPageShell
      title="积分流水"
      description="追踪注册赠分、每日签到、人工调账与调用扣费记录，扣费行自动关联对应引擎调用详情。"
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
        footerSummary={`共 ${table.total.toLocaleString()} 条积分流水`}
        emptyTitle={filterKind !== 'all' ? '该类型暂无积分流水' : '暂无积分变动流水'}
        emptyDescription="首次登录赠分、每日签到奖励、人工调账及模型调用扣费均会记录在此。"
        toolbar={
          <>
            <HStack gap={2} vAlign="center" wrap="wrap">
              <Selector
                size="sm"
                label="按流水类型筛选"
                isLabelHidden
                width={140}
                value={filterKind}
                options={LEDGER_KIND_OPTIONS}
                onChange={(v) => {
                  setFilterKind(String(v ?? 'all'));
                  table.setPage(1);
                }}
              />
              {filterKind !== 'all' && (
                <Button size="sm" label="重置" variant="ghost" onClick={() => { setFilterKind('all'); table.setPage(1); }} />
              )}
              <Text type="supporting" color="secondary">调用扣费行已内联展示关联模型与 Token 详情</Text>
            </HStack>
            <Button size="sm" variant="ghost" label="查看完整引擎调用" onClick={() => void navigate('/account/calls')} />
          </>
        }
      />
    </AccountPageShell>
  );
}

export default CreditLedgerPage;
