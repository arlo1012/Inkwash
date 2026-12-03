import { useState } from 'react';
import { useNavigate } from 'react-router';
import { GiftIcon } from '@heroicons/react/24/outline';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Grid } from '@astryxdesign/core/Grid';
import { Icon } from '@astryxdesign/core/Icon';
import { HStack, Layout, LayoutContent, LayoutFooter, VStack } from '@astryxdesign/core/Layout';
import { ProgressBar } from '@astryxdesign/core/ProgressBar';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { pixel, proportional, Table, type TableColumn } from '@astryxdesign/core/Table';
import { Heading, Text } from '@astryxdesign/core/Text';
import { useToast } from '@astryxdesign/core/Toast';
import { Token } from '@astryxdesign/core/Token';
import type { AccountOverview } from '@inkwash/core';
import { useAppSession } from '../../app/AppSessionContext';
import { TableLoadingSkeleton } from '../../components/DataTableFrame';
import { TurnstileWidget } from '../../components/TurnstileWidget';
import { fetchAccountOverview, performDailyCheckin } from '../../infra/api/account';
import { OPERATION_LABELS } from '../../shared/format';
import { invalidateSwrCache, useSwrData } from '../../shared/swrCache';
import { AccountPageShell } from './AccountPageHeader';

export function CreditsOverviewPage() {
  const navigate = useNavigate();
  const showToast = useToast();
  const { capabilities, refreshCapabilities } = useAppSession();

  const [isRefreshing, setIsRefreshing] = useState(false);
  const [checkingIn, setCheckingIn] = useState(false);
  const [turnstileOpen, setTurnstileOpen] = useState(false);
  const [turnstileReset, setTurnstileReset] = useState(0);

  const {
    data: overview,
    isInitialLoading,
    reload: loadOverview,
  } = useSwrData<AccountOverview>(
    'account:overview',
    (signal) => fetchAccountOverview(signal),
    [],
    {
      onError: (err) => {
        showToast({
          body: err instanceof Error ? err.message : '加载额度概览失败',
          uniqueID: 'pa-ov-err',
        });
      },
    },
  );

  const handleRefresh = async () => {
    setIsRefreshing(true);
    try {
      await loadOverview();
    } finally {
      setIsRefreshing(false);
    }
  };

  const turnstileCheckinRequired = Boolean(
    capabilities?.turnstile.enabled &&
    capabilities.turnstile.protectCheckin &&
    capabilities.turnstile.siteKey,
  );

  const submitCheckin = async (turnstileToken?: string) => {
    setCheckingIn(true);
    try {
      const res = await performDailyCheckin(turnstileToken);
      setTurnstileOpen(false);
      showToast({
        body: res.alreadyCheckedIn
          ? '今日已签到，明天再来吧'
          : `签到成功！获得 +${res.creditsAwarded} 积分（已连续 ${res.streakDays} 天）`,
        uniqueID: 'pa-checkin-ok',
      });
      invalidateSwrCache('account:');
      await Promise.all([loadOverview(), refreshCapabilities()]);
    } catch (err) {
      if (turnstileCheckinRequired) setTurnstileReset((k) => k + 1);
      showToast({
        body: err instanceof Error ? err.message : '签到失败',
        uniqueID: 'pa-checkin-err',
      });
    } finally {
      setCheckingIn(false);
    }
  };

  const handleCheckin = async () => {
    if (turnstileCheckinRequired) {
      setTurnstileOpen(true);
      return;
    }
    await submitCheckin();
  };

  const maxModelCalls = Math.max(1, ...(overview?.byModel.map((m) => m.calls) ?? [1]));
  const maxOpCalls = Math.max(1, ...(overview?.byOperation.map((o) => o.calls) ?? [1]));

  const byModelColumns: TableColumn<AccountOverview['byModel'][number]>[] = [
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

  const byOpColumns: TableColumn<AccountOverview['byOperation'][number]>[] = [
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
    <AccountPageShell
      title="额度与签到"
      description="查看当前可用积分、每日连续签到奖励以及按模型与接口统计的个人用量。"
      isRefreshing={isRefreshing}
      onRefresh={() => void handleRefresh()}
    >
      <div className="inkwash-admin-scroll-body">
        <VStack gap={4}>
          <Grid columns={{ minWidth: 240, max: 4, repeat: 'fit' }} gap={3}>
            <Card>
              <VStack gap={2}>
                <HStack hAlign="between" vAlign="center" gap={2}>
                  <HStack gap={1.5} vAlign="center">
                    <Text type="supporting" color="secondary">
                      当前可用积分
                    </Text>
                    {overview && (
                      <Badge
                        variant={overview.credits.billingEnabled ? 'info' : 'neutral'}
                        label={overview.credits.billingEnabled ? '计费中' : '免费模式'}
                      />
                    )}
                  </HStack>
                  {overview && (
                    <Button
                      label={
                        overview.credits.checkedInToday
                          ? '今日已签'
                          : checkingIn
                            ? '签到中…'
                            : `签到 +${overview.credits.nextCheckinReward}`
                      }
                      size="sm"
                      icon={<Icon icon={GiftIcon} size="sm" />}
                      variant={overview.credits.checkedInToday ? 'secondary' : 'primary'}
                      isLoading={checkingIn}
                      isDisabled={checkingIn || overview.credits.checkedInToday}
                      onClick={() => void handleCheckin()}
                    />
                  )}
                </HStack>
                {overview ? (
                  <>
                    <Heading level={2} accessibilityLevel={3}>
                      {overview.credits.balance.toLocaleString()}
                    </Heading>
                    <Text type="supporting" color="secondary">
                      连续签到 {overview.credits.currentStreak} 天 · 累计获赠{' '}
                      {overview.credits.totalEarned.toLocaleString()} 分
                    </Text>
                  </>
                ) : (
                  <>
                    <Skeleton height={32} width="55%" />
                    <Skeleton height={16} width="75%" />
                  </>
                )}
              </VStack>
            </Card>

            <Card>
              <VStack gap={2}>
                <Text type="supporting" color="secondary">
                  我的累计调用
                </Text>
                {overview ? (
                  <>
                    <Heading level={2} accessibilityLevel={3}>
                      {overview.totalCalls.toLocaleString()}
                    </Heading>
                    <Text type="supporting" color="secondary">
                      今日调用 {overview.callsToday.toLocaleString()} 次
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
                  我的累计 Token
                </Text>
                {overview ? (
                  <>
                    <Heading level={2} accessibilityLevel={3}>
                      {overview.totalTokens.toLocaleString()}
                    </Heading>
                    <Text type="supporting" color="secondary">
                      含输入、输出与检测用量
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
                  我的累计消耗积分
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
                        label="调用成功率"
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

          <Grid columns={{ minWidth: 420, max: 2, repeat: 'fit' }} gap={4}>
            <Card>
              <VStack gap={3}>
                <HStack hAlign="between" vAlign="center">
                  <Heading level={4} accessibilityLevel={2}>
                    按模型统计我的调用
                  </Heading>
                  <Button
                    label="查看引擎调用"
                    variant="ghost"
                    size="sm"
                    onClick={() => void navigate('/account/calls')}
                  />
                </HStack>
                <Table
                  data={overview?.byModel ?? []}
                  columns={byModelColumns}
                  idKey="modelId"
                  density="compact"
                  dividers="rows"
                  hasHover
                  emptyState={
                    isInitialLoading ? (
                      <TableLoadingSkeleton rows={3} />
                    ) : (
                      <EmptyState
                        title="暂无模型调用记录"
                        description="在工作台执行检测或改写后将自动统计个人用量。"
                        isCompact
                      />
                    )
                  }
                />
              </VStack>
            </Card>

            <Card>
              <VStack gap={3}>
                <HStack hAlign="between" vAlign="center">
                  <Heading level={4} accessibilityLevel={2}>
                    按接口类型统计
                  </Heading>
                  <Button
                    label="查看积分流水"
                    variant="ghost"
                    size="sm"
                    onClick={() => void navigate('/account/ledger')}
                  />
                </HStack>
                <Table
                  data={overview?.byOperation ?? []}
                  columns={byOpColumns}
                  idKey="operation"
                  density="compact"
                  dividers="rows"
                  hasHover
                  emptyState={
                    isInitialLoading ? (
                      <TableLoadingSkeleton rows={3} />
                    ) : (
                      <EmptyState
                        title="暂无接口调用记录"
                        description="完成扫描、局部精修或整章改写后将展示各环节消耗。"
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

      {turnstileOpen && turnstileCheckinRequired && capabilities && (
        <Dialog
          isOpen
          onOpenChange={(open) => {
            if (!open && !checkingIn) setTurnstileOpen(false);
          }}
          purpose="form"
          width={380}
          maxHeight="calc(100dvh - 2rem)"
          padding={0}
        >
          <Layout
            header={
              <DialogHeader
                title="人机安全校验"
                subtitle="请完成 Cloudflare Turnstile 验证后自动领取今日签到积分。"
                hasDivider
                onOpenChange={(open) => {
                  if (!open && !checkingIn) setTurnstileOpen(false);
                }}
              />
            }
            content={
              <LayoutContent padding={4}>
                <VStack gap={3} hAlign="center">
                  <TurnstileWidget
                    siteKey={capabilities.turnstile.siteKey}
                    action="checkin"
                    resetKey={turnstileReset}
                    onToken={(token) => {
                      if (token && !checkingIn) {
                        void submitCheckin(token);
                      }
                    }}
                    onError={(msg) => showToast({ body: msg, uniqueID: 'pa-checkin-ts-err' })}
                  />
                </VStack>
              </LayoutContent>
            }
            footer={
              <LayoutFooter hasDivider padding={3}>
                <HStack hAlign="end">
                  <Button
                    label="取消"
                    variant="secondary"
                    isDisabled={checkingIn}
                    onClick={() => setTurnstileOpen(false)}
                  />
                </HStack>
              </LayoutFooter>
            }
          />
        </Dialog>
      )}
    </AccountPageShell>
  );
}

export default CreditsOverviewPage;
