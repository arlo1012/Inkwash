import {
  ArrowDownTrayIcon,
  ArrowsRightLeftIcon,
  ArrowUpTrayIcon,
  ChevronDownIcon,
  LockClosedIcon,
  LockOpenIcon,
} from '@heroicons/react/24/outline';
import { Button } from '@astryxdesign/core/Button';
import { DropdownMenu, type DropdownMenuOption } from '@astryxdesign/core/DropdownMenu';
import { Icon } from '@astryxdesign/core/Icon';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Popover } from '@astryxdesign/core/Popover';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Text } from '@astryxdesign/core/Text';
import type { ProjectMeta } from '@inkwash/core';
import type { LocalFsPermissionStatus } from '../../features/workspace/hooks/useLocalFsBridge';
import './DiskSyncBar.css';

export interface DiskSyncBarProps {
  meta: ProjectMeta;
  relativePath: string | null;
  permission: LocalFsPermissionStatus;
  isDirtyAgainstDisk: boolean;
  onGrantPermission: () => void;
  onPullFromDisk: () => void;
  onPushToDisk: () => void;
  onCompareWithDisk: () => void;
}

export function hasInlineDiskSyncControl(
  meta: ProjectMeta,
  permission: LocalFsPermissionStatus,
): boolean {
  return meta.sourceType !== 'manual' && permission !== 'prompt' && permission !== 'denied';
}

/**
 * Compact disk-sync status & action control embedded directly inside the main topbar.
 * Replaces the old persistent second bar when permission is granted or read-only.
 */
export function DiskSyncControl({
  meta,
  relativePath,
  permission,
  isDirtyAgainstDisk,
  onPullFromDisk,
  onPushToDisk,
  onCompareWithDisk,
}: DiskSyncBarProps) {
  if (!hasInlineDiskSyncControl(meta, permission)) return null;

  const targetLabel = relativePath ?? meta.sourceLabel ?? meta.title;

  if (permission === 'fallback') {
    return (
      <Popover
        label="本地只读导入说明"
        placement="below"
        alignment="end"
        width={264}
        content={
          <VStack gap={1.5}>
            <Text type="body" weight="semibold">
              只读导入模式
            </Text>
            <div className="inkwash-sync-menu-path" title={targetLabel}>
              {targetLabel}
            </div>
            <Text type="body" color="secondary">
              当前浏览器未开启本地目录直写授权，修改仅保存在工作台，不会改动磁盘原文件。
            </Text>
          </VStack>
        }
      >
        <Button
          label="只读"
          size="sm"
          variant="ghost"
          icon={<Icon icon={LockClosedIcon} size="sm" />}
          tooltip={`${targetLabel} · 只读导入`}
        />
      </Popover>
    );
  }

  const statusText = isDirtyAgainstDisk ? '待写回本地' : '已同步';
  const menuHeader = (
    <div className="inkwash-sync-menu-header">
      <div className="inkwash-sync-menu-path" title={targetLabel}>
        {targetLabel}
      </div>
      <div className="inkwash-sync-menu-meta">
        <StatusDot variant={isDirtyAgainstDisk ? 'warning' : 'success'} label={statusText} />
        <span>{statusText}</span>
        {meta.useHiddenWorkspace && (
          <>
            <span aria-hidden="true">·</span>
            <span>{meta.hiddenWorkspaceDirName}/ 便携落盘</span>
          </>
        )}
      </div>
    </div>
  );

  const pullAndCompareItems: DropdownMenuOption[] = [
    {
      label: '从磁盘拉取',
      icon: <Icon icon={ArrowDownTrayIcon} size="sm" />,
      onClick: onPullFromDisk,
    },
    {
      label: '与磁盘对比',
      icon: <Icon icon={ArrowsRightLeftIcon} size="sm" />,
      onClick: onCompareWithDisk,
    },
  ];

  if (isDirtyAgainstDisk) {
    return (
      <div className="inkwash-sync-control" role="group" aria-label="本地磁盘同步">
        <Button
          label="写回本地"
          size="sm"
          variant="secondary"
          icon={<Icon icon={ArrowUpTrayIcon} size="sm" />}
          endContent={<StatusDot variant="warning" label="待写回本地" />}
          tooltip={`将当前修改写回 ${targetLabel}`}
          onClick={onPushToDisk}
        />
        <DropdownMenu
          alignment="end"
          menuWidth={264}
          header={menuHeader}
          hasChevron={false}
          button={{
            label: '更多同步操作',
            tooltip: '同步操作：从磁盘拉取 / 与磁盘对比',
            size: 'sm',
            variant: 'ghost',
            isIconOnly: true,
            icon: <Icon icon={ChevronDownIcon} size="sm" />,
          }}
          items={pullAndCompareItems}
        />
      </div>
    );
  }

  const syncedItems: DropdownMenuOption[] = [
    {
      label: '立即写回本地',
      icon: <Icon icon={ArrowUpTrayIcon} size="sm" />,
      onClick: onPushToDisk,
    },
    { type: 'divider' },
    ...pullAndCompareItems,
  ];

  const syncedTooltip = [
    targetLabel,
    '已同步',
    meta.useHiddenWorkspace ? `${meta.hiddenWorkspaceDirName}/ 便携落盘` : null,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <DropdownMenu
      alignment="end"
      menuWidth={264}
      header={menuHeader}
      button={{
        label: '已同步',
        tooltip: syncedTooltip,
        size: 'sm',
        variant: 'ghost',
        icon: <StatusDot variant="success" label="已同步" />,
      }}
      items={syncedItems}
    />
  );
}

/**
 * Full-width recovery banner shown ONLY when local file-system permission needs user re-grant.
 * Renders nothing in normal synced / dirty / read-only states so vertical reading space stays clean.
 */
export function DiskSyncBanner({
  meta,
  relativePath,
  permission,
  onGrantPermission,
}: DiskSyncBarProps) {
  if (meta.sourceType === 'manual') return null;
  if (permission !== 'prompt' && permission !== 'denied') return null;

  const targetLabel = relativePath ?? meta.sourceLabel ?? meta.title;

  return (
    <div className="inkwash-disk-sync-banner" role="status">
      <HStack gap={1.5} vAlign="center" style={{ minWidth: 0, flex: 1 }}>
        <StatusDot variant="warning" label="需恢复本地授权" />
        <span className="inkwash-sync-banner-text">页面刷新后需恢复本地读写授权</span>
        <span className="inkwash-mono inkwash-sync-banner-path" title={targetLabel}>
          {targetLabel}
        </span>
      </HStack>

      <Button
        label="恢复读写授权"
        size="sm"
        variant="primary"
        icon={<Icon icon={LockOpenIcon} size="sm" />}
        onClick={onGrantPermission}
      />
    </div>
  );
}
