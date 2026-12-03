import { z } from 'zod';

export const ModelIdSchema = z
  .string()
  .min(1)
  .max(48)
  .regex(/^[a-z0-9][a-z0-9._-]{0,47}$/, '模型 ID 只能包含小写字母、数字、点、下划线和连字符');

export const ModelAuthModeSchema = z.enum(['default', 'file', 'inline', 'none']);
export type ModelAuthMode = z.infer<typeof ModelAuthModeSchema>;

export const HttpUrlWithoutCredsSchema = z
  .string()
  .trim()
  .url('请输入合法的 HTTP/HTTPS 调度地址')
  .refine((value) => {
    try {
      const url = new URL(value);
      return (
        (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password
      );
    } catch {
      return false;
    }
  }, '调度地址必须为不含账号密码的 HTTP(S) URL');

export const PublicModelInfoSchema = z.object({
  id: ModelIdSchema,
  name: z.string().min(1).max(80),
  description: z.string().max(300).default(''),
  isDefault: z.boolean().default(false),
  supportsScan: z.boolean().default(true),
  supportsSurgical: z.boolean().default(true),
  supportsRewrite: z.boolean().default(true),
  scanCreditsPer1kTokens: z.number().int().min(0).max(100000),
  inputCreditsPer1kTokens: z.number().int().min(0).max(100000),
  outputCreditsPer1kTokens: z.number().int().min(0).max(100000),
  minChargeCredits: z.number().int().min(0).max(100000),
});
export type PublicModelInfo = z.infer<typeof PublicModelInfoSchema>;

export const ModelHealthLockStateSchema = z.enum(['cold', 'warming', 'warm', 'cooldown_error']);
export type ModelHealthLockState = z.infer<typeof ModelHealthLockStateSchema>;

export const ModelHealthStatusSchema = z.object({
  state: ModelHealthLockStateSchema,
  lastWarmAt: z.string().nullable().default(null),
  warmExpiresAt: z.string().nullable().default(null),
  cooldownUntil: z.string().nullable().default(null),
  lastError: z.string().nullable().default(null),
  warmTtlSec: z.number().int().min(0),
  healthCooldownSec: z.number().int().min(0),
});
export type ModelHealthStatus = z.infer<typeof ModelHealthStatusSchema>;

export const AdminModelConfigSchema = PublicModelInfoSchema.extend({
  upstreamBaseUrl: HttpUrlWithoutCredsSchema,
  authMode: ModelAuthModeSchema,
  apiKeyRef: z.string().max(512).nullable().default(null),
  hasInlineApiKey: z.boolean().default(false),
  enabled: z.boolean().default(true),
  sortOrder: z.number().int().min(0).max(10000).default(100),
  maxConcurrency: z.number().int().min(1).max(10000).default(1),
  scanTimeoutMs: z.number().int().min(5000).max(900000).default(300000),
  surgicalTimeoutMs: z.number().int().min(5000).max(900000).default(360000),
  rewriteTimeoutMs: z.number().int().min(10000).max(1200000).default(600000),
  warmTtlSec: z.number().int().min(0).max(86400).default(300),
  healthCooldownSec: z.number().int().min(0).max(3600).default(20),
  healthPath: z.string().trim().min(1).max(128).default('/health'),
  authHeader: z.string().trim().min(1).max(64).default('Authorization'),
  authScheme: z.string().trim().max(32).default('Bearer'),
  notes: z.string().max(300).default(''),
  healthLockState: ModelHealthStatusSchema.optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type AdminModelConfig = z.infer<typeof AdminModelConfigSchema>;

export const AdminModelUpsertSchema = z.object({
  id: ModelIdSchema.optional(),
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(300).default(''),
  upstreamBaseUrl: HttpUrlWithoutCredsSchema,
  authMode: ModelAuthModeSchema.default('default'),
  apiKeyRef: z.string().trim().max(512).nullable().optional(),
  inlineApiKey: z.string().max(2048).optional(),
  clearInlineApiKey: z.boolean().optional(),
  enabled: z.boolean().default(true),
  isDefault: z.boolean().default(false),
  sortOrder: z.number().int().min(0).max(10000).default(100),
  supportsScan: z.boolean().default(true),
  supportsSurgical: z.boolean().default(true),
  supportsRewrite: z.boolean().default(true),
  scanCreditsPer1kTokens: z.number().int().min(0).max(100000).default(1),
  inputCreditsPer1kTokens: z.number().int().min(0).max(100000).default(2),
  outputCreditsPer1kTokens: z.number().int().min(0).max(100000).default(6),
  minChargeCredits: z.number().int().min(0).max(100000).default(1),
  maxConcurrency: z.number().int().min(1).max(10000).default(1),
  scanTimeoutMs: z.number().int().min(5000).max(900000).default(300000),
  surgicalTimeoutMs: z.number().int().min(5000).max(900000).default(360000),
  rewriteTimeoutMs: z.number().int().min(10000).max(1200000).default(600000),
  warmTtlSec: z.number().int().min(0).max(86400).default(300),
  healthCooldownSec: z.number().int().min(0).max(3600).default(20),
  healthPath: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .refine(
      (v) => v.startsWith('/') && !v.startsWith('//') && !/\s/.test(v),
      '健康检测路径须以 / 开头且不能包含空白字符',
    )
    .default('/health'),
  authHeader: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9-]+$/, '鉴权请求头名称仅支持字母、数字与连字符')
    .default('Authorization'),
  authScheme: z
    .string()
    .trim()
    .max(32)
    .regex(/^[A-Za-z0-9._-]*$/, '鉴权前缀仅支持字母、数字、点、下划线与连字符')
    .default('Bearer'),
  notes: z.string().trim().max(300).default(''),
});
export type AdminModelUpsert = z.infer<typeof AdminModelUpsertSchema>;

export const AdminModelHealthTestResultSchema = z.object({
  ok: z.boolean(),
  status: z.enum(['ready', 'initializing', 'error']),
  latencyMs: z.number().int().min(0),
  healthLockState: ModelHealthStatusSchema,
  service: z
    .object({
      version: z.string().optional(),
      runName: z.string().optional(),
      rewriter: z.string().optional(),
      detector: z.string().optional(),
    })
    .optional(),
  error: z.string().nullable().default(null),
  errorCode: z.string().nullable().default(null),
});
export type AdminModelHealthTestResult = z.infer<typeof AdminModelHealthTestResultSchema>;
