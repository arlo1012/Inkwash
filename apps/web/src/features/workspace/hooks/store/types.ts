import {
  commitRevision,
  computeContentFingerprint,
  computeLosslessFingerprint,
  formatArticleText,
  getHeadRevision,
  mergeKnownEntities,
  type AgentExecutionMode,
  type ProjectMeta,
  type RevisionNode,
  type WorkspaceProject,
} from '@inkwash/core';
import type { ProjectGroup } from '../../../../infra/storage/db';
import { loadReaderSettings } from '../../../reader/readerSettings';

export interface AutoRescanPrefs {
  /** After saving a hand edit (paragraph / multi-paragraph / full-document edit). */
  afterManualEdit: boolean;
  /** After an engine refine started from the document (not by the assistant). */
  afterEnginePatch: boolean;
}

export type FileScanBadge = 'clean' | 'warn' | 'unscanned';

export interface StoreNotice {
  id: number;
  message: string;
  tone: 'info' | 'warning' | 'error';
}

export interface CommitResult {
  revision: RevisionNode;
  /** Resolves true once the revision is durably stored in IndexedDB. */
  saved: Promise<boolean>;
  forkedBranch?: string;
  /** True when an additional formatted revision was automatically committed on top. */
  autoFormatted?: boolean;
}

export type AppPreferencesPatch = Partial<{
  activeProjectId: string | null;
  executionMode: AgentExecutionMode;
  maxLoopSteps: number;
  autoRescanAfterManualEdit: boolean;
  autoRescanAfterEnginePatch: boolean;
  projectGroups: ProjectGroup[];
  projectGroupMap: Record<string, string>;
  pinnedProjectIds: string[];
  selectedInkwashModelId: string;
}>;

export interface DocBinding {
  meta: ProjectMeta;
  hiddenKey: string;
}

export class DiskConflictError extends Error {
  constructor() {
    super('本地文件在外部被修改过，为避免覆盖已停止写回。请先「拉取」或「与磁盘对比」后再写回。');
    this.name = 'DiskConflictError';
  }
}

export function hiddenKeyFor(meta: ProjectMeta, relativePath: string | null | undefined): string {
  return relativePath ?? meta.sourceLabel ?? meta.id;
}

/**
 * Fingerprint comparable with a stored sync hash: new hashes are lossless, legacy ones
 * were computed after trimming / newline normalisation.
 */
export function fingerprintLike(stored: string | null | undefined, text: string): string {
  return stored && !stored.startsWith('raw1_')
    ? computeContentFingerprint(text)
    : computeLosslessFingerprint(text);
}

export function appendFormattedRevisionIfNeeded(doc: WorkspaceProject): {
  doc: WorkspaceProject;
  formatted: boolean;
} {
  if (!loadReaderSettings().autoFormatText) return { doc, formatted: false };
  const head = getHeadRevision(doc);
  const formatted = formatArticleText(head.content);
  if (!formatted || formatted === head.content) return { doc, formatted: false };
  const next = commitRevision(doc, {
    content: formatted,
    actor: 'format',
    message: '格式化文本',
  });
  return { doc: next.project, formatted: true };
}

export function applyEffectiveProjectDefaults(
  doc: WorkspaceProject,
  meta: ProjectMeta,
): WorkspaceProject {
  return {
    ...doc,
    policy: doc.hasPolicyOverride ? doc.policy : meta.defaultPolicy,
    knownEntities: mergeKnownEntities(meta.sharedEntities, doc.fileEntities),
  };
}
