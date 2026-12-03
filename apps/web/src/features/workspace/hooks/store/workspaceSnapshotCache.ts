import type { AgentExecutionMode, ProjectMeta, WorkspaceProject } from '@inkwash/core';
import type { ProjectGroup } from '../../../../infra/storage/db';
import type { ChatBook } from '../../../chat/chatThreads';
import type { AutoRescanPrefs, DocBinding, FileScanBadge } from './types';

export interface WorkspaceStoreSnapshot {
  hydrated: boolean;
  projectMetas: ProjectMeta[];
  activeMeta: ProjectMeta | null;
  activeDocument: WorkspaceProject | null;
  fileBadges: Record<string, FileScanBadge>;
  chatDocKey: string | null;
  chatBook: ChatBook;
  bookByDoc: Map<string, ChatBook>;
  compareBaseId: string;
  compareTargetId: string;
  executionMode: AgentExecutionMode;
  maxLoopSteps: number;
  autoRescan: AutoRescanPrefs;
  selectedInkwashModelId: string | undefined;
  projectGroups: ProjectGroup[];
  projectGroupMap: Record<string, string>;
  pinnedProjectIds: string[];
  knownVersions: Map<string, string>;
  docBindings: Map<string, DocBinding>;
}

let cachedSnapshot: WorkspaceStoreSnapshot | null = null;

export function getWorkspaceSnapshot(): WorkspaceStoreSnapshot | null {
  return cachedSnapshot;
}

export function setWorkspaceSnapshot(next: WorkspaceStoreSnapshot): void {
  cachedSnapshot = next;
}

export function clearWorkspaceSnapshotCache(): void {
  cachedSnapshot = null;
}
