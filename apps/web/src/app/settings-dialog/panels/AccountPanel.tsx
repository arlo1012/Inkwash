import { useCallback, useEffect, useState } from 'react';
import {
  ArrowRightOnRectangleIcon,
  GiftIcon,
  KeyIcon,
  ShieldCheckIcon,
  SparklesIcon,
  UserCircleIcon,
} from '@heroicons/react/24/outline';
import { Avatar } from '@astryxdesign/core/Avatar';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { Dialog } from '@astryxdesign/core/Dialog';
import { HStack } from '@astryxdesign/core/HStack';
import { Icon } from '@astryxdesign/core/Icon';
import { Table, type TableColumn } from '@astryxdesign/core/Table';
import { Heading, Text } from '@astryxdesign/core/Text';
import { useToast } from '@astryxdesign/core/Toast';
import { VStack } from '@astryxdesign/core/VStack';
import type { CallLogItem, CreditLedgerItem, GatewayCapabilities } from '@inkwash/core';
import { TurnstileWidget } from '../../../components/TurnstileWidget';
import {
  fetchAccountLedger,
  fetchAccountLogs,
  performDailyCheckin,
} from '../../../infra/api/gateway';
import { SettingsCard, SettingsRow } from '../SettingsPrimitives';

export interface AccountPanelProps {
  capabilities: GatewayCapabilities;
  onRequireLogin: () => void;
  onLogout: () => void;
  onCapabilitiesRefresh?: () => Promise<void>;
}

const LEDGER_KIND_LABELS: Record<CreditLedgerItem['kind'], string> = {
  signup_bonus: '注册赠送',
  daily_checkin: '每日签到',
  usage_charge: '引擎扣费',
  admin_adjust: '后台调整',
  refund: '失败退回',
};

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString('zh-CN', { hour12: false });
  } catch {
    return iso;
  }
}

export function AccountPanel({
  capabilities,
  onRequireLogin,
  onLogout,
  onCapabilitiesRefresh,
}: AccountPanelProps) {
  const showToast = useToast();
  const user = capabilities.user;
  const credits = capabilities.credits;
  const enabledProviders = capabilities.oauthProviders.filter((p) => p.enabled);
  const hasAnyLogin = enabledProviders.length > 0 || capabilities.passcodeEnabled;
  const providerLabel = user
    ? user.provider === 'passcode'
      ? '自用口令'
      : (capabilities.oauthProviders.find((p) => p.id === user.provider)?.label ?? user.provider)
    : '';
  const loginModesLabel = [
    ...enabledProviders.map((p) => p.label),
    ...(capabilities.passcodeEnabled ? ['自用口令'] : []),
  ].join('、');

  const [checkingIn, setCheckingIn] = useState(false);
  const [checkinTurnstileOpen, setCheckinTurnstileOpen] = useState(false);
  const [checkinTurnstileReset, setCheckinTurnstileReset] = useState(0);
  const [ledger, setLedger] = useState<CreditLedgerItem[]>([]);
  const [logs, setLogs] = useState<CallLogItem[]>([]);
  const [loadingRecords, setLoadingRecords] = useState(false);

  const turnstileCheckinRequired = Boolean(
    capabilities.turnstile.enabled &&
    capabilities.turnstile.protectCheckin &&
    capabilities.turnstile.siteKey,
  );

  const loadAccountRecords = useCallback(async () => {
    if (!user) {
      setLedger([]);
      setLogs([]);
      return;
    }
    setLoadingRecords(true);
    try {
      const [ledgerRes, logsRes] = await Promise.all([
        fetchAccountLedger(15, 0),
        fetchAccountLogs(15, 0),
      ]);
      setLedger(ledgerRes.items);
      setLogs(logsRes.items);
    } catch {
      // Non-fatal in case gateway is offline
    } finally {
      setLoadingRecords(false);
    }
  }, [user]);

  useEffect(() => {
    void loadAccountRecords();
  }, [loadAccountRecords]);

  const submitCheckin = async (turnstileToken?: string) => {
    setCheckingIn(true);
    try {
      const res = await performDailyCheckin(turnstileToken);
      setCheckinTurnstileOpen(false);
      if (res.alreadyCheckedIn) {
        showToast({ body: '今日已完成签到', uniqueID: 'checkin-dup' });
      } else {
        showToast({
          body: `签到成功！获得 ${res.creditsAwarded} 积分（连续 ${res.streakDays} 天），当前余额 ${res.balance}`,
          uniqueID: 'checkin-ok',
        });
      }
      await Promise.all([onCapabilitiesRefresh?.(), loadAccountRecords()]);
    } catch (err) {
      if (turnstileCheckinRequired) {
        setCheckinTurnstileReset((k) => k + 1);
      }
      showToast({
        body: err instanceof Error ? err.message : '签到失败，请稍后重试',
        uniqueID: 'checkin-err',
      });
    } finally {
      setCheckingIn(false);
    }
  };

  const handleCheckin = async () => {
    if (turnstileCheckinRequired) {
      setCheckinTurnstileOpen(true);
      return;
    }
    await submitCheckin();
  };

  const ledgerColumns: TableColumn<CreditLedgerItem>[] = [
    {
      key: 'createdAt',
      header: '时间',
      renderCell: (row) => <Text type="supporting">{formatTime(row.createdAt)}</Text>,
    },
    {
      key: 'kind',
      header: '类型',
      renderCell: (row) => (
        <Badge
          variant={row.delta >= 0 ? 'success' : 'neutral'}
          label={LEDGER_KIND_LABELS[row.kind] ?? row.kind}
        />
      ),
    },
    {
      key: 'delta',
      header: '变动',
      align: 'end',
      renderCell: (row) => (
        <Text type="supporting" weight="semibold">
          {row.delta >= 0 ? `+${row.delta}` : String(row.delta)}
        </Text>
      ),
    },
    {
      key: 'balanceAfter',
      header: '余额',
      align: 'end',
      renderCell: (row) => <Text type="supporting">{row.balanceAfter}</Text>,
    },
    {
      key: 'note',
      header: '说明',
      renderCell: (row) => (
        <Text type="supporting" color="secondary">
          {row.note || '—'}
        </Text>
      ),
    },
  ];

  const logColumns: TableColumn<CallLogItem>[] = [
    {
      key: 'createdAt',
      header: '时间',
      renderCell: (row) => <Text type="supporting">{formatTime(row.createdAt)}</Text>,
    },
    {
      key: 'operation',
      header: '操作',
      renderCell: (row) => <Text type="supporting">{row.operation}</Text>,
    },
    {
      key: 'modelName',
      header: '模型',
      renderCell: (row) => <Text type="supporting">{row.modelName ?? row.modelId ?? '—'}</Text>,
    },
    {
      key: 'totalTokens',
      header: 'Tokens',
      align: 'end',
      renderCell: (row) => (
        <Text type="supporting">
          {row.totalTokens} ({row.tokenSource === 'upstream' ? '真实' : '估算'})
        </Text>
      ),
    },
    {
      key: 'creditsCharged',
      header: '扣费',
      align: 'end',
      renderCell: (row) => <Text type="supporting">{row.creditsCharged}</Text>,
    },
    {
      key: 'status',
      header: '状态',
      renderCell: (row) => (
        <Badge
          variant={row.status === 'ok' ? 'success' : 'warning'}
          label={row.status === 'ok' ? '成功' : (row.errorCode ?? row.status)}
        />
      ),
    },
  ];

  return (
    <VStack gap={4} align="stretch">
      <SettingsCard title="账号会话">
        <SettingsRow
          icon={UserCircleIcon}
          title={user ? user.name : '当前未登录'}
          titleAccessory={
            user ? (
              <HStack gap={1.5} align="center">
                <Badge
                  variant="success"
                  label={
                    user.trustLevel !== undefined
                      ? `${providerLabel} · TL${user.trustLevel}`
                      : providerLabel
                  }
                />
                {capabilities.isAdmin && <Badge variant="info" label="管理员" />}
              </HStack>
            ) : (
              <Badge
                variant={capabilities.authRequired ? 'warning' : 'neutral'}
                label={capabilities.authRequired ? '需要登录' : '开放模式'}
              />
            )
          }
          description={
            user
              ? (user.email ??
                user.username ??
                (user.provider === 'passcode'
                  ? '已通过自用口令门禁验证'
                  : '已完成第三方账号登录验证'))
              : '登录状态用于管理个人会话与积分额度；你的本地文稿和模型配置与登录状态解耦。'
          }
          control={
            user ? (
              <HStack gap={2} align="center">
                <Avatar name={user.name} src={user.avatarUrl} size="sm" />
                <Button
                  label="退出登录"
                  variant="secondary"
                  icon={<Icon icon={ArrowRightOnRectangleIcon} size="sm" />}
                  onClick={onLogout}
                />
              </HStack>
            ) : hasAnyLogin ? (
              <Button label="前往登录" variant="primary" onClick={onRequireLogin} />
            ) : undefined
          }
        />

        <SettingsRow
          icon={KeyIcon}
          title="可用登录方式"
          description={
            hasAnyLogin
              ? `已启用：${loginModesLabel}`
              : '当前未强制登录门槛，可直接使用工作台全部本地及开放功能。'
          }
        />
      </SettingsCard>

      {user && credits && (
        <SettingsCard title="积分额度与每日签到">
          <SettingsRow
            icon={SparklesIcon}
            title={`当前余额：${credits.balance} 积分`}
            titleAccessory={
              <Badge
                variant={credits.billingEnabled ? 'info' : 'neutral'}
                label={credits.billingEnabled ? '按 Token 计费中' : '当前免费模式'}
              />
            }
            description={`累计获得 ${credits.totalEarned} 积分 · 累计消耗 ${credits.totalSpent} 积分`}
          />
          <SettingsRow
            icon={GiftIcon}
            title={credits.checkedInToday ? '今日已签到' : '每日签到领积分'}
            description={
              credits.currentStreak > 0
                ? `已连续签到 ${credits.currentStreak} 天${credits.checkedInToday ? '' : `，今天签到可领 ${credits.nextCheckinReward} 积分`}`
                : `今日签到可领 ${credits.nextCheckinReward} 积分`
            }
            control={
              <Button
                label={
                  checkingIn
                    ? '签到中…'
                    : credits.checkedInToday
                      ? '今日已签'
                      : `签到 +${credits.nextCheckinReward}`
                }
                variant={credits.checkedInToday ? 'secondary' : 'primary'}
                isDisabled={credits.checkedInToday || checkingIn}
                onClick={() => void handleCheckin()}
              />
            }
          />
        </SettingsCard>
      )}

      {user && (
        <SettingsCard title={loadingRecords ? '积分流水（加载中…）' : '最近积分流水'}>
          <Table data={ledger} columns={ledgerColumns} idKey="id" density="compact" hasHover />
        </SettingsCard>
      )}

      {user && (
        <SettingsCard
          title={loadingRecords ? '调用记录（加载中…）' : '最近引擎调用记录（仅元数据）'}
        >
          <Table data={logs} columns={logColumns} idKey="id" density="compact" hasHover />
        </SettingsCard>
      )}

      <SettingsCard title="本地隐私承诺">
        <SettingsRow
          icon={ShieldCheckIcon}
          title="数据归属与隔离"
          description="你的模型供应商配置、API Key、对话记录与所有文稿版本历史均保存在本机浏览器本地存储中，服务端调用日志仅保留字数/Token/耗时等元数据，不留存正文。"
        />
      </SettingsCard>

      {checkinTurnstileOpen && turnstileCheckinRequired && (
        <Dialog
          isOpen
          onOpenChange={(open) => {
            if (!open && !checkingIn) setCheckinTurnstileOpen(false);
          }}
          purpose="form"
          width={380}
          padding={5}
        >
          <VStack gap={4} align="center">
            <Heading level={4}>人机安全校验</Heading>
            <Text type="supporting" color="secondary">
              请完成 Cloudflare Turnstile 验证后自动领取今日签到积分。
            </Text>
            <TurnstileWidget
              siteKey={capabilities.turnstile.siteKey}
              action="checkin"
              resetKey={checkinTurnstileReset}
              onToken={(token) => {
                if (token && !checkingIn) {
                  void submitCheckin(token);
                }
              }}
              onError={(msg) => showToast({ body: msg, uniqueID: 'checkin-ts-err' })}
            />
            <Button
              label="取消"
              variant="secondary"
              isDisabled={checkingIn}
              onClick={() => setCheckinTurnstileOpen(false)}
            />
          </VStack>
        </Dialog>
      )}
    </VStack>
  );
}
