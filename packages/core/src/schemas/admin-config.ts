import { z } from 'zod';
import { AuthProviderIdSchema } from './auth.js';
import { CreditsSummarySchema } from './credits.js';
import { HttpUrlWithoutCredsSchema } from './models.js';
import { TraceUploadModeSchema } from './traces.js';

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
  maxQueueDepth: z.number().int().min(1).max(100000),
  globalMaxConcurrent: z.number().int().min(1).max(10000),
  actorMaxConcurrent: z.number().int().min(1).max(10000),
  actorMaxQueued: z.number().int().min(0).max(100000),
  globalRequestsPerMinute: z.number().int().min(1).max(1000000),
  rateLimitScanPerMin: z.number().int().min(1).max(100000),
  rateLimitRewritePerMin: z.number().int().min(1).max(100000),
  rateLimitAuthPerMin: z.number().int().min(1).max(10000),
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
  traceUploadMode: TraceUploadModeSchema.default('admin_only'),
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
  traceUploadMode: TraceUploadModeSchema.optional(),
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
