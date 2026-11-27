import { memo, useState } from 'react';
import {
  ArrowsRightLeftIcon,
  ChartBarIcon,
  ChevronRightIcon,
  ClockIcon,
  Cog6ToothIcon,
  DocumentTextIcon,
  FolderIcon,
  FolderPlusIcon,
  PlusIcon,
  SparklesIcon,
  UserCircleIcon,
} from '@heroicons/react/24/outline';
import { useImperativeAlertDialog } from '@astryxdesign/core/AlertDialog';
import { Button } from '@astryxdesign/core/Button';
import { Divider } from '@astryxdesign/core/Divider';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { MoreMenu } from '@astryxdesign/core/MoreMenu';
import { NavIcon } from '@astryxdesign/core/NavIcon';
import { SideNav, SideNavHeading, SideNavItem, SideNavSection } from '@astryxdesign/core/SideNav';
import type { GatewayCapabilities, ProjectMeta } from '@deai-studio/core';
import type { ProjectGroup } from '../../infra/storage/db';
import type { SettingsPanelId } from '../settings-dialog/registry';
import { NameDialog, type NameDialogRequest } from './NameDialog';
import { ProjectNavItem } from './ProjectNavItem';
import { useStableCallbacks } from '../../lib/useStableCallbacks';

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

  const groupIds = new Set(groups.map((g) => g.id));
  const groupOf = (projectId: string): string | null => {
    const g = groupMap[projectId];
    return g && groupIds.has(g) ? g : null;
  };
  const ungrouped = projects.filter((p) => !groupOf(p.id));

  const askNewGroup = (moveProjectId?: string) =>
    setNameRequest({
      key: `new-${Date.now()}`,
      title: moveProjectId ? '新建分组并移入' : '新建分组',
      label: '分组名称',
      initialValue: '',
      confirmLabel: '创建',
      onConfirm: (name) => props.onCreateGroup(name, moveProjectId),
    });

  const renderProject = (proj: ProjectMeta) => (
    <ProjectNavItem
      key={proj.id}
      project={proj}
      isSelected={proj.id === activeProjectId}
      groups={groups}
      groupId={groupOf(proj.id)}
      onSelect={() => props.onSwitchProject(proj.id)}
      onRename={() => props.onRenameProject(proj)}
      onDelete={() => props.onDeleteProject(proj.id)}
      onMoveToGroup={(gid) => props.onMoveProjectToGroup(proj.id, gid)}
      onMoveToNewGroup={() => askNewGroup(proj.id)}
    />
  );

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

      <SideNavSection
        title={`我的项目 (${projects.length})`}
        endContent={
          <IconButton
            label="新建分组"
            tooltip="新建分组"
            size="sm"
            variant="ghost"
            icon={<Icon icon={FolderPlusIcon} size="sm" />}
            onClick={() => askNewGroup()}
          />
        }
      >
        <div className="deai-project-tree">
          {groups.map((g, gi) => {
            const members = projects.filter((p) => groupOf(p.id) === g.id);
            return (
              <div key={g.id} className="deai-project-group">
                <div className="deai-project-group-head">
                  <button
                    type="button"
                    className="deai-project-group-toggle"
                    aria-expanded={!g.isCollapsed}
                    title={g.name}
                    onClick={() => props.onToggleGroup(g.id)}
                  >
                    <span
                      className="deai-project-group-chevron"
                      data-open={g.isCollapsed ? 'false' : 'true'}
                    >
                      <Icon icon={ChevronRightIcon} size="sm" />
                    </span>
                    <Icon icon={FolderIcon} size="sm" color="secondary" />
                    <span className="deai-project-group-name">{g.name}</span>
                    <span className="deai-project-group-count">{members.length}</span>
                  </button>
                  <span className="deai-project-row-actions">
                    <MoreMenu
                      size="sm"
                      label={`分组「${g.name}」操作`}
                      items={[
                        {
                          label: '重命名分组',
                          onClick: () =>
                            setNameRequest({
                              key: `rename-${g.id}-${Date.now()}`,
                              title: '重命名分组',
                              label: '分组名称',
                              initialValue: g.name,
                              onConfirm: (name) => props.onRenameGroup(g.id, name),
                            }),
                        },
                        {
                          label: '上移',
                          isDisabled: gi === 0,
                          onClick: () => props.onMoveGroup(g.id, -1),
                        },
                        {
                          label: '下移',
                          isDisabled: gi === groups.length - 1,
                          onClick: () => props.onMoveGroup(g.id, 1),
                        },
                        { type: 'divider' },
                        {
                          label: '删除分组',
                          variant: 'destructive',
                          onClick: () =>
                            confirm.show({
                              title: `删除分组「${g.name}」？`,
                              description: '组内项目会移到「未分组」，不会删除任何项目。',
                              actionLabel: '删除分组',
                              onAction: () => {
                                confirm.hide();
                                props.onDeleteGroup(g.id);
                              },
                            }),
                        },
                      ]}
                    />
                  </span>
                </div>
                {!g.isCollapsed && (
                  <div className="deai-project-group-body">
                    {members.length ? (
                      members.map(renderProject)
                    ) : (
                      <span className="deai-project-group-empty">
                        空分组 · 从项目菜单「分组」移入
                      </span>
                    )}
                  </div>
                )}
              </div>
            );
          })}

          {groups.length > 0 && ungrouped.length > 0 && (
            <div className="deai-project-ungrouped-label">未分组</div>
          )}
          {ungrouped.map(renderProject)}
        </div>
      </SideNavSection>

      <NameDialog request={nameRequest} onClose={() => setNameRequest(null)} />
      {confirm.element}
    </SideNav>
  );
});

/** Memoized side nav: re-renders only when its data changes, not on every workbench update. */
export function WorkspaceSideNav(props: WorkspaceSideNavProps) {
  return <WorkspaceSideNavInner {...useStableCallbacks(props)} />;
}
