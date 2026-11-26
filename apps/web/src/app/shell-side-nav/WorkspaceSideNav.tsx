import {
  ArrowsRightLeftIcon,
  ChartBarIcon,
  ClockIcon,
  Cog6ToothIcon,
  DocumentTextIcon,
  FolderIcon,
  PlusIcon,
  SparklesIcon,
  UserCircleIcon,
} from '@heroicons/react/24/outline';
import { Divider } from '@astryxdesign/core/Divider';
import { Icon } from '@astryxdesign/core/Icon';
import { NavIcon } from '@astryxdesign/core/NavIcon';
import {
  SideNav,
  SideNavHeading,
  SideNavItem,
  SideNavSection,
} from '@astryxdesign/core/SideNav';
import { VStack } from '@astryxdesign/core/Stack';
import type { GatewayCapabilities, ProjectMeta } from '@deai-studio/core';
import type { SettingsPanelId } from '../settings-dialog/registry';
import { ProjectNavItem } from './ProjectNavItem';

export type WorkspaceSection = 'article' | 'diff' | 'history' | 'diagnostics';

export interface WorkspaceSideNavProps {
  activeSection: WorkspaceSection;
  projects: ProjectMeta[];
  activeProjectId: string;
  capabilities: GatewayCapabilities;
  onSelectSection: (section: WorkspaceSection) => void;
  onNewProject: () => void;
  onSwitchProject: (projectId: string) => void;
  onRenameProject: (project: ProjectMeta) => void;
  onDeleteProject: (projectId: string) => void;
  onOpenSettings: (panel: SettingsPanelId) => void;
  onRequireLogin: () => void;
}

export function WorkspaceSideNav({
  activeSection,
  projects,
  activeProjectId,
  capabilities,
  onSelectSection,
  onNewProject,
  onSwitchProject,
  onRenameProject,
  onDeleteProject,
  onOpenSettings,
  onRequireLogin,
}: WorkspaceSideNavProps) {
  const hasEnabledOAuth = capabilities.oauthProviders.some((p) => p.enabled);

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
      <SideNavSection title="工作区" isHeaderHidden>
        <SideNavItem label="新建项目" icon={PlusIcon} onClick={onNewProject} />
        <SideNavItem
          label="正文与热力图"
          icon={DocumentTextIcon}
          isSelected={activeSection === 'article'}
          onClick={() => onSelectSection('article')}
        />
        <SideNavItem
          label="版本对比"
          icon={ArrowsRightLeftIcon}
          isSelected={activeSection === 'diff'}
          onClick={() => onSelectSection('diff')}
        />
        <SideNavItem
          label="修改历史"
          icon={ClockIcon}
          isSelected={activeSection === 'history'}
          onClick={() => onSelectSection('history')}
        />
        <SideNavItem
          label="收敛趋势"
          icon={ChartBarIcon}
          isSelected={activeSection === 'diagnostics'}
          onClick={() => onSelectSection('diagnostics')}
        />
      </SideNavSection>

      <Divider />

      <SideNavSection title="项目列表" isHeaderHidden>
        <SideNavItem
          label={`我的项目 (${projects.length})`}
          icon={FolderIcon}
          collapsible={{ defaultIsCollapsed: false }}
        >
          <VStack gap={0.5}>
            {projects.map((proj) => (
              <ProjectNavItem
                key={proj.id}
                project={proj}
                isSelected={proj.id === activeProjectId}
                onSelect={() => onSwitchProject(proj.id)}
                onRename={() => onRenameProject(proj)}
                onDelete={() => onDeleteProject(proj.id)}
              />
            ))}
          </VStack>
        </SideNavItem>
      </SideNavSection>
    </SideNav>
  );
}
