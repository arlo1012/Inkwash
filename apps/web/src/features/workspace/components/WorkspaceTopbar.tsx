import type { ReactNode } from 'react';
import { FolderOpenIcon, SparklesIcon } from '@heroicons/react/24/outline';
import { HStack } from '@astryxdesign/core/Layout';
import { Toolbar } from '@astryxdesign/core/Toolbar';
import type { WorkspaceSection } from '../../../app/shell-side-nav/WorkspaceSideNav';
import { WorkspaceViewSwitcher } from './WorkspaceViewSwitcher';

export interface WorkspaceTopbarProps {
  label: string;
  title: string;
  activeSection: WorkspaceSection;
  onSelectSection: (section: WorkspaceSection) => void;
  isFolderProject: boolean;
  onOpenTreeDrawer: () => void;
  meta?: ReactNode;
  diskSyncControl?: ReactNode;
  showDiskSyncSep?: boolean;
  actions?: ReactNode;
  isInspectorOpen: boolean;
  onToggleInspector: () => void;
}

/**
 * Shared 36px workspace topbar used uniformly across Article, Diff, History, and Diagnostics views.
 */
export function WorkspaceTopbar({
  label,
  title,
  activeSection,
  onSelectSection,
  isFolderProject,
  onOpenTreeDrawer,
  meta,
  diskSyncControl,
  showDiskSyncSep = false,
  actions,
  isInspectorOpen,
  onToggleInspector,
}: WorkspaceTopbarProps) {
  return (
    <Toolbar
      label={label}
      size="sm"
      className="inkwash-pane-topbar"
      startContent={
        <HStack gap={1.5} vAlign="center" style={{ minWidth: 0, flex: 1 }}>
          {isFolderProject && (
            <span className="inkwash-tree-mobile-trigger">
              <button
                type="button"
                className="inkwash-act"
                data-icon-only="true"
                aria-label="目录"
                title="打开目录"
                onClick={onOpenTreeDrawer}
              >
                <FolderOpenIcon aria-hidden />
              </button>
            </span>
          )}
          <span className="inkwash-topbar-title" title={title}>
            {title}
          </span>
          <span className="inkwash-toolbar-sep" role="separator" aria-orientation="vertical" />
          <WorkspaceViewSwitcher activeSection={activeSection} onSelectSection={onSelectSection} />
          {meta}
        </HStack>
      }
      endContent={
        <div className="inkwash-topbar-actions">
          {diskSyncControl}
          {diskSyncControl && showDiskSyncSep && (
            <span className="inkwash-toolbar-sep" role="separator" aria-orientation="vertical" />
          )}
          {actions}
          <span className="inkwash-desktop-only">
            {!isInspectorOpen && (
              <button
                type="button"
                className="inkwash-act"
                title="打开助手"
                onClick={onToggleInspector}
              >
                <SparklesIcon aria-hidden />
                <span>助手</span>
              </button>
            )}
          </span>
        </div>
      }
    />
  );
}
