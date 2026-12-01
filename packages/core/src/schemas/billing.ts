import { z } from 'zod';
import { AuthProviderIdSchema } from './auth.js';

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
      return (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password;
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

export const AdminModelConfigSchema = PublicModelInfoSchema.extend({
  upstreamBaseUrl: HttpUrlWithoutCredsSchema,
  authMode: ModelAuthModeSchema,
  apiKeyRef: z.string().max(512).nullable().default(null),
  hasInlineApiKey: z.boolean().default(false),
  enabled: z.boolean().default(true),
  sortOrder: z.number().int().min(0).max(10000).default(100),
  maxConcurrency: z.number().int().min(1).max(32).default(1),
  scanTimeoutMs: z.number().int().min(5000).max(900000).default(210000),
  surgicalTimeoutMs: z.number().int().min(5000).max(900000).default(240000),
  rewriteTimeoutMs: z.number().int().min(10000).max(1200000).default(480000),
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
  maxConcurrency: z.number().int().min(1).max(32).default(1),
  scanTimeoutMs: z.number().int().min(5000).max(900000).default(210000),
  surgicalTimeoutMs: z.number().int().min(5000).max(900000).default(240000),
  rewriteTimeoutMs: z.number().int().min(10000).max(1200000).default(480000),
});
export type AdminModelUpsert = z.infer<typeof AdminModelUpsertSchema>;

export const CreditsSummarySchema = z.object({
  balance: z.number().int().min(0),
  totalEarned: z.number().int().min(0),
  totalSpent: z.number().int().min(0),
  checkedInToday: z.boolean(),
  currentStreak: z.number().int().min(0),
  nextCheckinReward: z.number().int().min(0),
  billingEnabled: z.boolean(),
});
export type CreditsSummary = z.infer<typeof CreditsSummarySchema>;

export const CheckinResponseSchema = z.object({
  ok: z.boolean(),
  alreadyCheckedIn: z.boolean(),
  creditsAwarded: z.number().int().min(0),
  streakDays: z.number().int().min(0),
  balance: z.number().int().min(0),
});
export type CheckinResponse = z.infer<typeof CheckinResponseSchema>;

export const CreditLedgerKindSchema = z.enum([
  'signup_bonus',
  'daily_checkin',
  'usage_charge',
  'admin_adjust',
  'refund',
]);
export type CreditLedgerKind = z.infer<typeof CreditLedgerKindSchema>;

export const CreditLedgerItemSchema = z.object({
  id: z.number().int(),
  userId: z.string(),
  delta: z.number().int(),
  balanceAfter: z.number().int().min(0),
  kind: CreditLedgerKindSchema,
  refType: z.string().nullable().default(null),
  refId: z.string().nullable().default(null),
  note: z.string().default(''),
  actorUserId: z.string().nullable().default(null),
  createdAt: z.string(),
});
export type CreditLedgerItem = z.infer<typeof CreditLedgerItemSchema>;

export const TokenSourceSchema = z.enum(['upstream', 'estimated']);
export type TokenSource = z.infer<typeof TokenSourceSchema>;

export const EngineOperationSchema = z.enum(['scan', 'surgical', 'surgical-batch', 'rewrite']);
export type EngineOperation = z.infer<typeof EngineOperationSchema>;

export const CallLogStatusSchema = z.enum(['ok', 'error', 'cancelled']);
export type CallLogStatus = z.infer<typeof CallLogStatusSchema>;

export const CallLogItemSchema = z.object({
  id: z.number().int(),
  requestId: z.string(),
  userId: z.string().nullable().default(null),
  userName: z.string().nullable().default(null),
  userEmail: z.string().nullable().default(null),
  modelId: z.string().nullable().default(null),
  modelName: z.string().nullable().default(null),
  operation: EngineOperationSchema,
  status: CallLogStatusSchema,
  httpStatus: z.number().int(),
  errorCode: z.string().nullable().default(null),
  inputChars: z.number().int().min(0),
  outputChars: z.number().int().min(0),
  inputTokens: z.number().int().min(0),
  outputTokens: z.number().int().min(0),
  totalTokens: z.number().int().min(0),
  tokenSource: TokenSourceSchema,
  creditsCharged: z.number().int().min(0),
  queueWaitMs: z.number().int().min(0),
  elapsedMs: z.number().int().min(0),
  upstreamVersion: z.string().nullable().default(null),
  clientIp: z.string().nullable().default(null),
  createdAt: z.string(),
});
export type CallLogItem = z.infer<typeof CallLogItemSchema>;

export const UsageBillingSummarySchema = z.object({
  modelId: z.string(),
  inputTokens: z.number().int().min(0),
  outputTokens: z.number().int().min(0),
  totalTokens: z.number().int().min(0),
  tokenSource: TokenSourceSchema,
  creditsCharged: z.number().int().min(0),
  balanceAfter: z.number().int().min(0).nullable().optional(),
});
export type UsageBillingSummary = z.infer<typeof UsageBillingSummarySchema>;

export const CreditsPolicySettingsSchema = z.object({
  billingEnabled: z.boolean().default(true),
  signupBonusCredits: z.number().int().min(0).max(1000000),
  dailyCheckinCredits: z.number().int().min(0).max(100000),
  dailyCheckinStreakBonus: z.number().int().min(0).max(10000),
  dailyCheckinMaxCredits: z.number().int().min(0).max(100000),
});
export type CreditsPolicySettings = z.infer<typeof CreditsPolicySettingsSchema>;

export const UserRoleSchema = z.enum(['user', 'admin']);
export type UserRole = z.infer<typeof UserRoleSchema>;

export const UserStatusSchema = z.enum(['active', 'disabled']);
export type UserStatus = z.infer<typeof UserStatusSchema>;

export const AdminUserItemSchema = z.object({
  id: z.string(),
  provider: AuthProviderIdSchema,
  name: z.string(),
  username: z.string().nullable().default(null),
  email: z.string().nullable().default(null),
  avatarUrl: z.string().nullable().default(null),
  role: UserRoleSchema,
  status: UserStatusSchema,
  creditBalance: z.number().int().min(0),
  totalCreditsEarned: z.number().int().min(0),
  totalCreditsSpent: z.number().int().min(0),
  callCount: z.number().int().min(0).default(0),
  lastLoginAt: z.string(),
  createdAt: z.string(),
});
export type AdminUserItem = z.infer<typeof AdminUserItemSchema>;

export const AdminOverviewSchema = z.object({
  totalUsers: z.number().int().min(0),
  activeUsers24h: z.number().int().min(0),
  callsToday: z.number().int().min(0),
  totalCalls: z.number().int().min(0),
  totalTokens: z.number().int().min(0),
  totalCreditsSpent: z.number().int().min(0),
  successRate: z.number().min(0).max(1),
  byModel: z.array(
    z.object({
      modelId: z.string(),
      modelName: z.string(),
      calls: z.number().int().min(0),
      totalTokens: z.number().int().min(0),
      creditsCharged: z.number().int().min(0),
    }),
  ),
  byOperation: z.array(
    z.object({
      operation: z.string(),
      calls: z.number().int().min(0),
      totalTokens: z.number().int().min(0),
      creditsCharged: z.number().int().min(0),
    }),
  ),
});
export type AdminOverview = z.infer<typeof AdminOverviewSchema>;
