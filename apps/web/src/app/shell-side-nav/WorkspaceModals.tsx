import type { ReactNode } from 'react';
import { Drawer } from '@astryxdesign/core/Drawer';
import type {
  AgentExecutionMode,
  GatewayCapabilities,
  InkwashPolicyConfig,
  ProjectMeta,
  ProviderProfile,
  WorkspaceProject,
} from '@inkwash/core';
import type { LocalFsPermissionStatus } from '../../features/workspace/hooks/useLocalFsBridge';
import type { AutoRescanPrefs } from '../../features/workspace/hooks/useWorkspaceStore';
import {
  NewProjectDialog,
  type NewProjectDialogProps,
} from '../../features/workspace/components/NewProjectDialog';
import type { PersonalConsoleView } from '../../features/admin/UserConsoleSections';
import BusinessSettingsDialog from '../settings-dialog/page';
import type { SettingsPanelId } from '../settings-dialog/registry';
import { RenameProjectDialog } from './RenameProjectDialog';

export interface WorkspaceModalsProps {
  isFolderProject: boolean;
  isTreeDrawerOpen: boolean;
  onTreeDrawerOpenChange: (open: boolean) => void;
  renderFileTree: () => ReactNode;

  isSettingsOpen: boolean;
  settingsPanel: SettingsPanelId;
  onSettingsOpenChange: (open: boolean) => void;
  activeMeta: ProjectMeta;
  activeDoc: WorkspaceProject | null;
  fsPermission: LocalFsPermissionStatus;
  hasWorkspaceDir: boolean;
  executionMode: AgentExecutionMode;
  maxLoopSteps: number;
  autoRescan: AutoRescanPrefs;
  profiles: ProviderProfile[];
  activeProfileId: string;
  themeMode: 'light' | 'dark' | 'system';
  isInspectorOpen: boolean;
  capabilities: GatewayCapabilities;
  selectedInkwashModelId?: string;
  onChangeSelectedInkwashModelId: (modelId: string) => void;
  onCapabilitiesRefresh: () => Promise<void>;
  onSaveProfiles: (profiles: ProviderProfile[], activeProfileId: string) => void;
  onChangePolicy: (next: InkwashPolicyConfig, scope: 'project' | 'file') => void;
  onResetFilePolicyOverride: () => void;
  onChangeExecutionMode: (mode: AgentExecutionMode) => void;
  onChangeMaxLoopSteps: (steps: number) => void;
  onChangeAutoRescan: (next: AutoRescanPrefs) => void;
  onUpdateProjectMeta: (patch: Partial<ProjectMeta>) => Promise<void>;
  onGrantFsPermission: () => Promise<void>;
  onAttachCompanionDir: () => Promise<void>;
  onUpdateEntities: (entities: string[], scope: 'project' | 'file') => void;
  onChangeThemeMode: (mode: 'light' | 'dark' | 'system') => void;
  onToggleChatOpen: (open: boolean) => void;
  onRequireLogin: () => void;
  onLogout: () => void;
  onNavigatePersonalView: (view: PersonalConsoleView) => void;

  isNewProjectOpen: boolean;
  onNewProjectOpenChange: (open: boolean) => void;
  onCreateManualProject: NewProjectDialogProps['onCreateManualProject'];
  onCreateLinkedFile: NewProjectDialogProps['onCreateLinkedFile'];
  onCreateLinkedFolder: NewProjectDialogProps['onCreateLinkedFolder'];

  renamingProject: { id: string; title: string } | null;
  onCloseRename: () => void;
  onConfirmRename: (id: string, title: string) => void;
}

export function WorkspaceModals(props: WorkspaceModalsProps) {
  return (
    <>
      {props.isFolderProject && (
        <Drawer
          isOpen={props.isTreeDrawerOpen}
          onOpenChange={props.onTreeDrawerOpenChange}
          side="start"
          width={280}
          padding={0}
          label="项目文件目录"
        >
          {props.renderFileTree()}
        </Drawer>
      )}

      {props.isSettingsOpen && (
        <BusinessSettingsDialog
          isOpen={props.isSettingsOpen}
          initialPanel={props.settingsPanel}
          onOpenChange={props.onSettingsOpenChange}
          projectMeta={props.activeMeta}
          activeDocument={props.activeDoc}
          fsPermission={props.fsPermission}
          hasWorkspaceDir={props.hasWorkspaceDir}
          executionMode={props.executionMode}
          maxLoopSteps={props.maxLoopSteps}
          autoRescan={props.autoRescan}
          profiles={props.profiles}
          activeProfileId={props.activeProfileId}
          themeMode={props.themeMode}
          isChatOpen={props.isInspectorOpen}
          capabilities={props.capabilities}
          selectedInkwashModelId={props.selectedInkwashModelId}
          onChangeSelectedInkwashModelId={props.onChangeSelectedInkwashModelId}
          onCapabilitiesRefresh={props.onCapabilitiesRefresh}
          onSaveProfiles={props.onSaveProfiles}
          onChangePolicy={props.onChangePolicy}
          onResetFilePolicyOverride={props.onResetFilePolicyOverride}
          onChangeExecutionMode={props.onChangeExecutionMode}
          onChangeMaxLoopSteps={props.onChangeMaxLoopSteps}
          onChangeAutoRescan={props.onChangeAutoRescan}
          onUpdateProjectMeta={props.onUpdateProjectMeta}
          onGrantFsPermission={props.onGrantFsPermission}
          onAttachCompanionDir={props.onAttachCompanionDir}
          onUpdateEntities={props.onUpdateEntities}
          onChangeThemeMode={props.onChangeThemeMode}
          onToggleChatOpen={props.onToggleChatOpen}
          onRequireLogin={props.onRequireLogin}
          onLogout={props.onLogout}
          onNavigatePersonalView={props.onNavigatePersonalView}
        />
      )}

      {props.isNewProjectOpen && (
        <NewProjectDialog
          isOpen={props.isNewProjectOpen}
          onOpenChange={props.onNewProjectOpenChange}
          onCreateManualProject={props.onCreateManualProject}
          onCreateLinkedFile={props.onCreateLinkedFile}
          onCreateLinkedFolder={props.onCreateLinkedFolder}
        />
      )}

      {props.renamingProject && (
        <RenameProjectDialog
          project={props.renamingProject}
          onClose={props.onCloseRename}
          onConfirm={props.onConfirmRename}
        />
      )}
    </>
  );
}
