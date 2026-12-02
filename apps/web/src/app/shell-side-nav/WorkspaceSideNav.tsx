import { memo, useState } from 'react';
import {
  ChartBarSquareIcon,
  Cog6ToothIcon,
  ShieldCheckIcon,
  SparklesIcon,
  UserCircleIcon,
} from '@heroicons/react/24/outline';
import { useImperativeAlertDialog } from '@astryxdesign/core/AlertDialog';
import { Icon } from '@astryxdesign/core/Icon';
import { NavIcon } from '@astryxdesign/core/NavIcon';
import { SideNav, SideNavHeading, SideNavItem, SideNavSection } from '@astryxdesign/core/SideNav';
import type { GatewayCapabilities, ProjectMeta } from '@inkwash/core';
import type { ProjectGroup } from '../../infra/storage/db';
import type { SettingsPanelId } from '../settings-dialog/registry';
import { NameDialog, type NameDialogRequest } from './NameDialog';
import { ProjectTreeSection } from './ProjectTreeSection';
import type { GroupDropPosition } from './projectGroupOps';
import { useStableCallbacks } from '../../lib/useStableCallbacks';
import './WorkspaceSideNav.css';

export type WorkspaceSection = 'article' | 'diff' | 'history' | 'diagnostics';

export interface WorkspaceSideNavProps {
  projects: ProjectMeta[];
  activeProjectId: string;
  capabilities: GatewayCapabilities;
  groups: ProjectGroup[];
  groupMap: Record<string, string>;
  pinnedProjectIds: string[];
  /** Opens NewProjectDialog to create a formal project (手动项目 / 关联文件 / 关联文件夹). */
  onNewProject: () => void;
  /** Immediately creates a temporary de-AI doc archived under today's date in 「更多」. */
  onNewQuickDoc: () => void;
  /** Immediately creates a new session inside an existing manual project. */
  onNewSessionInGroup: (groupId: string) => void;
  onSwitchProject: (projectId: string) => void;
  onRenameProject: (project: ProjectMeta) => void;
  onDeleteProject: (projectId: string) => void;
  onTogglePinProject: (projectId: string) => void;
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
  onOpenAdmin?: () => void;
}

const WorkspaceSideNavInner = memo(function WorkspaceSideNavInner(props: WorkspaceSideNavProps) {
  const {
    projects,
    activeProjectId,
    capabilities,
    groups,
    groupMap,
    pinnedProjectIds,
    onNewProject,
    onNewQuickDoc,
    onNewSessionInGroup,
    onOpenSettings,
    onRequireLogin,
    onOpenAdmin,
  } = props;
  const hasEnabledOAuth = capabilities.oauthProviders.some((p) => p.enabled);
  const hasAnyLogin = hasEnabledOAuth || capabilities.passcodeEnabled;
  const [nameRequest, setNameRequest] = useState<NameDialogRequest | null>(null);
  const confirm = useImperativeAlertDialog();

  const askNewManualProject = (moveProjectId?: string) =>
    setNameRequest({
      key: `new-${Date.now()}`,
      title: moveProjectId ? '新建手动项目并移入' : '新建手动项目',
      label: '项目名称',
      initialValue: '',
      confirmLabel: '创建',
      onConfirm: (name) => props.onCreateGroup(name, moveProjectId),
    });

  const askRenameGroup = (group: ProjectGroup) =>
    setNameRequest({
      key: `rename-${group.id}-${Date.now()}`,
      title: '重命名项目',
      label: '项目名称',
      initialValue: group.name,
      onConfirm: (name) => props.onRenameGroup(group.id, name),
    });

  const askDeleteGroup = (group: ProjectGroup) =>
    confirm.show({
      title: `删除手动项目「${group.name}」？`,
      description: '项目内的会话会移回「更多」按日期归档，不会删除任何文稿。',
      actionLabel: '删除项目',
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
        autoSaveId: 'inkwash-sidenav-width',
      }}
      header={
        <SideNavHeading
          heading="Inkwash"
          icon={<NavIcon icon={<Icon icon={SparklesIcon} size="sm" />} />}
        />
      }
      footer={
        <SideNavSection title="设置与账号" isHeaderHidden>
          {capabilities.user && onOpenAdmin && (
            <SideNavItem
              label={capabilities.isAdmin ? '管理后台' : '个人控制台'}
              icon={capabilities.isAdmin ? ShieldCheckIcon : ChartBarSquareIcon}
              onClick={onOpenAdmin}
            />
          )}
          <SideNavItem
            label="业务设置"
            icon={Cog6ToothIcon}
            onClick={() => onOpenSettings('providers')}
          />
          {capabilities.user ? (
            <SideNavItem
              label={
                capabilities.credits
                  ? `${capabilities.user.name} · ${capabilities.credits.balance}分${capabilities.credits.checkedInToday ? '' : ' (可签)'}`
                  : capabilities.user.name
              }
              icon={UserCircleIcon}
              onClick={() => onOpenSettings('account')}
            />
          ) : hasAnyLogin ? (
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
      <ProjectTreeSection
        projects={projects}
        activeProjectId={activeProjectId}
        groups={groups}
        groupMap={groupMap}
        pinnedProjectIds={pinnedProjectIds}
        onNewProject={onNewProject}
        onNewQuickDoc={onNewQuickDoc}
        onNewSessionInGroup={onNewSessionInGroup}
        onSwitchProject={props.onSwitchProject}
        onRenameProject={props.onRenameProject}
        onDeleteProject={props.onDeleteProject}
        onTogglePinProject={props.onTogglePinProject}
        onRequestNewManualProject={askNewManualProject}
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
