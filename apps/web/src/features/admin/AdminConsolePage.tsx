import { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeftIcon,
  ArrowPathIcon,
  PlusIcon,
  TrashIcon,
} from '@heroicons/react/24/outline';
import { useImperativeAlertDialog } from '@astryxdesign/core/AlertDialog';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Dialog } from '@astryxdesign/core/Dialog';
import { Divider } from '@astryxdesign/core/Divider';
import { Icon } from '@astryxdesign/core/Icon';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Selector } from '@astryxdesign/core/Selector';
import { Switch } from '@astryxdesign/core/Switch';
import { Tab, TabList } from '@astryxdesign/core/TabList';
import { Table, type TableColumn } from '@astryxdesign/core/Table';
import { Heading, Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useToast } from '@astryxdesign/core/Toast';
import { Toolbar } from '@astryxdesign/core/Toolbar';
import type {
  AdminModelConfig,
  AdminModelUpsert,
  AdminOverview,
  AdminUserItem,
  CallLogItem,
  CreditsPolicySettings,
  GatewayCapabilities,
  ModelAuthMode,
} from '@inkwash/core';
import {
  adjustAdminUserCredits,
  createAdminModel,
  deleteAdminModel,
  fetchAdminLogs,
  fetchAdminModels,
  fetchAdminOverview,
  fetchAdminSettings,
  fetchAdminUsers,
  testAdminModel,
  updateAdminModel,
  updateAdminSettings,
  updateAdminUser,
} from '../../infra/api/gateway';
import './AdminConsolePage.css';

export interface AdminConsolePageProps {
  capabilities: GatewayCapabilities;
  onBackToWorkbench: () => void;
  onCapabilitiesRefresh: () => Promise<void>;
}

type AdminTab = 'overview' | 'models' | 'users' | 'logs' | 'settings';

interface ModelFormState {
  isNew: boolean;
  id: string;
  name: string;
  description: string;
  upstreamBaseUrl: string;
  authMode: ModelAuthMode;
  apiKeyRef: string;
  inlineApiKey: string;
  clearInlineApiKey: boolean;
  enabled: boolean;
  isDefault: boolean;
  sortOrder: string;
  supportsScan: boolean;
  supportsSurgical: boolean;
  supportsRewrite: boolean;
  scanCreditsPer1kTokens: string;
  inputCreditsPer1kTokens: string;
  outputCreditsPer1kTokens: string;
  minChargeCredits: string;
  maxConcurrency: string;
  scanTimeoutMs: string;
  surgicalTimeoutMs: string;
  rewriteTimeoutMs: string;
}

function emptyModelForm(): ModelFormState {
  return {
    isNew: true,
    id: '',
    name: '',
    description: '',
    upstreamBaseUrl: '',
    authMode: 'default',
    apiKeyRef: '',
    inlineApiKey: '',
    clearInlineApiKey: false,
    enabled: true,
    isDefault: false,
    sortOrder: '100',
    supportsScan: true,
    supportsSurgical: true,
    supportsRewrite: true,
    scanCreditsPer1kTokens: '1',
    inputCreditsPer1kTokens: '2',
    outputCreditsPer1kTokens: '6',
    minChargeCredits: '1',
    maxConcurrency: '1',
    scanTimeoutMs: '210000',
    surgicalTimeoutMs: '240000',
    rewriteTimeoutMs: '480000',
  };
}

function modelToForm(m: AdminModelConfig): ModelFormState {
  return {
    isNew: false,
    id: m.id,
    name: m.name,
    description: m.description,
    upstreamBaseUrl: m.upstreamBaseUrl,
    authMode: m.authMode,
    apiKeyRef: m.apiKeyRef ?? '',
    inlineApiKey: '',
    clearInlineApiKey: false,
    enabled: m.enabled,
    isDefault: m.isDefault,
    sortOrder: String(m.sortOrder),
    supportsScan: m.supportsScan,
    supportsSurgical: m.supportsSurgical,
    supportsRewrite: m.supportsRewrite,
    scanCreditsPer1kTokens: String(m.scanCreditsPer1kTokens),
    inputCreditsPer1kTokens: String(m.inputCreditsPer1kTokens),
    outputCreditsPer1kTokens: String(m.outputCreditsPer1kTokens),
    minChargeCredits: String(m.minChargeCredits),
    maxConcurrency: String(m.maxConcurrency),
    scanTimeoutMs: String(m.scanTimeoutMs),
    surgicalTimeoutMs: String(m.surgicalTimeoutMs),
    rewriteTimeoutMs: String(m.rewriteTimeoutMs),
  };
}

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString('zh-CN', { hour12: false });
  } catch {
    return iso;
  }
}

export function AdminConsolePage({
  capabilities,
  onBackToWorkbench,
  onCapabilitiesRefresh,
}: AdminConsolePageProps) {
  const showToast = useToast();
  const confirmDialog = useImperativeAlertDialog();

  const [tab, setTab] = useState<AdminTab>('overview');
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [models, setModels] = useState<AdminModelConfig[]>([]);
  const [testingModelId, setTestingModelId] = useState<string | null>(null);
  const [modelForm, setModelForm] = useState<ModelFormState | null>(null);
  const [savingModel, setSavingModel] = useState(false);

  const [userQuery, setUserQuery] = useState('');
  const [users, setUsers] = useState<AdminUserItem[]>([]);
  const [usersTotal, setUsersTotal] = useState(0);
  const [usersOffset, setUsersOffset] = useState(0);
  const [adjustTarget, setAdjustTarget] = useState<AdminUserItem | null>(null);
  const [adjustDelta, setAdjustDelta] = useState('100');
  const [adjustNote, setAdjustNote] = useState('管理员手动充值');
  const [savingAdjust, setSavingAdjust] = useState(false);

  const [logs, setLogs] = useState<CallLogItem[]>([]);
  const [logsTotal, setLogsTotal] = useState(0);
  const [logsOffset, setLogsOffset] = useState(0);
  const [logFilterUserId, setLogFilterUserId] = useState('');
  const [logFilterModelId, setLogFilterModelId] = useState('');
  const [logFilterOp, setLogFilterOp] = useState('all');
  const [logFilterStatus, setLogFilterStatus] = useState('all');

  const [settings, setSettings] = useState<CreditsPolicySettings>({
    billingEnabled: true,
    signupBonusCredits: 500,
    dailyCheckinCredits: 50,
    dailyCheckinStreakBonus: 10,
    dailyCheckinMaxCredits: 100,
  });
  const [savingSettings, setSavingSettings] = useState(false);

  const loadOverview = useCallback(async () => {
    try {
      setOverview(await fetchAdminOverview());
    } catch (err) {
      showToast({
        body: err instanceof Error ? err.message : '加载概览失败',
        uniqueID: 'adm-ov-err',
      });
    }
  }, [showToast]);

  const loadModels = useCallback(async () => {
    try {
      const res = await fetchAdminModels();
      setModels(res.items);
    } catch (err) {
      showToast({
        body: err instanceof Error ? err.message : '加载模型列表失败',
        uniqueID: 'adm-mod-err',
      });
    }
  }, [showToast]);

  const loadUsers = useCallback(
    async (offset = usersOffset, query = userQuery) => {
      try {
        const res = await fetchAdminUsers({ query: query.trim() || undefined, limit: 20, offset });
        setUsers(res.items);
        setUsersTotal(res.total);
      } catch (err) {
        showToast({
          body: err instanceof Error ? err.message : '加载用户失败',
          uniqueID: 'adm-usr-err',
        });
      }
    },
    [showToast, userQuery, usersOffset],
  );

  const loadLogs = useCallback(
    async (offset = logsOffset) => {
      try {
        const res = await fetchAdminLogs({
          userId: logFilterUserId.trim() || undefined,
          modelId: logFilterModelId.trim() || undefined,
          operation: logFilterOp === 'all' ? undefined : logFilterOp,
          status: logFilterStatus === 'all' ? undefined : logFilterStatus,
          limit: 30,
          offset,
        });
        setLogs(res.items);
        setLogsTotal(res.total);
      } catch (err) {
        showToast({
          body: err instanceof Error ? err.message : '加载日志失败',
          uniqueID: 'adm-log-err',
        });
      }
    },
    [logFilterModelId, logFilterOp, logFilterStatus, logFilterUserId, logsOffset, showToast],
  );

  const loadSettings = useCallback(async () => {
    try {
      setSettings(await fetchAdminSettings());
    } catch (err) {
      showToast({
        body: err instanceof Error ? err.message : '加载策略配置失败',
        uniqueID: 'adm-set-err',
      });
    }
  }, [showToast]);

  useEffect(() => {
    if (tab === 'overview') void loadOverview();
    else if (tab === 'models') void loadModels();
    else if (tab === 'users') void loadUsers(usersOffset, userQuery);
    else if (tab === 'logs') void loadLogs(logsOffset);
    else if (tab === 'settings') void loadSettings();
  }, [tab, loadOverview, loadModels, loadUsers, loadLogs, loadSettings, usersOffset, logsOffset]);

  const handleSaveModel = async () => {
    if (!modelForm) return;
    const payload: AdminModelUpsert = {
      ...(modelForm.isNew ? { id: modelForm.id.trim() } : {}),
      name: modelForm.name.trim(),
      description: modelForm.description.trim(),
      upstreamBaseUrl: modelForm.upstreamBaseUrl.trim(),
      authMode: modelForm.authMode,
      apiKeyRef: modelForm.authMode === 'file' ? modelForm.apiKeyRef.trim() || null : null,
      ...(modelForm.authMode === 'inline' && modelForm.inlineApiKey.trim()
        ? { inlineApiKey: modelForm.inlineApiKey.trim() }
        : {}),
      ...(modelForm.clearInlineApiKey ? { clearInlineApiKey: true } : {}),
      enabled: modelForm.enabled,
      isDefault: modelForm.isDefault,
      sortOrder: Number(modelForm.sortOrder) || 100,
      supportsScan: modelForm.supportsScan,
      supportsSurgical: modelForm.supportsSurgical,
      supportsRewrite: modelForm.supportsRewrite,
      scanCreditsPer1kTokens: Number(modelForm.scanCreditsPer1kTokens) || 0,
      inputCreditsPer1kTokens: Number(modelForm.inputCreditsPer1kTokens) || 0,
      outputCreditsPer1kTokens: Number(modelForm.outputCreditsPer1kTokens) || 0,
      minChargeCredits: Number(modelForm.minChargeCredits) || 0,
      maxConcurrency: Math.max(1, Number(modelForm.maxConcurrency) || 1),
      scanTimeoutMs: Math.max(5000, Number(modelForm.scanTimeoutMs) || 210000),
      surgicalTimeoutMs: Math.max(5000, Number(modelForm.surgicalTimeoutMs) || 240000),
      rewriteTimeoutMs: Math.max(10000, Number(modelForm.rewriteTimeoutMs) || 480000),
    };
    setSavingModel(true);
    try {
      if (modelForm.isNew) {
        await createAdminModel(payload);
        showToast({ body: `已创建模型「${payload.name}」`, uniqueID: 'adm-mod-save' });
      } else {
        await updateAdminModel(modelForm.id, payload);
        showToast({ body: `已更新模型「${payload.name}」`, uniqueID: 'adm-mod-save' });
      }
      setModelForm(null);
      await Promise.all([loadModels(), onCapabilitiesRefresh()]);
    } catch (err) {
      showToast({
        body: err instanceof Error ? err.message : '保存模型失败',
        uniqueID: 'adm-mod-save-err',
      });
    } finally {
      setSavingModel(false);
    }
  };

  const handleTestModel = async (id: string) => {
    setTestingModelId(id);
    try {
      const res = await testAdminModel(id);
      const version = res.service?.version ?? res.service?.rewriter ?? '在线';
      showToast({
        body: res.ok ? `模型「${id}」连通正常 (${version})` : `模型「${id}」未就绪`,
        uniqueID: 'adm-mod-test',
      });
    } catch (err) {
      showToast({
        body: err instanceof Error ? err.message : '连通测试失败',
        uniqueID: 'adm-mod-test-err',
      });
    } finally {
      setTestingModelId(null);
    }
  };

  const handleDeleteModel = (m: AdminModelConfig) => {
    confirmDialog.show({
      title: `删除模型「${m.name}」？`,
      description: `模型 ID：${m.id}。删除后不可恢复，已有调用日志仍会保留历史名称。`,
      actionLabel: '确认删除',
      onAction: () => {
        confirmDialog.hide();
        void deleteAdminModel(m.id)
          .then(async () => {
            showToast({ body: `已删除模型「${m.name}」`, uniqueID: 'adm-mod-del' });
            await Promise.all([loadModels(), onCapabilitiesRefresh()]);
          })
          .catch((err) => {
            showToast({
              body: err instanceof Error ? err.message : '删除模型失败',
              uniqueID: 'adm-mod-del-err',
            });
          });
      },
    });
  };

  const handleAdjustCredits = async () => {
    if (!adjustTarget) return;
    const delta = Math.trunc(Number(adjustDelta));
    if (!Number.isFinite(delta) || delta === 0) {
      showToast({ body: '请输入非零整数积分数量', uniqueID: 'adm-adj-val' });
      return;
    }
    setSavingAdjust(true);
    try {
      const res = await adjustAdminUserCredits(adjustTarget.id, delta, adjustNote.trim());
      showToast({
        body: `已调整「${adjustTarget.name}」积分，当前余额 ${res.balanceAfter}`,
        uniqueID: 'adm-adj-ok',
      });
      setAdjustTarget(null);
      await Promise.all([loadUsers(usersOffset, userQuery), onCapabilitiesRefresh()]);
    } catch (err) {
      showToast({
        body: err instanceof Error ? err.message : '调账失败',
        uniqueID: 'adm-adj-err',
      });
    } finally {
      setSavingAdjust(false);
    }
  };

  const handleSaveSettings = async () => {
    setSavingSettings(true);
    try {
      const updated = await updateAdminSettings(settings);
      setSettings(updated);
      showToast({ body: '积分与签到策略已保存', uniqueID: 'adm-set-ok' });
      await onCapabilitiesRefresh();
    } catch (err) {
      showToast({
        body: err instanceof Error ? err.message : '保存失败',
        uniqueID: 'adm-set-err',
      });
    } finally {
      setSavingSettings(false);
    }
  };

  const modelColumns: TableColumn<AdminModelConfig>[] = [
    {
      key: 'id',
      header: '模型',
      renderCell: (m) => (
        <VStack gap={0.5}>
          <HStack gap={1.5} align="center">
            <Text type="body" weight="semibold">
              {m.name}
            </Text>
            {m.isDefault && <Badge variant="info" label="默认" />}
            <Badge variant={m.enabled ? 'success' : 'neutral'} label={m.enabled ? '启用' : '停用'} />
          </HStack>
          <Text type="supporting" color="secondary">
            {m.id} · {m.upstreamBaseUrl}
          </Text>
        </VStack>
      ),
    },
    {
      key: 'authMode',
      header: '鉴权',
      renderCell: (m) => (
        <Text type="supporting">
          {m.authMode === 'default'
            ? '默认密钥'
            : m.authMode === 'file'
              ? '密钥文件'
              : m.authMode === 'inline'
                ? m.hasInlineApiKey
                  ? '内联密钥(已设)'
                  : '内联密钥(未设)'
                : '无密钥'}
        </Text>
      ),
    },
    {
      key: 'scanCreditsPer1kTokens',
      header: 'Token 单价 (/1k)',
      renderCell: (m) => (
        <Text type="supporting">
          检 {m.scanCreditsPer1kTokens} / 入 {m.inputCreditsPer1kTokens} / 出{' '}
          {m.outputCreditsPer1kTokens} (最低 {m.minChargeCredits})
        </Text>
      ),
    },
    {
      key: 'maxConcurrency',
      header: '并发',
      align: 'end',
      renderCell: (m) => <Text type="supporting">{m.maxConcurrency}</Text>,
    },
    {
      key: 'actions',
      header: '操作',
      renderCell: (m) => (
        <HStack gap={1.5}>
          <Button
            label={testingModelId === m.id ? '测试中…' : '测连通'}
            size="sm"
            variant="secondary"
            isDisabled={testingModelId === m.id}
            onClick={() => void handleTestModel(m.id)}
          />
          <Button
            label="编辑"
            size="sm"
            variant="secondary"
            onClick={() => setModelForm(modelToForm(m))}
          />
          <Button
            label="删除"
            size="sm"
            variant="ghost"
            icon={<Icon icon={TrashIcon} size="sm" />}
            onClick={() => handleDeleteModel(m)}
          />
        </HStack>
      ),
    },
  ];

  const userColumns: TableColumn<AdminUserItem>[] = [
    {
      key: 'name',
      header: '用户',
      renderCell: (u) => (
        <VStack gap={0.5}>
          <HStack gap={1.5} align="center">
            <Text type="body" weight="semibold">
              {u.name}
            </Text>
            <Badge variant={u.role === 'admin' ? 'info' : 'neutral'} label={u.role} />
            <Badge
              variant={u.status === 'active' ? 'success' : 'warning'}
              label={u.status === 'active' ? '正常' : '禁用'}
            />
          </HStack>
          <Text type="supporting" color="secondary">
            {u.email ?? u.username ?? u.id}
          </Text>
        </VStack>
      ),
    },
    {
      key: 'creditBalance',
      header: '积分余额',
      align: 'end',
      renderCell: (u) => (
        <Text type="body" weight="semibold">
          {u.creditBalance}
        </Text>
      ),
    },
    {
      key: 'totalCreditsSpent',
      header: '累计消耗',
      align: 'end',
      renderCell: (u) => <Text type="supporting">{u.totalCreditsSpent}</Text>,
    },
    {
      key: 'callCount',
      header: '调用次数',
      align: 'end',
      renderCell: (u) => <Text type="supporting">{u.callCount}</Text>,
    },
    {
      key: 'lastLoginAt',
      header: '最后登录',
      renderCell: (u) => <Text type="supporting">{formatTime(u.lastLoginAt)}</Text>,
    },
    {
      key: 'actions',
      header: '操作',
      renderCell: (u) => (
        <HStack gap={1.5}>
          <Button
            label="调账"
            size="sm"
            variant="secondary"
            onClick={() => {
              setAdjustTarget(u);
              setAdjustDelta('100');
              setAdjustNote('管理员手动调整');
            }}
          />
          <Button
            label={u.status === 'active' ? '禁用' : '启用'}
            size="sm"
            variant="ghost"
            onClick={() => {
              const nextStatus = u.status === 'active' ? 'disabled' : 'active';
              void updateAdminUser(u.id, { status: nextStatus })
                .then(() => {
                  showToast({ body: `已${nextStatus === 'disabled' ? '禁用' : '启用'} ${u.name}`, uniqueID: 'adm-usr-st' });
                  void loadUsers(usersOffset, userQuery);
                })
                .catch((err) => {
                  showToast({ body: err instanceof Error ? err.message : '操作失败', uniqueID: 'adm-usr-st-err' });
                });
            }}
          />
          <Button
            label={u.role === 'admin' ? '取消管理' : '设为管理'}
            size="sm"
            variant="ghost"
            onClick={() => {
              const nextRole = u.role === 'admin' ? 'user' : 'admin';
              void updateAdminUser(u.id, { role: nextRole })
                .then(() => {
                  showToast({ body: `已更新 ${u.name} 角色为 ${nextRole}`, uniqueID: 'adm-usr-role' });
                  void loadUsers(usersOffset, userQuery);
                })
                .catch((err) => {
                  showToast({ body: err instanceof Error ? err.message : '操作失败', uniqueID: 'adm-usr-role-err' });
                });
            }}
          />
        </HStack>
      ),
    },
  ];

  const logColumns: TableColumn<CallLogItem>[] = [
    {
      key: 'createdAt',
      header: '时间',
      renderCell: (l) => <Text type="supporting">{formatTime(l.createdAt)}</Text>,
    },
    {
      key: 'userName',
      header: '用户',
      renderCell: (l) => (
        <VStack gap={0}>
          <Text type="supporting">{l.userName ?? l.userId ?? '匿名'}</Text>
          {l.userEmail && (
            <Text type="supporting" color="secondary">
              {l.userEmail}
            </Text>
          )}
        </VStack>
      ),
    },
    {
      key: 'modelName',
      header: '模型 / 操作',
      renderCell: (l) => (
        <Text type="supporting">
          {l.modelName ?? l.modelId ?? '—'} · {l.operation}
        </Text>
      ),
    },
    {
      key: 'inputChars',
      header: '字数 (入/出)',
      align: 'end',
      renderCell: (l) => (
        <Text type="supporting">
          {l.inputChars} / {l.outputChars}
        </Text>
      ),
    },
    {
      key: 'totalTokens',
      header: 'Tokens (入/出)',
      align: 'end',
      renderCell: (l) => (
        <Text type="supporting">
          {l.inputTokens} / {l.outputTokens} ({l.tokenSource === 'upstream' ? '真实' : '估算'})
        </Text>
      ),
    },
    {
      key: 'creditsCharged',
      header: '积分',
      align: 'end',
      renderCell: (l) => <Text type="supporting">{l.creditsCharged}</Text>,
    },
    {
      key: 'elapsedMs',
      header: '耗时 (排队/总)',
      align: 'end',
      renderCell: (l) => (
        <Text type="supporting">
          {l.queueWaitMs} / {l.elapsedMs} ms
        </Text>
      ),
    },
    {
      key: 'status',
      header: '状态',
      renderCell: (l) => (
        <Badge
          variant={l.status === 'ok' ? 'success' : 'warning'}
          label={l.status === 'ok' ? '200 OK' : `${l.httpStatus} ${l.errorCode ?? l.status}`}
        />
      ),
    },
  ];

  return (
    <div className="inkwash-admin-shell">
      <Toolbar
        label="管理后台工具栏"
        startContent={
          <HStack gap={2} align="center">
            <Button
              label="返回工作台"
              variant="secondary"
              size="sm"
              icon={<Icon icon={ArrowLeftIcon} size="sm" />}
              onClick={onBackToWorkbench}
            />
            <Heading level={4} accessibilityLevel={1}>
              Inkwash 管理后台
            </Heading>
            <Badge variant="info" label={capabilities.user?.name ?? '管理员'} />
          </HStack>
        }
        endContent={
          <Button
            label="刷新当前页"
            variant="ghost"
            size="sm"
            icon={<Icon icon={ArrowPathIcon} size="sm" />}
            onClick={() => {
              if (tab === 'overview') void loadOverview();
              else if (tab === 'models') void loadModels();
              else if (tab === 'users') void loadUsers(usersOffset, userQuery);
              else if (tab === 'logs') void loadLogs(logsOffset);
              else void loadSettings();
            }}
          />
        }
      />
      <Divider />

      <div className="inkwash-admin-container">
        <VStack gap={4} align="stretch">
          <TabList value={tab} onChange={(v) => setTab(v as AdminTab)}>
            <Tab value="overview" label="概览统计" />
            <Tab value="models" label="模型与调度" />
            <Tab value="users" label="用户与积分" />
            <Tab value="logs" label="调用日志" />
            <Tab value="settings" label="积分与签到策略" />
          </TabList>

          {tab === 'overview' && (
            <VStack gap={4} align="stretch">
              <div className="inkwash-admin-stat-grid">
                <Card padding={4}>
                  <Text type="supporting" color="secondary">
                    总用户数 / 24h 活跃
                  </Text>
                  <Heading level={3}>
                    {overview ? `${overview.totalUsers} / ${overview.activeUsers24h}` : '—'}
                  </Heading>
                </Card>
                <Card padding={4}>
                  <Text type="supporting" color="secondary">
                    今日调用 / 累计调用
                  </Text>
                  <Heading level={3}>
                    {overview ? `${overview.callsToday} / ${overview.totalCalls}` : '—'}
                  </Heading>
                </Card>
                <Card padding={4}>
                  <Text type="supporting" color="secondary">
                    累计 Token
                  </Text>
                  <Heading level={3}>
                    {overview ? overview.totalTokens.toLocaleString() : '—'}
                  </Heading>
                </Card>
                <Card padding={4}>
                  <Text type="supporting" color="secondary">
                    累计消耗积分 / 成功率
                  </Text>
                  <Heading level={3}>
                    {overview
                      ? `${overview.totalCreditsSpent} · ${(overview.successRate * 100).toFixed(1)}%`
                      : '—'}
                  </Heading>
                </Card>
              </div>

              <Card padding={4}>
                <VStack gap={2} align="stretch">
                  <Heading level={5}>按模型调用统计</Heading>
                  <div className="inkwash-admin-table-wrap">
                    <Table
                      data={overview?.byModel ?? []}
                      idKey="modelId"
                      density="compact"
                      columns={[
                        { key: 'modelName', header: '模型' },
                        { key: 'modelId', header: '模型 ID' },
                        { key: 'calls', header: '调用数', align: 'end' },
                        { key: 'totalTokens', header: '总 Token', align: 'end' },
                        { key: 'creditsCharged', header: '消耗积分', align: 'end' },
                      ]}
                    />
                  </div>
                </VStack>
              </Card>

              <Card padding={4}>
                <VStack gap={2} align="stretch">
                  <Heading level={5}>按接口类型统计</Heading>
                  <div className="inkwash-admin-table-wrap">
                    <Table
                      data={overview?.byOperation ?? []}
                      idKey="operation"
                      density="compact"
                      columns={[
                        { key: 'operation', header: '操作类型' },
                        { key: 'calls', header: '调用数', align: 'end' },
                        { key: 'totalTokens', header: '总 Token', align: 'end' },
                        { key: 'creditsCharged', header: '消耗积分', align: 'end' },
                      ]}
                    />
                  </div>
                </VStack>
              </Card>
            </VStack>
          )}

          {tab === 'models' && (
            <Card padding={4}>
              <VStack gap={3} align="stretch">
                <HStack justify="between" align="center">
                  <VStack gap={0.5}>
                    <Heading level={5}>模型路由与 Token 单价配置</Heading>
                    <Text type="supporting" color="secondary">
                      可随时新增、启停、切换调度 URL、鉴权密钥与各环节 Token 扣费标准，保存后立即生效。
                    </Text>
                  </VStack>
                  <Button
                    label="新增模型"
                    variant="primary"
                    size="sm"
                    icon={<Icon icon={PlusIcon} size="sm" />}
                    onClick={() => setModelForm(emptyModelForm())}
                  />
                </HStack>
                <div className="inkwash-admin-table-wrap">
                  <Table data={models} columns={modelColumns} idKey="id" density="compact" hasHover />
                </div>
              </VStack>
            </Card>
          )}

          {tab === 'users' && (
            <Card padding={4}>
              <VStack gap={3} align="stretch">
                <HStack gap={2} align="end" justify="between" style={{ flexWrap: 'wrap' }}>
                  <TextInput
                    label="搜索用户"
                    placeholder="按名称、邮箱、ID 搜索…"
                    value={userQuery}
                    onChange={setUserQuery}
                    onEnter={() => {
                      setUsersOffset(0);
                      void loadUsers(0, userQuery);
                    }}
                    width={300}
                  />
                  <HStack gap={2} align="center">
                    <Button
                      label="查询"
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        setUsersOffset(0);
                        void loadUsers(0, userQuery);
                      }}
                    />
                    <Text type="supporting" color="secondary">
                      共 {usersTotal} 位用户
                    </Text>
                  </HStack>
                </HStack>
                <div className="inkwash-admin-table-wrap">
                  <Table data={users} columns={userColumns} idKey="id" density="compact" hasHover />
                </div>
                <HStack justify="end" gap={2}>
                  <Button
                    label="上一页"
                    size="sm"
                    variant="secondary"
                    isDisabled={usersOffset === 0}
                    onClick={() => setUsersOffset((o) => Math.max(0, o - 20))}
                  />
                  <Button
                    label="下一页"
                    size="sm"
                    variant="secondary"
                    isDisabled={usersOffset + 20 >= usersTotal}
                    onClick={() => setUsersOffset((o) => o + 20)}
                  />
                </HStack>
              </VStack>
            </Card>
          )}

          {tab === 'logs' && (
            <Card padding={4}>
              <VStack gap={3} align="stretch">
                <HStack gap={2} align="end" style={{ flexWrap: 'wrap' }}>
                  <TextInput
                    label="用户 ID"
                    placeholder="如 google:..."
                    value={logFilterUserId}
                    onChange={setLogFilterUserId}
                    width={200}
                  />
                  <TextInput
                    label="模型 ID"
                    placeholder="如 v1"
                    value={logFilterModelId}
                    onChange={setLogFilterModelId}
                    width={140}
                  />
                  <Selector
                    label="操作"
                    width={140}
                    value={logFilterOp}
                    options={[
                      { value: 'all', label: '全部操作' },
                      { value: 'scan', label: 'scan' },
                      { value: 'surgical', label: 'surgical' },
                      { value: 'surgical-batch', label: 'surgical-batch' },
                      { value: 'rewrite', label: 'rewrite' },
                    ]}
                    onChange={(v) => setLogFilterOp(String(v))}
                  />
                  <Selector
                    label="状态"
                    width={120}
                    value={logFilterStatus}
                    options={[
                      { value: 'all', label: '全部状态' },
                      { value: 'ok', label: '成功' },
                      { value: 'error', label: '失败' },
                      { value: 'cancelled', label: '取消' },
                    ]}
                    onChange={(v) => setLogFilterStatus(String(v))}
                  />
                  <Button
                    label="筛选"
                    variant="primary"
                    size="sm"
                    onClick={() => {
                      setLogsOffset(0);
                      void loadLogs(0);
                    }}
                  />
                  <Text type="supporting" color="secondary">
                    共 {logsTotal} 条（仅元数据，不含正文）
                  </Text>
                </HStack>
                <div className="inkwash-admin-table-wrap">
                  <Table data={logs} columns={logColumns} idKey="id" density="compact" hasHover />
                </div>
                <HStack justify="end" gap={2}>
                  <Button
                    label="上一页"
                    size="sm"
                    variant="secondary"
                    isDisabled={logsOffset === 0}
                    onClick={() => setLogsOffset((o) => Math.max(0, o - 30))}
                  />
                  <Button
                    label="下一页"
                    size="sm"
                    variant="secondary"
                    isDisabled={logsOffset + 30 >= logsTotal}
                    onClick={() => setLogsOffset((o) => o + 30)}
                  />
                </HStack>
              </VStack>
            </Card>
          )}

          {tab === 'settings' && (
            <Card padding={4}>
              <VStack gap={4} align="stretch">
                <Heading level={5}>全局积分与每日签到规则</Heading>
                <Switch
                  label="开启积分计费扣费"
                  description="关闭后所有模型调用均免费放行（仍记录 Token 与调用日志）。"
                  value={settings.billingEnabled}
                  onChange={(checked) => setSettings((s) => ({ ...s, billingEnabled: checked }))}
                />
                <div className="inkwash-admin-form-grid">
                  <TextInput
                    label="新用户首次登录赠送积分"
                    value={String(settings.signupBonusCredits)}
                    onChange={(v) =>
                      setSettings((s) => ({ ...s, signupBonusCredits: Math.max(0, Number(v) || 0) }))
                    }
                  />
                  <TextInput
                    label="每日签到基础积分"
                    value={String(settings.dailyCheckinCredits)}
                    onChange={(v) =>
                      setSettings((s) => ({ ...s, dailyCheckinCredits: Math.max(0, Number(v) || 0) }))
                    }
                  />
                  <TextInput
                    label="连续签到每日递增奖励"
                    value={String(settings.dailyCheckinStreakBonus)}
                    onChange={(v) =>
                      setSettings((s) => ({
                        ...s,
                        dailyCheckinStreakBonus: Math.max(0, Number(v) || 0),
                      }))
                    }
                  />
                  <TextInput
                    label="每日签到单次奖励上限"
                    value={String(settings.dailyCheckinMaxCredits)}
                    onChange={(v) =>
                      setSettings((s) => ({
                        ...s,
                        dailyCheckinMaxCredits: Math.max(0, Number(v) || 0),
                      }))
                    }
                  />
                </div>
                <HStack justify="end">
                  <Button
                    label={savingSettings ? '保存中…' : '保存策略'}
                    variant="primary"
                    isDisabled={savingSettings}
                    onClick={() => void handleSaveSettings()}
                  />
                </HStack>
              </VStack>
            </Card>
          )}
        </VStack>
      </div>

      {modelForm && (
        <Dialog
          isOpen
          onOpenChange={(open) => {
            if (!open) setModelForm(null);
          }}
          purpose="form"
          width={760}
          maxHeight="min(820px, calc(100dvh - 2rem))"
          padding={5}
        >
          <VStack gap={3} align="stretch">
            <Heading level={4}>{modelForm.isNew ? '新增模型调度配置' : `编辑模型：${modelForm.id}`}</Heading>
            <div className="inkwash-admin-form-grid">
              <TextInput
                label="模型 ID"
                placeholder="如 v1 / v2"
                value={modelForm.id}
                isDisabled={!modelForm.isNew}
                onChange={(v) => setModelForm((f) => (f ? { ...f, id: v } : f))}
              />
              <TextInput
                label="展示名称"
                value={modelForm.name}
                onChange={(v) => setModelForm((f) => (f ? { ...f, name: v } : f))}
              />
            </div>
            <TextInput
              label="模型说明"
              value={modelForm.description}
              onChange={(v) => setModelForm((f) => (f ? { ...f, description: v } : f))}
            />
            <TextInput
              label="调度上游 URL"
              placeholder="https://..."
              value={modelForm.upstreamBaseUrl}
              onChange={(v) => setModelForm((f) => (f ? { ...f, upstreamBaseUrl: v } : f))}
            />
            <div className="inkwash-admin-form-grid">
              <Selector
                label="上游鉴权方式"
                value={modelForm.authMode}
                options={[
                  { value: 'default', label: 'default（复用环境默认密钥）' },
                  { value: 'file', label: 'file（读取宿主机密钥文件）' },
                  { value: 'inline', label: 'inline（加密存库密钥）' },
                  { value: 'none', label: 'none（无鉴权）' },
                ]}
                onChange={(v) =>
                  setModelForm((f) => (f ? { ...f, authMode: v as ModelAuthMode } : f))
                }
              />
              {modelForm.authMode === 'file' && (
                <TextInput
                  label="密钥文件绝对路径"
                  value={modelForm.apiKeyRef}
                  onChange={(v) => setModelForm((f) => (f ? { ...f, apiKeyRef: v } : f))}
                />
              )}
              {modelForm.authMode === 'inline' && (
                <TextInput
                  type="password"
                  label="内联 Bearer 密钥（留空保留原值）"
                  value={modelForm.inlineApiKey}
                  onChange={(v) => setModelForm((f) => (f ? { ...f, inlineApiKey: v } : f))}
                />
              )}
            </div>
            <div className="inkwash-admin-form-grid">
              <TextInput
                label="检测扣费 (/1k Tokens)"
                value={modelForm.scanCreditsPer1kTokens}
                onChange={(v) =>
                  setModelForm((f) => (f ? { ...f, scanCreditsPer1kTokens: v } : f))
                }
              />
              <TextInput
                label="改写输入 (/1k Tokens)"
                value={modelForm.inputCreditsPer1kTokens}
                onChange={(v) =>
                  setModelForm((f) => (f ? { ...f, inputCreditsPer1kTokens: v } : f))
                }
              />
              <TextInput
                label="改写输出 (/1k Tokens)"
                value={modelForm.outputCreditsPer1kTokens}
                onChange={(v) =>
                  setModelForm((f) => (f ? { ...f, outputCreditsPer1kTokens: v } : f))
                }
              />
              <TextInput
                label="单次最低扣费 (积分)"
                value={modelForm.minChargeCredits}
                onChange={(v) => setModelForm((f) => (f ? { ...f, minChargeCredits: v } : f))}
              />
              <TextInput
                label="最大并发数"
                value={modelForm.maxConcurrency}
                onChange={(v) => setModelForm((f) => (f ? { ...f, maxConcurrency: v } : f))}
              />
              <TextInput
                label="排序权重"
                value={modelForm.sortOrder}
                onChange={(v) => setModelForm((f) => (f ? { ...f, sortOrder: v } : f))}
              />
            </div>
            <HStack gap={4} style={{ flexWrap: 'wrap' }}>
              <Switch
                label="启用"
                value={modelForm.enabled}
                onChange={(c) => setModelForm((f) => (f ? { ...f, enabled: c } : f))}
              />
              <Switch
                label="设为默认"
                value={modelForm.isDefault}
                onChange={(c) => setModelForm((f) => (f ? { ...f, isDefault: c } : f))}
              />
              <Switch
                label="支持检测"
                value={modelForm.supportsScan}
                onChange={(c) => setModelForm((f) => (f ? { ...f, supportsScan: c } : f))}
              />
              <Switch
                label="支持局部精修"
                value={modelForm.supportsSurgical}
                onChange={(c) => setModelForm((f) => (f ? { ...f, supportsSurgical: c } : f))}
              />
              <Switch
                label="支持整章改写"
                value={modelForm.supportsRewrite}
                onChange={(c) => setModelForm((f) => (f ? { ...f, supportsRewrite: c } : f))}
              />
            </HStack>
            <HStack justify="end" gap={2}>
              <Button label="取消" variant="secondary" onClick={() => setModelForm(null)} />
              <Button
                label={savingModel ? '保存中…' : '保存模型'}
                variant="primary"
                isDisabled={savingModel}
                onClick={() => void handleSaveModel()}
              />
            </HStack>
          </VStack>
        </Dialog>
      )}

      {adjustTarget && (
        <Dialog
          isOpen
          onOpenChange={(open) => {
            if (!open) setAdjustTarget(null);
          }}
          purpose="form"
          width={420}
          padding={5}
        >
          <VStack gap={3} align="stretch">
            <Heading level={4}>调整积分：{adjustTarget.name}</Heading>
            <Text type="supporting" color="secondary">
              当前余额：{adjustTarget.creditBalance} 积分。正数为增加，负数为扣减。
            </Text>
            <TextInput
              label="调整数量"
              value={adjustDelta}
              onChange={setAdjustDelta}
            />
            <TextInput
              label="备注说明"
              value={adjustNote}
              onChange={setAdjustNote}
            />
            <HStack justify="end" gap={2}>
              <Button label="取消" variant="secondary" onClick={() => setAdjustTarget(null)} />
              <Button
                label={savingAdjust ? '提交中…' : '确认调账'}
                variant="primary"
                isDisabled={savingAdjust}
                onClick={() => void handleAdjustCredits()}
              />
            </HStack>
          </VStack>
        </Dialog>
      )}

      {confirmDialog.element}
    </div>
  );
}
