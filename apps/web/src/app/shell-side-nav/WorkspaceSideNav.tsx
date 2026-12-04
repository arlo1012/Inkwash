import { memo, useState } from 'react';
import {
  Cog6ToothIcon,
  CreditCardIcon,
  DocumentTextIcon,
  GiftIcon,
  KeyIcon,
  ShieldCheckIcon,
  UserCircleIcon,
} from '@heroicons/react/24/outline';
import { useImperativeAlertDialog } from '@astryxdesign/core/AlertDialog';
import { SideNav, SideNavHeading, SideNavItem, SideNavSection } from '@astryxdesign/core/SideNav';
import type { GatewayCapabilities, ProjectMeta } from '@inkwash/core';
import type { ProjectGroup } from '../../infra/storage/db';
import type { PersonalConsoleView } from '../../features/admin/UserConsoleSections';
import type { SettingsPanelId } from '../settings-dialog/registry';
import { NameDialog, type NameDialogRequest } from './NameDialog';
import { ProjectTreeSection } from './ProjectTreeSection';
import type { GroupDropPosition } from './projectGroupOps';
import { useStableCallbacks } from '../../lib/useStableCallbacks';
import { preloadAdminBundle } from '../routePreload';
import './WorkspaceSideNav.css';

export type WorkspaceSection = 'article' | 'diff' | 'history' | 'diagnostics';
export type SidebarActiveView = 'workspace' | PersonalConsoleView;

export interface WorkspaceSideNavProps {
  projects: ProjectMeta[];
  activeProjectId: string;
  activeView?: SidebarActiveView;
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
  onSelectPersonalView?: (view: PersonalConsoleView) => void;
  onClickBrand?: () => void;
  onOpenSettings: (panel: SettingsPanelId) => void;
  onRequireLogin: () => void;
  onOpenAdmin?: () => void;
}

function isPlainLeftClick(e: React.MouseEvent): boolean {
  return e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
}

const WorkspaceSideNavInner = memo(function WorkspaceSideNavInner(props: WorkspaceSideNavProps) {
  const {
    projects,
    activeProjectId,
    activeView = 'workspace',
    capabilities,
    groups,
    groupMap,
    pinnedProjectIds,
    onNewProject,
    onNewQuickDoc,
    onNewSessionInGroup,
    onSelectPersonalView,
    onClickBrand,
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
          headingHref={capabilities.user ? '/workspace' : '/intro'}
          onClick={(e) => {
            if (!isPlainLeftClick(e)) return;
            e.preventDefault();
            onClickBrand?.();
          }}
        />
      }
      footer={
        <>
          {capabilities.user && onSelectPersonalView && (
            <SideNavSection title="额度与记录">
              <SideNavItem
                label="额度"
                endContent={
                  capabilities.credits ? (
                    <span
                      style={{
                        fontSize: 12,
                        color: 'var(--color-text-secondary)',
                        fontVariantNumeric: 'tabular-nums',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {capabilities.credits.balance}分
                      {capabilities.credits.checkedInToday ? '' : ' · 可签'}
                    </span>
                  ) : undefined
                }
                icon={GiftIcon}
                href="/account/credits"
                isSelected={activeView === 'credits'}
                onClick={(e) => {
                  if (!isPlainLeftClick(e)) return;
                  e.preventDefault();
                  onSelectPersonalView('credits');
                }}
              />
              <SideNavItem
                label="积分流水"
                icon={CreditCardIcon}
                href="/account/ledger"
                isSelected={activeView === 'ledger'}
                onClick={(e) => {
                  if (!isPlainLeftClick(e)) return;
                  e.preventDefault();
                  onSelectPersonalView('ledger');
                }}
              />
              <SideNavItem
                label="引擎调用"
                icon={DocumentTextIcon}
                href="/account/calls"
                isSelected={activeView === 'calls'}
                onClick={(e) => {
                  if (!isPlainLeftClick(e)) return;
                  e.preventDefault();
                  onSelectPersonalView('calls');
                }}
              />
              <SideNavItem
                label="API 密钥"
                icon={KeyIcon}
                href="/account/api-keys"
                isSelected={activeView === 'api-keys'}
                onClick={(e) => {
                  if (!isPlainLeftClick(e)) return;
                  e.preventDefault();
                  onSelectPersonalView('api-keys');
                }}
              />
            </SideNavSection>
          )}
          <SideNavSection title="设置与账号" isHeaderHidden>
            {capabilities.user && capabilities.isAdmin && onOpenAdmin && (
              <SideNavItem
                label="管理后台"
                icon={ShieldCheckIcon}
                href="/admin/overview"
                onMouseEnter={() => {
                  void preloadAdminBundle();
                }}
                onFocus={() => {
                  void preloadAdminBundle();
                }}
                onClick={(e) => {
                  if (!isPlainLeftClick(e)) return;
                  e.preventDefault();
                  onOpenAdmin();
                }}
              />
            )}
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
            ) : hasAnyLogin || capabilities.authRequired ? (
              <SideNavItem label="登录账号" icon={UserCircleIcon} onClick={onRequireLogin} />
            ) : (
              <SideNavItem
                label="账号与隐私"
                icon={UserCircleIcon}
                onClick={() => onOpenSettings('account')}
              />
            )}
          </SideNavSection>
        </>
      }
    >
      <ProjectTreeSection
        projects={projects}
        activeProjectId={activeView === 'workspace' ? activeProjectId : ''}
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
