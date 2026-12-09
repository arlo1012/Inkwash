import type { ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { DocumentTextIcon } from '@heroicons/react/24/outline';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Grid } from '@astryxdesign/core/Grid';
import { Icon } from '@astryxdesign/core/Icon';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { ProgressBar } from '@astryxdesign/core/ProgressBar';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { pixel, proportional, Table, type TableColumn } from '@astryxdesign/core/Table';
import { Heading, Text } from '@astryxdesign/core/Text';
import { useToast } from '@astryxdesign/core/Toast';
import { Token } from '@astryxdesign/core/Token';
import type { AdminOverview } from '@inkwash/core';
import { TableLoadingSkeleton } from '../../../components/DataTableFrame';
import { fetchAdminOverview } from '../../../infra/api/admin';
import { OPERATION_LABELS } from '../../../shared/format';
import { useSwrData } from '../../../shared/swrCache';
import { AdminTabHeader, useAdminRefreshToken } from '../AdminLayout';

function KpiCard({ label, value, sub }: { label: string; value?: string; sub?: ReactNode }) {
  return (
    <Card>
      <VStack gap={2}>
        <Text type="supporting" color="secondary">{label}</Text>
        {value !== undefined ? (
          <>
            <Heading level={2} accessibilityLevel={3}>{value}</Heading>
            {typeof sub === 'string' ? <Text type="supporting" color="secondary">{sub}</Text> : sub}
          </>
        ) : (
          <>
            <Skeleton height={32} width="55%" />
            <Skeleton height={16} width="70%" />
          </>
        )}
      </VStack>
    </Card>
  );
}

interface UsageMetricRow {
  calls: number;
  totalTokens: number;
  creditsCharged: number;
}

function buildUsageTailColumns<T extends UsageMetricRow & Record<string, unknown>>(
  maxCalls: number,
  labelOf: (row: T) => string,
): TableColumn<T>[] {
  return [
    {
      key: 'calls',
      header: '调用分布',
      width: proportional(1.2, { minWidth: 140 }),
      renderCell: (row) => (
        <VStack gap={1}>
          <ProgressBar value={row.calls} max={maxCalls} label={`${labelOf(row)} 调用数 ${row.calls}`} isLabelHidden />
          <Text type="supporting" color="secondary">{row.calls.toLocaleString()} 次</Text>
        </VStack>
      ),
    },
    {
      key: 'totalTokens',
      header: 'Tokens',
      width: pixel(110),
      align: 'end',
      renderCell: (row) => <Text type="supporting">{row.totalTokens.toLocaleString()}</Text>,
    },
    {
      key: 'creditsCharged',
      header: '消耗积分',
      width: pixel(96),
      align: 'end',
      renderCell: (row) => <Text type="supporting" weight="semibold">{row.creditsCharged.toLocaleString()}</Text>,
    },
  ];
}

export function OverviewTab() {
  const navigate = useNavigate();
  const showToast = useToast();
  const refreshToken = useAdminRefreshToken();

  const { data: overview, isInitialLoading } = useSwrData<AdminOverview>(
    'admin:overview',
    () => fetchAdminOverview(),
    [refreshToken],
    {
      onError: (err) => {
        showToast({ body: err instanceof Error ? err.message : '加载概览失败', uniqueID: 'adm-ov-err' });
      },
    },
  );

  const maxModelCalls = Math.max(1, ...(overview?.byModel.map((m) => m.calls) ?? [1]));
  const maxOpCalls = Math.max(1, ...(overview?.byOperation.map((o) => o.calls) ?? [1]));

  const byModelColumns: TableColumn<AdminOverview['byModel'][number]>[] = [
    {
      key: 'modelName',
      header: '模型',
      width: proportional(1.4, { minWidth: 160 }),
      renderCell: (row) => (
        <VStack gap={0.5}>
          <Text type="body" weight="semibold" maxLines={1}>{row.modelName}</Text>
          <Text type="supporting" color="secondary" maxLines={1}>{row.modelId}</Text>
        </VStack>
      ),
    },
    ...buildUsageTailColumns<AdminOverview['byModel'][number]>(maxModelCalls, (r) => r.modelName),
  ];

  const byOpColumns: TableColumn<AdminOverview['byOperation'][number]>[] = [
    {
      key: 'operation',
      header: '操作类型',
      width: proportional(1.2, { minWidth: 150 }),
      renderCell: (row) => (
        <HStack gap={2} vAlign="center">
          <Token size="sm" color="gray" label={OPERATION_LABELS[row.operation] ?? row.operation} />
          <Text type="supporting" color="secondary" maxLines={1}>{row.operation}</Text>
        </HStack>
      ),
    },
    ...buildUsageTailColumns<AdminOverview['byOperation'][number]>(maxOpCalls, (r) => r.operation),
  ];

  const breakdownCard = <T extends Record<string, unknown>>(opts: {
    title: string;
    actionLabel: string;
    to: string;
    data: T[];
    columns: TableColumn<T>[];
    idKey: keyof T & string;
    emptyTitle: string;
    emptyDesc: string;
  }) => (
    <Card>
      <VStack gap={4}>
        <HStack hAlign="between" vAlign="center">
          <Heading level={4} accessibilityLevel={2}>{opts.title}</Heading>
          <Button label={opts.actionLabel} variant="ghost" size="sm" onClick={() => void navigate(opts.to)} />
        </HStack>
        <Table
          data={opts.data}
          columns={opts.columns}
          idKey={opts.idKey}
          density="balanced"
          dividers="rows"
          hasHover
          emptyState={
            isInitialLoading ? (
              <TableLoadingSkeleton rows={3} />
            ) : (
              <EmptyState title={opts.emptyTitle} description={opts.emptyDesc} isCompact />
            )
          }
        />
      </VStack>
    </Card>
  );

  return (
    <>
      <AdminTabHeader
        title="概览统计"
        description="实时查看用户活跃度、Token 消耗、积分流水与各模型运行分布。"
        action={
          <Button
            label="查看调用日志"
            variant="secondary"
            size="sm"
            icon={<Icon icon={DocumentTextIcon} size="sm" />}
            onClick={() => void navigate('/admin/logs')}
          />
        }
      />

      <div className="inkwash-admin-scroll-body">
        <VStack gap={4}>
          <Grid columns={{ minWidth: 240, max: 4, repeat: 'fit' }} gap={4}>
            <KpiCard
              label="总用户数"
              value={overview?.totalUsers.toLocaleString()}
              sub={overview ? `24h 活跃 ${overview.activeUsers24h} 人` : undefined}
            />
            <KpiCard
              label="累计调用"
              value={overview?.totalCalls.toLocaleString()}
              sub={overview ? `今日新增 ${overview.callsToday.toLocaleString()} 次` : undefined}
            />
            <KpiCard label="累计 Token" value={overview?.totalTokens.toLocaleString()} sub="含上游真实与字符估算" />
            <KpiCard
              label="累计消耗积分"
              value={overview?.totalCreditsSpent.toLocaleString()}
              sub={
                overview && (
                  <HStack gap={1.5} vAlign="center">
                    <StatusDot
                      variant={overview.successRate >= 0.95 ? 'success' : overview.totalCalls > 0 ? 'warning' : 'neutral'}
                      label="请求成功率"
                    />
                    <Text type="supporting" color="secondary">成功率 {(overview.successRate * 100).toFixed(1)}%</Text>
                  </HStack>
                )
              }
            />
          </Grid>

          <Grid columns={{ minWidth: 460, max: 2, repeat: 'fit' }} gap={5}>
            {breakdownCard({
              title: '按模型调用统计',
              actionLabel: '管理模型',
              to: '/admin/models',
              data: overview?.byModel ?? [],
              columns: byModelColumns,
              idKey: 'modelId',
              emptyTitle: '暂无模型调用记录',
              emptyDesc: '用户触发检测或改写后将按模型汇总用量。',
            })}
            {breakdownCard({
              title: '按接口类型统计',
              actionLabel: '明细日志',
              to: '/admin/logs',
              data: overview?.byOperation ?? [],
              columns: byOpColumns,
              idKey: 'operation',
              emptyTitle: '暂无接口调用记录',
              emptyDesc: '各环节调用完成后将汇总扫描、精修与改写分布。',
            })}
          </Grid>
        </VStack>
      </div>
    </>
  );
}

export default OverviewTab;
