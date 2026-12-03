import { useCallback, useEffect, useRef, useState } from 'react';
import { BanknotesIcon } from '@heroicons/react/24/outline';
import { Avatar } from '@astryxdesign/core/Avatar';
import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { MoreMenu } from '@astryxdesign/core/MoreMenu';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { pixel, proportional, Table, type TableColumn } from '@astryxdesign/core/Table';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useToast } from '@astryxdesign/core/Toast';
import { Token } from '@astryxdesign/core/Token';
import type { AdminUserItem } from '@inkwash/core';
import { useAppSession } from '../../../app/AppSessionContext';
import { DataTableFrame } from '../../../components/DataTableFrame';
import { adjustAdminUserCredits, fetchAdminUsers, updateAdminUser } from '../../../infra/api/admin';
import { isAbortError, useDebouncedValue } from '../../../shared/async';
import { formatTime } from '../../../shared/format';
import { AdminTabHeader, useAdminRefreshToken } from '../AdminLayout';
import { UserCreditDialog } from '../modals/UserCreditDialog';

export function UsersTab() {
  const showToast = useToast();
  const refreshToken = useAdminRefreshToken();
  const { refreshCapabilities } = useAppSession();

  const [query, setQuery] = useState('');
  const [users, setUsers] = useState<AdminUserItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  const [adjustTarget, setAdjustTarget] = useState<AdminUserItem | null>(null);
  const [adjustDelta, setAdjustDelta] = useState('');
  const [adjustNote, setAdjustNote] = useState('');
  const [savingAdjust, setSavingAdjust] = useState(false);

  const debouncedQuery = useDebouncedValue(query, 300);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => abortRef.current?.abort();
  }, []);

  const loadUsers = useCallback(
    async (nextPage = page, nextPageSize = pageSize, nextQuery = debouncedQuery) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      try {
        const res = await fetchAdminUsers({
          query: nextQuery.trim() || undefined,
          limit: nextPageSize,
          offset: (Math.max(1, nextPage) - 1) * nextPageSize,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setUsers(res.items);
        setTotal(res.total);
      } catch (err) {
        if (isAbortError(err) || controller.signal.aborted) return;
        showToast({
          body: err instanceof Error ? err.message : '加载用户失败',
          uniqueID: 'adm-usr-err',
        });
      }
    },
    [debouncedQuery, page, pageSize, showToast],
  );

  useEffect(() => {
    void loadUsers(page, pageSize);
  }, [loadUsers, page, pageSize, refreshToken]);

  const handleAdjustCredits = async () => {
    if (!adjustTarget) return;
    const trimmed = adjustDelta.trim();
    if (!trimmed || !/^-?\d+$/.test(trimmed)) {
      showToast({ body: '请输入非零整数积分数量', uniqueID: 'adm-adj-val' });
      return;
    }
    const delta = Math.trunc(Number(trimmed));
    if (!Number.isSafeInteger(delta) || delta === 0) {
      showToast({ body: '请输入非零整数积分数量', uniqueID: 'adm-adj-val' });
      return;
    }
    setSavingAdjust(true);
    try {
      const res = await adjustAdminUserCredits(
        adjustTarget.id,
        delta,
        adjustNote.trim() || '管理员手动调整',
      );
      showToast({
        body: `已调整「${adjustTarget.name}」积分，当前余额 ${res.balanceAfter}`,
        uniqueID: 'adm-adj-ok',
      });
      setAdjustTarget(null);
      await Promise.all([loadUsers(page, pageSize, query), refreshCapabilities()]);
    } catch (err) {
      showToast({
        body: err instanceof Error ? err.message : '调账失败',
        uniqueID: 'adm-adj-err',
      });
    } finally {
      setSavingAdjust(false);
    }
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
              <Text type="body" weight="semibold" maxLines={1}>
                {u.name}
              </Text>
              <Token
                size="sm"
                color={u.role === 'admin' ? 'blue' : 'gray'}
                label={u.role === 'admin' ? '管理员' : '成员'}
              />
            </HStack>
            <Text type="supporting" color="secondary" maxLines={1}>
              {u.email ?? u.username ?? u.id}
            </Text>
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
          <StatusDot
            variant={u.status === 'active' ? 'success' : 'warning'}
            label={u.status === 'active' ? '正常' : '已禁用'}
          />
          <Text type="supporting">{u.status === 'active' ? '正常' : '禁用'}</Text>
        </HStack>
      ),
    },
    {
      key: 'creditBalance',
      header: '积分余额',
      width: pixel(112),
      align: 'end',
      renderCell: (u) => (
        <Text type="body" weight="semibold">
          {u.creditBalance.toLocaleString()}
        </Text>
      ),
    },
    {
      key: 'totalCreditsSpent',
      header: '累计消耗',
      width: pixel(108),
      align: 'end',
      renderCell: (u) => (
        <Text type="supporting" color="secondary">
          {u.totalCreditsSpent.toLocaleString()}
        </Text>
      ),
    },
    {
      key: 'callCount',
      header: '调用次数',
      width: pixel(96),
      align: 'end',
      renderCell: (u) => (
        <Text type="supporting" color="secondary">
          {u.callCount.toLocaleString()}
        </Text>
      ),
    },
    {
      key: 'lastLoginAt',
      header: '最后登录',
      width: pixel(172),
      renderCell: (u) => (
        <Text type="supporting" color="secondary">
          {formatTime(u.lastLoginAt)}
        </Text>
      ),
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
                  void updateAdminUser(u.id, { status: nextStatus })
                    .then(() => {
                      showToast({
                        body: `已${nextStatus === 'disabled' ? '禁用' : '启用'} ${u.name}`,
                        uniqueID: 'adm-usr-st',
                      });
                      void loadUsers(page, pageSize, query);
                    })
                    .catch((err) => {
                      showToast({
                        body: err instanceof Error ? err.message : '操作失败',
                        uniqueID: 'adm-usr-st-err',
                      });
                    });
                },
              },
              {
                label: u.role === 'admin' ? '取消管理员' : '设为管理员',
                onClick: () => {
                  const nextRole = u.role === 'admin' ? 'user' : 'admin';
                  void updateAdminUser(u.id, { role: nextRole })
                    .then(() => {
                      showToast({
                        body: `已更新 ${u.name} 角色为 ${nextRole === 'admin' ? '管理员' : '成员'}`,
                        uniqueID: 'adm-usr-role',
                      });
                      void loadUsers(page, pageSize, query);
                    })
                    .catch((err) => {
                      showToast({
                        body: err instanceof Error ? err.message : '操作失败',
                        uniqueID: 'adm-usr-role-err',
                      });
                    });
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
      <AdminTabHeader
        title="用户与积分"
        description="检索站点成员，执行积分人工调账、账号启停与管理员授权管理。"
      />

      <DataTableFrame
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
                onChange={(v) => {
                  setQuery(v);
                  setPage(1);
                }}
                onEnter={() => {
                  setPage(1);
                  void loadUsers(1, pageSize, query);
                }}
                width={300}
              />
              <Button
                size="sm"
                label="查询"
                variant="secondary"
                onClick={() => {
                  setPage(1);
                  void loadUsers(1, pageSize, query);
                }}
              />
            </HStack>
            <Text type="supporting" color="secondary">
              共 {total.toLocaleString()} 位用户
            </Text>
          </>
        }
        footerSummary={`共 ${total.toLocaleString()} 位用户`}
        pagination={{
          page,
          pageSize,
          totalItems: total,
          pageSizeOptions: [10, 20, 50],
          onPageChange: setPage,
          onPageSizeChange: setPageSize,
        }}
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
      >
        <Table
          data={users}
          columns={columns}
          idKey="id"
          density="compact"
          dividers="rows"
          hasHover
          emptyState={
            <EmptyState
              title={query.trim() ? '未找到匹配用户' : '暂无用户记录'}
              description={
                query.trim() ? '可清空搜索词后查看全部已注册成员。' : '用户首次登录后将自动建档。'
              }
              actions={
                query.trim() ? (
                  <Button
                    label="清空搜索"
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setQuery('');
                      setPage(1);
                      void loadUsers(1, pageSize, '');
                    }}
                  />
                ) : undefined
              }
              isCompact
            />
          }
        />
      </DataTableFrame>
    </>
  );
}

export default UsersTab;
