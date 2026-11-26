import { useState } from 'react';
import {
  DocumentArrowUpIcon,
  DocumentTextIcon,
  FolderOpenIcon,
} from '@heroicons/react/24/outline';
import { useImperativeAlertDialog } from '@astryxdesign/core/AlertDialog';
import { MoreMenu } from '@astryxdesign/core/MoreMenu';
import { SideNavItem } from '@astryxdesign/core/SideNav';
import { Stack } from '@astryxdesign/core/Stack';
import { StatusDot, type StatusDotVariant } from '@astryxdesign/core/StatusDot';
import { useContainerReveal } from '@astryxdesign/core/hooks';
import type { ProjectMeta } from '@deai-studio/core';

const SOURCE_ICON = {
  manual: DocumentTextIcon,
  file: DocumentArrowUpIcon,
  folder: FolderOpenIcon,
} as const;

const SOURCE_STATUS: Record<ProjectMeta['sourceType'], { variant: StatusDotVariant; label: string }> = {
  manual: { variant: 'neutral', label: '手动文稿' },
  file: { variant: 'accent', label: '关联文件' },
  folder: { variant: 'success', label: '关联目录' },
};

export interface ProjectNavItemProps {
  project: ProjectMeta;
  isSelected: boolean;
  onSelect: () => void;
  onRename: () => void;
  onDelete: () => void;
}

export function ProjectNavItem({
  project,
  isSelected,
  onSelect,
  onRename,
  onDelete,
}: ProjectNavItemProps) {
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const { getContainerProps, getContentRevealProps } = useContainerReveal();
  const confirm = useImperativeAlertDialog();
  const status = SOURCE_STATUS[project.sourceType];

  return (
    <Stack {...getContainerProps({ forceState: isMenuOpen ? 'active' : undefined })}>
      <SideNavItem
        label={project.title}
        icon={SOURCE_ICON[project.sourceType]}
        isSelected={isSelected}
        onClick={onSelect}
        endContent={<StatusDot variant={status.variant} label={status.label} />}
        actions={
          <span {...getContentRevealProps()}>
            <MoreMenu
              size="sm"
              label={`项目「${project.title}」操作`}
              onOpenChange={setIsMenuOpen}
              items={[
                { label: '重命名', onClick: onRename },
                { type: 'divider' },
                {
                  label: '移除项目',
                  onClick: () =>
                    confirm.show({
                      title: `移除「${project.title}」？`,
                      description:
                        project.sourceType === 'manual'
                          ? '将从本机浏览器移除该文稿及其版本树与对话记录，操作不可撤销。'
                          : '仅从工作台移除关联与浏览器缓存，绝不会删除你本地磁盘上的原文件。',
                      actionLabel: '确认移除',
                      onAction: () => {
                        confirm.hide();
                        onDelete();
                      },
                    }),
                },
              ]}
            />
          </span>
        }
      />
      {confirm.element}
    </Stack>
  );
}
