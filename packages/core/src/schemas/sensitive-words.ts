import { z } from 'zod';

export const SensitiveWordCategorySchema = z.enum([
  'politics',
  'violence',
  'porn',
  'ads',
  'general',
  'custom',
]);
export type SensitiveWordCategory = z.infer<typeof SensitiveWordCategorySchema>;

export const SensitiveWordSeveritySchema = z.enum(['block', 'warn']);
export type SensitiveWordSeverity = z.infer<typeof SensitiveWordSeveritySchema>;

export const SensitiveWordActionSchema = z.enum(['block', 'warn']);
export type SensitiveWordAction = z.infer<typeof SensitiveWordActionSchema>;

export const SensitiveWordItemSchema = z.object({
  id: z.number().int(),
  word: z.string(),
  category: SensitiveWordCategorySchema,
  severity: SensitiveWordSeveritySchema,
  source: z.string(),
  enabled: z.boolean(),
  note: z.string().default(''),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type SensitiveWordItem = z.infer<typeof SensitiveWordItemSchema>;

export const SensitiveWordCreateSchema = z.object({
  word: z.string().trim().min(2, '敏感词至少需要 2 个字符').max(64, '敏感词最多 64 个字符'),
  category: SensitiveWordCategorySchema.default('custom'),
  severity: SensitiveWordSeveritySchema.default('block'),
  enabled: z.boolean().default(true),
  note: z.string().trim().max(200).default(''),
});
export type SensitiveWordCreate = z.infer<typeof SensitiveWordCreateSchema>;

export const SensitiveWordUpdateSchema = z.object({
  word: z
    .string()
    .trim()
    .min(2, '敏感词至少需要 2 个字符')
    .max(64, '敏感词最多 64 个字符')
    .optional(),
  category: SensitiveWordCategorySchema.optional(),
  severity: SensitiveWordSeveritySchema.optional(),
  enabled: z.boolean().optional(),
  note: z.string().trim().max(200).optional(),
});
export type SensitiveWordUpdate = z.infer<typeof SensitiveWordUpdateSchema>;

export const SensitiveWordImportSchema = z.object({
  words: z.array(z.string().trim().min(1).max(64)).min(1).max(5000),
  category: SensitiveWordCategorySchema.default('custom'),
  severity: SensitiveWordSeveritySchema.default('block'),
  source: z.string().trim().min(1).max(80).default('import'),
});
export type SensitiveWordImport = z.infer<typeof SensitiveWordImportSchema>;

export const SensitiveWordPolicySchema = z.object({
  enabled: z.boolean().default(true),
  enforceOnScan: z.boolean().default(true),
  enforceOnRewrite: z.boolean().default(true),
  action: SensitiveWordActionSchema.default('block'),
  ignoreSpaces: z.boolean().default(true),
});
export type SensitiveWordPolicy = z.infer<typeof SensitiveWordPolicySchema>;

export const SensitiveWordCacheStatusSchema = z.object({
  cachedWordCount: z.number().int().min(0),
  version: z.number().int().min(0),
  loadedAt: z.string().nullable(),
});
export type SensitiveWordCacheStatus = z.infer<typeof SensitiveWordCacheStatusSchema>;

export const SensitiveWordStatsSchema = z.object({
  totalWords: z.number().int().min(0),
  enabledWords: z.number().int().min(0),
  byCategory: z.array(
    z.object({
      category: z.string(),
      total: z.number().int().min(0),
      enabled: z.number().int().min(0),
    }),
  ),
  cache: SensitiveWordCacheStatusSchema,
});
export type SensitiveWordStats = z.infer<typeof SensitiveWordStatsSchema>;

export const SensitiveWordMatchSchema = z.object({
  word: z.string(),
  category: z.string(),
  severity: SensitiveWordSeveritySchema,
  count: z.number().int().min(1),
  positions: z.array(z.number().int().min(0)),
});
export type SensitiveWordMatch = z.infer<typeof SensitiveWordMatchSchema>;

export const SensitiveWordCheckResultSchema = z.object({
  blocked: z.boolean(),
  hasMatches: z.boolean(),
  totalHits: z.number().int().min(0),
  matches: z.array(SensitiveWordMatchSchema),
  cacheWordCount: z.number().int().min(0),
  elapsedMs: z.number().min(0),
});
export type SensitiveWordCheckResult = z.infer<typeof SensitiveWordCheckResultSchema>;
