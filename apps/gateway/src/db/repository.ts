import { z } from 'zod';
import {
  AdminSystemLimitsSchema,
  HttpUrlWithoutCredsSchema,
  TraceUploadModeSchema,
  type AccountOverview,
  type AdminModelConfig,
  type AdminModelUpsert,
  type AdminOverview,
  type AdminSystemLimits,
  type AdminUserItem,
  type AuthUser,
  type CallLogItem,
  type CallLogStatus,
  type CheckinResponse,
  type CreditLedgerItem,
  type CreditLedgerKind,
  type CreditsPolicySettings,
  type CreditsSummary,
  type EditTraceCreatePayload,
  type EditTraceDetail,
  type EditTraceSummaryItem,
  type EngineOperation,
  type ModelHealthStatus,
  type PublicModelInfo,
  type SensitiveWordCategory,
  type SensitiveWordCreate,
  type SensitiveWordImport,
  type SensitiveWordItem,
  type SensitiveWordPolicy,
  type SensitiveWordSeverity,
  type SensitiveWordStats,
  type SensitiveWordUpdate,
  type TokenSource,
  type TraceUploadMode,
  type TraceVerdict,
  type UserApiKeyItem,
  type UserApiKeyStatus,
  type UserRole,
  type UserStatus,
} from '@inkwash/core';

export interface StoredOAuthProviderConfig {
  enabled: boolean;
  clientId: string;
  clientSecretEncrypted: string | null;
  redirectUri: string;
  minTrustLevel?: number;
}

export interface StoredTurnstileConfig {
  enabled: boolean;
  siteKey: string;
  secretKeyEncrypted: string | null;
  protectLogin: boolean;
  protectCheckin: boolean;
}

export interface StoredSystemConfig {
  publicBaseUrl: string;
  allowedOrigins: string[];
  authRequired: boolean;
  allowRegistration: boolean;
  showLandingPage: boolean;
  traceUploadMode?: TraceUploadMode;
  sessionTtlSec: number;
  allowedUsers: string[];
  adminUsers: string[];
  passcodeEnabled: boolean;
  passcodeHashHex: string | null;
  passcodeDisplayName: string;
  oauth: {
    google: StoredOAuthProviderConfig;
    linuxdo: StoredOAuthProviderConfig;
    github: StoredOAuthProviderConfig;
  };
  turnstile?: StoredTurnstileConfig;
  limits: AdminSystemLimits;
}

const StoredOAuthProviderConfigSchema = z.object({
  enabled: z.boolean().default(false),
  clientId: z.string().default(''),
  clientSecretEncrypted: z.string().nullable().default(null),
  redirectUri: z.string().default(''),
  minTrustLevel: z.number().int().min(0).max(4).optional(),
});

const StoredTurnstileConfigSchema = z.object({
  enabled: z.boolean().default(false),
  siteKey: z.string().default(''),
  secretKeyEncrypted: z.string().nullable().default(null),
  protectLogin: z.boolean().default(true),
  protectCheckin: z.boolean().default(true),
});

export const StoredSystemConfigSchema: z.ZodType<StoredSystemConfig> = z.object({
  publicBaseUrl: HttpUrlWithoutCredsSchema,
  allowedOrigins: z.array(z.string()).default([]),
  authRequired: z.boolean().default(false),
  allowRegistration: z.boolean().default(true),
  showLandingPage: z.boolean().default(true),
  traceUploadMode: TraceUploadModeSchema.default('admin_only'),
  sessionTtlSec: z.number().int().min(300).max(2592000).default(604800),
  allowedUsers: z.array(z.string()).default([]),
  adminUsers: z.array(z.string()).default([]),
  passcodeEnabled: z.boolean().default(false),
  passcodeHashHex: z.string().nullable().default(null),
  passcodeDisplayName: z.string().default('站点管理员'),
  oauth: z.object({
    google: StoredOAuthProviderConfigSchema,
    linuxdo: StoredOAuthProviderConfigSchema,
    github: StoredOAuthProviderConfigSchema,
  }),
  turnstile: StoredTurnstileConfigSchema.optional(),
  limits: AdminSystemLimitsSchema,
});

export interface CallSettlementSpec {
  userId: string;
  reservedCredits: number;
  desiredCredits: number;
  note: string;
  reservationId?: string;
}

export interface ReclaimedReservationsResult {
  reclaimedCount: number;
  refundedCredits: number;
}

export interface SettledCallResult {
  logId: number;
  creditsCharged: number;
  balanceAfter: number | null;
}

export interface RuntimeSecretsRecord {
  sessionSecret: string;
}

export class RepositoryError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(message: string, status: number, code: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'RepositoryError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface DbModelRecord extends AdminModelConfig {
  apiKeyEncrypted: string | null;
}

export interface UserRecord {
  id: string;
  provider: string;
  name: string;
  username: string | null;
  email: string | null;
  avatarUrl: string | null;
  role: UserRole;
  status: UserStatus;
  creditBalance: number;
  totalCreditsEarned: number;
  totalCreditsSpent: number;
  lastLoginAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface CallLogInput {
  requestId: string;
  userId: string | null;
  modelId: string | null;
  modelName: string | null;
  operation: EngineOperation;
  status: CallLogStatus;
  httpStatus: number;
  errorCode: string | null;
  inputChars: number;
  outputChars: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  tokenSource: TokenSource;
  creditsCharged: number;
  queueWaitMs: number;
  elapsedMs: number;
  upstreamVersion: string | null;
  clientIp: string | null;
}

export interface CallLogFilter {
  userId?: string;
  modelId?: string;
  operation?: EngineOperation;
  status?: CallLogStatus;
  limit?: number;
  offset?: number;
}

export interface UserFilter {
  query?: string;
  role?: UserRole;
  status?: UserStatus;
  limit?: number;
  offset?: number;
}

export interface ApiKeyFilter {
  query?: string;
  userId?: string;
  status?: UserApiKeyStatus;
  limit?: number;
  offset?: number;
}

export interface ApiKeyCreateInput {
  id: string;
  userId: string;
  name: string;
  keyPrefix: string;
  keyHash: string;
  expiresAt: string | null;
  maxActiveKeys: number;
}

export interface ApiKeyAuthRecord {
  apiKeyId: string;
  user: UserRecord;
}

export interface EditTraceFilter {
  verdict?: TraceVerdict;
  tag?: string;
  query?: string;
  userId?: string;
  limit?: number;
  offset?: number;
}

export interface EditTraceCreateInput {
  id: string;
  userId: string | null;
  payload: EditTraceCreatePayload;
  payloadBytes: number;
}

export interface PagedResult<T> {
  items: T[];
  total: number;
}

export interface SensitiveWordFilter {
  query?: string;
  category?: SensitiveWordCategory;
  severity?: SensitiveWordSeverity;
  enabled?: boolean;
  limit?: number;
  offset?: number;
}

export interface ActiveSensitiveWordEntry {
  word: string;
  wordNormalized: string;
  category: SensitiveWordCategory;
  severity: SensitiveWordSeverity;
}

export interface SensitiveWordsFingerprint {
  count: number;
  maxUpdatedAt: string | null;
}

export function normalizeSensitiveWord(raw: string): string {
  return raw
    .normalize('NFKC')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .trim()
    .toLowerCase();
}

export function getShanghaiDateString(date: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

export function getYesterdayDateString(today: string): string {
  const utc = Date.parse(`${today}T00:00:00Z`);
  return new Date(utc - 86_400_000).toISOString().slice(0, 10);
}

export function toPublicModelInfo(model: DbModelRecord): PublicModelInfo {
  return {
    id: model.id,
    name: model.name,
    description: model.description,
    isDefault: model.isDefault,
    supportsScan: model.supportsScan,
    supportsSurgical: model.supportsSurgical,
    supportsRewrite: model.supportsRewrite,
    scanCreditsPer1kTokens: model.scanCreditsPer1kTokens,
    inputCreditsPer1kTokens: model.inputCreditsPer1kTokens,
    outputCreditsPer1kTokens: model.outputCreditsPer1kTokens,
    minChargeCredits: model.minChargeCredits,
  };
}

export function toAdminModelConfig(
  model: DbModelRecord,
  healthLockState?: ModelHealthStatus,
): AdminModelConfig {
  return {
    id: model.id,
    name: model.name,
    description: model.description,
    isDefault: model.isDefault,
    supportsScan: model.supportsScan,
    supportsSurgical: model.supportsSurgical,
    supportsRewrite: model.supportsRewrite,
    scanCreditsPer1kTokens: model.scanCreditsPer1kTokens,
    inputCreditsPer1kTokens: model.inputCreditsPer1kTokens,
    outputCreditsPer1kTokens: model.outputCreditsPer1kTokens,
    minChargeCredits: model.minChargeCredits,
    upstreamBaseUrl: model.upstreamBaseUrl,
    authMode: model.authMode,
    apiKeyRef: model.apiKeyRef,
    hasInlineApiKey: model.hasInlineApiKey,
    enabled: model.enabled,
    sortOrder: model.sortOrder,
    maxConcurrency: model.maxConcurrency,
    scanTimeoutMs: model.scanTimeoutMs,
    surgicalTimeoutMs: model.surgicalTimeoutMs,
    rewriteTimeoutMs: model.rewriteTimeoutMs,
    warmTtlSec: model.warmTtlSec,
    healthCooldownSec: model.healthCooldownSec,
    healthPath: model.healthPath,
    authHeader: model.authHeader,
    authScheme: model.authScheme,
    notes: model.notes,
    ...(healthLockState ? { healthLockState } : {}),
    createdAt: model.createdAt,
    updatedAt: model.updatedAt,
  };
}

export function computeCheckinReward(streakDays: number, policy: CreditsPolicySettings): number {
  const raw =
    policy.dailyCheckinCredits + Math.max(0, streakDays - 1) * policy.dailyCheckinStreakBonus;
  const maxReward = Math.max(policy.dailyCheckinCredits, policy.dailyCheckinMaxCredits);
  return Math.min(maxReward, raw);
}

export interface GatewayRepository {
  init(): Promise<void>;
  close(): Promise<void>;

  ensureUser(user: AuthUser, isEnvAdmin: boolean): Promise<UserRecord>;
  getUserById(userId: string): Promise<UserRecord | null>;
  listUsers(filter?: UserFilter): Promise<PagedResult<AdminUserItem>>;
  updateUser(userId: string, patch: { role?: UserRole; status?: UserStatus }): Promise<UserRecord>;
  hasActiveAdminForProviders(
    providers: readonly string[],
    adminAllowSet?: ReadonlySet<string>,
  ): Promise<boolean>;

  listUserApiKeys(userId: string): Promise<UserApiKeyItem[]>;
  createUserApiKey(input: ApiKeyCreateInput): Promise<UserApiKeyItem>;
  revokeUserApiKey(keyId: string, ownerUserId?: string): Promise<boolean>;
  listAdminApiKeys(filter?: ApiKeyFilter): Promise<PagedResult<UserApiKeyItem>>;
  findActiveApiKeyByHash(keyHash: string): Promise<ApiKeyAuthRecord | null>;
  touchApiKeyLastUsed(keyId: string): Promise<void>;

  getAccountSummary(userId: string): Promise<CreditsSummary | null>;
  performDailyCheckin(userId: string): Promise<CheckinResponse>;
  reserveCredits(
    userId: string,
    credits: number,
    reservationId: string,
    note: string,
    ttlMs?: number,
  ): Promise<{ reserved: number; balanceAfter: number }>;
  settleReservedCall(
    entry: CallLogInput,
    settlement?: CallSettlementSpec,
  ): Promise<SettledCallResult>;
  reclaimExpiredReservations(now?: Date): Promise<ReclaimedReservationsResult>;
  chargeUsage(
    userId: string,
    credits: number,
    refId: string,
    note: string,
  ): Promise<{ balanceAfter: number }>;
  adjustCredits(
    userId: string,
    delta: number,
    note: string,
    actorUserId: string,
  ): Promise<{ balanceAfter: number }>;
  listLedger(
    userId: string,
    limit?: number,
    offset?: number,
    kind?: CreditLedgerKind,
  ): Promise<PagedResult<CreditLedgerItem>>;

  recordCallLog(entry: CallLogInput): Promise<number>;
  listCallLogs(filter?: CallLogFilter): Promise<PagedResult<CallLogItem>>;
  getAdminOverview(): Promise<AdminOverview>;
  getAccountOverview(userId: string): Promise<AccountOverview | null>;

  listSensitiveWords(filter?: SensitiveWordFilter): Promise<PagedResult<SensitiveWordItem>>;
  getSensitiveWordStats(): Promise<Omit<SensitiveWordStats, 'cache'>>;
  listActiveSensitiveWords(): Promise<ActiveSensitiveWordEntry[]>;
  getSensitiveWordsFingerprint(): Promise<SensitiveWordsFingerprint>;
  createSensitiveWord(input: SensitiveWordCreate & { source?: string }): Promise<SensitiveWordItem>;
  bulkImportSensitiveWords(
    input: SensitiveWordImport,
  ): Promise<{ inserted: number; skipped: number; total: number }>;
  updateSensitiveWord(id: number, patch: SensitiveWordUpdate): Promise<SensitiveWordItem>;
  deleteSensitiveWord(id: number): Promise<void>;
  getSensitiveWordPolicy(): Promise<SensitiveWordPolicy>;
  updateSensitiveWordPolicy(patch: Partial<SensitiveWordPolicy>): Promise<SensitiveWordPolicy>;

  listModels(includeDisabled?: boolean): Promise<DbModelRecord[]>;
  getModelById(id: string): Promise<DbModelRecord | null>;
  getDefaultModel(): Promise<DbModelRecord | null>;
  upsertModel(
    id: string,
    input: AdminModelUpsert,
    encryptedInlineKey?: string | null,
  ): Promise<DbModelRecord>;
  deleteModel(id: string): Promise<void>;

  getCreditsPolicy(): Promise<CreditsPolicySettings>;
  updateCreditsPolicy(patch: Partial<CreditsPolicySettings>): Promise<CreditsPolicySettings>;

  getExistingRuntimeSecrets?(): Promise<RuntimeSecretsRecord | null>;
  getOrInitRuntimeSecrets(seedSecret?: string): Promise<RuntimeSecretsRecord>;
  getStoredSystemConfig(): Promise<StoredSystemConfig | null>;
  saveStoredSystemConfig(value: StoredSystemConfig): Promise<StoredSystemConfig>;

  createEditTrace(input: EditTraceCreateInput): Promise<EditTraceSummaryItem>;
  listEditTraces(filter?: EditTraceFilter): Promise<PagedResult<EditTraceSummaryItem>>;
  getEditTraceById(id: string): Promise<EditTraceDetail | null>;
  deleteEditTrace(id: string): Promise<boolean>;
  exportEditTraces(filter?: Omit<EditTraceFilter, 'limit' | 'offset'>): Promise<EditTraceDetail[]>;
}
