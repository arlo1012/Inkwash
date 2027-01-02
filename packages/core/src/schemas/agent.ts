import { z } from 'zod';
import { ParagraphRangeSchema } from './inkwash.js';

export const AgentExecutionModeSchema = z.enum(['auto', 'step']);
export type AgentExecutionMode = z.infer<typeof AgentExecutionModeSchema>;

export const AgentToolNameSchema = z.enum([
  'get_article_state',
  'scan_article',
  'replace_snippets',
  'patch_paragraphs',
  'revert_paragraphs',
  'replace_article',
  'run_inkwash_rewrite',
  'run_inkwash_patch',
]);
export type AgentToolName = z.infer<typeof AgentToolNameSchema>;

export const GetArticleStateArgsSchema = z.object({
  fromParagraph: z.number().int().min(1).optional(),
  toParagraph: z.number().int().min(1).optional(),
  paragraphs: z.array(z.number().int().min(1)).min(1).max(30).optional(),
  queries: z.array(z.string().min(1).max(80)).min(1).max(8).optional(),
  contextParagraphs: z.number().int().min(0).max(2).optional(),
  source: z.enum(['current', 'pre_engine']).default('current'),
});
export type GetArticleStateArgs = z.infer<typeof GetArticleStateArgsSchema>;

export const ScanArticleArgsSchema = z.object({
  attempt: z.number().int().min(0).max(10).optional(),
  includeParagraphs: z.boolean().default(true),
  reason: z.string().max(160).optional(),
});
export type ScanArticleArgs = z.infer<typeof ScanArticleArgsSchema>;

export const SnippetEditItemSchema = z.object({
  paragraph: z.number().int().min(1),
  oldText: z.string().min(1, '待替换片段 oldText 不能为空'),
  newText: z.string(),
});
export type SnippetEditItem = z.infer<typeof SnippetEditItemSchema>;

export const ReplaceSnippetsArgsSchema = z.object({
  edits: z.array(SnippetEditItemSchema).min(1).max(40),
  summary: z.string().min(1).max(200),
  kind: z.enum(['verify-fix', 'self-fix', 'trim']).default('verify-fix'),
});
export type ReplaceSnippetsArgs = z.infer<typeof ReplaceSnippetsArgsSchema>;

export const ParagraphPatchItemSchema = z
  .object({
    from: z.number().int().min(1),
    to: z.number().int().min(1).optional(),
    newText: z
      .string()
      .min(1)
      .refine((text) => text.trim().length > 0, {
        message: '修改内容不能为空或仅包含空白',
      }),
  })
  .refine((v) => v.to === undefined || v.to >= v.from, {
    message: 'to must be >= from',
  });
export type ParagraphPatchItem = z.infer<typeof ParagraphPatchItemSchema>;

export const PatchParagraphsArgsSchema = z.object({
  patches: z.array(ParagraphPatchItemSchema).min(1).max(30),
  summary: z.string().min(1).max(200),
  kind: z.enum(['self-fix', 'verify-fix', 'trim']).default('self-fix'),
  allowGreenRewrite: z.boolean().default(false),
});
export type PatchParagraphsArgs = z.infer<typeof PatchParagraphsArgsSchema>;

export const RevertParagraphsArgsSchema = z.object({
  paragraphs: z.array(z.number().int().min(1)).min(1).max(30),
  targetRevisionId: z.string().min(1).max(80).optional(),
  summary: z.string().min(1).max(200),
});
export type RevertParagraphsArgs = z.infer<typeof RevertParagraphsArgsSchema>;

export const ReplaceArticleArgsSchema = z.object({
  content: z
    .string()
    .min(10)
    .max(30000)
    .refine((text) => text.trim().length > 0, {
      message: '正文不能为空或仅包含空白',
    }),
  summary: z.string().min(1).max(200),
  kind: z.enum(['trim', 'self-fix', 'verify-fix']).default('trim'),
});
export type ReplaceArticleArgs = z.infer<typeof ReplaceArticleArgsSchema>;

export const RunInkwashRewriteArgsSchema = z.object({
  range: ParagraphRangeSchema.optional(),
  force: z.boolean().default(false),
  surgicalMaxRounds: z.number().int().min(1).max(5).optional(),
  advisoryNotes: z.string().max(1200).optional(),
  reason: z.string().max(200).optional(),
});
export type RunInkwashRewriteArgs = z.infer<typeof RunInkwashRewriteArgsSchema>;

export const RunInkwashPatchSegmentSchema = ParagraphRangeSchema.and(
  z.object({
    repairNotes: z.string().max(800).optional(),
    advisoryNotes: z.string().max(1200).optional(),
    sourceReference: z.string().max(4000).optional(),
  }),
);
export type RunInkwashPatchSegment = z.infer<typeof RunInkwashPatchSegmentSchema>;

export const RunInkwashPatchArgsSchema = z.object({
  segments: z.array(RunInkwashPatchSegmentSchema).min(1).max(12),
  aggressive: z.boolean().default(true),
  bestOf: z.number().int().min(1).max(4).optional(),
  reason: z.string().max(200).optional(),
});
export type RunInkwashPatchArgs = z.infer<typeof RunInkwashPatchArgsSchema>;

export const ToolCallRecordSchema = z.object({
  id: z.string(),
  name: AgentToolNameSchema,
  argsJson: z.string(),
  status: z.enum(['pending', 'awaiting_approval', 'running', 'succeeded', 'rejected', 'failed']),
  summary: z.string().optional(),
  resultJson: z.string().optional(),
  createdRevisionId: z.string().nullable().optional(),
  error: z.string().optional(),
  durationMs: z.number().int().optional(),
  startedAt: z.number().optional(),
  completedAt: z.number().optional(),
});
export type ToolCallRecord = z.infer<typeof ToolCallRecordSchema>;

export const ChatTurnPartSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('reasoning'),
    id: z.string().optional(),
    text: z.string(),
    startedAt: z.number().optional(),
    completedAt: z.number().optional(),
  }),
  z.object({
    type: z.literal('text'),
    id: z.string().optional(),
    text: z.string(),
  }),
  z.object({
    type: z.literal('tool-call'),
    toolCallId: z.string(),
  }),
]);
export type ChatTurnPart = z.infer<typeof ChatTurnPartSchema>;

export const ChatTurnSchema = z.object({
  id: z.string(),
  role: z.enum(['user', 'assistant', 'system']),
  content: z.string(),
  reasoning: z.string().optional(),
  parts: z.array(ChatTurnPartSchema).optional(),
  toolCalls: z.array(ToolCallRecordSchema).default([]),
  linkedRevisionIds: z.array(z.string()).default([]),
  usage: z
    .object({
      inputTokens: z.number().int().optional(),
      outputTokens: z.number().int().optional(),
      cachedInputTokens: z.number().int().optional(),
      cacheCreationInputTokens: z.number().int().optional(),
    })
    .optional(),
  error: z.string().optional(),
  createdAt: z.string(),
});
export type ChatTurn = z.infer<typeof ChatTurnSchema>;
