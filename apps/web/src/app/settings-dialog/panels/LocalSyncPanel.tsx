import { useState } from 'react';
import {
  ArrowUpTrayIcon,
  FolderOpenIcon,
  FunnelIcon,
  LockOpenIcon,
  ServerStackIcon,
} from '@heroicons/react/24/outline';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { HStack } from '@astryxdesign/core/HStack';
import { Icon } from '@astryxdesign/core/Icon';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Switch } from '@astryxdesign/core/Switch';
import { TextInput } from '@astryxdesign/core/TextInput';
import { VStack } from '@astryxdesign/core/VStack';
import { normalizeExtensions, type ProjectMeta } from '@deai-studio/core';
import type { LocalFsPermissionStatus } from '../../../features/workspace/hooks/useLocalFsBridge';
import { SettingsCard, SettingsRow } from '../SettingsPrimitives';

export interface LocalSyncPanelProps {
  projectMeta: ProjectMeta;
  permission: LocalFsPermissionStatus;
  hasWorkspaceDir: boolean;
  onUpdateProjectMeta: (patch: Partial<ProjectMeta>) => Promise<void>;
  onGrantPermission: () => Promise<void>;
  onAttachCompanionDir: () => Promise<void>;
}

const SOURCE_LABELS: Record<ProjectMeta['sourceType'], string> = {
  manual: '手动文稿（浏览器存储）',
  file: '关联本地单文件',
  folder: '关联本地文件夹',
};

export function LocalSyncPanel({
  projectMeta,
  permission,
  hasWorkspaceDir,
  onUpdateProjectMeta,
  onGrantPermission,
  onAttachCompanionDir,
}: LocalSyncPanelProps) {
  const [extText, setExtText] = useState(projectMeta.allowedExtensions.join(', '));
  const [trackedId, setTrackedId] = useState(projectMeta.id);

  if (projectMeta.id !== trackedId) {
    setTrackedId(projectMeta.id);
    setExtText(projectMeta.allowedExtensions.join(', '));
  }

  const isLocal = projectMeta.sourceType !== 'manual';

  return (
    <VStack gap={4} align="stretch">
      <SettingsCard title="项目来源与权限">
        <SettingsRow
          icon={FolderOpenIcon}
          title={projectMeta.title}
          titleAccessory={
            <Badge
              variant={isLocal ? 'info' : 'neutral'}
              label={SOURCE_LABELS[projectMeta.sourceType]}
            />
          }
          description={
            projectMeta.sourceLabel
              ? `关联目标：${projectMeta.sourceLabel}`
              : '当前为纯浏览器维护文稿，所有版本记录与对话均保存在本机浏览器中。'
          }
          control={
            isLocal && (permission === 'prompt' || permission === 'denied') ? (
              <Button
                label="恢复读写授权"
                variant="primary"
                icon={<Icon icon={LockOpenIcon} size="sm" />}
                onClick={() => void onGrantPermission()}
              />
            ) : isLocal ? (
              <Badge
                variant={permission === 'granted' ? 'success' : 'warning'}
                label={permission === 'granted' ? '已授权读写' : '只读导入模式'}
              />
            ) : undefined
          }
        />

        {isLocal && (
          <SettingsRow
            icon={ArrowUpTrayIcon}
            title="写回本地磁盘时机"
            description="默认在工作台独立保存版本，确认满意后再一键写回磁盘；也可开启每次保存自动同步写回。"
            control={
              <SegmentedControl
                label="写回本地磁盘时机"
                size="sm"
                value={projectMeta.syncWriteMode}
                onChange={(v) => {
                  if (v === 'manual' || v === 'auto') {
                    void onUpdateProjectMeta({ syncWriteMode: v });
                  }
                }}
              >
                <SegmentedControlItem value="manual" label="手动写回" />
                <SegmentedControlItem value="auto" label="自动写回" />
              </SegmentedControl>
            }
          />
        )}
      </SettingsCard>

      {isLocal && (
        <SettingsCard title="相对目录隐藏工作区 (.deai-studio)">
          <SettingsRow
            icon={ServerStackIcon}
            title={`启用 ${projectMeta.hiddenWorkspaceDirName}/ 隐藏工作区`}
            description="开启后，将各文件的版本历史、检测记录、对话会话与保真词表保存到相对隐藏目录，更换浏览器或同步文件夹后即可完整恢复。"
            control={
              hasWorkspaceDir ? (
                <Switch
                  label="启用隐藏工作区"
                  isLabelHidden
                  value={projectMeta.useHiddenWorkspace}
                  onChange={(checked) => void onUpdateProjectMeta({ useHiddenWorkspace: checked })}
                />
              ) : projectMeta.sourceType === 'file' ? (
                <Button
                  label="授权所在目录"
                  variant="secondary"
                  onClick={() => void onAttachCompanionDir()}
                />
              ) : (
                <Badge variant="neutral" label="需目录读写权限" />
              )
            }
          />
        </SettingsCard>
      )}

      {projectMeta.sourceType === 'folder' && (
        <SettingsCard title="目录树文件过滤">
          <SettingsRow
            icon={FunnelIcon}
            title="展示的文件后缀"
            description="逗号分隔（例如 .md, .txt），输入 * 显示全部文本文件。"
            detail={
              <HStack gap={2} align="end">
                <div style={{ flex: 1, minWidth: 180 }}>
                  <TextInput
                    label="文件后缀过滤"
                    isLabelHidden
                    value={extText}
                    onChange={setExtText}
                    placeholder=".md, .txt"
                  />
                </div>
                <Button
                  label="应用过滤"
                  variant="secondary"
                  onClick={() => {
                    const parsed = normalizeExtensions(extText.split(/[,，\s]+/));
                    if (parsed.length > 0) {
                      void onUpdateProjectMeta({ allowedExtensions: parsed });
                    }
                  }}
                />
              </HStack>
            }
          />
        </SettingsCard>
      )}
    </VStack>
  );
}
