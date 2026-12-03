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
  maxConcurrency: z.number().int().min(1).max(32).default(1),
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
  maxConcurrency: z.number().int().min(1).max(32).default(1),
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

export const UserApiKeyStatusSchema = z.enum(['active', 'revoked']);
export type UserApiKeyStatus = z.infer<typeof UserApiKeyStatusSchema>;

export const UserApiKeyItemSchema = z.object({
  id: z.string(),
  userId: z.string(),
  userName: z.string().nullable().optional(),
  userEmail: z.string().nullable().optional(),
  name: z.string(),
  keyPrefix: z.string(),
  status: UserApiKeyStatusSchema,
  lastUsedAt: z.string().nullable().default(null),
  expiresAt: z.string().nullable().default(null),
  createdAt: z.string(),
  revokedAt: z.string().nullable().default(null),
});
export type UserApiKeyItem = z.infer<typeof UserApiKeyItemSchema>;

export const UserApiKeyCreateSchema = z.object({
  name: z.string().trim().min(1, '请填写密钥名称').max(80, '密钥名称最多 80 个字符'),
  expiresInDays: z.number().int().min(1).max(3650).nullable().optional(),
});
export type UserApiKeyCreate = z.infer<typeof UserApiKeyCreateSchema>;

export const UserApiKeyCreatedResponseSchema = z.object({
  item: UserApiKeyItemSchema,
  plainKey: z.string(),
});
export type UserApiKeyCreatedResponse = z.infer<typeof UserApiKeyCreatedResponseSchema>;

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

export const TokenSourceSchema = z.enum(['upstream', 'estimated']);
export type TokenSource = z.infer<typeof TokenSourceSchema>;

export const EngineOperationSchema = z.enum(['scan', 'surgical', 'surgical-batch', 'rewrite']);
export type EngineOperation = z.infer<typeof EngineOperationSchema>;

export const CallLogStatusSchema = z.enum(['ok', 'error', 'cancelled']);
export type CallLogStatus = z.infer<typeof CallLogStatusSchema>;

export const CreditLedgerCallSummarySchema = z.object({
  id: z.number().int(),
  operation: EngineOperationSchema,
  modelId: z.string().nullable().default(null),
  modelName: z.string().nullable().default(null),
  status: CallLogStatusSchema,
  totalTokens: z.number().int().min(0),
  elapsedMs: z.number().int().min(0),
});
export type CreditLedgerCallSummary = z.infer<typeof CreditLedgerCallSummarySchema>;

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
  callLog: CreditLedgerCallSummarySchema.nullable().optional(),
});
export type CreditLedgerItem = z.infer<typeof CreditLedgerItemSchema>;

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

export const AdminOAuthProviderViewSchema = z.object({
  enabled: z.boolean(),
  clientId: z.string(),
  hasClientSecret: z.boolean(),
  redirectUri: z.string(),
  minTrustLevel: z.number().int().min(0).max(4).optional(),
});
export type AdminOAuthProviderView = z.infer<typeof AdminOAuthProviderViewSchema>;

export const AdminOAuthProviderUpdateSchema = z.object({
  enabled: z.boolean().optional(),
  clientId: z.string().trim().max(512).optional(),
  clientSecret: z.string().max(2048).optional(),
  clearClientSecret: z.boolean().optional(),
  redirectUri: z.string().trim().max(1024).optional(),
  minTrustLevel: z.number().int().min(0).max(4).optional(),
});
export type AdminOAuthProviderUpdate = z.infer<typeof AdminOAuthProviderUpdateSchema>;

export const AdminSystemLimitsSchema = z.object({
  maxQueueDepth: z.number().int().min(1).max(64),
  globalMaxConcurrent: z.number().int().min(1).max(16),
  actorMaxConcurrent: z.number().int().min(1).max(16),
  actorMaxQueued: z.number().int().min(0).max(64),
  globalRequestsPerMinute: z.number().int().min(1).max(6000),
  rateLimitScanPerMin: z.number().int().min(1).max(600),
  rateLimitRewritePerMin: z.number().int().min(1).max(120),
  rateLimitAuthPerMin: z.number().int().min(1).max(200),
});
export type AdminSystemLimits = z.infer<typeof AdminSystemLimitsSchema>;

export const AdminTurnstileViewSchema = z.object({
  enabled: z.boolean(),
  siteKey: z.string(),
  hasSecretKey: z.boolean(),
  protectLogin: z.boolean(),
  protectCheckin: z.boolean(),
});
export type AdminTurnstileView = z.infer<typeof AdminTurnstileViewSchema>;

export const AdminTurnstileUpdateSchema = z.object({
  enabled: z.boolean().optional(),
  siteKey: z.string().trim().max(256).optional(),
  secretKey: z.string().max(512).optional(),
  clearSecretKey: z.boolean().optional(),
  protectLogin: z.boolean().optional(),
  protectCheckin: z.boolean().optional(),
});
export type AdminTurnstileUpdate = z.infer<typeof AdminTurnstileUpdateSchema>;

export const AdminSystemConfigSchema = z.object({
  publicBaseUrl: HttpUrlWithoutCredsSchema,
  allowedOrigins: z.array(z.string()),
  authRequired: z.boolean(),
  allowRegistration: z.boolean().default(true),
  showLandingPage: z.boolean().default(true),
  sessionTtlSec: z.number().int().min(300).max(2592000),
  allowedUsers: z.array(z.string()),
  adminUsers: z.array(z.string()),
  passcodeEnabled: z.boolean(),
  passcodeDisplayName: z.string().max(80),
  hasPasscode: z.boolean(),
  oauth: z.object({
    google: AdminOAuthProviderViewSchema,
    linuxdo: AdminOAuthProviderViewSchema,
    github: AdminOAuthProviderViewSchema,
  }),
  turnstile: AdminTurnstileViewSchema,
  limits: AdminSystemLimitsSchema,
  localDevBypassActive: z.boolean().default(false),
});
export type AdminSystemConfig = z.infer<typeof AdminSystemConfigSchema>;

export const AdminSystemConfigUpdateSchema = z.object({
  publicBaseUrl: HttpUrlWithoutCredsSchema.optional(),
  allowedOrigins: z.array(z.string().trim().min(1)).optional(),
  authRequired: z.boolean().optional(),
  allowRegistration: z.boolean().optional(),
  showLandingPage: z.boolean().optional(),
  sessionTtlSec: z.number().int().min(300).max(2592000).optional(),
  allowedUsers: z.array(z.string().trim()).optional(),
  adminUsers: z.array(z.string().trim()).optional(),
  passcodeEnabled: z.boolean().optional(),
  passcodeDisplayName: z.string().trim().min(1).max(80).optional(),
  newPasscode: z.string().max(256).optional(),
  clearPasscode: z.boolean().optional(),
  oauth: z
    .object({
      google: AdminOAuthProviderUpdateSchema.optional(),
      linuxdo: AdminOAuthProviderUpdateSchema.optional(),
      github: AdminOAuthProviderUpdateSchema.optional(),
    })
    .optional(),
  turnstile: AdminTurnstileUpdateSchema.optional(),
  limits: AdminSystemLimitsSchema.partial().optional(),
});
export type AdminSystemConfigUpdate = z.infer<typeof AdminSystemConfigUpdateSchema>;

export const AccountOverviewSchema = z.object({
  credits: CreditsSummarySchema,
  callsToday: z.number().int().min(0),
  totalCalls: z.number().int().min(0),
  totalTokens: z.number().int().min(0),
  totalCreditsSpent: z.number().int().min(0),
  successRate: z.number().min(0).max(1),
  byModel: AdminOverviewSchema.shape.byModel,
  byOperation: AdminOverviewSchema.shape.byOperation,
});
export type AccountOverview = z.infer<typeof AccountOverviewSchema>;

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
