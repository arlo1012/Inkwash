import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Divider } from '@astryxdesign/core/Divider';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Grid } from '@astryxdesign/core/Grid';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { ProgressBar } from '@astryxdesign/core/ProgressBar';
import { Selector } from '@astryxdesign/core/Selector';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import {
  pixel,
  proportional,
  Table,
  useTablePagination,
  type TableColumn,
} from '@astryxdesign/core/Table';
import { Heading, Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Token, type TokenColor } from '@astryxdesign/core/Token';
import type {
  AccountOverview,
  CallLogItem,
  CreditLedgerItem,
  CreditLedgerKind,
} from '@inkwash/core';

const OPERATION_LABELS: Record<string, string> = {
  scan: '全文检测',
  surgical: '局部精修',
  'surgical-batch': '批量精修',
  rewrite: '整章改写',
};

const LEDGER_KIND_META: Record<CreditLedgerKind, { label: string; color: TokenColor }> = {
  signup_bonus: { label: '注册赠分', color: 'blue' },
  daily_checkin: { label: '每日签到', color: 'green' },
  usage_charge: { label: '调用扣费', color: 'gray' },
  admin_adjust: { label: '人工调账', color: 'orange' },
  refund: { label: '退款返还', color: 'teal' },
};

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString('zh-CN', { hour12: false });
  } catch {
    return iso;
  }
}

export interface UserOverviewSectionProps {
  overview: AccountOverview | null;
  checkingIn: boolean;
  onCheckin: () => void;
  onGoLogs: () => void;
  onGoLedger: () => void;
}

export function UserOverviewSection({
  overview,
  checkingIn,
  onCheckin,
  onGoLogs,
  onGoLedger,
}: UserOverviewSectionProps) {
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
    <VStack gap={5}>
      <Grid columns={{ minWidth: 240, max: 4, repeat: 'fit' }} gap={4}>
        <Card>
          <VStack gap={2}>
            <HStack hAlign="between" vAlign="center" gap={2}>
              <Text type="supporting" color="secondary">
                当前可用积分
              </Text>
              {overview && (
                <Button
                  label={
                    overview.credits.checkedInToday
                      ? '今日已签'
                      : checkingIn
                        ? '签到中…'
                        : `每日签到 +${overview.credits.nextCheckinReward}`
                  }
                  size="sm"
                  variant={overview.credits.checkedInToday ? 'secondary' : 'primary'}
                  isLoading={checkingIn}
                  isDisabled={checkingIn || overview.credits.checkedInToday}
                  onClick={onCheckin}
                />
              )}
            </HStack>
            {overview ? (
              <>
                <Heading level={2} accessibilityLevel={3}>
                  {overview.credits.balance.toLocaleString()}
                </Heading>
                <Text type="supporting" color="secondary">
                  已连续签到 {overview.credits.currentStreak} 天 · 累计获赠{' '}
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

      <Grid columns={{ minWidth: 460, max: 2, repeat: 'fit' }} gap={5}>
        <Card>
          <VStack gap={4}>
            <HStack hAlign="between" vAlign="center">
              <Heading level={4} accessibilityLevel={2}>
                按模型统计我的调用
              </Heading>
              <Button label="查看调用记录" variant="ghost" size="sm" onClick={onGoLogs} />
            </HStack>
            <Table
              data={overview?.byModel ?? []}
              columns={byModelColumns}
              idKey="modelId"
              density="balanced"
              dividers="rows"
              hasHover
              emptyState={
                <EmptyState
                  title="暂无模型调用记录"
                  description="在工作台执行检测或改写后将自动统计个人用量。"
                  isCompact
                />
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
              <Button label="查看积分流水" variant="ghost" size="sm" onClick={onGoLedger} />
            </HStack>
            <Table
              data={overview?.byOperation ?? []}
              columns={byOpColumns}
              idKey="operation"
              density="balanced"
              dividers="rows"
              hasHover
              emptyState={
                <EmptyState
                  title="暂无接口调用记录"
                  description="完成扫描、局部精修或整章改写后将展示各环节消耗。"
                  isCompact
                />
              }
            />
          </VStack>
        </Card>
      </Grid>
    </VStack>
  );
}

export interface UserLogsSectionProps {
  logs: CallLogItem[];
  total: number;
  page: number;
  pageSize: number;
  filterModelId: string;
  filterOp: string;
  filterStatus: string;
  onFilterModelIdChange: (v: string) => void;
  onFilterOpChange: (v: string) => void;
  onFilterStatusChange: (v: string) => void;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
  onApplyFilters: () => void;
  onResetFilters: () => void;
}

export function UserLogsSection({
  logs,
  total,
  page,
  pageSize,
  filterModelId,
  filterOp,
  filterStatus,
  onFilterModelIdChange,
  onFilterOpChange,
  onFilterStatusChange,
  onPageChange,
  onPageSizeChange,
  onApplyFilters,
  onResetFilters,
}: UserLogsSectionProps) {
  const hasActiveFilters =
    Boolean(filterModelId.trim()) || filterOp !== 'all' || filterStatus !== 'all';

  const pagination = useTablePagination<CallLogItem>({
    page,
    onPageChange,
    totalItems: total,
    pageSize,
    onPageSizeChange: (size) => {
      onPageSizeChange(size);
      onPageChange(1);
    },
    pageSizeOptions: [20, 30, 50, 100],
    variant: 'pages',
    position: 'below',
    align: 'end',
    label: '我的调用日志分页',
  });

  const columns: TableColumn<CallLogItem>[] = [
    {
      key: 'createdAt',
      header: '调用时间',
      width: pixel(180),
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
      width: pixel(176),
      align: 'end',
      renderCell: (l) => (
        <VStack gap={0.5} hAlign="end">
          <Text type="body" weight="semibold">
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
      width: pixel(96),
      align: 'end',
      renderCell: (l) => (
        <Text type="body" weight="semibold">
          {l.creditsCharged > 0 ? `-${l.creditsCharged}` : '0'}
        </Text>
      ),
    },
    {
      key: 'elapsedMs',
      header: '耗时',
      width: pixel(96),
      align: 'end',
      renderCell: (l) => (
        <Text type="supporting" color="secondary">
          {(l.elapsedMs / 1000).toFixed(2)}s
        </Text>
      ),
    },
  ];

  return (
    <VStack gap={4}>
      <HStack gap={2} hAlign="between" vAlign="center" wrap="wrap">
        <HStack gap={2} vAlign="center" wrap="wrap">
          <TextInput
            label="按模型 ID 筛选"
            isLabelHidden
            hasClear
            placeholder="按模型 ID 筛选"
            value={filterModelId}
            onChange={onFilterModelIdChange}
            onEnter={onApplyFilters}
            width={180}
          />
          <Selector
            label="按操作类型筛选"
            isLabelHidden
            width={140}
            value={filterOp}
            options={[
              { value: 'all', label: '全部操作' },
              { value: 'scan', label: '全文检测' },
              { value: 'surgical', label: '局部精修' },
              { value: 'surgical-batch', label: '批量精修' },
              { value: 'rewrite', label: '整章改写' },
            ]}
            onChange={(v) => onFilterOpChange(String(v ?? 'all'))}
          />
          <Selector
            label="按调用状态筛选"
            isLabelHidden
            width={130}
            value={filterStatus}
            options={[
              { value: 'all', label: '全部状态' },
              { value: 'ok', label: '仅成功' },
              { value: 'error', label: '仅失败' },
              { value: 'cancelled', label: '已取消' },
            ]}
            onChange={(v) => onFilterStatusChange(String(v ?? 'all'))}
          />
          <Button label="查询" variant="secondary" onClick={onApplyFilters} />
          {hasActiveFilters && <Button label="重置" variant="ghost" onClick={onResetFilters} />}
        </HStack>
        <Text type="supporting" color="secondary">
          共 {total.toLocaleString()} 条我的调用日志
        </Text>
      </HStack>

      <Divider />

      <Table
        data={logs}
        columns={columns}
        idKey="id"
        density="balanced"
        dividers="rows"
        hasHover
        plugins={{ pagination }}
        emptyState={
          <EmptyState
            title={hasActiveFilters ? '没有匹配的调用日志' : '你还没有产生模型调用记录'}
            description={
              hasActiveFilters
                ? '可放宽筛选条件或重置筛选后重新查询。'
                : '在工作台执行检测、局部精修或整章改写后，明细会显示在这里。'
            }
            actions={
              hasActiveFilters ? (
                <Button label="重置筛选" variant="secondary" size="sm" onClick={onResetFilters} />
              ) : undefined
            }
            isCompact
          />
        }
      />
    </VStack>
  );
}

export interface UserLedgerSectionProps {
  ledger: CreditLedgerItem[];
  total: number;
  page: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
}

export function UserLedgerSection({
  ledger,
  total,
  page,
  pageSize,
  onPageChange,
  onPageSizeChange,
}: UserLedgerSectionProps) {
  const pagination = useTablePagination<CreditLedgerItem>({
    page,
    onPageChange,
    totalItems: total,
    pageSize,
    onPageSizeChange: (size) => {
      onPageSizeChange(size);
      onPageChange(1);
    },
    pageSizeOptions: [20, 30, 50, 100],
    variant: 'pages',
    position: 'below',
    align: 'end',
    label: '我的积分流水分页',
  });

  const columns: TableColumn<CreditLedgerItem>[] = [
    {
      key: 'createdAt',
      header: '时间',
      width: pixel(180),
      renderCell: (row) => (
        <Text type="supporting" color="secondary" maxLines={1}>
          {formatTime(row.createdAt)}
        </Text>
      ),
    },
    {
      key: 'kind',
      header: '变更类型',
      width: pixel(136),
      renderCell: (row) => {
        const meta = LEDGER_KIND_META[row.kind];
        return <Token size="sm" color={meta.color} label={meta.label} />;
      },
    },
    {
      key: 'note',
      header: '摘要说明',
      width: proportional(1.8, { minWidth: 240 }),
      renderCell: (row) => (
        <Text type="body" maxLines={1}>
          {row.note || '-'}
        </Text>
      ),
    },
    {
      key: 'delta',
      header: '积分变动',
      width: pixel(120),
      align: 'end',
      renderCell: (row) => (
        <Text type="body" weight="semibold">
          {row.delta > 0 ? `+${row.delta.toLocaleString()}` : row.delta.toLocaleString()}
        </Text>
      ),
    },
    {
      key: 'balanceAfter',
      header: '结余积分',
      width: pixel(120),
      align: 'end',
      renderCell: (row) => (
        <Text type="supporting" color="secondary">
          {row.balanceAfter.toLocaleString()}
        </Text>
      ),
    },
  ];

  return (
    <VStack gap={4}>
      <HStack hAlign="end">
        <Text type="supporting" color="secondary">
          共 {total.toLocaleString()} 条积分流水
        </Text>
      </HStack>

      <Divider />

      <Table
        data={ledger}
        columns={columns}
        idKey="id"
        density="balanced"
        dividers="rows"
        hasHover
        plugins={{ pagination }}
        emptyState={
          <EmptyState
            title="暂无积分变动流水"
            description="首次登录赠分、每日签到奖励及模型调用扣费均会记录在此。"
            isCompact
          />
        }
      />
    </VStack>
  );
}
