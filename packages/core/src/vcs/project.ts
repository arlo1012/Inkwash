import type { InkwashPolicyConfig } from '../schemas/inkwash.js';
import type {
  DiskSyncWriteMode,
  ProjectMeta,
  ProjectSourceType,
  RevisionNode,
} from '../schemas/vcs.js';
import { parseParagraphs } from '../inkwash/paragraphs.js';
import { defaultInkwashPolicy } from '../inkwash/presets.js';
import { createId } from './dag.js';

function fnv1aHex(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/**
 * Normalizes text line endings and computes a fast deterministic fingerprint
 * for detecting unsynced edits between workspace HEAD and the local OS file.
 */
export function computeContentFingerprint(content: string): string {
  const normalized = content.replace(/\r\n/g, '\n').trim();
  return `${normalized.length}_${fnv1aHex(normalized)}`;
}

export function computeLosslessFingerprint(text: string): string {
  return `raw1_${text.length}_${fnv1aHex(text)}`;
}

/**
 * Globally unique per-document key guaranteeing strict isolation between files.
 */
export function buildDocumentKey(projectId: string, relativePath?: string | null): string {
  return relativePath ? `${projectId}::${relativePath}` : projectId;
}

/**
 * Deterministic, filesystem-safe directory slug inside `.inkwash/docs/`
 * supporting arbitrary Unicode filenames and nested subdirectories without collisions.
 */
export function hiddenDocStorageId(relativePath: string): string {
  const sourcePath = relativePath || 'default';
  const asciiSlug = sourcePath
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  const hash = fnv1aHex(sourcePath);
  return asciiSlug ? `${asciiSlug}_${hash}` : `doc_${hash}`;
}

export function normalizeExtensions(raw: string[]): string[] {
  const result: string[] = [];
  for (const item of raw) {
    const clean = item.trim().toLowerCase();
    if (!clean) continue;
    const withDot = clean.startsWith('.') ? clean : `.${clean}`;
    if (!result.includes(withDot)) result.push(withDot);
  }
  return result;
}

export function matchesAllowedExtension(fileName: string, allowedExtensions: string[]): boolean {
  if (
    !allowedExtensions.length ||
    allowedExtensions.includes('*') ||
    allowedExtensions.includes('.*')
  ) {
    return true;
  }
  const lower = fileName.toLowerCase();
  return allowedExtensions.some((ext) => {
    const norm = ext.trim().toLowerCase();
    if (!norm) return false;
    return lower.endsWith(norm.startsWith('.') ? norm : `.${norm}`);
  });
}

export function sanitizeEntityName(raw: string): string {
  return raw.replace(/[\p{Cc}`<>]+/gu, ' ').trim();
}

export function sanitizeHiddenDirName(raw?: string): string {
  const clean = raw?.trim() ?? '';
  if (
    !clean ||
    clean.length > 64 ||
    clean === '.' ||
    clean === '..' ||
    clean.includes('..') ||
    /[/\\\p{Cc}]/u.test(clean)
  ) {
    return '.inkwash';
  }
  return clean;
}

export function mergeKnownEntities(sharedEntities: string[], fileEntities: string[]): string[] {
  const merged = new Set<string>();
  for (const item of [...sharedEntities, ...fileEntities]) {
    const clean = sanitizeEntityName(item);
    if (clean.length >= 2 && clean.length <= 16) merged.add(clean);
  }
  return [...merged];
}

export function createProjectMeta(params: {
  id?: string;
  title: string;
  sourceType: ProjectSourceType;
  sourceLabel?: string;
  allowedExtensions?: string[];
  useHiddenWorkspace?: boolean;
  hiddenWorkspaceDirName?: string;
  syncWriteMode?: DiskSyncWriteMode;
  defaultPolicy?: InkwashPolicyConfig;
  sharedEntities?: string[];
  activeFilePath?: string | null;
}): ProjectMeta {
  const now = new Date().toISOString();
  return {
    id: params.id ?? createId('proj'),
    // File identity remains in sourceLabel / activeFilePath, independently of this display title.
    title:
      params.title
        .trim()
        .slice(0, 120)
        .replace(/[\uD800-\uDBFF]$/u, '') || '未命名项目',
    sourceType: params.sourceType,
    ...(params.sourceLabel ? { sourceLabel: params.sourceLabel } : {}),
    allowedExtensions: normalizeExtensions(params.allowedExtensions ?? ['.md', '.txt']),
    useHiddenWorkspace: params.useHiddenWorkspace ?? false,
    hiddenWorkspaceDirName: sanitizeHiddenDirName(params.hiddenWorkspaceDirName),
    syncWriteMode: params.syncWriteMode ?? 'manual',
    defaultPolicy: params.defaultPolicy ?? defaultInkwashPolicy('all-green', 'engine-auto'),
    sharedEntities: (params.sharedEntities ?? [])
      .map((item) => sanitizeEntityName(item).slice(0, 80))
      .filter(Boolean),
    activeFilePath: params.activeFilePath ?? null,
    createdAt: now,
    updatedAt: now,
  };
}

export const DISK_VIRTUAL_REVISION_ID = '__disk_working_file__';

/**
 * Builds an ephemeral RevisionNode from the live disk file content so the standard
 * Chinese char-level diff engine can compare Working Disk ↔ Workspace HEAD directly.
 */
export function createVirtualDiskRevision(
  content: string,
  label = '本地磁盘当前文件',
): RevisionNode {
  const normalized = content;
  const paragraphs = parseParagraphs(normalized);
  return {
    id: DISK_VIRTUAL_REVISION_ID,
    shortHash: 'DISK',
    parentId: null,
    branch: 'local-disk',
    actor: 'disk-sync',
    message: label,
    content: normalized,
    charCount: normalized.length,
    paragraphCount: paragraphs.length,
    linkedTurnId: null,
    scanReport: null,
    fidelityDiff: null,
    similarityFromParent: null,
    warnings: [],
    createdAt: new Date().toISOString(),
  };
}
