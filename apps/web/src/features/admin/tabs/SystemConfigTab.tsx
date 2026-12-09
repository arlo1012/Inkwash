import { useEffect, useMemo, useState } from 'react';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Divider } from '@astryxdesign/core/Divider';
import { Grid } from '@astryxdesign/core/Grid';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Selector } from '@astryxdesign/core/Selector';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { Switch } from '@astryxdesign/core/Switch';
import { Heading, Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useToast } from '@astryxdesign/core/Toast';
import { Token } from '@astryxdesign/core/Token';
import { TRACE_UPLOAD_MODE_LABELS, type AdminSystemConfig, type TraceUploadMode } from '@inkwash/core';
import { useAppSession } from '../../../app/AppSessionContext';
import { useToastAction } from '../../../components/PagedTableView';
import { fetchAdminSystemConfig, updateAdminSystemConfig } from '../../../infra/api/admin';
import { splitList } from '../../../shared/format';
import { setSwrCache, useSwrData } from '../../../shared/swrCache';
import { AdminTabHeader, useAdminRefreshToken } from '../AdminLayout';
import {
  buildSystemConfigUpdatePayload,
  systemConfigToForm,
  type OAuthFormDraft,
  type SystemFormState,
} from '../systemConfigForm';

const OAUTH_PROVIDERS = [
  { key: 'google', title: 'Google OAuth 2.0' },
  { key: 'linuxdo', title: 'Linux.do Connect' },
  { key: 'github', title: 'GitHub OAuth' },
] as const;

const ACCESS_SWITCHES: ReadonlyArray<{ key: 'authRequired' | 'allowRegistration' | 'showLandingPage'; label: string; desc: string }> = [
  { key: 'authRequired', label: '生产环境强制登录校验', desc: '关闭后允许匿名访客直接访问；开启后需通过下方 OAuth 或口令登录。' },
  { key: 'allowRegistration', label: '允许新用户注册', desc: '关闭后仅允许已有账号与管理员登录，新用户首次 OAuth 登录或注册请求将被拒绝。' },
  { key: 'showLandingPage', label: '展示官网介绍首页', desc: '关闭后访问首页将直接进入工作台，正式环境执行检测与精修仍需登录。' },
];

const LIMIT_FIELDS: ReadonlyArray<{ key: keyof SystemFormState['limits']; label: string }> = [
  { key: 'maxQueueDepth', label: '最大排队深度' },
  { key: 'globalMaxConcurrent', label: '默认全局并发上限' },
  { key: 'actorMaxConcurrent', label: '单用户同时运行数' },
  { key: 'actorMaxQueued', label: '单用户排队上限' },
  { key: 'globalRequestsPerMinute', label: '全局上游每分钟上限' },
  { key: 'rateLimitScanPerMin', label: '检测限流 (次/分钟)' },
  { key: 'rateLimitRewritePerMin', label: '改写限流 (次/分钟)' },
  { key: 'rateLimitAuthPerMin', label: '登录接口限流 (次/分钟)' },
];

const TURNSTILE_SWITCHES: ReadonlyArray<{ key: 'enabled' | 'protectLogin' | 'protectCheckin'; label: string }> = [
  { key: 'enabled', label: '启用 Cloudflare Turnstile' },
  { key: 'protectLogin', label: '保护登录入口（口令 + OAuth）' },
  { key: 'protectCheckin', label: '保护每日签到接口' },
];

function CardSkeleton({ rows = 3, h = 48 }: { rows?: number; h?: number }) {
  return (
    <VStack gap={3}>
      <Skeleton height={24} width="40%" />
      {Array.from({ length: rows }, (_, i) => <Skeleton key={i} height={h} />)}
    </VStack>
  );
}

export function SystemConfigTab() {
  const showToast = useToast();
  const runAction = useToastAction();
  const refreshToken = useAdminRefreshToken();
  const { refreshCapabilities } = useAppSession();

  const { data: fetchedConfig, mutate } = useSwrData<AdminSystemConfig>(
    'admin:system-config',
    () => fetchAdminSystemConfig(),
    [refreshToken],
    {
      onError: (err) => {
        showToast({ body: err instanceof Error ? err.message : '加载系统配置失败', uniqueID: 'adm-sys-err' });
      },
    },
  );

  const serverForm = useMemo(() => (fetchedConfig ? systemConfigToForm(fetchedConfig) : null), [fetchedConfig]);
  const [draft, setDraft] = useState<SystemFormState | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => { setDraft(null); }, [refreshToken]);

  const systemForm = draft ?? serverForm;
  const patchForm = (fn: (prev: SystemFormState) => SystemFormState) =>
    setDraft((prev) => {
      const cur = prev ?? serverForm;
      return cur ? fn(cur) : cur;
    });

  const handleSave = () => {
    if (!systemForm) return;
    const payload = buildSystemConfigUpdatePayload(systemForm, splitList);
    if (typeof payload === 'string') {
      showToast({ body: payload, uniqueID: 'adm-sys-val' });
      return;
    }
    void runAction(
      async () => {
        const updated = await updateAdminSystemConfig(payload);
        setSwrCache('admin:system-config', updated);
        mutate(updated);
        setDraft(null);
        await refreshCapabilities();
      },
      { id: 'adm-sys', setBusy: setSaving, ok: '系统与 OAuth 配置已保存到数据库并热生效', err: '保存系统配置失败' },
    );
  };

  return (
    <>
      <AdminTabHeader
        title="系统与登录配置"
        description="统一管理站点访问控制、OAuth 密钥（AES-256-GCM 加密存库）与全局限流阈值。"
        action={
          <Button
            label={saving ? '保存中…' : '保存系统配置'}
            variant="primary"
            size="sm"
            isLoading={saving}
            isDisabled={saving || !systemForm}
            onClick={handleSave}
          />
        }
      />

      <div className="inkwash-admin-scroll-body">
        <VStack gap={5}>
          {systemForm?.localDevBypassActive && (
            <Banner
              status="info"
              collapsible={false}
              title="当前处于本地开发免登录模式"
              description="网关检测到 NODE_ENV=development 且本地开关已放行，访问工作台与管理后台会自动以本地开发者身份免密进入；下方数据库中的「开启强制登录」设置仅作用于生产部署。"
            />
          )}

          <Grid columns={{ minWidth: 460, max: 2, repeat: 'fit' }} gap={5}>
            <Card>
              {!systemForm ? (
                <CardSkeleton rows={3} />
              ) : (
                <VStack gap={4}>
                  <VStack gap={1}>
                    <Heading level={4} accessibilityLevel={2}>站点域名、登录门禁与权限名单</Heading>
                    <Text type="supporting" color="secondary">
                      配置全部持久化于数据库，保存后无需修改环境变量或重启容器即可热生效。
                    </Text>
                  </VStack>

                  {ACCESS_SWITCHES.map((s) => (
                    <Switch
                      key={s.key}
                      label={s.label}
                      description={s.desc}
                      value={systemForm[s.key]}
                      onChange={(checked) => patchForm((f) => ({ ...f, [s.key]: checked }))}
                    />
                  ))}

                  <Selector
                    label="改造记录手动上传开关"
                    description="控制工作台顶部「上传记录」按钮的显示与后端写入权限，用于人工筛选并回收多轮改造轨迹样本。"
                    value={systemForm.traceUploadMode}
                    options={(['off', 'admin_only', 'all_users'] as const).map((v) => ({
                      value: v,
                      label: TRACE_UPLOAD_MODE_LABELS[v],
                    }))}
                    onChange={(v) => patchForm((f) => ({ ...f, traceUploadMode: v as TraceUploadMode }))}
                  />

                  <Grid columns={2} gap={3}>
                    <TextInput
                      label="站点对外根地址"
                      placeholder="https://example.com"
                      value={systemForm.publicBaseUrl}
                      onChange={(v) => patchForm((f) => ({ ...f, publicBaseUrl: v }))}
                    />
                    <TextInput
                      label="会话有效期 (秒)"
                      value={systemForm.sessionTtlSec}
                      onChange={(v) => patchForm((f) => ({ ...f, sessionTtlSec: v }))}
                    />
                  </Grid>

                  {([
                    ['allowedOriginsText', '允许跨域的 Origin 白名单（逗号分隔）'],
                    ['adminUsersText', '管理员账号白名单（逗号分隔邮箱/ID）'],
                    ['allowedUsersText', '允许登录白名单（留空则放行所有 OAuth 用户）'],
                  ] as const).map(([key, label]) => (
                    <TextInput
                      key={key}
                      label={label}
                      value={systemForm[key]}
                      onChange={(v) => patchForm((f) => ({ ...f, [key]: v }))}
                    />
                  ))}

                  <Divider variant="subtle" />

                  <HStack hAlign="between" vAlign="center" wrap="wrap" gap={2}>
                    <Switch
                      label="启用站长口令门禁"
                      value={systemForm.passcodeEnabled}
                      onChange={(checked) => patchForm((f) => ({ ...f, passcodeEnabled: checked }))}
                    />
                    <Token size="sm" color={systemForm.hasPasscode ? 'green' : 'gray'} label={systemForm.hasPasscode ? '口令已存库' : '未设置口令'} />
                  </HStack>

                  <Grid columns={2} gap={3}>
                    <TextInput
                      label="口令登录展示名称"
                      value={systemForm.passcodeDisplayName}
                      onChange={(v) => patchForm((f) => ({ ...f, passcodeDisplayName: v }))}
                    />
                    <TextInput
                      type="password"
                      label="新访问口令（留空保留原值）"
                      value={systemForm.newPasscode}
                      onChange={(v) => patchForm((f) => ({ ...f, newPasscode: v, clearPasscode: false }))}
                    />
                  </Grid>

                  {systemForm.hasPasscode && (
                    <HStack hAlign="end">
                      <Button
                        label={systemForm.clearPasscode ? '将在保存后清除口令' : '清除已存口令'}
                        size="sm"
                        variant="ghost"
                        onClick={() => patchForm((f) => ({ ...f, clearPasscode: !f.clearPasscode, passcodeEnabled: false }))}
                      />
                    </HStack>
                  )}
                </VStack>
              )}
            </Card>

            <Card>
              {!systemForm ? (
                <CardSkeleton rows={3} h={96} />
              ) : (
                <VStack gap={4}>
                  <VStack gap={1}>
                    <Heading level={4} accessibilityLevel={2}>OAuth 第三方登录（密钥加密存库）</Heading>
                    <Text type="supporting" color="secondary">
                      Client Secret 经 AES-256-GCM 加密保存，不回传明文，留空即保持现有密钥不变。
                    </Text>
                  </VStack>

                  {OAUTH_PROVIDERS.map((item, idx) => {
                    const pDraft = systemForm.oauth[item.key];
                    const updateDraft = (patch: Partial<OAuthFormDraft>) =>
                      patchForm((f) => ({ ...f, oauth: { ...f.oauth, [item.key]: { ...f.oauth[item.key], ...patch } } }));
                    return (
                      <VStack key={item.key} gap={3}>
                        {idx > 0 && <Divider variant="subtle" />}
                        <HStack hAlign="between" vAlign="center" wrap="wrap" gap={2}>
                          <Switch label={item.title} value={pDraft.enabled} onChange={(c) => updateDraft({ enabled: c })} />
                          <Token
                            size="sm"
                            color={pDraft.clearClientSecret ? 'orange' : pDraft.hasClientSecret ? 'green' : 'gray'}
                            label={pDraft.clearClientSecret ? '保存后清除密钥' : pDraft.hasClientSecret ? '密钥已存库' : '未设密钥'}
                          />
                        </HStack>
                        <Grid columns={2} gap={3}>
                          <TextInput label="Client ID" value={pDraft.clientId} onChange={(v) => updateDraft({ clientId: v })} />
                          <TextInput
                            type="password"
                            label="Client Secret（留空保留原值）"
                            value={pDraft.clientSecret}
                            onChange={(v) => updateDraft({ clientSecret: v, clearClientSecret: false })}
                          />
                        </Grid>
                        <Grid columns={item.key === 'linuxdo' ? 2 : 1} gap={3}>
                          <TextInput label="回调地址（Redirect URI）" value={pDraft.redirectUri} onChange={(v) => updateDraft({ redirectUri: v })} />
                          {item.key === 'linuxdo' && (
                            <TextInput label="最低信任等级 (0-4)" value={pDraft.minTrustLevel} onChange={(v) => updateDraft({ minTrustLevel: v })} />
                          )}
                        </Grid>
                        {pDraft.hasClientSecret && (
                          <Switch
                            label={`保存时清除已存储的 ${item.title} Client Secret`}
                            value={pDraft.clearClientSecret}
                            onChange={(c) => updateDraft({ clearClientSecret: c, clientSecret: '' })}
                          />
                        )}
                      </VStack>
                    );
                  })}
                </VStack>
              )}
            </Card>
          </Grid>

          <Card>
            {!systemForm ? (
              <CardSkeleton rows={1} h={64} />
            ) : (
              <VStack gap={4}>
                <VStack gap={1}>
                  <Heading level={4} accessibilityLevel={2}>并发队列与分级限流</Heading>
                  <Text type="supporting" color="secondary">控制队列上限、单账号并发以及按分钟统计的网关调用频率。</Text>
                </VStack>
                <Grid columns={{ minWidth: 220, max: 4, repeat: 'fit' }} gap={3}>
                  {LIMIT_FIELDS.map(({ key, label }) => (
                    <TextInput
                      key={key}
                      label={label}
                      value={systemForm.limits[key]}
                      onChange={(v) => patchForm((f) => ({ ...f, limits: { ...f.limits, [key]: v } }))}
                    />
                  ))}
                </Grid>
              </VStack>
            )}
          </Card>

          <Card>
            {!systemForm ? (
              <CardSkeleton rows={1} h={64} />
            ) : (
              <VStack gap={4}>
                <HStack hAlign="between" vAlign="center" wrap="wrap" gap={2}>
                  <VStack gap={0.5}>
                    <Heading level={4} accessibilityLevel={2}>Cloudflare Turnstile 人机验证</Heading>
                    <Text type="supporting" color="secondary">
                      无感拦截脚本撞库与批量签到薅积分；本地开发环境与管理后台接口默认自动跳过。
                    </Text>
                  </VStack>
                  <Token
                    size="sm"
                    color={systemForm.turnstile.clearSecretKey ? 'red' : systemForm.turnstile.hasSecretKey ? 'green' : 'gray'}
                    label={systemForm.turnstile.clearSecretKey ? '保存后清除 Secret Key' : systemForm.turnstile.hasSecretKey ? 'Secret Key 已加密存库' : '未设 Secret Key'}
                  />
                </HStack>

                <Grid columns={{ minWidth: 240, max: 3, repeat: 'fit' }} gap={3}>
                  {TURNSTILE_SWITCHES.map(({ key, label }) => (
                    <Switch
                      key={key}
                      label={label}
                      value={systemForm.turnstile[key]}
                      onChange={(v) => patchForm((f) => ({ ...f, turnstile: { ...f.turnstile, [key]: v } }))}
                    />
                  ))}
                </Grid>

                <Grid columns={{ minWidth: 260, max: 2, repeat: 'fit' }} gap={3}>
                  <TextInput
                    label="Site Key（站点公钥）"
                    placeholder="例如 0x4AAAAA..."
                    value={systemForm.turnstile.siteKey}
                    onChange={(v) => patchForm((f) => ({ ...f, turnstile: { ...f.turnstile, siteKey: v } }))}
                  />
                  <TextInput
                    type="password"
                    label="Secret Key（留空保留原值）"
                    placeholder="例如 0x4AAAAA..."
                    value={systemForm.turnstile.secretKey}
                    onChange={(v) => patchForm((f) => ({ ...f, turnstile: { ...f.turnstile, secretKey: v, clearSecretKey: false } }))}
                  />
                </Grid>

                {systemForm.turnstile.hasSecretKey && (
                  <Switch
                    label="保存时清除已保存的 Turnstile Secret Key"
                    value={systemForm.turnstile.clearSecretKey}
                    onChange={(v) => patchForm((f) => ({ ...f, turnstile: { ...f.turnstile, clearSecretKey: v, secretKey: '' } }))}
                  />
                )}
              </VStack>
            )}
          </Card>
        </VStack>
      </div>
    </>
  );
}

export default SystemConfigTab;
