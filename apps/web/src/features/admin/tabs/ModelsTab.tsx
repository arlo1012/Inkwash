import { useState } from 'react';
import { useNavigate } from 'react-router';
import {
  PencilSquareIcon,
  PlusIcon,
  ServerStackIcon,
  SignalIcon,
} from '@heroicons/react/24/outline';
import { useImperativeAlertDialog } from '@astryxdesign/core/AlertDialog';
import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { MoreMenu } from '@astryxdesign/core/MoreMenu';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import {
  paginateData,
  pixel,
  proportional,
  Table,
  type TableColumn,
} from '@astryxdesign/core/Table';
import { Text } from '@astryxdesign/core/Text';
import { useToast } from '@astryxdesign/core/Toast';
import { Token } from '@astryxdesign/core/Token';
import type { AdminModelConfig, ModelAuthMode, ModelHealthLockState } from '@inkwash/core';
import { useAppSession } from '../../../app/AppSessionContext';
import { DataTableFrame, TableLoadingSkeleton } from '../../../components/DataTableFrame';
import {
  createAdminModel,
  deleteAdminModel,
  fetchAdminModels,
  healthTestAdminModel,
  updateAdminModel,
} from '../../../infra/api/admin';
import { invalidateSwrCache, useSwrData } from '../../../shared/swrCache';
import { AdminTabHeader, useAdminRefreshToken } from '../AdminLayout';
import {
  buildModelUpsertPayload,
  emptyModelForm,
  modelToForm,
  type ModelFormState,
} from '../adminModelForm';
import { ModelFormDialog } from '../modals/ModelFormDialog';

const AUTH_MODE_LABELS: Record<ModelAuthMode, string> = {
  default: '环境默认密钥',
  file: '宿主机密钥文件',
  inline: '库内加密密钥',
  none: '无鉴权',
};

const HEALTH_LOCK_META: Record<
  ModelHealthLockState,
  { label: string; dot: 'success' | 'warning' | 'neutral' | 'error' }
> = {
  warm: { label: '已就绪', dot: 'success' },
  warming: { label: '唤醒加锁中', dot: 'warning' },
  cold: { label: '休眠待唤醒', dot: 'neutral' },
  cooldown_error: { label: '冷却退避', dot: 'error' },
};

export function ModelsTab() {
  const navigate = useNavigate();
  const showToast = useToast();
  const confirmDialog = useImperativeAlertDialog();
  const refreshToken = useAdminRefreshToken();
  const { refreshCapabilities } = useAppSession();

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [showArchived, setShowArchived] = useState(false);
  const [testingModelId, setTestingModelId] = useState<string | null>(null);
  const [modelForm, setModelForm] = useState<ModelFormState | null>(null);
  const [savingModel, setSavingModel] = useState(false);

  const {
    data,
    isInitialLoading,
    reload: loadModels,
    mutate: mutateModels,
  } = useSwrData<{ items: AdminModelConfig[] }>(
    'admin:models',
    () => fetchAdminModels(),
    [refreshToken],
    {
      onError: (err) => {
        showToast({
          body: err instanceof Error ? err.message : '加载模型列表失败',
          uniqueID: 'adm-mod-err',
        });
      },
    },
  );

  const models = data?.items ?? [];

  const handleSaveModel = async () => {
    if (!modelForm) return;
    const payload = buildModelUpsertPayload(modelForm);
    if (typeof payload === 'string') {
      showToast({ body: payload, uniqueID: 'adm-mod-val' });
      return;
    }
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
      invalidateSwrCache('admin:overview');
      await Promise.all([loadModels(), refreshCapabilities()]);
    } catch (err) {
      showToast({
        body: err instanceof Error ? err.message : '保存模型失败',
        uniqueID: 'adm-mod-save-err',
      });
    } finally {
      setSavingModel(false);
    }
  };

  const handleQuickUpdateModel = async (
    model: AdminModelConfig,
    patch: Partial<Pick<ModelFormState, 'enabled' | 'isDefault'>>,
    successMessage: string,
  ) => {
    const payload = buildModelUpsertPayload({ ...modelToForm(model), ...patch });
    if (typeof payload === 'string') return;
    try {
      await updateAdminModel(model.id, payload);
      showToast({ body: successMessage, uniqueID: `adm-mod-q-${model.id}` });
      invalidateSwrCache('admin:overview');
      await Promise.all([loadModels(), refreshCapabilities()]);
    } catch (err) {
      showToast({
        body: err instanceof Error ? err.message : '更新模型状态失败',
        uniqueID: 'adm-mod-q-err',
      });
    }
  };

  const handleTestModel = async (id: string) => {
    setTestingModelId(id);
    try {
      const res = await healthTestAdminModel(id);
      mutateModels((prev) =>
        prev
          ? {
              items: prev.items.map((m) =>
                m.id === id ? { ...m, healthLockState: res.healthLockState } : m,
              ),
            }
          : prev,
      );
      const version = res.service?.version ?? res.service?.rewriter ?? '在线';
      if (res.ok && res.status === 'ready') {
        showToast({
          body: `模型「${id}」探测就绪 (${version} · ${res.latencyMs}ms)`,
          uniqueID: 'adm-mod-test',
        });
      } else if (res.status === 'initializing') {
        showToast({
          body: `模型「${id}」正在冷启动唤醒中 (${res.latencyMs}ms)`,
          uniqueID: 'adm-mod-test',
        });
      } else {
        showToast({
          body: `模型「${id}」探测失败：${res.error ?? res.errorCode ?? '上游未就绪'}`,
          uniqueID: 'adm-mod-test-err',
        });
      }
    } catch (err) {
      showToast({
        body: err instanceof Error ? err.message : '探测连通失败',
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
            await Promise.all([loadModels(), refreshCapabilities()]);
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

  const columns: TableColumn<AdminModelConfig>[] = [
    {
      key: 'id',
      header: '模型与调度端点',
      width: proportional(2.2, { minWidth: 280 }),
      renderCell: (m) => (
        <VStack gap={0.5}>
          <HStack gap={2} vAlign="center" wrap="wrap">
            <Text type="body" weight="semibold" maxLines={1}>
              {m.name}
            </Text>
            {m.isDefault && <Token size="sm" color="blue" label="默认" />}
            <HStack gap={1} vAlign="center">
              <StatusDot
                variant={m.enabled ? 'success' : 'neutral'}
                label={m.enabled ? '已启用' : '已停用'}
              />
              <Text type="supporting" color="secondary">
                {m.enabled ? '启用中' : '已停用'}
              </Text>
            </HStack>
          </HStack>
          <Text type="supporting" color="secondary" maxLines={1}>
            {m.id} · {m.upstreamBaseUrl}
            {m.notes ? ` · ${m.notes}` : ''}
          </Text>
        </VStack>
      ),
    },
    {
      key: 'healthLockState',
      header: '健康锁状态',
      width: pixel(152),
      renderCell: (m) => {
        const hs = m.healthLockState;
        const meta = hs
          ? HEALTH_LOCK_META[hs.state]
          : m.warmTtlSec === 0
            ? HEALTH_LOCK_META.warm
            : HEALTH_LOCK_META.cold;
        const subText =
          hs?.state === 'cooldown_error' && hs.lastError
            ? hs.lastError
            : m.warmTtlSec === 0
              ? '常驻（跳过冷启动锁）'
              : `热窗 ${m.warmTtlSec}s · 退避 ${m.healthCooldownSec}s`;
        return (
          <VStack gap={0}>
            <HStack gap={1.5} vAlign="center">
              <StatusDot variant={meta.dot} label={meta.label} />
              <Text type="supporting" weight="medium" maxLines={1}>
                {meta.label}
              </Text>
            </HStack>
            <Text type="supporting" color="secondary" maxLines={1}>
              {subText}
            </Text>
          </VStack>
        );
      },
    },
    {
      key: 'authMode',
      header: '鉴权方式',
      width: pixel(148),
      renderCell: (m) => (
        <VStack gap={0}>
          <Token
            size="sm"
            color="gray"
            label={
              m.authMode === 'inline'
                ? m.hasInlineApiKey
                  ? '内联密钥(已设)'
                  : '内联密钥(未设)'
                : AUTH_MODE_LABELS[m.authMode]
            }
          />
          {m.authHeader && m.authHeader !== 'Authorization' && (
            <Text type="supporting" color="secondary" maxLines={1}>
              {m.authHeader}
            </Text>
          )}
        </VStack>
      ),
    },
    {
      key: 'scanCreditsPer1kTokens',
      header: 'Token 费率 (/1k)',
      width: pixel(190),
      renderCell: (m) => (
        <VStack gap={0.5}>
          <Text type="supporting">
            检 {m.scanCreditsPer1kTokens} / 入 {m.inputCreditsPer1kTokens} / 出{' '}
            {m.outputCreditsPer1kTokens}
          </Text>
          <Text type="supporting" color="secondary">
            最低 {m.minChargeCredits} 积分 / 次
          </Text>
        </VStack>
      ),
    },
    {
      key: 'maxConcurrency',
      header: '并发',
      width: pixel(64),
      align: 'end',
      renderCell: (m) => <Text type="supporting">{m.maxConcurrency}</Text>,
    },
    {
      key: 'actions',
      header: '操作',
      width: pixel(108),
      align: 'end',
      resizable: false,
      renderCell: (m) => (
        <div className="inkwash-action-cell">
          <IconButton
            size="sm"
            variant="ghost"
            label={`探测模型「${m.name}」连通性`}
            tooltip={testingModelId === m.id ? '探测连通中…' : '探测连通'}
            isLoading={testingModelId === m.id}
            isDisabled={testingModelId === m.id}
            icon={<Icon icon={SignalIcon} size="sm" />}
            onClick={() => void handleTestModel(m.id)}
          />
          <IconButton
            size="sm"
            variant="ghost"
            label={`编辑模型「${m.name}」`}
            tooltip="编辑模型"
            icon={<Icon icon={PencilSquareIcon} size="sm" />}
            onClick={() => setModelForm(modelToForm(m))}
          />
          <MoreMenu
            size="sm"
            alignment="end"
            label={`模型 ${m.name} 更多操作`}
            items={[
              {
                label: m.enabled ? '停用模型' : '启用模型',
                onClick: () =>
                  void handleQuickUpdateModel(
                    m,
                    { enabled: !m.enabled },
                    `已${m.enabled ? '停用' : '启用'}模型「${m.name}」`,
                  ),
              },
              ...(!m.isDefault
                ? [
                    {
                      label: '设为默认模型',
                      onClick: () =>
                        void handleQuickUpdateModel(
                          m,
                          { enabled: true, isDefault: true },
                          `已将「${m.name}」设为默认模型`,
                        ),
                    },
                  ]
                : []),
              { type: 'divider' as const },
              {
                label: '删除模型',
                variant: 'destructive' as const,
                onClick: () => handleDeleteModel(m),
              },
            ]}
          />
        </div>
      ),
    },
  ];

  const archivedCount = models.filter((m) => !m.enabled && m.sortOrder >= 90).length;
  const visibleModels = showArchived
    ? models
    : models.filter((m) => m.enabled || m.sortOrder < 90);
  const pagedModels = paginateData(visibleModels, page, pageSize);

  return (
    <>
      <AdminTabHeader
        title="模型与调度"
        description="配置网关可直接路由的上游推理节点、鉴权密钥、并发限流、冷启动健康锁与扣费单价，保存即生效。"
        action={
          <HStack gap={2} vAlign="center">
            {archivedCount > 0 && (
              <Button
                label={showArchived ? '隐藏历史归档' : `显示历史归档 (${archivedCount})`}
                variant="ghost"
                size="sm"
                onClick={() => {
                  setShowArchived((prev) => !prev);
                  setPage(1);
                }}
              />
            )}
            <Button
              label="新增模型"
              variant="primary"
              size="sm"
              icon={<Icon icon={PlusIcon} size="sm" />}
              onClick={() => setModelForm(emptyModelForm())}
            />
          </HStack>
        }
      />

      <div className="inkwash-admin-status-strip">
        <Text type="supporting" color="secondary">
          需要脱离本地主机、临时借用 Colab A100 40GB 进行个人交互试写？Colab 实例仅监听回环、不接入公网网关路由，请在专属控制面一键启停。
        </Text>
        <Button
          label="打开 Colab 算力控制台"
          variant="secondary"
          size="sm"
          icon={<Icon icon={ServerStackIcon} size="sm" />}
          onClick={() => void navigate('/admin/colab')}
        />
      </div>

      <DataTableFrame
        footerSummary={
          archivedCount > 0 && !showArchived
            ? `当前展示 ${visibleModels.length} 个主力/备用节点（已折叠 ${archivedCount} 个历史归档）`
            : `共 ${visibleModels.length.toLocaleString()} 个模型节点`
        }
        pagination={{
          page,
          pageSize,
          totalItems: visibleModels.length,
          pageSizeOptions: [10, 20, 50],
          onPageChange: setPage,
          onPageSizeChange: setPageSize,
        }}
        overlays={
          <>
            {modelForm && (
              <ModelFormDialog
                form={modelForm}
                saving={savingModel}
                onChange={(updater) => setModelForm((prev) => (prev ? updater(prev) : prev))}
                onClose={() => setModelForm(null)}
                onSave={() => void handleSaveModel()}
              />
            )}
            {confirmDialog.element}
          </>
        }
      >
        <Table
          data={pagedModels}
          columns={columns}
          idKey="id"
          density="compact"
          dividers="rows"
          hasHover
          emptyState={
            isInitialLoading ? (
              <TableLoadingSkeleton />
            ) : (
              <EmptyState
                title="尚未配置模型"
                description="点击右上角「新增模型」添加上游推理节点与积分费率。"
                actions={
                  <Button
                    label="新增模型"
                    variant="primary"
                    size="sm"
                    icon={<Icon icon={PlusIcon} size="sm" />}
                    onClick={() => setModelForm(emptyModelForm())}
                  />
                }
              />
            )
          }
        />
      </DataTableFrame>
    </>
  );
}

export default ModelsTab;
