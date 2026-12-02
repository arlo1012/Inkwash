import { z } from 'zod';
import { DocumentNoteSchema } from './annotations.js';
import {
  InkwashModeSchema,
  InkwashPolicyConfigSchema,
  FidelityDiffSchema,
  ScanReportSchema,
  TargetLevelSchema,
} from './inkwash.js';

export const RevisionActorSchema = z.enum([
  'user',
  'format',
  'agent-self-fix',
  'agent-trim',
  'agent-verify',
  'engine-rewrite',
  'engine-patch',
  'hunk-revert',
  'disk-sync',
  'import',
]);
export type RevisionActor = z.infer<typeof RevisionActorSchema>;

export const ProjectSourceTypeSchema = z.enum(['manual', 'file', 'folder']);
export type ProjectSourceType = z.infer<typeof ProjectSourceTypeSchema>;

export const DiskSyncWriteModeSchema = z.enum(['manual', 'auto']);
export type DiskSyncWriteMode = z.infer<typeof DiskSyncWriteModeSchema>;

export const RevisionNodeSchema = z.object({
  id: z.string().min(1),
  shortHash: z.string().min(4).max(12),
  parentId: z.string().nullable(),
  branch: z.string().min(1),
  actor: RevisionActorSchema,
  message: z.string().min(1).max(300),
  content: z.string(),
  charCount: z.number().int().min(0),
  paragraphCount: z.number().int().min(0),
  modeSnapshot: z
    .preprocess(
      (raw) => {
        if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
          const obj = raw as Record<string, unknown>;
          if (obj.inkwashMode === undefined && obj.deaiMode !== undefined) {
            return { ...obj, inkwashMode: obj.deaiMode };
          }
        }
        return raw;
      },
      z.object({
        inkwashMode: InkwashModeSchema,
        targetLevel: TargetLevelSchema,
        attempt: z.number().int().min(0).default(0),
      }),
    )
    .optional(),
  linkedTurnId: z.string().nullable().default(null),
  scanReport: ScanReportSchema.nullable().default(null),
  fidelityDiff: FidelityDiffSchema.nullable().default(null),
  similarityFromParent: z.number().nullable().default(null),
  warnings: z.array(z.string()).default([]),
  createdAt: z.string(),
});
export type RevisionNode = z.infer<typeof RevisionNodeSchema>;

export const BranchRefSchema = z.object({
  name: z.string().min(1).max(60),
  headRevisionId: z.string().min(1),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type BranchRef = z.infer<typeof BranchRefSchema>;

export const SafeEntityNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[^\p{Cc}`<>]+$/u, '专名不能包含换行、控制字符、反引号或尖括号');

export const SafeHiddenDirNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine(
    (name) => name !== '.' && name !== '..' && !name.includes('..') && !/[/\\\p{Cc}]/u.test(name),
    '隐藏工作区目录名不能包含路径分隔符、控制字符或 ..',
  );

export const WorkspaceProjectSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1).max(160),
  projectId: z.string().optional(),
  relativePath: z.string().nullable().optional(),
  currentBranch: z.string().min(1),
  headRevisionId: z.string().min(1),
  branches: z.array(BranchRefSchema),
  revisions: z.record(z.string(), RevisionNodeSchema),
  policy: InkwashPolicyConfigSchema,
  hasPolicyOverride: z.boolean().default(false),
  knownEntities: z.array(SafeEntityNameSchema).default([]),
  fileEntities: z.array(SafeEntityNameSchema).default([]),
  notes: z.array(DocumentNoteSchema).default([]),
  lastSyncedContentHash: z.string().nullable().optional(),
  lastSyncedAt: z.string().nullable().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type WorkspaceProject = z.infer<typeof WorkspaceProjectSchema>;

export const ProjectMetaSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1).max(120),
  sourceType: ProjectSourceTypeSchema.default('manual'),
  sourceLabel: z.string().optional(),
  allowedExtensions: z.array(z.string()).default(['.md', '.txt']),
  useHiddenWorkspace: z.boolean().default(false),
  hiddenWorkspaceDirName: SafeHiddenDirNameSchema.default('.inkwash'),
  syncWriteMode: DiskSyncWriteModeSchema.default('manual'),
  defaultPolicy: InkwashPolicyConfigSchema,
  sharedEntities: z.array(SafeEntityNameSchema).default([]),
  activeFilePath: z.string().nullable().default(null),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ProjectMeta = z.infer<typeof ProjectMetaSchema>;

export const HiddenWorkspaceConfigSchema = z.object({
  schemaVersion: z.literal(1),
  updatedAt: z.string(),
  allowedExtensions: z.array(z.string()).default(['.md', '.txt']),
  syncWriteMode: DiskSyncWriteModeSchema.default('manual'),
  defaultPolicy: InkwashPolicyConfigSchema,
  sharedEntities: z.array(SafeEntityNameSchema).default([]),
});
export type HiddenWorkspaceConfig = z.infer<typeof HiddenWorkspaceConfigSchema>;

export const ExportBundleV1Schema = z.object({
  schemaVersion: z.literal(1),
  exportedAt: z.string(),
  project: WorkspaceProjectSchema,
});
export type ExportBundleV1 = z.infer<typeof ExportBundleV1Schema>;
