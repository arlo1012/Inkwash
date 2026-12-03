import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Selector } from '@astryxdesign/core/Selector';
import { pixel, proportional, Table, type TableColumn } from '@astryxdesign/core/Table';
import { Text } from '@astryxdesign/core/Text';
import { useToast } from '@astryxdesign/core/Toast';
import { Token, type TokenColor } from '@astryxdesign/core/Token';
import type { CreditLedgerItem, CreditLedgerKind } from '@inkwash/core';
import { DataTableFrame } from '../../components/DataTableFrame';
import { fetchAccountLedger } from '../../infra/api/account';
import { isAbortError } from '../../shared/async';
import { formatDuration, formatTime, OPERATION_LABELS } from '../../shared/format';
import { AccountPageShell } from './AccountPageHeader';

const LEDGER_KIND_META: Record<CreditLedgerKind, { label: string; color: TokenColor }> = {
  signup_bonus: { label: '注册赠分', color: 'blue' },
  daily_checkin: { label: '每日签到', color: 'green' },
  usage_charge: { label: '调用扣费', color: 'gray' },
  admin_adjust: { label: '人工调账', color: 'orange' },
  refund: { label: '退款返还', color: 'teal' },
};

const LEDGER_KIND_FILTER_OPTIONS = [
  { value: 'all', label: '全部类型' },
  { value: 'usage_charge', label: '调用扣费' },
  { value: 'daily_checkin', label: '每日签到' },
  { value: 'signup_bonus', label: '注册赠分' },
  { value: 'admin_adjust', label: '人工调账' },
  { value: 'refund', label: '退款返还' },
];

export function CreditLedgerPage() {
  const navigate = useNavigate();
  const showToast = useToast();

  const [ledger, setLedger] = useState<CreditLedgerItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(30);
  const [filterKind, setFilterKind] = useState('all');
  const [isRefreshing, setIsRefreshing] = useState(false);

  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => abortRef.current?.abort();
  }, []);

  const loadLedger = useCallback(
    async (nextPage = page, nextPageSize = pageSize, nextKind = filterKind) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      try {
        const res = await fetchAccountLedger({
          kind: nextKind === 'all' ? undefined : (nextKind as CreditLedgerKind),
          limit: nextPageSize,
          offset: (Math.max(1, nextPage) - 1) * nextPageSize,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setLedger(res.items);
        setTotal(res.total);
      } catch (err) {
        if (isAbortError(err) || controller.signal.aborted) return;
        showToast({
          body: err instanceof Error ? err.message : '加载积分流水失败',
          uniqueID: 'pa-led-err',
        });
      }
    },
    [filterKind, page, pageSize, showToast],
  );

  useEffect(() => {
    void loadLedger(page, pageSize, filterKind);
  }, [filterKind, loadLedger, page, pageSize]);

  const handleRefresh = async () => {
    setIsRefreshing(true);
    try {
      await loadLedger(page, pageSize, filterKind);
    } finally {
      setIsRefreshing(false);
    }
  };

  const columns: TableColumn<CreditLedgerItem>[] = [
    {
      key: 'createdAt',
      header: '时间',
      width: pixel(168),
      renderCell: (row) => (
        <Text type="supporting" color="secondary" maxLines={1}>
          {formatTime(row.createdAt)}
        </Text>
      ),
    },
    {
      key: 'kind',
      header: '变更类型',
      width: pixel(116),
      renderCell: (row) => {
        const meta = LEDGER_KIND_META[row.kind];
        return <Token size="sm" color={meta.color} label={meta.label} />;
      },
    },
    {
      key: 'note',
      header: '摘要 / 关联引擎调用',
      width: proportional(2.1, { minWidth: 260 }),
      renderCell: (row) => {
        const linked = row.callLog;
        if (linked) {
          return (
            <VStack gap={0.5}>
              <HStack gap={1.5} vAlign="center" wrap="wrap">
                <Text type="supporting" weight="semibold" maxLines={1}>
                  {linked.modelName ?? linked.modelId ?? '默认模型'}
                </Text>
                <Token
                  size="sm"
                  color="gray"
                  label={OPERATION_LABELS[linked.operation] ?? linked.operation}
                />
                <Text type="supporting" color="secondary" maxLines={1}>
                  {linked.totalTokens.toLocaleString()} tok · {formatDuration(linked.elapsedMs)}
                </Text>
              </HStack>
              {row.note && (
                <Text type="supporting" color="secondary" maxLines={1}>
                  {row.note}
                </Text>
              )}
            </VStack>
          );
        }
        return (
          <Text type="supporting" maxLines={1}>
            {row.note || '—'}
          </Text>
        );
      },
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
      renderCell: (row) => (
        <Text type="supporting" color="secondary">
          {row.balanceAfter.toLocaleString()}
        </Text>
      ),
    },
  ];

  return (
    <AccountPageShell
      title="积分流水"
      description="追踪注册赠分、每日签到、人工调账与调用扣费记录，扣费行自动关联对应引擎调用详情。"
      isRefreshing={isRefreshing}
      onRefresh={() => void handleRefresh()}
    >
      <DataTableFrame
        toolbar={
          <>
            <HStack gap={2} vAlign="center" wrap="wrap">
              <Selector
                size="sm"
                label="按流水类型筛选"
                isLabelHidden
                width={140}
                value={filterKind}
                options={LEDGER_KIND_FILTER_OPTIONS}
                onChange={(v) => {
                  setFilterKind(String(v ?? 'all'));
                  setPage(1);
                }}
              />
              {filterKind !== 'all' && (
                <Button
                  size="sm"
                  label="重置"
                  variant="ghost"
                  onClick={() => {
                    setFilterKind('all');
                    setPage(1);
                  }}
                />
              )}
              <Text type="supporting" color="secondary">
                调用扣费行已内联展示关联模型与 Token 详情
              </Text>
            </HStack>
            <Button
              size="sm"
              variant="ghost"
              label="查看完整引擎调用"
              onClick={() => void navigate('/account/calls')}
            />
          </>
        }
        footerSummary={`共 ${total.toLocaleString()} 条积分流水`}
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
          data={ledger}
          columns={columns}
          idKey="id"
          density="compact"
          dividers="rows"
          hasHover
          emptyState={
            <EmptyState
              title={filterKind !== 'all' ? '该类型暂无积分流水' : '暂无积分变动流水'}
              description="首次登录赠分、每日签到奖励、人工调账及模型调用扣费均会记录在此。"
              isCompact
            />
          }
        />
      </DataTableFrame>
    </AccountPageShell>
  );
}

export default CreditLedgerPage;
