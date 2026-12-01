import type {
  AdminModelConfig,
  AdminModelUpsert,
  AdminOverview,
  AdminUserItem,
  AuthUser,
  CallLogItem,
  CallLogStatus,
  CheckinResponse,
  CreditLedgerItem,
  CreditsPolicySettings,
  CreditsSummary,
  EngineOperation,
  PublicModelInfo,
  TokenSource,
  UserRole,
  UserStatus,
} from '@inkwash/core';

export class RepositoryError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = 'RepositoryError';
    this.status = status;
    this.code = code;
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

export interface PagedResult<T> {
  items: T[];
  total: number;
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

export function toAdminModelConfig(model: DbModelRecord): AdminModelConfig {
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
    createdAt: model.createdAt,
    updatedAt: model.updatedAt,
  };
}

export function computeCheckinReward(
  streakDays: number,
  policy: CreditsPolicySettings,
): number {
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
  updateUser(
    userId: string,
    patch: { role?: UserRole; status?: UserStatus },
  ): Promise<UserRecord>;

  getAccountSummary(userId: string): Promise<CreditsSummary | null>;
  performDailyCheckin(userId: string): Promise<CheckinResponse>;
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
  listLedger(userId: string, limit?: number, offset?: number): Promise<PagedResult<CreditLedgerItem>>;

  recordCallLog(entry: CallLogInput): Promise<number>;
  listCallLogs(filter?: CallLogFilter): Promise<PagedResult<CallLogItem>>;
  getAdminOverview(): Promise<AdminOverview>;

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
}
