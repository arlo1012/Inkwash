import { memo, useState } from 'react';
import {
  ArrowsRightLeftIcon,
  ChartBarIcon,
  ClockIcon,
  Cog6ToothIcon,
  DocumentTextIcon,
  PlusIcon,
  SparklesIcon,
  UserCircleIcon,
} from '@heroicons/react/24/outline';
import { useImperativeAlertDialog } from '@astryxdesign/core/AlertDialog';
import { Button } from '@astryxdesign/core/Button';
import { Divider } from '@astryxdesign/core/Divider';
import { Icon } from '@astryxdesign/core/Icon';
import { NavIcon } from '@astryxdesign/core/NavIcon';
import { SideNav, SideNavHeading, SideNavItem, SideNavSection } from '@astryxdesign/core/SideNav';
import type { GatewayCapabilities, ProjectMeta } from '@deai-studio/core';
import type { ProjectGroup } from '../../infra/storage/db';
import type { SettingsPanelId } from '../settings-dialog/registry';
import { NameDialog, type NameDialogRequest } from './NameDialog';
import { ProjectTreeSection } from './ProjectTreeSection';
import type { GroupDropPosition } from './projectGroupOps';
import { useStableCallbacks } from '../../lib/useStableCallbacks';
import './WorkspaceSideNav.css';

export type WorkspaceSection = 'article' | 'diff' | 'history' | 'diagnostics';

export interface WorkspaceSideNavProps {
  activeSection: WorkspaceSection;
  projects: ProjectMeta[];
  activeProjectId: string;
  capabilities: GatewayCapabilities;
  groups: ProjectGroup[];
  groupMap: Record<string, string>;
  onSelectSection: (section: WorkspaceSection) => void;
  onNewProject: () => void;
  onSwitchProject: (projectId: string) => void;
  onRenameProject: (project: ProjectMeta) => void;
  onDeleteProject: (projectId: string) => void;
  onCreateGroup: (name: string, moveProjectId?: string) => void;
  onRenameGroup: (groupId: string, name: string) => void;
  onDeleteGroup: (groupId: string) => void;
  onMoveGroup: (groupId: string, delta: -1 | 1) => void;
  onReorderGroup: (
    sourceGroupId: string,
    targetGroupId: string,
    position: GroupDropPosition,
  ) => void;
  onToggleGroup: (groupId: string) => void;
  onMoveProjectToGroup: (projectId: string, groupId: string | null) => void;
  onOpenSettings: (panel: SettingsPanelId) => void;
  onRequireLogin: () => void;
}

const VIEW_ITEMS: Array<{ id: WorkspaceSection; label: string; icon: typeof DocumentTextIcon }> = [
  { id: 'article', label: '正文与热力图', icon: DocumentTextIcon },
  { id: 'diff', label: '版本对比', icon: ArrowsRightLeftIcon },
  { id: 'history', label: '修改历史', icon: ClockIcon },
  { id: 'diagnostics', label: '收敛趋势', icon: ChartBarIcon },
];

const WorkspaceSideNavInner = memo(function WorkspaceSideNavInner(props: WorkspaceSideNavProps) {
  const {
    activeSection,
    projects,
    activeProjectId,
    capabilities,
    groups,
    groupMap,
    onSelectSection,
    onNewProject,
    onOpenSettings,
    onRequireLogin,
  } = props;
  const hasEnabledOAuth = capabilities.oauthProviders.some((p) => p.enabled);
  const [nameRequest, setNameRequest] = useState<NameDialogRequest | null>(null);
  const confirm = useImperativeAlertDialog();

  const askNewGroup = (moveProjectId?: string) =>
    setNameRequest({
      key: `new-${Date.now()}`,
      title: moveProjectId ? '新建分组并移入' : '新建分组',
      label: '分组名称',
      initialValue: '',
      confirmLabel: '创建',
      onConfirm: (name) => props.onCreateGroup(name, moveProjectId),
    });

  const askRenameGroup = (group: ProjectGroup) =>
    setNameRequest({
      key: `rename-${group.id}-${Date.now()}`,
      title: '重命名分组',
      label: '分组名称',
      initialValue: group.name,
      onConfirm: (name) => props.onRenameGroup(group.id, name),
    });

  const askDeleteGroup = (group: ProjectGroup) =>
    confirm.show({
      title: `删除分组「${group.name}」？`,
      description: '组内项目会移到「未分组」，不会删除任何项目。',
      actionLabel: '删除分组',
      onAction: () => {
        confirm.hide();
        props.onDeleteGroup(group.id);
      },
    });

  return (
    <SideNav
      collapsible
      resizable={{
        defaultWidth: 256,
        minWidth: 210,
        maxWidth: 340,
        autoSaveId: 'deai-studio-sidenav-width',
      }}
      header={
        <SideNavHeading
          heading="墨韵去味工坊"
          icon={<NavIcon icon={<Icon icon={SparklesIcon} size="sm" />} />}
        />
      }
      footer={
        <SideNavSection title="设置与账号" isHeaderHidden>
          <SideNavItem
            label="业务设置"
            icon={Cog6ToothIcon}
            onClick={() => onOpenSettings('providers')}
          />
          {capabilities.user ? (
            <SideNavItem
              label={capabilities.user.name}
              icon={UserCircleIcon}
              onClick={() => onOpenSettings('account')}
            />
          ) : hasEnabledOAuth ? (
            <SideNavItem label="登录账号" icon={UserCircleIcon} onClick={onRequireLogin} />
          ) : (
            <SideNavItem
              label="账号与隐私"
              icon={UserCircleIcon}
              onClick={() => onOpenSettings('account')}
            />
          )}
        </SideNavSection>
      }
    >
      {/* Creating a project is an action, not a view of the current document: keep it apart. */}
      <div className="deai-nav-create">
        <Button
          label="新建项目"
          variant="primary"
          width="100%"
          icon={<Icon icon={PlusIcon} size="sm" />}
          onClick={onNewProject}
        />
      </div>

      <SideNavSection title="当前文稿">
        {VIEW_ITEMS.map((v) => (
          <SideNavItem
            key={v.id}
            label={v.label}
            icon={v.icon}
            isSelected={activeSection === v.id}
            onClick={() => onSelectSection(v.id)}
          />
        ))}
      </SideNavSection>

      <Divider />

      <ProjectTreeSection
        projects={projects}
        activeProjectId={activeProjectId}
        groups={groups}
        groupMap={groupMap}
        onSwitchProject={props.onSwitchProject}
        onRenameProject={props.onRenameProject}
        onDeleteProject={props.onDeleteProject}
        onRequestNewGroup={askNewGroup}
        onRequestRenameGroup={askRenameGroup}
        onRequestDeleteGroup={askDeleteGroup}
        onMoveGroup={props.onMoveGroup}
        onReorderGroup={props.onReorderGroup}
        onToggleGroup={props.onToggleGroup}
        onMoveProjectToGroup={props.onMoveProjectToGroup}
      />

      <NameDialog request={nameRequest} onClose={() => setNameRequest(null)} />
      {confirm.element}
    </SideNav>
  );
});

/** Memoized side nav: re-renders only when its data changes, not on every workbench update. */
export function WorkspaceSideNav(props: WorkspaceSideNavProps) {
  return <WorkspaceSideNavInner {...useStableCallbacks(props)} />;
}
