import { useEffect, useId, useState } from 'react';
import { Tab, TabList } from '@astryxdesign/core/TabList';
import { Dialog } from '@astryxdesign/core/Dialog';
import { Divider } from '@astryxdesign/core/Divider';
import { HStack } from '@astryxdesign/core/HStack';
import { useMediaQuery } from '@astryxdesign/core/hooks';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { Layout, LayoutContent } from '@astryxdesign/core/Layout';
import { SideNav, SideNavItem, SideNavSection } from '@astryxdesign/core/SideNav';
import { StackItem } from '@astryxdesign/core/Stack';
import { Heading } from '@astryxdesign/core/Text';
import { VStack } from '@astryxdesign/core/VStack';
import type {
  AgentExecutionMode,
  InkwashPolicyConfig,
  GatewayCapabilities,
  ProjectMeta,
  ProviderProfile,
  WorkspaceProject,
} from '@inkwash/core';
import type { LocalFsPermissionStatus } from '../../features/workspace/hooks/useLocalFsBridge';
import { ALL_PANELS, findPanelConfig, PANEL_GROUPS, type SettingsPanelId } from './registry';
import {
  NARROW_VIEWPORT,
  settingsLayoutStyles,
  SettingsPanelHeading,
  settingsRowStyles,
} from './SettingsPrimitives';
import { SettingsSearchInput, SettingsSearchResults, useSettingsSearch } from './SettingsSearch';
import type { AutoRescanPrefs } from '../../features/workspace/hooks/useWorkspaceStore';
import { ProvidersPanel } from './panels/ProvidersPanel';
import { InkwashPolicyPanel } from './panels/InkwashPolicyPanel';
import { ThresholdsPanel } from './panels/ThresholdsPanel';
import { LocalSyncPanel } from './panels/LocalSyncPanel';
import { EntitiesPanel } from './panels/EntitiesPanel';
import { AppearancePanel } from './panels/AppearancePanel';
import type { PersonalConsoleView } from '../../features/admin/UserConsoleSections';
import { AccountPanel } from './panels/AccountPanel';

export interface BusinessSettingsDialogProps {
  isOpen: boolean;
  initialPanel?: SettingsPanelId;
  onOpenChange: (open: boolean) => void;
  projectMeta: ProjectMeta;
  activeDocument: WorkspaceProject | null;
  fsPermission: LocalFsPermissionStatus;
  hasWorkspaceDir: boolean;
  executionMode: AgentExecutionMode;
  maxLoopSteps: number;
  autoRescan: AutoRescanPrefs;
  profiles: ProviderProfile[];
  activeProfileId: string;
  themeMode: 'light' | 'dark' | 'system';
  isChatOpen: boolean;
  capabilities: GatewayCapabilities;
  selectedInkwashModelId?: string;
  onChangeSelectedInkwashModelId?: (modelId: string) => void;
  onCapabilitiesRefresh?: () => Promise<void>;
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
  onNavigatePersonalView?: (view: PersonalConsoleView) => void;
}

export default function BusinessSettingsDialog(props: BusinessSettingsDialogProps) {
  const { isOpen, initialPanel = 'providers', onOpenChange, projectMeta, activeDocument } = props;
  const [activePanel, setActivePanel] = useState<SettingsPanelId>(initialPanel);
  const titleId = useId();
  const isNarrow = useMediaQuery(NARROW_VIEWPORT);

  useEffect(() => {
    if (isOpen) setActivePanel(initialPanel);
  }, [initialPanel, isOpen]);

  const selectPanel = (panel: SettingsPanelId) => setActivePanel(panel);
  const search = useSettingsSearch((panel) => setActivePanel(panel));
  const closeDialog = () => onOpenChange(false);
  const activeMeta = findPanelConfig(activePanel);
  const isFolder = projectMeta.sourceType === 'folder';
  const activeFileName = activeDocument?.relativePath?.split('/').pop() ?? null;
  const effectivePolicy = activeDocument?.policy ?? projectMeta.defaultPolicy;

  const renderPanelBody = () => {
    switch (activePanel) {
      case 'providers':
        return (
          <ProvidersPanel
            profiles={props.profiles}
            activeProfileId={props.activeProfileId}
            onSaveProfiles={props.onSaveProfiles}
          />
        );
      case 'policy':
        return (
          <InkwashPolicyPanel
            isFolderProject={isFolder}
            activeFileName={activeFileName}
            projectDefaultPolicy={projectMeta.defaultPolicy}
            filePolicy={effectivePolicy}
            hasFileOverride={Boolean(activeDocument?.hasPolicyOverride)}
            executionMode={props.executionMode}
            maxLoopSteps={props.maxLoopSteps}
            autoRescan={props.autoRescan}
            models={props.capabilities.models}
            selectedModelId={props.selectedInkwashModelId}
            onChangeModelId={props.onChangeSelectedInkwashModelId}
            onChangePolicy={props.onChangePolicy}
            onResetFileOverride={props.onResetFilePolicyOverride}
            onChangeExecutionMode={props.onChangeExecutionMode}
            onChangeMaxLoopSteps={props.onChangeMaxLoopSteps}
            onChangeAutoRescan={props.onChangeAutoRescan}
          />
        );
      case 'thresholds':
        return (
          <ThresholdsPanel
            policy={effectivePolicy}
            onChangePolicy={(next) =>
              props.onChangePolicy(
                next,
                isFolder && activeDocument?.hasPolicyOverride ? 'file' : 'project',
              )
            }
          />
        );
      case 'workspace':
        return (
          <LocalSyncPanel
            projectMeta={projectMeta}
            permission={props.fsPermission}
            hasWorkspaceDir={props.hasWorkspaceDir}
            onUpdateProjectMeta={props.onUpdateProjectMeta}
            onGrantPermission={props.onGrantFsPermission}
            onAttachCompanionDir={props.onAttachCompanionDir}
          />
        );
      case 'entities':
        return (
          <EntitiesPanel
            projectTitle={projectMeta.title}
            isFolderProject={isFolder}
            activeFileName={activeFileName}
            sharedEntities={projectMeta.sharedEntities}
            fileEntities={activeDocument?.fileEntities ?? []}
            onUpdateEntities={props.onUpdateEntities}
          />
        );
      case 'appearance':
        return (
          <AppearancePanel
            themeMode={props.themeMode}
            isChatOpen={props.isChatOpen}
            onChangeThemeMode={props.onChangeThemeMode}
            onToggleChatOpen={props.onToggleChatOpen}
          />
        );
      case 'account':
        return (
          <AccountPanel
            capabilities={props.capabilities}
            onRequireLogin={() => {
              closeDialog();
              props.onRequireLogin();
            }}
            onLogout={props.onLogout}
            onCapabilitiesRefresh={props.onCapabilitiesRefresh}
            onNavigatePersonalView={props.onNavigatePersonalView}
          />
        );
    }
  };

  return (
    <Dialog
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      purpose="form"
      width={1060}
      maxHeight="min(760px, calc(100dvh - 2rem))"
      padding={0}
      aria-labelledby={titleId}
    >
      <VStack xstyle={settingsLayoutStyles.shell}>
        {isNarrow ? (
          <VStack gap={0} height="100%">
            <HStack gap={2} align="center" paddingInline={3} paddingBlock={3}>
              <StackItem size="fill">
                <Heading level={4} accessibilityLevel={1} id={titleId}>
                  业务设置
                </Heading>
              </StackItem>
              <IconButton
                label="关闭设置"
                variant="ghost"
                size="sm"
                icon={<Icon icon="close" size="sm" />}
                onClick={closeDialog}
              />
            </HStack>
            <Divider />
            <VStack paddingInline={3} paddingBlock={2}>
              <SettingsSearchInput search={search} />
            </VStack>
            {search.isActive ? (
              <VStack paddingInline={3} isScrollable>
                <SettingsSearchResults
                  results={search.results}
                  activeIndex={search.activeIndex}
                  onActiveIndexChange={search.setActiveIndex}
                  onSelect={(setting) => {
                    selectPanel(setting.panel);
                    search.setQuery('');
                  }}
                />
              </VStack>
            ) : (
              <>
                <TabList
                  size="sm"
                  value={activePanel}
                  onChange={(v) => selectPanel(v as SettingsPanelId)}
                  overflow="scroll"
                >
                  {ALL_PANELS.map((panel) => (
                    <Tab
                      key={panel.id}
                      value={panel.id}
                      label={panel.label}
                      icon={<Icon icon={panel.icon} size="sm" />}
                    />
                  ))}
                </TabList>
                <Divider />
                <StackItem size="fill">
                  <VStack
                    gap={4}
                    padding={4}
                    isScrollable
                    height="100%"
                    xstyle={settingsRowStyles.panel}
                  >
                    <SettingsPanelHeading
                      title={activeMeta.label}
                      description={activeMeta.description}
                    />
                    {renderPanelBody()}
                  </VStack>
                </StackItem>
              </>
            )}
          </VStack>
        ) : (
          <Layout
            start={
              <SideNav
                aria-label="设置分类"
                xstyle={settingsLayoutStyles.sideNav}
                header={
                  <HStack gap={2} align="center" paddingInline={2} minHeight={32}>
                    <Heading level={4} accessibilityLevel={1} id={titleId}>
                      业务设置
                    </Heading>
                  </HStack>
                }
                topContent={<SettingsSearchInput search={search} />}
              >
                {search.isActive ? (
                  <SettingsSearchResults
                    results={search.results}
                    activeIndex={search.activeIndex}
                    onActiveIndexChange={search.setActiveIndex}
                    onSelect={(setting) => {
                      selectPanel(setting.panel);
                      search.setQuery('');
                    }}
                  />
                ) : (
                  PANEL_GROUPS.map((group) => (
                    <SideNavSection
                      key={group.label}
                      title={group.label}
                      xstyle={settingsLayoutStyles.sideNavSection}
                    >
                      {group.panels.map((panel) => (
                        <SideNavItem
                          key={panel.id}
                          label={panel.label}
                          icon={<Icon icon={panel.icon} size="sm" color="primary" />}
                          isSelected={panel.id === activePanel}
                          onClick={() => selectPanel(panel.id)}
                        />
                      ))}
                    </SideNavSection>
                  ))
                )}
              </SideNav>
            }
            content={
              <LayoutContent isScrollable padding={5}>
                <HStack width="100%" justify="end" xstyle={settingsLayoutStyles.closeAnchor}>
                  <HStack xstyle={settingsLayoutStyles.closeBacking}>
                    <IconButton
                      label="关闭设置"
                      variant="ghost"
                      size="sm"
                      icon={<Icon icon="close" size="sm" />}
                      onClick={closeDialog}
                    />
                  </HStack>
                </HStack>
                <VStack gap={5} xstyle={settingsRowStyles.panel}>
                  <HStack gap={2} align="start">
                    <StackItem size="fill">
                      <SettingsPanelHeading
                        title={activeMeta.label}
                        description={activeMeta.description}
                      />
                    </StackItem>
                    <VStack aria-hidden="true" width={32} />
                  </HStack>
                  {renderPanelBody()}
                </VStack>
              </LayoutContent>
            }
          />
        )}
      </VStack>
    </Dialog>
  );
}
