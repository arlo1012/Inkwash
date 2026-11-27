import {
  ArrowDownTrayIcon,
  ArrowsRightLeftIcon,
  ArrowUpTrayIcon,
  LockOpenIcon,
} from '@heroicons/react/24/outline';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Button } from '@astryxdesign/core/Button';
import { DropdownMenu, type DropdownMenuOption } from '@astryxdesign/core/DropdownMenu';
import { Icon } from '@astryxdesign/core/Icon';
import { HStack } from '@astryxdesign/core/Layout';
import type { ProjectMeta } from '@deai-studio/core';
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

export function DiskSyncBar({
  meta,
  relativePath,
  permission,
  isDirtyAgainstDisk,
  onGrantPermission,
  onPullFromDisk,
  onPushToDisk,
  onCompareWithDisk,
}: DiskSyncBarProps) {
  if (meta.sourceType === 'manual') return null;

  const targetLabel = relativePath ?? meta.sourceLabel ?? meta.title;
  const statusText =
    permission === 'granted'
      ? isDirtyAgainstDisk
        ? '待写回本地'
        : '已同步'
      : permission === 'fallback'
        ? '只读导入'
        : '需恢复本地授权';

  const showDirectPushButton = isDirtyAgainstDisk || meta.syncWriteMode === 'manual';
  const syncMenuItems: DropdownMenuOption[] = [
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
    ...(!showDirectPushButton
      ? [
          { type: 'divider' as const },
          {
            label: '立即写回本地',
            icon: <Icon icon={ArrowUpTrayIcon} size="sm" />,
            onClick: onPushToDisk,
          },
        ]
      : []),
  ];

  return (
    <div className="deai-disk-sync-bar">
      <HStack gap={1.5} vAlign="center" style={{ flexWrap: 'wrap', minWidth: 0 }}>
        <span className="deai-mono deai-meta-text">{targetLabel}</span>
        <span className="deai-meta-text" aria-hidden="true">
          ·
        </span>
        <HStack gap={1} vAlign="center">
          {permission === 'granted' && isDirtyAgainstDisk && (
            <StatusDot variant="warning" label="待写回本地" />
          )}
          <span className="deai-meta-text">{statusText}</span>
        </HStack>
        {meta.useHiddenWorkspace && (
          <>
            <span className="deai-meta-text" aria-hidden="true">
              ·
            </span>
            <span className="deai-meta-text">{meta.hiddenWorkspaceDirName}/ 便携落盘</span>
          </>
        )}
      </HStack>

      <HStack gap={1} vAlign="center" style={{ flexWrap: 'wrap', flexShrink: 0 }}>
        {permission === 'prompt' || permission === 'denied' ? (
          <Button
            label="恢复读写授权"
            size="sm"
            variant="primary"
            icon={<Icon icon={LockOpenIcon} size="sm" />}
            onClick={onGrantPermission}
          />
        ) : permission === 'granted' ? (
          <>
            {showDirectPushButton && (
              <Button
                label="写回本地"
                size="sm"
                variant={isDirtyAgainstDisk ? 'primary' : 'secondary'}
                icon={<Icon icon={ArrowUpTrayIcon} size="sm" />}
                onClick={onPushToDisk}
              />
            )}
            <DropdownMenu
              alignment="end"
              button={{
                label: '同步操作',
                size: 'sm',
                variant: 'ghost',
              }}
              items={syncMenuItems}
            />
          </>
        ) : null}
      </HStack>
    </div>
  );
}
