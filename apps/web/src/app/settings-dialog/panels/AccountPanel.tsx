import {
  ArrowRightOnRectangleIcon,
  CreditCardIcon,
  DocumentTextIcon,
  GiftIcon,
  KeyIcon,
  ShieldCheckIcon,
  SparklesIcon,
  UserCircleIcon,
} from '@heroicons/react/24/outline';
import { Avatar } from '@astryxdesign/core/Avatar';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { HStack } from '@astryxdesign/core/HStack';
import { Icon } from '@astryxdesign/core/Icon';
import { VStack } from '@astryxdesign/core/VStack';
import type { GatewayCapabilities } from '@inkwash/core';
import type { PersonalConsoleView } from '../../../features/admin/UserConsoleSections';
import { SettingsCard, SettingsRow } from '../SettingsPrimitives';

export interface AccountPanelProps {
  capabilities: GatewayCapabilities;
  onRequireLogin: () => void;
  onLogout: () => void;
  onCapabilitiesRefresh?: () => Promise<void>;
  onNavigatePersonalView?: (view: PersonalConsoleView) => void;
}

export function AccountPanel({
  capabilities,
  onRequireLogin,
  onLogout,
  onNavigatePersonalView,
}: AccountPanelProps) {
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
        <SettingsCard title="额度、流水与调用入口">
          <SettingsRow
            icon={SparklesIcon}
            title={`当前余额：${credits.balance.toLocaleString()} 积分`}
            titleAccessory={
              <Badge
                variant={credits.billingEnabled ? 'info' : 'neutral'}
                label={credits.billingEnabled ? '按 Token 计费中' : '当前免费模式'}
              />
            }
            description={`累计获赠 ${credits.totalEarned.toLocaleString()} 积分 · 累计消耗 ${credits.totalSpent.toLocaleString()} 积分 · ${
              credits.checkedInToday
                ? `今日已签到（连续 ${credits.currentStreak} 天）`
                : `今日可签到 +${credits.nextCheckinReward} 积分`
            }`}
            control={
              onNavigatePersonalView ? (
                <HStack gap={1.5} align="center" style={{ flexWrap: 'wrap' }}>
                  <Button
                    size="sm"
                    variant={credits.checkedInToday ? 'secondary' : 'primary'}
                    label="额度与签到"
                    icon={<Icon icon={GiftIcon} size="sm" />}
                    onClick={() => onNavigatePersonalView('credits')}
                  />
                  <Button
                    size="sm"
                    variant="secondary"
                    label="积分流水"
                    icon={<Icon icon={CreditCardIcon} size="sm" />}
                    onClick={() => onNavigatePersonalView('ledger')}
                  />
                  <Button
                    size="sm"
                    variant="secondary"
                    label="引擎调用"
                    icon={<Icon icon={DocumentTextIcon} size="sm" />}
                    onClick={() => onNavigatePersonalView('calls')}
                  />
                  <Button
                    size="sm"
                    variant="secondary"
                    label="API 密钥"
                    icon={<Icon icon={KeyIcon} size="sm" />}
                    onClick={() => onNavigatePersonalView('api-keys')}
                  />
                </HStack>
              ) : undefined
            }
          />
        </SettingsCard>
      )}

      <SettingsCard title="本地隐私承诺">
        <SettingsRow
          icon={ShieldCheckIcon}
          title="数据归属与隔离"
          description="你的模型供应商配置、API Key、对话记录与所有文稿版本历史均保存在本机浏览器本地存储中，服务端调用日志仅保留字数/Token/耗时等元数据，不留存正文。"
        />
      </SettingsCard>
    </VStack>
  );
}
