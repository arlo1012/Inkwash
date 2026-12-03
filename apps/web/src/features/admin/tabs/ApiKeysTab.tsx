import { useState } from 'react';
import { TrashIcon } from '@heroicons/react/24/outline';
import { useImperativeAlertDialog } from '@astryxdesign/core/AlertDialog';
import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Selector } from '@astryxdesign/core/Selector';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { pixel, proportional, Table, type TableColumn } from '@astryxdesign/core/Table';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useToast } from '@astryxdesign/core/Toast';
import type { UserApiKeyItem } from '@inkwash/core';
import { DataTableFrame, TableLoadingSkeleton } from '../../../components/DataTableFrame';
import { fetchAdminApiKeys, revokeAdminApiKey } from '../../../infra/api/admin';
import { useDebouncedValue } from '../../../shared/async';
import { formatTime } from '../../../shared/format';
import { invalidateSwrCache, useSwrData } from '../../../shared/swrCache';
import { AdminTabHeader, useAdminRefreshToken } from '../AdminLayout';

export function ApiKeysTab() {
  const showToast = useToast();
  const confirmDialog = useImperativeAlertDialog();
  const refreshToken = useAdminRefreshToken();

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('all');

  const debouncedQuery = useDebouncedValue(query, 300);
  const trimmedQuery = debouncedQuery.trim();
  const cacheKey = `admin:api-keys:${trimmedQuery}:${status}:${page}:${pageSize}`;

  const { data, isInitialLoading, reload } = useSwrData<{
    items: UserApiKeyItem[];
    total: number;
  }>(
    cacheKey,
    (signal) =>
      fetchAdminApiKeys({
        query: trimmedQuery || undefined,
        status: status === 'all' ? undefined : status,
        limit: pageSize,
        offset: (Math.max(1, page) - 1) * pageSize,
        signal,
      }),
    [refreshToken],
    {
      onError: (err) => {
        showToast({
          body: err instanceof Error ? err.message : '加载全站 API 密钥失败',
          uniqueID: 'adm-ak-err',
        });
      },
    },
  );

  const items = data?.items ?? [];
  const total = data?.total ?? 0;

  const handleRevoke = (item: UserApiKeyItem) => {
    confirmDialog.show({
      title: `吊销用户 API 密钥「${item.name}」？`,
      description: `归属：${item.userName ?? item.userId} · 前缀 ${item.keyPrefix}…。吊销后立即失效。`,
      actionLabel: '确认吊销',
      onAction: () => {
        confirmDialog.hide();
        void revokeAdminApiKey(item.id)
          .then(() => {
            showToast({ body: `已吊销密钥「${item.name}」`, uniqueID: 'adm-ak-rev' });
            invalidateSwrCache('admin:api-keys:');
            invalidateSwrCache('account:api-keys');
            void reload();
          })
          .catch((err) => {
            showToast({
              body: err instanceof Error ? err.message : '吊销密钥失败',
              uniqueID: 'adm-ak-rev-err',
            });
          });
      },
    });
  };

  const columns: TableColumn<UserApiKeyItem>[] = [
    {
      key: 'name',
      header: '密钥名称 / 前缀',
      width: proportional(1.5, { minWidth: 200 }),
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
      key: 'userName',
      header: '归属用户',
      width: proportional(1.3, { minWidth: 180 }),
      renderCell: (row) => (
        <VStack gap={0}>
          <Text type="supporting" weight="medium" maxLines={1}>
            {row.userName ?? row.userId}
          </Text>
          <Text type="supporting" color="secondary" maxLines={1}>
            {row.userEmail ?? row.userId}
          </Text>
        </VStack>
      ),
    },
    {
      key: 'status',
      header: '状态',
      width: pixel(100),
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
      width: pixel(162),
      renderCell: (row) => (
        <Text type="supporting" color="secondary" maxLines={1}>
          {row.lastUsedAt ? formatTime(row.lastUsedAt) : '尚未使用'}
        </Text>
      ),
    },
    {
      key: 'expiresAt',
      header: '过期时间',
      width: pixel(162),
      renderCell: (row) => (
        <Text type="supporting" color="secondary" maxLines={1}>
          {row.expiresAt ? formatTime(row.expiresAt) : '永不过期'}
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

  const hasFilters = Boolean(query.trim()) || status !== 'all';

  return (
    <>
      <AdminTabHeader
        title="API 密钥管理"
        description="审计全站用户签发的个人 Bearer 密钥，支持按用户/前缀检索与即时吊销。"
      />

      <DataTableFrame
        toolbar={
          <>
            <HStack gap={2} vAlign="center" wrap="wrap">
              <TextInput
                size="sm"
                type="search"
                label="搜索 API 密钥"
                isLabelHidden
                startIcon="search"
                hasClear
                placeholder="按密钥名、前缀、用户搜索…"
                value={query}
                onChange={(v) => {
                  setQuery(v);
                  setPage(1);
                }}
                onEnter={() => {
                  setPage(1);
                  void reload();
                }}
                width={260}
              />
              <Selector
                size="sm"
                label="按状态筛选"
                isLabelHidden
                width={116}
                value={status}
                options={[
                  { value: 'all', label: '全部状态' },
                  { value: 'active', label: '仅生效' },
                  { value: 'revoked', label: '已吊销' },
                ]}
                onChange={(v) => {
                  setStatus(String(v ?? 'all'));
                  setPage(1);
                }}
              />
              <Button
                size="sm"
                label="查询"
                variant="secondary"
                onClick={() => {
                  setPage(1);
                  void reload();
                }}
              />
              {hasFilters && (
                <Button
                  size="sm"
                  label="重置"
                  variant="ghost"
                  onClick={() => {
                    setQuery('');
                    setStatus('all');
                    setPage(1);
                  }}
                />
              )}
            </HStack>
            <Text type="supporting" color="secondary">
              仅存哈希，不回传明文
            </Text>
          </>
        }
        footerSummary={`共 ${total.toLocaleString()} 条密钥记录`}
        pagination={{
          page,
          pageSize,
          totalItems: total,
          pageSizeOptions: [20, 30, 50],
          onPageChange: setPage,
          onPageSizeChange: setPageSize,
        }}
        overlays={confirmDialog.element}
      >
        <Table
          data={items}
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
                title="暂无用户 API 密钥"
                description="用户在工作台「API 密钥」菜单签发密钥后将显示在此。"
                isCompact
              />
            )
          }
        />
      </DataTableFrame>
    </>
  );
}

export default ApiKeysTab;
