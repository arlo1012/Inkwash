import { useState } from 'react';
import {
  CheckIcon,
  ClipboardDocumentIcon,
  CodeBracketSquareIcon,
  KeyIcon,
  PlusIcon,
  TrashIcon,
} from '@heroicons/react/24/outline';
import { useImperativeAlertDialog } from '@astryxdesign/core/AlertDialog';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack, Layout, LayoutContent, LayoutFooter, VStack } from '@astryxdesign/core/Layout';
import { Selector } from '@astryxdesign/core/Selector';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { pixel, proportional, Table, type TableColumn } from '@astryxdesign/core/Table';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useToast } from '@astryxdesign/core/Toast';
import type { UserApiKeyCreatedResponse, UserApiKeyItem } from '@inkwash/core';
import { DataTableFrame, TableLoadingSkeleton } from '../../components/DataTableFrame';
import {
  createAccountApiKey,
  fetchAccountApiKeys,
  revokeAccountApiKey,
} from '../../infra/api/account';
import { formatTime } from '../../shared/format';
import { invalidateSwrCache, useSwrData } from '../../shared/swrCache';
import { AccountPageShell } from './AccountPageHeader';

const MAX_ACTIVE_KEYS = 5;

const EXPIRY_OPTIONS = [
  { value: 'never', label: '永不过期' },
  { value: '30', label: '30 天' },
  { value: '90', label: '90 天' },
  { value: '180', label: '180 天' },
  { value: '365', label: '365 天' },
];

export function UserApiKeysPage() {
  const showToast = useToast();
  const confirmDialog = useImperativeAlertDialog();

  const [isRefreshing, setIsRefreshing] = useState(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [expiryChoice, setExpiryChoice] = useState('never');
  const [creating, setCreating] = useState(false);

  const [createdResult, setCreatedResult] = useState<UserApiKeyCreatedResponse | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [guideOpen, setGuideOpen] = useState(false);

  const {
    data,
    isInitialLoading,
    reload: loadKeys,
  } = useSwrData<{ items: UserApiKeyItem[] }>(
    'account:api-keys',
    (signal) => fetchAccountApiKeys(signal),
    [],
    {
      onError: (err) => {
        showToast({
          body: err instanceof Error ? err.message : '加载 API 密钥失败',
          uniqueID: 'pa-ak-err',
        });
      },
    },
  );

  const keys = data?.items ?? [];

  const handleRefresh = async () => {
    setIsRefreshing(true);
    try {
      await loadKeys();
    } finally {
      setIsRefreshing(false);
    }
  };

  const activeCount = keys.filter((k) => k.status === 'active').length;
  const origin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'https://your-inkwash-host.example';

  const copyText = async (text: string, id: string, okMsg: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      showToast({ body: okMsg, uniqueID: `copy-${id}` });
      window.setTimeout(() => {
        setCopiedId((prev) => (prev === id ? null : prev));
      }, 2000);
    } catch {
      showToast({ body: '复制失败，请手动选中文本复制', uniqueID: 'copy-err' });
    }
  };

  const handleCreate = async () => {
    const trimmed = newName.trim();
    if (!trimmed) {
      showToast({ body: '请填写密钥名称', uniqueID: 'ak-name-req' });
      return;
    }
    setCreating(true);
    try {
      const expiresInDays = expiryChoice === 'never' ? null : Number(expiryChoice);
      const res = await createAccountApiKey({ name: trimmed, expiresInDays });
      setCreateOpen(false);
      setNewName('');
      setExpiryChoice('never');
      setCreatedResult(res);
      invalidateSwrCache('admin:api-keys:');
      await loadKeys();
      showToast({ body: `已创建 API 密钥「${res.item.name}」`, uniqueID: 'ak-created' });
    } catch (err) {
      showToast({
        body: err instanceof Error ? err.message : '创建 API 密钥失败',
        uniqueID: 'ak-create-err',
      });
    } finally {
      setCreating(false);
    }
  };

  const handleRevoke = (item: UserApiKeyItem) => {
    confirmDialog.show({
      title: `吊销 API 密钥「${item.name}」？`,
      description: `前缀 ${item.keyPrefix}…。吊销后使用该密钥的自托管实例与 CLI 将立即收到 401 拒绝，且不可恢复。`,
      actionLabel: '确认吊销',
      onAction: () => {
        confirmDialog.hide();
        void (async () => {
          try {
            await revokeAccountApiKey(item.id);
            invalidateSwrCache('admin:api-keys:');
            await loadKeys();
            showToast({ body: `已吊销密钥「${item.name}」`, uniqueID: 'ak-revoked' });
          } catch (err) {
            showToast({
              body: err instanceof Error ? err.message : '吊销失败',
              uniqueID: 'ak-revoke-err',
            });
          }
        })();
      },
    });
  };

  const sampleKey = createdResult?.plainKey ?? 'iw_live_你的密钥';
  const envSnippet = [
    `# 自托管 Inkwash 接入托管检测/精修引擎（正文与对话模型密钥全留本地）`,
    `INKWASH_UPSTREAM_BASE_URL=${origin}`,
    `INKWASH_API_KEY=${sampleKey}`,
  ].join('\n');

  const cliSnippet = [
    `export INKWASH_GATEWAY_URL=${origin}`,
    `export INKWASH_API_KEY=${sampleKey}`,
    `python3 skills/inkwash/scripts/inkwash_cli.py scan --file chapter01.md --transport gateway`,
  ].join('\n');

  const columns: TableColumn<UserApiKeyItem>[] = [
    {
      key: 'name',
      header: '密钥名称 / 前缀',
      width: proportional(1.8, { minWidth: 220 }),
      renderCell: (row) => (
        <VStack gap={0}>
          <Text type="supporting" weight="semibold" maxLines={1}>
            {row.name}
          </Text>
          <Text type="supporting" color="secondary" maxLines={1}>
            <span className="inkwash-mono">{row.keyPrefix}…</span>
          </Text>
        </VStack>
      ),
    },
    {
      key: 'status',
      header: '状态',
      width: pixel(104),
      renderCell: (row) => (
        <HStack gap={1.5} vAlign="center">
          <StatusDot
            variant={row.status === 'active' ? 'success' : 'neutral'}
            label={row.status === 'active' ? '生效中' : '已吊销'}
          />
          <Text type="supporting">{row.status === 'active' ? '生效中' : '已吊销'}</Text>
        </HStack>
      ),
    },
    {
      key: 'lastUsedAt',
      header: '最近使用',
      width: pixel(168),
      renderCell: (row) => (
        <Text type="supporting" color="secondary" maxLines={1}>
          {row.lastUsedAt ? formatTime(row.lastUsedAt) : '尚未使用'}
        </Text>
      ),
    },
    {
      key: 'expiresAt',
      header: '过期时间',
      width: pixel(168),
      renderCell: (row) => (
        <Text type="supporting" color="secondary" maxLines={1}>
          {row.expiresAt ? formatTime(row.expiresAt) : '永不过期'}
        </Text>
      ),
    },
    {
      key: 'createdAt',
      header: '创建时间',
      width: pixel(168),
      renderCell: (row) => (
        <Text type="supporting" color="secondary" maxLines={1}>
          {formatTime(row.createdAt)}
        </Text>
      ),
    },
    {
      key: 'actions',
      header: '操作',
      width: pixel(72),
      align: 'end',
      resizable: false,
      renderCell: (row) => (
        <div className="inkwash-action-cell">
          <IconButton
            size="sm"
            variant="ghost"
            isDisabled={row.status !== 'active'}
            label={`吊销密钥「${row.name}」`}
            tooltip={row.status === 'active' ? '吊销密钥' : '已吊销'}
            icon={<Icon icon={TrashIcon} size="sm" />}
            onClick={() => handleRevoke(row)}
          />
        </div>
      ),
    },
  ];

  return (
    <AccountPageShell
      title="API 密钥"
      description="创建与管理个人 Bearer 密钥（iw_live_...），用于自托管 Inkwash 或 CLI 远程接入检测与精修引擎。"
      isRefreshing={isRefreshing}
      onRefresh={() => void handleRefresh()}
    >
      <DataTableFrame
        toolbar={
          <>
            <Text type="supporting" color="secondary">
              已启用 {activeCount} / {MAX_ACTIVE_KEYS} 个有效密钥 · 可用于自托管 Inkwash 或 CLI
              远程调用
            </Text>
            <HStack gap={1.5} vAlign="center">
              <Button
                size="sm"
                variant="secondary"
                label="自托管接入指引"
                icon={<Icon icon={CodeBracketSquareIcon} size="sm" />}
                onClick={() => setGuideOpen(true)}
              />
              <Button
                size="sm"
                variant="primary"
                label="创建 API 密钥"
                isDisabled={activeCount >= MAX_ACTIVE_KEYS}
                icon={<Icon icon={PlusIcon} size="sm" />}
                onClick={() => setCreateOpen(true)}
              />
            </HStack>
          </>
        }
        footerSummary={`共 ${keys.length} 条密钥记录（有效 ${activeCount} 个，单账户上限 ${MAX_ACTIVE_KEYS} 个）`}
        footerEnd={
          <Text type="supporting" color="secondary">
            支持 /v1/* 与 /api/inkwash/* 鉴权，仅服务端存哈希
          </Text>
        }
        overlays={
          <>
            {createOpen && (
              <Dialog
                isOpen
                onOpenChange={(open) => {
                  if (!open && !creating) setCreateOpen(false);
                }}
                purpose="form"
                width={440}
                maxHeight="calc(100dvh - 2rem)"
                padding={0}
              >
                <Layout
                  header={
                    <DialogHeader
                      title="创建个人 API 密钥"
                      subtitle="密钥仅在创建成功时展示一次明文，服务端仅保存 SHA-256 哈希。"
                      hasDivider
                      onOpenChange={(open) => {
                        if (!open && !creating) setCreateOpen(false);
                      }}
                    />
                  }
                  content={
                    <LayoutContent padding={4}>
                      <VStack gap={4}>
                        <TextInput
                          label="密钥名称"
                          placeholder="例如：本机自托管工作台 / CLI 脚本"
                          value={newName}
                          onChange={setNewName}
                          onEnter={() => void handleCreate()}
                        />
                        <Selector
                          label="有效期"
                          value={expiryChoice}
                          options={EXPIRY_OPTIONS}
                          onChange={(v) => setExpiryChoice(String(v ?? 'never'))}
                        />
                      </VStack>
                    </LayoutContent>
                  }
                  footer={
                    <LayoutFooter hasDivider padding={3}>
                      <HStack hAlign="end" gap={2}>
                        <Button
                          label="取消"
                          variant="secondary"
                          isDisabled={creating}
                          onClick={() => setCreateOpen(false)}
                        />
                        <Button
                          label={creating ? '创建中…' : '创建密钥'}
                          variant="primary"
                          isLoading={creating}
                          isDisabled={creating}
                          onClick={() => void handleCreate()}
                        />
                      </HStack>
                    </LayoutFooter>
                  }
                />
              </Dialog>
            )}

            {createdResult && (
              <Dialog
                isOpen
                onOpenChange={(open) => {
                  if (!open) setCreatedResult(null);
                }}
                purpose="form"
                width={560}
                maxHeight="calc(100dvh - 2rem)"
                padding={0}
              >
                <Layout
                  header={
                    <DialogHeader
                      title={`API 密钥已创建：${createdResult.item.name}`}
                      hasDivider
                      onOpenChange={(open) => {
                        if (!open) setCreatedResult(null);
                      }}
                    />
                  }
                  content={
                    <LayoutContent padding={4}>
                      <VStack gap={4}>
                        <Banner
                          status="warning"
                          collapsible={false}
                          title="此密钥仅展示一次，关闭后无法再次查看"
                          description="请立即复制并妥善保管。如不慎泄露，请随时在列表中吊销并重新生成。"
                        />
                        <VStack gap={1.5}>
                          <HStack hAlign="between" vAlign="center">
                            <Text type="supporting" weight="semibold">
                              明文密钥（Bearer Token）
                            </Text>
                            <Button
                              size="sm"
                              variant="primary"
                              label={copiedId === 'plain' ? '已复制' : '复制密钥'}
                              icon={
                                <Icon
                                  icon={copiedId === 'plain' ? CheckIcon : ClipboardDocumentIcon}
                                  size="sm"
                                />
                              }
                              onClick={() =>
                                void copyText(
                                  createdResult.plainKey,
                                  'plain',
                                  '已复制 API 密钥到剪贴板',
                                )
                              }
                            />
                          </HStack>
                          <pre
                            className="inkwash-mono"
                            style={{
                              margin: 0,
                              padding: '10px 12px',
                              borderRadius: 'var(--radius-element)',
                              border: '1px solid var(--color-border)',
                              backgroundColor: 'var(--color-background-body)',
                              fontSize: 12.5,
                              wordBreak: 'break-all',
                              whiteSpace: 'pre-wrap',
                            }}
                          >
                            {createdResult.plainKey}
                          </pre>
                        </VStack>
                        <VStack gap={1.5}>
                          <HStack hAlign="between" vAlign="center">
                            <Text type="supporting" weight="semibold">
                              自托管 .env 快速接入配置
                            </Text>
                            <Button
                              size="sm"
                              variant="secondary"
                              label={copiedId === 'created-env' ? '已复制' : '复制 .env 片段'}
                              icon={
                                <Icon
                                  icon={
                                    copiedId === 'created-env' ? CheckIcon : ClipboardDocumentIcon
                                  }
                                  size="sm"
                                />
                              }
                              onClick={() =>
                                void copyText(envSnippet, 'created-env', '已复制 .env 配置片段')
                              }
                            />
                          </HStack>
                          <pre
                            className="inkwash-mono"
                            style={{
                              margin: 0,
                              padding: '10px 12px',
                              borderRadius: 'var(--radius-element)',
                              border: '1px solid var(--color-border)',
                              backgroundColor: 'var(--color-background-body)',
                              fontSize: 12,
                              overflowX: 'auto',
                            }}
                          >
                            {envSnippet}
                          </pre>
                        </VStack>
                      </VStack>
                    </LayoutContent>
                  }
                  footer={
                    <LayoutFooter hasDivider padding={3}>
                      <HStack hAlign="end">
                        <Button
                          label="我已保存，关闭窗口"
                          variant="primary"
                          onClick={() => setCreatedResult(null)}
                        />
                      </HStack>
                    </LayoutFooter>
                  }
                />
              </Dialog>
            )}

            {guideOpen && (
              <Dialog
                isOpen
                onOpenChange={(open) => {
                  if (!open) setGuideOpen(false);
                }}
                purpose="form"
                width={600}
                maxHeight="calc(100dvh - 2rem)"
                padding={0}
              >
                <Layout
                  header={
                    <DialogHeader
                      title="自托管与 CLI 接入指引"
                      subtitle="本地部署 Inkwash 时，文稿正文与对话模型 API Key 均留在本地，仅通过该密钥远程调用本站检测与精修推理引擎并按当前账号积分结算。"
                      hasDivider
                      onOpenChange={(open) => {
                        if (!open) setGuideOpen(false);
                      }}
                    />
                  }
                  content={
                    <LayoutContent padding={4}>
                      <VStack gap={4}>
                        <VStack gap={1.5}>
                          <HStack hAlign="between" vAlign="center">
                            <Text type="supporting" weight="semibold">
                              方式一：自托管网关 .env 配置（兼容 /v1/* 接口）
                            </Text>
                            <Button
                              size="sm"
                              variant="secondary"
                              label={copiedId === 'guide-env' ? '已复制' : '复制 .env'}
                              icon={
                                <Icon
                                  icon={
                                    copiedId === 'guide-env' ? CheckIcon : ClipboardDocumentIcon
                                  }
                                  size="sm"
                                />
                              }
                              onClick={() =>
                                void copyText(envSnippet, 'guide-env', '已复制 .env 配置片段')
                              }
                            />
                          </HStack>
                          <pre
                            className="inkwash-mono"
                            style={{
                              margin: 0,
                              padding: '10px 12px',
                              borderRadius: 'var(--radius-element)',
                              border: '1px solid var(--color-border)',
                              backgroundColor: 'var(--color-background-body)',
                              fontSize: 12,
                              overflowX: 'auto',
                            }}
                          >
                            {envSnippet}
                          </pre>
                        </VStack>
                        <VStack gap={1.5}>
                          <HStack hAlign="between" vAlign="center">
                            <Text type="supporting" weight="semibold">
                              方式二：CLI 命令行调用（支持自动等待冷启动唤醒）
                            </Text>
                            <Button
                              size="sm"
                              variant="secondary"
                              label={copiedId === 'guide-cli' ? '已复制' : '复制命令'}
                              icon={
                                <Icon
                                  icon={
                                    copiedId === 'guide-cli' ? CheckIcon : ClipboardDocumentIcon
                                  }
                                  size="sm"
                                />
                              }
                              onClick={() =>
                                void copyText(cliSnippet, 'guide-cli', '已复制 CLI 调用命令')
                              }
                            />
                          </HStack>
                          <pre
                            className="inkwash-mono"
                            style={{
                              margin: 0,
                              padding: '10px 12px',
                              borderRadius: 'var(--radius-element)',
                              border: '1px solid var(--color-border)',
                              backgroundColor: 'var(--color-background-body)',
                              fontSize: 12,
                              overflowX: 'auto',
                            }}
                          >
                            {cliSnippet}
                          </pre>
                        </VStack>
                      </VStack>
                    </LayoutContent>
                  }
                  footer={
                    <LayoutFooter hasDivider padding={3}>
                      <HStack hAlign="end">
                        <Button
                          label="关闭"
                          variant="secondary"
                          onClick={() => setGuideOpen(false)}
                        />
                      </HStack>
                    </LayoutFooter>
                  }
                />
              </Dialog>
            )}

            {confirmDialog.element}
          </>
        }
      >
        <Table
          data={keys}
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
                icon={<Icon icon={KeyIcon} size="md" />}
                title="尚未创建个人 API 密钥"
                description="创建后可在本地自托管的 Inkwash 工作台或 CLI 中通过 Bearer 密钥直连本站检测与精修引擎，按当前账户积分计费。"
                actions={
                  <Button
                    size="sm"
                    variant="primary"
                    label="创建第一个密钥"
                    icon={<Icon icon={PlusIcon} size="sm" />}
                    onClick={() => setCreateOpen(true)}
                  />
                }
                isCompact
              />
            )
          }
        />
      </DataTableFrame>
    </AccountPageShell>
  );
}

export default UserApiKeysPage;
