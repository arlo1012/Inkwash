import { useEffect, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Divider } from '@astryxdesign/core/Divider';
import { Grid } from '@astryxdesign/core/Grid';
import { VStack } from '@astryxdesign/core/Layout';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { Switch } from '@astryxdesign/core/Switch';
import { Heading, Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useToast } from '@astryxdesign/core/Toast';
import type { CreditsPolicySettings } from '@inkwash/core';
import { useAppSession } from '../../../app/AppSessionContext';
import { fetchAdminSettings, updateAdminSettings } from '../../../infra/api/admin';
import { setSwrCache, useSwrData } from '../../../shared/swrCache';
import { AdminTabHeader, useAdminRefreshToken } from '../AdminLayout';

export function BillingTab() {
  const showToast = useToast();
  const refreshToken = useAdminRefreshToken();
  const { refreshCapabilities } = useAppSession();

  const { data: fetchedSettings, mutate } = useSwrData<CreditsPolicySettings>(
    'admin:settings',
    () => fetchAdminSettings(),
    [refreshToken],
    {
      onError: (err) => {
        showToast({
          body: err instanceof Error ? err.message : '加载策略配置失败',
          uniqueID: 'adm-set-err',
        });
      },
    },
  );

  const [draft, setDraft] = useState<CreditsPolicySettings | null>(null);
  const [saving, setSaving] = useState(false);

  // Reset local edits when server data refreshes via explicit refreshToken.
  useEffect(() => {
    setDraft(null);
  }, [refreshToken]);

  const settings = draft ?? fetchedSettings;
  const setSettings = (
    updater: (prev: CreditsPolicySettings | null) => CreditsPolicySettings | null,
  ) => {
    setDraft((prev) => updater(prev ?? fetchedSettings));
  };

  const handleSave = async () => {
    if (!settings) return;
    setSaving(true);
    try {
      const updated = await updateAdminSettings(settings);
      setSwrCache('admin:settings', updated);
      mutate(updated);
      setDraft(null);
      showToast({ body: '积分与签到策略已保存', uniqueID: 'adm-set-ok' });
      await refreshCapabilities();
    } catch (err) {
      showToast({
        body: err instanceof Error ? err.message : '保存失败',
        uniqueID: 'adm-set-err',
      });
    } finally {
      setSaving(false);
    }
  };

  const nextCheckinDay2 = settings
    ? Math.min(
        settings.dailyCheckinMaxCredits,
        settings.dailyCheckinCredits + settings.dailyCheckinStreakBonus,
      )
    : 0;
  const nextCheckinDay3 = settings
    ? Math.min(
        settings.dailyCheckinMaxCredits,
        settings.dailyCheckinCredits + settings.dailyCheckinStreakBonus * 2,
      )
    : 0;

  return (
    <>
      <AdminTabHeader
        title="计费与签到策略"
        description="控制全局积分扣费开关、新用户初始额度以及每日连续签到递增奖励。"
        action={
          <Button
            label={saving ? '保存中…' : '保存策略'}
            variant="primary"
            size="sm"
            isLoading={saving}
            isDisabled={saving || !settings}
            onClick={() => void handleSave()}
          />
        }
      />

      <div className="inkwash-admin-scroll-body">
        <Grid columns={{ minWidth: 440, max: 2, repeat: 'fit' }} gap={5}>
          <Card>
            {!settings ? (
              <VStack gap={4}>
                <Skeleton height={24} width="40%" />
                <Skeleton height={44} />
                <Skeleton height={64} />
              </VStack>
            ) : (
              <VStack gap={4}>
                <VStack gap={1}>
                  <Heading level={4} accessibilityLevel={2}>
                    积分计费与初始额度
                  </Heading>
                  <Text type="supporting" color="secondary">
                    控制模型调用是否校验余额与扣减积分，新成员登录时自动入账体验额度。
                  </Text>
                </VStack>
                <Switch
                  label="开启积分计费扣费"
                  description="关闭后所有模型调用均免费放行，但仍正常记录 Token 与元数据调用日志。"
                  value={settings.billingEnabled}
                  onChange={(checked) =>
                    setSettings((s) => (s ? { ...s, billingEnabled: checked } : s))
                  }
                />
                <Divider variant="subtle" />
                <TextInput
                  label="新用户首次登录赠送积分"
                  value={String(settings.signupBonusCredits)}
                  onChange={(v) =>
                    setSettings((s) =>
                      s ? { ...s, signupBonusCredits: Math.max(0, Number(v) || 0) } : s,
                    )
                  }
                />
              </VStack>
            )}
          </Card>

          <Card>
            {!settings ? (
              <VStack gap={4}>
                <Skeleton height={24} width="40%" />
                <Skeleton height={56} />
                <Skeleton height={56} />
              </VStack>
            ) : (
              <VStack gap={4}>
                <VStack gap={1}>
                  <Heading level={4} accessibilityLevel={2}>
                    每日签到奖励规则
                  </Heading>
                  <Text type="supporting" color="secondary">
                    按东八区（Asia/Shanghai）自然日结算，连续签到逐日递增直到达到单次上限。
                  </Text>
                </VStack>
                <TextInput
                  label="每日签到基础积分"
                  value={String(settings.dailyCheckinCredits)}
                  onChange={(v) =>
                    setSettings((s) =>
                      s ? { ...s, dailyCheckinCredits: Math.max(0, Number(v) || 0) } : s,
                    )
                  }
                />
                <Grid columns={2} gap={4}>
                  <TextInput
                    label="连续签到每日递增奖励"
                    value={String(settings.dailyCheckinStreakBonus)}
                    onChange={(v) =>
                      setSettings((s) =>
                        s ? { ...s, dailyCheckinStreakBonus: Math.max(0, Number(v) || 0) } : s,
                      )
                    }
                  />
                  <TextInput
                    label="每日签到单次奖励上限"
                    value={String(settings.dailyCheckinMaxCredits)}
                    onChange={(v) =>
                      setSettings((s) =>
                        s ? { ...s, dailyCheckinMaxCredits: Math.max(0, Number(v) || 0) } : s,
                      )
                    }
                  />
                </Grid>
                <Divider variant="subtle" />
                <Text type="supporting" color="secondary">
                  奖励预览：第 1 天 +{settings.dailyCheckinCredits} 分 → 第 2 天 +{nextCheckinDay2}{' '}
                  分 → 第 3 天 +{nextCheckinDay3} 分（封顶 +{settings.dailyCheckinMaxCredits}{' '}
                  分/天）。
                </Text>
              </VStack>
            )}
          </Card>
        </Grid>
      </div>
    </>
  );
}

export default BillingTab;
