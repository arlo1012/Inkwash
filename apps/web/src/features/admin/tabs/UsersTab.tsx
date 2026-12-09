import { useState } from 'react';
import { BanknotesIcon } from '@heroicons/react/24/outline';
import { Avatar } from '@astryxdesign/core/Avatar';
import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { MoreMenu } from '@astryxdesign/core/MoreMenu';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { pixel, proportional, type TableColumn } from '@astryxdesign/core/Table';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useToast } from '@astryxdesign/core/Toast';
import { Token } from '@astryxdesign/core/Token';
import type { AdminUserItem } from '@inkwash/core';
import { useAppSession } from '../../../app/AppSessionContext';
import { PagedTableView, usePagedTable, useToastAction } from '../../../components/PagedTableView';
import { adjustAdminUserCredits, fetchAdminUsers, updateAdminUser } from '../../../infra/api/admin';
import { useDebouncedValue } from '../../../shared/async';
import { formatTime } from '../../../shared/format';
import { invalidateSwrCache } from '../../../shared/swrCache';
import { AdminTabHeader, useAdminRefreshToken } from '../AdminLayout';
import { UserCreditDialog } from '../modals/UserCreditDialog';

export function UsersTab() {
  const showToast = useToast();
  const runAction = useToastAction();
  const refreshToken = useAdminRefreshToken();
  const { refreshCapabilities } = useAppSession();

  const [query, setQuery] = useState('');
  const [adjustTarget, setAdjustTarget] = useState<AdminUserItem | null>(null);
  const [adjustDelta, setAdjustDelta] = useState('');
  const [adjustNote, setAdjustNote] = useState('');
  const [savingAdjust, setSavingAdjust] = useState(false);

  const trimmedQuery = useDebouncedValue(query, 300).trim();
  const table = usePagedTable<AdminUserItem>({
    cacheKeyPrefix: 'admin:users',
    filterKey: trimmedQuery,
    defaultPageSize: 20,
    deps: [refreshToken],
    errorMessage: '加载用户失败',
    errorToastId: 'adm-usr-err',
    fetcher: ({ limit, offset, signal }) =>
      fetchAdminUsers({ query: trimmedQuery || undefined, limit, offset, signal }),
  });

  const handleAdjustCredits = async () => {
    if (!adjustTarget) return;
    const trimmed = adjustDelta.trim();
    const delta = /^-?\d+$/.test(trimmed) ? Math.trunc(Number(trimmed)) : 0;
    if (!Number.isSafeInteger(delta) || delta === 0) {
      showToast({ body: '请输入非零整数积分数量', uniqueID: 'adm-adj-val' });
      return;
    }
    const target = adjustTarget;
    await runAction(
      async () => {
        const res = await adjustAdminUserCredits(target.id, delta, adjustNote.trim() || '管理员手动调整');
        setAdjustTarget(null);
        invalidateSwrCache('admin:users:');
        invalidateSwrCache('account:');
        await Promise.all([table.reload(), refreshCapabilities()]);
        return res;
      },
      {
        id: 'adm-adj',
        setBusy: setSavingAdjust,
        ok: (res) => `已调整「${target.name}」积分，当前余额 ${res.balanceAfter}`,
        err: '调账失败',
      },
    );
  };

  const columns: TableColumn<AdminUserItem>[] = [
    {
      key: 'name',
      header: '用户',
      width: proportional(2.2, { minWidth: 260 }),
      renderCell: (u) => (
        <HStack gap={3} vAlign="center">
          <Avatar src={u.avatarUrl ?? undefined} name={u.name} size="sm" tooltip={false} />
          <VStack gap={0.5}>
            <HStack gap={1.5} vAlign="center" wrap="wrap">
              <Text type="body" weight="semibold" maxLines={1}>{u.name}</Text>
              <Token size="sm" color={u.role === 'admin' ? 'blue' : 'gray'} label={u.role === 'admin' ? '管理员' : '成员'} />
            </HStack>
            <Text type="supporting" color="secondary" maxLines={1}>{u.email ?? u.username ?? u.id}</Text>
          </VStack>
        </HStack>
      ),
    },
    {
      key: 'status',
      header: '状态',
      width: pixel(104),
      renderCell: (u) => (
        <HStack gap={1.5} vAlign="center">
          <StatusDot variant={u.status === 'active' ? 'success' : 'warning'} label={u.status === 'active' ? '正常' : '已禁用'} />
          <Text type="supporting">{u.status === 'active' ? '正常' : '禁用'}</Text>
        </HStack>
      ),
    },
    {
      key: 'creditBalance',
      header: '积分余额',
      width: pixel(112),
      align: 'end',
      renderCell: (u) => <Text type="body" weight="semibold">{u.creditBalance.toLocaleString()}</Text>,
    },
    {
      key: 'totalCreditsSpent',
      header: '累计消耗',
      width: pixel(108),
      align: 'end',
      renderCell: (u) => <Text type="supporting" color="secondary">{u.totalCreditsSpent.toLocaleString()}</Text>,
    },
    {
      key: 'callCount',
      header: '调用次数',
      width: pixel(96),
      align: 'end',
      renderCell: (u) => <Text type="supporting" color="secondary">{u.callCount.toLocaleString()}</Text>,
    },
    {
      key: 'lastLoginAt',
      header: '最后登录',
      width: pixel(172),
      renderCell: (u) => <Text type="supporting" color="secondary">{formatTime(u.lastLoginAt)}</Text>,
    },
    {
      key: 'actions',
      header: '操作',
      width: pixel(84),
      align: 'end',
      resizable: false,
      renderCell: (u) => (
        <div className="inkwash-action-cell">
          <IconButton
            size="sm"
            variant="ghost"
            label={`调整「${u.name}」积分`}
            tooltip="调整积分"
            icon={<Icon icon={BanknotesIcon} size="sm" />}
            onClick={() => {
              setAdjustTarget(u);
              setAdjustDelta('');
              setAdjustNote('');
            }}
          />
          <MoreMenu
            size="sm"
            alignment="end"
            label={`用户 ${u.name} 更多操作`}
            items={[
              {
                label: u.status === 'active' ? '禁用账号' : '恢复启用',
                onClick: () => {
                  const nextStatus = u.status === 'active' ? 'disabled' : 'active';
                  void runAction(
                    async () => {
                      await updateAdminUser(u.id, { status: nextStatus });
                      invalidateSwrCache('admin:users:');
                      await table.reload();
                    },
                    { id: 'adm-usr-st', ok: `已${nextStatus === 'disabled' ? '禁用' : '启用'} ${u.name}`, err: '操作失败' },
                  );
                },
              },
              {
                label: u.role === 'admin' ? '取消管理员' : '设为管理员',
                onClick: () => {
                  const nextRole = u.role === 'admin' ? 'user' : 'admin';
                  void runAction(
                    async () => {
                      await updateAdminUser(u.id, { role: nextRole });
                      invalidateSwrCache('admin:users:');
                      await table.reload();
                    },
                    { id: 'adm-usr-role', ok: `已更新 ${u.name} 角色为 ${nextRole === 'admin' ? '管理员' : '成员'}`, err: '操作失败' },
                  );
                },
              },
            ]}
          />
        </div>
      ),
    },
  ];

  return (
    <>
      <AdminTabHeader title="用户与积分" description="检索站点成员，执行积分人工调账、账号启停与管理员授权管理。" />
      <PagedTableView
        items={table.items}
        total={table.total}
        columns={columns}
        idKey="id"
        page={table.page}
        pageSize={table.pageSize}
        pageSizeOptions={[10, 20, 50]}
        onPageChange={table.setPage}
        onPageSizeChange={table.setPageSize}
        isInitialLoading={table.isInitialLoading}
        footerSummary={`共 ${table.total.toLocaleString()} 位用户`}
        emptyTitle={query.trim() ? '未找到匹配用户' : '暂无用户记录'}
        emptyDescription={query.trim() ? '可清空搜索词后查看全部已注册成员。' : '用户首次登录后将自动建档。'}
        emptyActions={
          query.trim() ? (
            <Button label="清空搜索" variant="secondary" size="sm" onClick={() => { setQuery(''); table.setPage(1); }} />
          ) : undefined
        }
        toolbar={
          <>
            <HStack gap={2} vAlign="center" wrap="wrap">
              <TextInput
                size="sm"
                type="search"
                label="搜索用户"
                isLabelHidden
                startIcon="search"
                hasClear
                placeholder="按名称、邮箱或账号 ID 搜索…"
                value={query}
                onChange={(v) => { setQuery(v); table.setPage(1); }}
                onEnter={() => { table.setPage(1); void table.reload(); }}
                width={300}
              />
              <Button size="sm" label="查询" variant="secondary" onClick={() => { table.setPage(1); void table.reload(); }} />
            </HStack>
            <Text type="supporting" color="secondary">共 {table.total.toLocaleString()} 位用户</Text>
          </>
        }
        overlays={
          adjustTarget && (
            <UserCreditDialog
              target={adjustTarget}
              delta={adjustDelta}
              note={adjustNote}
              saving={savingAdjust}
              onDeltaChange={setAdjustDelta}
              onNoteChange={setAdjustNote}
              onClose={() => setAdjustTarget(null)}
              onSubmit={() => void handleAdjustCredits()}
            />
          )
        }
      />
    </>
  );
}

export default UsersTab;
