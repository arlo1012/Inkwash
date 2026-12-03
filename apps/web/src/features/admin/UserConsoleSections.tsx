import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeftIcon, ArrowPathIcon, GiftIcon } from '@heroicons/react/24/outline';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Dialog } from '@astryxdesign/core/Dialog';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Grid } from '@astryxdesign/core/Grid';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Pagination } from '@astryxdesign/core/Pagination';
import { ProgressBar } from '@astryxdesign/core/ProgressBar';
import { Selector } from '@astryxdesign/core/Selector';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { pixel, proportional, Table, type TableColumn } from '@astryxdesign/core/Table';
import { Heading, Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useToast } from '@astryxdesign/core/Toast';
import { Token, type TokenColor } from '@astryxdesign/core/Token';
import type {
  AccountOverview,
  CallLogItem,
  CreditLedgerItem,
  CreditLedgerKind,
  GatewayCapabilities,
  UserApiKeyItem,
} from '@inkwash/core';
import { TurnstileWidget } from '../../components/TurnstileWidget';
import {
  fetchAccountApiKeys,
  fetchAccountLedger,
  fetchAccountLogs,
  fetchAccountOverview,
  GatewayApiError,
  performDailyCheckin,
} from '../../infra/api/gateway';
import { UserApiKeysSection } from './UserApiKeysSection';
import './AdminConsolePage.css';

export type PersonalConsoleView = 'credits' | 'ledger' | 'calls' | 'api-keys';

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

const LEDGER_KIND_FILTER_OPTIONS = [
  { value: 'all', label: '全部类型' },
  { value: 'usage_charge', label: '调用扣费' },
  { value: 'daily_checkin', label: '每日签到' },
  { value: 'signup_bonus', label: '注册赠分' },
  { value: 'admin_adjust', label: '人工调账' },
  { value: 'refund', label: '退款返还' },
];

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString('zh-CN', { hour12: false });
  } catch {
    return iso;
  }
}

function isAbortError(err: unknown): boolean {
  return (
    (err instanceof GatewayApiError && err.code === 'ABORTED') ||
    (err instanceof DOMException && err.name === 'AbortError')
  );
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
                <Button label="查看引擎调用" variant="ghost" size="sm" onClick={onGoLogs} />
              </HStack>
              <Table
                data={overview?.byModel ?? []}
                columns={byModelColumns}
                idKey="modelId"
                density="compact"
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
            <VStack gap={3}>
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
                density="compact"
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
    </div>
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
          {(l.elapsedMs / 1000).toFixed(2)}s
        </Text>
      ),
    },
  ];

  return (
    <div className="inkwash-admin-pane">
      <div className="inkwash-admin-toolbar">
        <HStack gap={2} vAlign="center" wrap="wrap">
          <TextInput
            size="sm"
            label="按模型 ID 筛选"
            isLabelHidden
            hasClear
            placeholder="按模型 ID 筛选"
            value={filterModelId}
            onChange={onFilterModelIdChange}
            onEnter={onApplyFilters}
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
            onChange={(v) => onFilterOpChange(String(v ?? 'all'))}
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
            onChange={(v) => onFilterStatusChange(String(v ?? 'all'))}
          />
          <Button size="sm" label="查询" variant="secondary" onClick={onApplyFilters} />
          {hasActiveFilters && (
            <Button size="sm" label="重置" variant="ghost" onClick={onResetFilters} />
          )}
        </HStack>
        <Text type="supporting" color="secondary">
          包含全部成功、失败及零扣费调用（仅元数据）
        </Text>
      </div>

      <div className="inkwash-admin-table-frame">
        <div className="inkwash-admin-table-scroll">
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
                    <Button
                      label="重置筛选"
                      variant="secondary"
                      size="sm"
                      onClick={onResetFilters}
                    />
                  ) : undefined
                }
                isCompact
              />
            }
          />
        </div>
        <div className="inkwash-admin-pagination-bar">
          <Text type="supporting" color="secondary">
            共 {total.toLocaleString()} 条引擎调用记录
          </Text>
          <Pagination
            size="sm"
            variant="pages"
            page={page}
            totalItems={total}
            pageSize={pageSize}
            pageSizeOptions={[20, 30, 50, 100]}
            onChange={onPageChange}
            onPageSizeChange={(size) => {
              onPageSizeChange(size);
              onPageChange(1);
            }}
          />
        </div>
      </div>
    </div>
  );
}

export interface UserLedgerSectionProps {
  ledger: CreditLedgerItem[];
  total: number;
  page: number;
  pageSize: number;
  filterKind?: string;
  onFilterKindChange?: (kind: string) => void;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
  onGoLogs?: () => void;
}

export function UserLedgerSection({
  ledger,
  total,
  page,
  pageSize,
  filterKind = 'all',
  onFilterKindChange,
  onPageChange,
  onPageSizeChange,
  onGoLogs,
}: UserLedgerSectionProps) {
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
                  {linked.totalTokens.toLocaleString()} tok · {(linked.elapsedMs / 1000).toFixed(2)}
                  s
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
    <div className="inkwash-admin-pane">
      <div className="inkwash-admin-toolbar">
        <HStack gap={2} vAlign="center" wrap="wrap">
          {onFilterKindChange && (
            <Selector
              size="sm"
              label="按流水类型筛选"
              isLabelHidden
              width={140}
              value={filterKind}
              options={LEDGER_KIND_FILTER_OPTIONS}
              onChange={(v) => onFilterKindChange(String(v ?? 'all'))}
            />
          )}
          {onFilterKindChange && filterKind !== 'all' && (
            <Button
              size="sm"
              label="重置"
              variant="ghost"
              onClick={() => onFilterKindChange('all')}
            />
          )}
          <Text type="supporting" color="secondary">
            调用扣费行已内联展示关联模型与 Token 详情
          </Text>
        </HStack>
        {onGoLogs && (
          <Button size="sm" variant="ghost" label="查看完整引擎调用" onClick={onGoLogs} />
        )}
      </div>

      <div className="inkwash-admin-table-frame">
        <div className="inkwash-admin-table-scroll">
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
        </div>
        <div className="inkwash-admin-pagination-bar">
          <Text type="supporting" color="secondary">
            共 {total.toLocaleString()} 条积分流水
          </Text>
          <Pagination
            size="sm"
            variant="pages"
            page={page}
            totalItems={total}
            pageSize={pageSize}
            pageSizeOptions={[20, 30, 50, 100]}
            onChange={onPageChange}
            onPageSizeChange={(size) => {
              onPageSizeChange(size);
              onPageChange(1);
            }}
          />
        </div>
      </div>
    </div>
  );
}

const PERSONAL_VIEW_META: Record<PersonalConsoleView, { title: string; description: string }> = {
  credits: {
    title: '额度与签到',
    description: '查看当前可用积分、每日连续签到奖励以及按模型与接口统计的个人用量。',
  },
  ledger: {
    title: '积分流水',
    description: '追踪注册赠分、每日签到、人工调账与调用扣费记录，扣费行自动关联对应引擎调用详情。',
  },
  calls: {
    title: '引擎调用',
    description:
      '检索全部检测、局部精修与整章改写记录（包含失败、取消及零扣费调用，仅保留元数据）。',
  },
  'api-keys': {
    title: 'API 密钥',
    description:
      '创建与管理个人 Bearer 密钥（iw_live_...），用于自托管 Inkwash 或 CLI 远程接入检测与精修引擎。',
  },
};

export interface PersonalAccountPaneProps {
  view: PersonalConsoleView;
  capabilities: GatewayCapabilities;
  onChangeView: (view: PersonalConsoleView) => void;
  onBackToWorkspace: () => void;
  onCapabilitiesRefresh: () => Promise<void>;
}

/**
 * Self-contained single-viewport pane for the top-level personal sidebar menus
 * (额度与签到 / 积分流水 / 引擎调用) rendered directly inside the workspace shell.
 */
export function PersonalAccountPane({
  view,
  capabilities,
  onChangeView,
  onBackToWorkspace,
  onCapabilitiesRefresh,
}: PersonalAccountPaneProps) {
  const showToast = useToast();
  const [isRefreshing, setIsRefreshing] = useState(false);

  const [overview, setOverview] = useState<AccountOverview | null>(null);
  const [checkingIn, setCheckingIn] = useState(false);
  const [turnstileOpen, setTurnstileOpen] = useState(false);
  const [turnstileReset, setTurnstileReset] = useState(0);

  const [ledger, setLedger] = useState<CreditLedgerItem[]>([]);
  const [ledgerTotal, setLedgerTotal] = useState(0);
  const [ledgerPage, setLedgerPage] = useState(1);
  const [ledgerPageSize, setLedgerPageSize] = useState(30);
  const [ledgerKind, setLedgerKind] = useState<string>('all');

  const [logs, setLogs] = useState<CallLogItem[]>([]);
  const [logsTotal, setLogsTotal] = useState(0);
  const [logsPage, setLogsPage] = useState(1);
  const [logsPageSize, setLogsPageSize] = useState(30);
  const [logModelId, setLogModelId] = useState('');
  const [logOp, setLogOp] = useState('all');
  const [logStatus, setLogStatus] = useState('all');

  const [apiKeys, setApiKeys] = useState<UserApiKeyItem[]>([]);

  const ledgerAbortRef = useRef<AbortController | null>(null);
  const logsAbortRef = useRef<AbortController | null>(null);
  const apiKeysAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      ledgerAbortRef.current?.abort();
      logsAbortRef.current?.abort();
      apiKeysAbortRef.current?.abort();
    };
  }, []);

  const loadApiKeys = useCallback(async () => {
    apiKeysAbortRef.current?.abort();
    const controller = new AbortController();
    apiKeysAbortRef.current = controller;
    try {
      const res = await fetchAccountApiKeys(controller.signal);
      if (controller.signal.aborted) return;
      setApiKeys(res.items);
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted) return;
      showToast({
        body: err instanceof Error ? err.message : '加载 API 密钥失败',
        uniqueID: 'pa-ak-err',
      });
    }
  }, [showToast]);

  const loadOverview = useCallback(async () => {
    try {
      setOverview(await fetchAccountOverview());
    } catch (err) {
      showToast({
        body: err instanceof Error ? err.message : '加载额度概览失败',
        uniqueID: 'pa-ov-err',
      });
    }
  }, [showToast]);

  const loadLedger = useCallback(
    async (page = ledgerPage, pageSize = ledgerPageSize, kind = ledgerKind) => {
      ledgerAbortRef.current?.abort();
      const controller = new AbortController();
      ledgerAbortRef.current = controller;
      try {
        const res = await fetchAccountLedger({
          kind: kind === 'all' ? undefined : (kind as CreditLedgerKind),
          limit: pageSize,
          offset: (Math.max(1, page) - 1) * pageSize,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setLedger(res.items);
        setLedgerTotal(res.total);
      } catch (err) {
        if (isAbortError(err) || controller.signal.aborted) return;
        showToast({
          body: err instanceof Error ? err.message : '加载积分流水失败',
          uniqueID: 'pa-led-err',
        });
      }
    },
    [ledgerKind, ledgerPage, ledgerPageSize, showToast],
  );

  const loadLogs = useCallback(
    async (
      page = logsPage,
      pageSize = logsPageSize,
      filters?: { modelId?: string; op?: string; status?: string },
    ) => {
      logsAbortRef.current?.abort();
      const controller = new AbortController();
      logsAbortRef.current = controller;
      const activeModelId = (filters?.modelId ?? logModelId).trim();
      const activeOp = filters?.op ?? logOp;
      const activeStatus = filters?.status ?? logStatus;
      try {
        const res = await fetchAccountLogs({
          modelId: activeModelId || undefined,
          operation: activeOp === 'all' ? undefined : activeOp,
          status: activeStatus === 'all' ? undefined : activeStatus,
          limit: pageSize,
          offset: (Math.max(1, page) - 1) * pageSize,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setLogs(res.items);
        setLogsTotal(res.total);
      } catch (err) {
        if (isAbortError(err) || controller.signal.aborted) return;
        showToast({
          body: err instanceof Error ? err.message : '加载引擎调用失败',
          uniqueID: 'pa-log-err',
        });
      }
    },
    [logModelId, logOp, logStatus, logsPage, logsPageSize, showToast],
  );

  useEffect(() => {
    if (view === 'credits') {
      void loadOverview();
    } else if (view === 'ledger') {
      void loadLedger(ledgerPage, ledgerPageSize, ledgerKind);
    } else if (view === 'api-keys') {
      void loadApiKeys();
    } else {
      void loadLogs(logsPage, logsPageSize);
    }
  }, [
    view,
    loadOverview,
    loadLedger,
    loadLogs,
    loadApiKeys,
    ledgerPage,
    ledgerPageSize,
    ledgerKind,
    logsPage,
    logsPageSize,
  ]);

  const handleRefresh = async () => {
    setIsRefreshing(true);
    try {
      if (view === 'credits') await loadOverview();
      else if (view === 'ledger') await loadLedger(ledgerPage, ledgerPageSize, ledgerKind);
      else if (view === 'api-keys') await loadApiKeys();
      else await loadLogs(logsPage, logsPageSize);
    } finally {
      setIsRefreshing(false);
    }
  };

  const turnstileCheckinRequired = Boolean(
    capabilities.turnstile.enabled &&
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
      await Promise.all([loadOverview(), onCapabilitiesRefresh()]);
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

  const meta = PERSONAL_VIEW_META[view];

  return (
    <div className="inkwash-admin-viewport">
      <div className="inkwash-admin-header">
        <VStack gap={0.5}>
          <Heading level={3} accessibilityLevel={1}>
            {meta.title}
          </Heading>
          <Text type="supporting" color="secondary">
            {meta.description}
          </Text>
        </VStack>
        <HStack gap={1.5} vAlign="center">
          <IconButton
            size="sm"
            variant="ghost"
            label="刷新数据"
            tooltip="刷新数据"
            isLoading={isRefreshing}
            icon={<Icon icon={ArrowPathIcon} size="sm" />}
            onClick={() => void handleRefresh()}
          />
          <Button
            size="sm"
            variant="secondary"
            label="返回文稿"
            icon={<Icon icon={ArrowLeftIcon} size="sm" />}
            onClick={onBackToWorkspace}
          />
        </HStack>
      </div>

      {view === 'credits' && (
        <UserOverviewSection
          overview={overview}
          checkingIn={checkingIn}
          onCheckin={() => void handleCheckin()}
          onGoLogs={() => onChangeView('calls')}
          onGoLedger={() => onChangeView('ledger')}
        />
      )}

      {view === 'ledger' && (
        <UserLedgerSection
          ledger={ledger}
          total={ledgerTotal}
          page={ledgerPage}
          pageSize={ledgerPageSize}
          filterKind={ledgerKind}
          onFilterKindChange={(nextKind) => {
            setLedgerKind(nextKind);
            setLedgerPage(1);
          }}
          onPageChange={setLedgerPage}
          onPageSizeChange={setLedgerPageSize}
          onGoLogs={() => onChangeView('calls')}
        />
      )}

      {view === 'calls' && (
        <UserLogsSection
          logs={logs}
          total={logsTotal}
          page={logsPage}
          pageSize={logsPageSize}
          filterModelId={logModelId}
          filterOp={logOp}
          filterStatus={logStatus}
          onFilterModelIdChange={(v) => {
            setLogModelId(v);
            setLogsPage(1);
          }}
          onFilterOpChange={(v) => {
            setLogOp(v);
            setLogsPage(1);
          }}
          onFilterStatusChange={(v) => {
            setLogStatus(v);
            setLogsPage(1);
          }}
          onPageChange={setLogsPage}
          onPageSizeChange={setLogsPageSize}
          onApplyFilters={() => {
            setLogsPage(1);
            void loadLogs(1, logsPageSize, {
              modelId: logModelId,
              op: logOp,
              status: logStatus,
            });
          }}
          onResetFilters={() => {
            setLogModelId('');
            setLogOp('all');
            setLogStatus('all');
            setLogsPage(1);
            void loadLogs(1, logsPageSize, { modelId: '', op: 'all', status: 'all' });
          }}
        />
      )}

      {view === 'api-keys' && <UserApiKeysSection keys={apiKeys} onRefresh={loadApiKeys} />}

      {turnstileOpen && turnstileCheckinRequired && (
        <Dialog
          isOpen
          onOpenChange={(open) => {
            if (!open && !checkingIn) setTurnstileOpen(false);
          }}
          purpose="form"
          width={380}
          padding={5}
        >
          <VStack gap={4} hAlign="center">
            <Heading level={4}>人机安全校验</Heading>
            <Text type="supporting" color="secondary">
              请完成 Cloudflare Turnstile 验证后自动领取今日签到积分。
            </Text>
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
            <Button
              label="取消"
              variant="secondary"
              isDisabled={checkingIn}
              onClick={() => setTurnstileOpen(false)}
            />
          </VStack>
        </Dialog>
      )}
    </div>
  );
}
