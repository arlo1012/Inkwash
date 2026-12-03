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
        showToast({
          body: err instanceof Error ? err.message : '加载概览失败',
          uniqueID: 'adm-ov-err',
        });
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
          <Text type="body" weight="semibold" maxLines={1}>
            {row.modelName}
          </Text>
          <Text type="supporting" color="secondary" maxLines={1}>
            {row.modelId}
          </Text>
        </VStack>
      ),
    },
    {
      key: 'calls',
      header: '调用分布',
      width: proportional(1.2, { minWidth: 140 }),
      renderCell: (row) => (
        <VStack gap={1}>
          <ProgressBar
            value={row.calls}
            max={maxModelCalls}
            label={`${row.modelName} 调用数 ${row.calls}`}
            isLabelHidden
          />
          <Text type="supporting" color="secondary">
            {row.calls.toLocaleString()} 次
          </Text>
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
      renderCell: (row) => (
        <Text type="supporting" weight="semibold">
          {row.creditsCharged.toLocaleString()}
        </Text>
      ),
    },
  ];

  const byOpColumns: TableColumn<AdminOverview['byOperation'][number]>[] = [
    {
      key: 'operation',
      header: '操作类型',
      width: proportional(1.2, { minWidth: 150 }),
      renderCell: (row) => (
        <HStack gap={2} vAlign="center">
          <Token size="sm" color="gray" label={OPERATION_LABELS[row.operation] ?? row.operation} />
          <Text type="supporting" color="secondary" maxLines={1}>
            {row.operation}
          </Text>
        </HStack>
      ),
    },
    {
      key: 'calls',
      header: '调用分布',
      width: proportional(1.2, { minWidth: 140 }),
      renderCell: (row) => (
        <VStack gap={1}>
          <ProgressBar
            value={row.calls}
            max={maxOpCalls}
            label={`${row.operation} 调用数 ${row.calls}`}
            isLabelHidden
          />
          <Text type="supporting" color="secondary">
            {row.calls.toLocaleString()} 次
          </Text>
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
      renderCell: (row) => (
        <Text type="supporting" weight="semibold">
          {row.creditsCharged.toLocaleString()}
        </Text>
      ),
    },
  ];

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
            <Card>
              <VStack gap={2}>
                <Text type="supporting" color="secondary">
                  总用户数
                </Text>
                {overview ? (
                  <>
                    <Heading level={2} accessibilityLevel={3}>
                      {overview.totalUsers.toLocaleString()}
                    </Heading>
                    <Text type="supporting" color="secondary">
                      24h 活跃 {overview.activeUsers24h} 人
                    </Text>
                  </>
                ) : (
                  <>
                    <Skeleton height={32} width="55%" />
                    <Skeleton height={16} width="70%" />
                  </>
                )}
              </VStack>
            </Card>
            <Card>
              <VStack gap={2}>
                <Text type="supporting" color="secondary">
                  累计调用
                </Text>
                {overview ? (
                  <>
                    <Heading level={2} accessibilityLevel={3}>
                      {overview.totalCalls.toLocaleString()}
                    </Heading>
                    <Text type="supporting" color="secondary">
                      今日新增 {overview.callsToday.toLocaleString()} 次
                    </Text>
                  </>
                ) : (
                  <>
                    <Skeleton height={32} width="55%" />
                    <Skeleton height={16} width="70%" />
                  </>
                )}
              </VStack>
            </Card>
            <Card>
              <VStack gap={2}>
                <Text type="supporting" color="secondary">
                  累计 Token
                </Text>
                {overview ? (
                  <>
                    <Heading level={2} accessibilityLevel={3}>
                      {overview.totalTokens.toLocaleString()}
                    </Heading>
                    <Text type="supporting" color="secondary">
                      含上游真实与字符估算
                    </Text>
                  </>
                ) : (
                  <>
                    <Skeleton height={32} width="55%" />
                    <Skeleton height={16} width="70%" />
                  </>
                )}
              </VStack>
            </Card>
            <Card>
              <VStack gap={2}>
                <Text type="supporting" color="secondary">
                  累计消耗积分
                </Text>
                {overview ? (
                  <>
                    <Heading level={2} accessibilityLevel={3}>
                      {overview.totalCreditsSpent.toLocaleString()}
                    </Heading>
                    <HStack gap={1.5} vAlign="center">
                      <StatusDot
                        variant={
                          overview.successRate >= 0.95
                            ? 'success'
                            : overview.totalCalls > 0
                              ? 'warning'
                              : 'neutral'
                        }
                        label="请求成功率"
                      />
                      <Text type="supporting" color="secondary">
                        成功率 {(overview.successRate * 100).toFixed(1)}%
                      </Text>
                    </HStack>
                  </>
                ) : (
                  <>
                    <Skeleton height={32} width="55%" />
                    <Skeleton height={16} width="70%" />
                  </>
                )}
              </VStack>
            </Card>
          </Grid>

          <Grid columns={{ minWidth: 460, max: 2, repeat: 'fit' }} gap={5}>
            <Card>
              <VStack gap={4}>
                <HStack hAlign="between" vAlign="center">
                  <Heading level={4} accessibilityLevel={2}>
                    按模型调用统计
                  </Heading>
                  <Button
                    label="管理模型"
                    variant="ghost"
                    size="sm"
                    onClick={() => void navigate('/admin/models')}
                  />
                </HStack>
                <Table
                  data={overview?.byModel ?? []}
                  columns={byModelColumns}
                  idKey="modelId"
                  density="balanced"
                  dividers="rows"
                  hasHover
                  emptyState={
                    isInitialLoading ? (
                      <TableLoadingSkeleton rows={3} />
                    ) : (
                      <EmptyState
                        title="暂无模型调用记录"
                        description="用户触发检测或改写后将按模型汇总用量。"
                        isCompact
                      />
                    )
                  }
                />
              </VStack>
            </Card>

            <Card>
              <VStack gap={4}>
                <HStack hAlign="between" vAlign="center">
                  <Heading level={4} accessibilityLevel={2}>
                    按接口类型统计
                  </Heading>
                  <Button
                    label="明细日志"
                    variant="ghost"
                    size="sm"
                    onClick={() => void navigate('/admin/logs')}
                  />
                </HStack>
                <Table
                  data={overview?.byOperation ?? []}
                  columns={byOpColumns}
                  idKey="operation"
                  density="balanced"
                  dividers="rows"
                  hasHover
                  emptyState={
                    isInitialLoading ? (
                      <TableLoadingSkeleton rows={3} />
                    ) : (
                      <EmptyState
                        title="暂无接口调用记录"
                        description="各环节调用完成后将汇总扫描、精修与改写分布。"
                        isCompact
                      />
                    )
                  }
                />
              </VStack>
            </Card>
          </Grid>
        </VStack>
      </div>
    </>
  );
}

export default OverviewTab;
