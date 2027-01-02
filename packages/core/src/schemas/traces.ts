import { z } from 'zod';
import {
  AlignedParagraphSchema,
  AlignedWindowSchema,
  FidelityDiffSchema,
  InkwashPolicyConfigSchema,
  ScanSummarySchema,
} from './inkwash.js';
import { RevisionActorSchema } from './vcs.js';

export const TraceUploadModeSchema = z.enum(['off', 'admin_only', 'all_users']);
export type TraceUploadMode = z.infer<typeof TraceUploadModeSchema>;

export const TRACE_UPLOAD_MODE_LABELS: Record<TraceUploadMode, string> = {
  off: '关闭（全员隐藏）',
  admin_only: '仅管理员可用（推荐）',
  all_users: '所有登录用户可用',
};

export const TraceVerdictSchema = z.enum([
  'unresolved_internal',
  'internal_green_external_fail',
  'dual_green_good',
  'slow_or_stalled',
  'fidelity_issue',
  'other',
]);
export type TraceVerdict = z.infer<typeof TraceVerdictSchema>;

export const TRACE_VERDICT_LABELS: Record<TraceVerdict, string> = {
  unresolved_internal: '仍未过内部检测',
  internal_green_external_fail: '内部已绿但朱雀未过',
  dual_green_good: '双绿满意（正样本）',
  slow_or_stalled: '耗时过长 / 反复卡死',
  fidelity_issue: '保真 / 文风受损',
  other: '其他观察记录',
};

export const TRACE_PRESET_TAGS = [
  '密集对白改不动',
  '设定/说明文顽固',
  '心理/环境长段顽固',
  '反复保真打回',
  '引号/人称失真',
  '修保真后AI味复发',
  '局部精修停滞',
  '助手多轮耗时久',
  '朱雀与内部检测分歧',
] as const;

export const TraceRevisionEntrySchema = z.object({
  id: z.string().min(1).max(80),
  shortHash: z.string().min(1).max(16),
  parentId: z.string().nullable(),
  branch: z.string().min(1).max(64),
  isOnMainLine: z.boolean(),
  actor: RevisionActorSchema,
  message: z.string().max(300),
  content: z.string().max(60000),
  charCount: z.number().int().min(0),
  paragraphCount: z.number().int().min(0),
  linkedTurnId: z.string().nullable().default(null),
  scanSummary: ScanSummarySchema.nullable().default(null),
  scanWindows: z.array(AlignedWindowSchema).max(200).default([]),
  scanParagraphs: z.array(AlignedParagraphSchema).max(200).default([]),
  fidelityDiff: FidelityDiffSchema.nullable().default(null),
  similarityFromParent: z.number().nullable().default(null),
  warnings: z.array(z.string().max(500)).max(30).default([]),
  createdAt: z.string(),
});
export type TraceRevisionEntry = z.infer<typeof TraceRevisionEntrySchema>;

export const TraceToolCallEntrySchema = z.object({
  id: z.string().max(80),
  name: z.string().max(64),
  argsPreview: z.string().max(8000).default(''),
  status: z.string().max(32),
  summary: z.string().max(400).optional(),
  error: z.string().max(600).optional(),
  createdRevisionId: z.string().nullable().optional(),
  durationMs: z.number().int().min(0).optional(),
  startedAt: z.number().optional(),
  completedAt: z.number().optional(),
});
export type TraceToolCallEntry = z.infer<typeof TraceToolCallEntrySchema>;

export const TraceChatTurnEntrySchema = z.object({
  id: z.string().max(80),
  role: z.enum(['user', 'assistant', 'system']),
  content: z.string().max(8000),
  toolCalls: z.array(TraceToolCallEntrySchema).max(60).default([]),
  linkedRevisionIds: z.array(z.string().max(80)).max(60).default([]),
  inputTokens: z.number().int().min(0).optional(),
  outputTokens: z.number().int().min(0).optional(),
  cachedInputTokens: z.number().int().min(0).optional(),
  cacheCreationInputTokens: z.number().int().min(0).optional(),
  error: z.string().max(600).optional(),
  createdAt: z.string(),
});
export type TraceChatTurnEntry = z.infer<typeof TraceChatTurnEntrySchema>;

export const EditTraceStatsSchema = z.object({
  revisionCount: z.number().int().min(0),
  mainLineCount: z.number().int().min(0),
  sideBranchCount: z.number().int().min(0),
  turnCount: z.number().int().min(0),
  toolCallCount: z.number().int().min(0),
  durationSec: z.number().int().min(0),
  totalToolDurationMs: z.number().int().min(0).default(0),
  totalInputTokens: z.number().int().min(0).default(0),
  totalOutputTokens: z.number().int().min(0).default(0),
  totalCachedInputTokens: z.number().int().min(0).default(0),
  totalCacheCreationInputTokens: z.number().int().min(0).default(0),
  actorCounts: z.record(z.string(), z.number().int().min(0)).default({}),
  toolCounts: z.record(z.string(), z.number().int().min(0)).default({}),
  initialChars: z.number().int().min(0).default(0),
  finalChars: z.number().int().min(0).default(0),
  initialParagraphs: z.number().int().min(0).default(0),
  finalParagraphs: z.number().int().min(0).default(0),
  initialSegAi: z.number().min(0).max(1).nullable().default(null),
  finalSegAi: z.number().min(0).max(1).nullable().default(null),
  initialWinMax: z.number().min(0).max(1).nullable().default(null),
  finalWinMax: z.number().min(0).max(1).nullable().default(null),
});
export type EditTraceStats = z.infer<typeof EditTraceStatsSchema>;

export const EditTraceCreatePayloadSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  projectId: z.string().min(1).max(120),
  projectTitle: z.string().trim().min(1).max(160),
  headRevisionId: z.string().min(1).max(80),
  modelId: z.string().max(64).nullable().default(null),
  assistantModel: z.string().max(120).nullable().default(null),
  policy: InkwashPolicyConfigSchema,
  knownEntities: z.array(z.string().max(80)).max(200).default([]),
  verdict: TraceVerdictSchema.default('other'),
  zhuqueResult: z.string().trim().max(200).default(''),
  tags: z.array(z.string().trim().min(1).max(40)).max(16).default([]),
  note: z.string().trim().max(2000).default(''),
  includeSideBranches: z.boolean().default(true),
  includeChatTurns: z.boolean().default(true),
  stats: EditTraceStatsSchema,
  revisions: z.array(TraceRevisionEntrySchema).min(1).max(80),
  chatTurns: z.array(TraceChatTurnEntrySchema).max(120).default([]),
});
export type EditTraceCreatePayload = z.infer<typeof EditTraceCreatePayloadSchema>;

export const EditTraceUploadResponseSchema = z.object({
  id: z.string(),
  createdAt: z.string(),
  payloadBytes: z.number().int().min(0),
});
export type EditTraceUploadResponse = z.infer<typeof EditTraceUploadResponseSchema>;

export const EditTraceSummaryItemSchema = z.object({
  id: z.string(),
  userId: z.string().nullable().default(null),
  userName: z.string().nullable().default(null),
  userEmail: z.string().nullable().default(null),
  projectTitle: z.string(),
  modelId: z.string().nullable().default(null),
  verdict: TraceVerdictSchema,
  zhuqueResult: z.string().default(''),
  tags: z.array(z.string()).default([]),
  note: z.string().default(''),
  revisionCount: z.number().int().min(0),
  turnCount: z.number().int().min(0),
  durationSec: z.number().int().min(0),
  initialSegAi: z.number().nullable().default(null),
  finalSegAi: z.number().nullable().default(null),
  initialWinMax: z.number().nullable().default(null),
  finalWinMax: z.number().nullable().default(null),
  payloadBytes: z.number().int().min(0),
  createdAt: z.string(),
});
export type EditTraceSummaryItem = z.infer<typeof EditTraceSummaryItemSchema>;

export const EditTraceDetailSchema = EditTraceSummaryItemSchema.extend({
  payload: EditTraceCreatePayloadSchema,
});
export type EditTraceDetail = z.infer<typeof EditTraceDetailSchema>;
