import { randomBytes } from 'node:crypto';
import type {
  AccountOverview,
  AdminModelUpsert,
  AdminOverview,
  AdminUserItem,
  AuthUser,
  CallLogItem,
  CheckinResponse,
  CreditLedgerItem,
  CreditLedgerKind,
  CreditsPolicySettings,
  CreditsSummary,
  SensitiveWordCreate,
  SensitiveWordImport,
  SensitiveWordItem,
  SensitiveWordPolicy,
  SensitiveWordStats,
  SensitiveWordUpdate,
  UserApiKeyItem,
  UserRole,
  UserStatus,
} from '@inkwash/core';
import { CreditsPolicySettingsSchema, SensitiveWordPolicySchema } from '@inkwash/core';
import { matchesUserAllowEntry, type GatewayConfig } from '../config.js';
import {
  computeCheckinReward,
  getShanghaiDateString,
  getYesterdayDateString,
  normalizeSensitiveWord,
  RepositoryError,
  StoredSystemConfigSchema,
  type ActiveSensitiveWordEntry,
  type ApiKeyAuthRecord,
  type ApiKeyCreateInput,
  type ApiKeyFilter,
  type CallLogFilter,
  type CallLogInput,
  type CallSettlementSpec,
  type DbModelRecord,
  type GatewayRepository,
  type PagedResult,
  type RuntimeSecretsRecord,
  type SensitiveWordFilter,
  type SensitiveWordsFingerprint,
  type SettledCallResult,
  type StoredSystemConfig,
  type UserFilter,
  type UserRecord,
} from './repository.js';

interface StoredSensitiveWordRecord extends SensitiveWordItem {
  wordNormalized: string;
}

interface StoredApiKeyRecord extends UserApiKeyItem {
  keyHash: string;
}

export class MemoryGatewayRepository implements GatewayRepository {
  private readonly users = new Map<string, UserRecord>();
  private readonly apiKeys = new Map<string, StoredApiKeyRecord>();
  private readonly models = new Map<string, DbModelRecord>();
  private readonly ledger: CreditLedgerItem[] = [];
  private readonly checkins = new Map<
    string,
    { date: string; streak: number; credits: number }[]
  >();
  private readonly logs: CallLogItem[] = [];
  private readonly sensitiveWords = new Map<number, StoredSensitiveWordRecord>();
  private policy: CreditsPolicySettings;
  private sensitiveWordPolicy: SensitiveWordPolicy = SensitiveWordPolicySchema.parse({});
  private runtimeSecrets: RuntimeSecretsRecord | null = null;
  private storedSystemConfig: StoredSystemConfig | null = null;
  private ledgerSeq = 1;
  private logSeq = 1;
  private wordSeq = 1;

  constructor(private readonly config: GatewayConfig) {
    this.policy = {
      billingEnabled: config.billingDefaults.billingEnabled,
      signupBonusCredits: config.billingDefaults.signupBonusCredits,
      dailyCheckinCredits: config.billingDefaults.dailyCheckinCredits,
      dailyCheckinStreakBonus: config.billingDefaults.dailyCheckinStreakBonus,
      dailyCheckinMaxCredits: config.billingDefaults.dailyCheckinMaxCredits,
    };
  }

  init(): Promise<void> {
    if (this.models.size === 0) {
      const now = new Date().toISOString();
      if (this.config.inkwash.seedModels.length > 0) {
        for (const seed of this.config.inkwash.seedModels) {
          this.models.set(seed.id, {
            id: seed.id,
            name: seed.name,
            description: seed.description,
            upstreamBaseUrl: seed.upstreamBaseUrl.replace(/\/+$/, ''),
            authMode: seed.authMode,
            apiKeyRef: seed.authMode === 'file' ? (seed.apiKeyRef ?? null) : null,
            apiKeyEncrypted: null,
            hasInlineApiKey: false,
            enabled: seed.enabled,
            isDefault: seed.isDefault,
            sortOrder: seed.sortOrder,
            supportsScan: seed.supportsScan,
            supportsSurgical: seed.supportsSurgical,
            supportsRewrite: seed.supportsRewrite,
            scanCreditsPer1kTokens: seed.scanCreditsPer1kTokens,
            inputCreditsPer1kTokens: seed.inputCreditsPer1kTokens,
            outputCreditsPer1kTokens: seed.outputCreditsPer1kTokens,
            minChargeCredits: seed.minChargeCredits,
            maxConcurrency: seed.maxConcurrency,
            scanTimeoutMs: seed.scanTimeoutMs,
            surgicalTimeoutMs: seed.surgicalTimeoutMs,
            rewriteTimeoutMs: seed.rewriteTimeoutMs,
            warmTtlSec: seed.warmTtlSec,
            healthCooldownSec: seed.healthCooldownSec,
            healthPath: seed.healthPath,
            authHeader: seed.authHeader,
            authScheme: seed.authScheme,
            notes: seed.notes,
            createdAt: now,
            updatedAt: now,
          });
        }
      } else if (this.config.inkwash.upstreamBaseUrl) {
        const modelId = this.config.inkwash.defaultModelId;
        this.models.set(modelId, {
          id: modelId,
          name: this.config.inkwash.defaultModelName,
          description: '',
          upstreamBaseUrl: this.config.inkwash.upstreamBaseUrl,
          authMode: 'default',
          apiKeyRef: null,
          apiKeyEncrypted: null,
          hasInlineApiKey: false,
          enabled: true,
          isDefault: true,
          sortOrder: 10,
          supportsScan: true,
          supportsSurgical: true,
          supportsRewrite: true,
          scanCreditsPer1kTokens: 1,
          inputCreditsPer1kTokens: 2,
          outputCreditsPer1kTokens: 6,
          minChargeCredits: 1,
          maxConcurrency: this.config.inkwash.globalMaxConcurrent,
          scanTimeoutMs: this.config.inkwash.scanTimeoutMs,
          surgicalTimeoutMs: this.config.inkwash.surgicalTimeoutMs,
          rewriteTimeoutMs: this.config.inkwash.rewriteTimeoutMs,
          warmTtlSec: this.config.inkwash.warmTtlSec,
          healthCooldownSec: this.config.inkwash.healthCooldownSec,
          healthPath: '/health',
          authHeader: 'Authorization',
          authScheme: 'Bearer',
          notes: '',
          createdAt: now,
          updatedAt: now,
        });
      }
    }
    return Promise.resolve();
  }

  close(): Promise<void> {
    return Promise.resolve();
  }

  ensureUser(user: AuthUser, _isEnvAdmin: boolean): Promise<UserRecord> {
    const now = new Date().toISOString();
    const existing = this.users.get(user.id);
    if (!existing) {
      const initial = this.policy.signupBonusCredits;
      const created: UserRecord = {
        id: user.id,
        provider: user.provider,
        name: user.name,
        username: user.username ?? null,
        email: user.email ?? null,
        avatarUrl: user.avatarUrl ?? null,
        role: 'user',
        status: 'active',
        creditBalance: initial,
        totalCreditsEarned: initial,
        totalCreditsSpent: 0,
        lastLoginAt: now,
        createdAt: now,
        updatedAt: now,
      };
      this.users.set(user.id, created);
      if (initial > 0) {
        this.ledger.unshift({
          id: this.ledgerSeq++,
          userId: user.id,
          delta: initial,
          balanceAfter: initial,
          kind: 'signup_bonus',
          refType: 'user',
          refId: user.id,
          note: '首次登录赠送体验积分',
          actorUserId: null,
          createdAt: now,
        });
      }
      return Promise.resolve({ ...created });
    }

    const updated: UserRecord = {
      ...existing,
      provider: user.provider,
      name: user.name,
      username: user.username ?? existing.username,
      email: user.email ?? existing.email,
      avatarUrl: user.avatarUrl ?? existing.avatarUrl,
      role: existing.role,
      lastLoginAt: now,
      updatedAt: now,
    };
    this.users.set(user.id, updated);
    return Promise.resolve({ ...updated });
  }

  getUserById(userId: string): Promise<UserRecord | null> {
    const u = this.users.get(userId);
    return Promise.resolve(u ? { ...u } : null);
  }

  listUsers(filter: UserFilter = {}): Promise<PagedResult<AdminUserItem>> {
    const q = filter.query?.trim().toLowerCase() ?? '';
    const filtered = [...this.users.values()]
      .filter((u) => {
        if (filter.role && u.role !== filter.role) return false;
        if (filter.status && u.status !== filter.status) return false;
        if (!q) return true;
        return [u.id, u.name, u.email ?? '', u.username ?? ''].some((v) =>
          v.toLowerCase().includes(q),
        );
      })
      .sort((a, b) => b.lastLoginAt.localeCompare(a.lastLoginAt));
    const offset = Math.max(0, filter.offset ?? 0);
    const limit = Math.min(100, Math.max(1, filter.limit ?? 20));
    const callCounts = new Map<string, number>();
    for (const log of this.logs) {
      if (log.userId) callCounts.set(log.userId, (callCounts.get(log.userId) ?? 0) + 1);
    }
    return Promise.resolve({
      total: filtered.length,
      items: filtered.slice(offset, offset + limit).map((u) => ({
        id: u.id,
        provider: u.provider,
        name: u.name,
        username: u.username,
        email: u.email,
        avatarUrl: u.avatarUrl,
        role: u.role,
        status: u.status,
        creditBalance: u.creditBalance,
        totalCreditsEarned: u.totalCreditsEarned,
        totalCreditsSpent: u.totalCreditsSpent,
        callCount: callCounts.get(u.id) ?? 0,
        lastLoginAt: u.lastLoginAt,
        createdAt: u.createdAt,
      })),
    });
  }

  updateUser(userId: string, patch: { role?: UserRole; status?: UserStatus }): Promise<UserRecord> {
    const existing = this.users.get(userId);
    if (!existing) {
      return Promise.reject(new RepositoryError('用户不存在', 404, 'USER_NOT_FOUND'));
    }
    const updated: UserRecord = {
      ...existing,
      ...(patch.role ? { role: patch.role } : {}),
      ...(patch.status ? { status: patch.status } : {}),
      updatedAt: new Date().toISOString(),
    };
    this.users.set(userId, updated);
    return Promise.resolve({ ...updated });
  }

  hasActiveAdminForProviders(
    providers: readonly string[],
    adminAllowSet?: ReadonlySet<string>,
  ): Promise<boolean> {
    const providerSet = new Set(providers);
    if (providerSet.size === 0) return Promise.resolve(false);
    for (const u of this.users.values()) {
      if (u.status !== 'active' || !providerSet.has(u.provider)) continue;
      if (u.role === 'admin') return Promise.resolve(true);
      if (
        adminAllowSet &&
        matchesUserAllowEntry(
          {
            id: u.id,
            provider: u.provider,
            name: u.name,
            username: u.username ?? undefined,
            email: u.email ?? undefined,
          },
          adminAllowSet,
        )
      ) {
        return Promise.resolve(true);
      }
    }
    return Promise.resolve(false);
  }

  private toPublicApiKey(rec: StoredApiKeyRecord, includeUser = false): UserApiKeyItem {
    const user = includeUser ? this.users.get(rec.userId) : undefined;
    return {
      id: rec.id,
      userId: rec.userId,
      ...(includeUser ? { userName: user?.name ?? null, userEmail: user?.email ?? null } : {}),
      name: rec.name,
      keyPrefix: rec.keyPrefix,
      status: rec.status,
      lastUsedAt: rec.lastUsedAt,
      expiresAt: rec.expiresAt,
      createdAt: rec.createdAt,
      revokedAt: rec.revokedAt,
    };
  }

  listUserApiKeys(userId: string): Promise<UserApiKeyItem[]> {
    const items = [...this.apiKeys.values()]
      .filter((k) => k.userId === userId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((k) => this.toPublicApiKey(k));
    return Promise.resolve(items);
  }

  createUserApiKey(input: ApiKeyCreateInput): Promise<UserApiKeyItem> {
    const activeCount = [...this.apiKeys.values()].filter(
      (k) =>
        k.userId === input.userId &&
        k.status === 'active' &&
        (!k.expiresAt || Date.parse(k.expiresAt) > Date.now()),
    ).length;
    if (activeCount >= input.maxActiveKeys) {
      return Promise.reject(
        new RepositoryError(
          `每个账号最多同时持有 ${input.maxActiveKeys} 个有效 API 密钥，请先吊销旧密钥`,
          409,
          'API_KEY_LIMIT_EXCEEDED',
        ),
      );
    }
    const now = new Date().toISOString();
    const rec: StoredApiKeyRecord = {
      id: input.id,
      userId: input.userId,
      name: input.name,
      keyPrefix: input.keyPrefix,
      keyHash: input.keyHash,
      status: 'active',
      lastUsedAt: null,
      expiresAt: input.expiresAt,
      createdAt: now,
      revokedAt: null,
    };
    this.apiKeys.set(rec.id, rec);
    return Promise.resolve(this.toPublicApiKey(rec));
  }

  revokeUserApiKey(keyId: string, ownerUserId?: string): Promise<boolean> {
    const rec = this.apiKeys.get(keyId);
    if (!rec) return Promise.resolve(false);
    if (ownerUserId && rec.userId !== ownerUserId) return Promise.resolve(false);
    if (rec.status === 'revoked') return Promise.resolve(true);
    rec.status = 'revoked';
    rec.revokedAt = new Date().toISOString();
    return Promise.resolve(true);
  }

  listAdminApiKeys(filter: ApiKeyFilter = {}): Promise<PagedResult<UserApiKeyItem>> {
    const q = filter.query?.trim().toLowerCase() ?? '';
    const filtered = [...this.apiKeys.values()]
      .filter((k) => {
        if (filter.userId?.trim() && k.userId !== filter.userId.trim()) return false;
        if (filter.status && k.status !== filter.status) return false;
        if (!q) return true;
        const user = this.users.get(k.userId);
        return [
          k.id,
          k.name,
          k.keyPrefix,
          k.userId,
          user?.name ?? '',
          user?.email ?? '',
          user?.username ?? '',
        ].some((v) => v.toLowerCase().includes(q));
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const offset = Math.max(0, filter.offset ?? 0);
    const limit = Math.min(100, Math.max(1, filter.limit ?? 30));
    return Promise.resolve({
      total: filtered.length,
      items: filtered.slice(offset, offset + limit).map((k) => this.toPublicApiKey(k, true)),
    });
  }

  findActiveApiKeyByHash(keyHash: string): Promise<ApiKeyAuthRecord | null> {
    const now = Date.now();
    for (const rec of this.apiKeys.values()) {
      if (rec.keyHash !== keyHash) continue;
      if (rec.status !== 'active') return Promise.resolve(null);
      if (rec.expiresAt && Date.parse(rec.expiresAt) <= now) return Promise.resolve(null);
      const user = this.users.get(rec.userId);
      if (!user) return Promise.resolve(null);
      return Promise.resolve({ apiKeyId: rec.id, user: { ...user } });
    }
    return Promise.resolve(null);
  }

  touchApiKeyLastUsed(keyId: string): Promise<void> {
    const rec = this.apiKeys.get(keyId);
    if (rec) rec.lastUsedAt = new Date().toISOString();
    return Promise.resolve();
  }

  getAccountSummary(userId: string): Promise<CreditsSummary | null> {
    const user = this.users.get(userId);
    if (!user) return Promise.resolve(null);
    const today = getShanghaiDateString();
    const yesterday = getYesterdayDateString(today);
    const list = this.checkins.get(userId) ?? [];
    const latest = list[0];
    const checkedInToday = latest?.date === today;
    const currentStreak =
      latest && (latest.date === today || latest.date === yesterday) ? latest.streak : 0;
    const nextStreak = checkedInToday ? currentStreak : currentStreak + 1;
    return Promise.resolve({
      balance: user.creditBalance,
      totalEarned: user.totalCreditsEarned,
      totalSpent: user.totalCreditsSpent,
      checkedInToday,
      currentStreak,
      nextCheckinReward: computeCheckinReward(nextStreak, this.policy),
      billingEnabled: this.policy.billingEnabled,
    });
  }

  performDailyCheckin(userId: string): Promise<CheckinResponse> {
    const user = this.users.get(userId);
    if (!user) return Promise.reject(new RepositoryError('用户不存在', 404, 'USER_NOT_FOUND'));
    if (user.status === 'disabled') {
      return Promise.reject(new RepositoryError('当前账号已被禁用', 403, 'ACCOUNT_DISABLED'));
    }
    const today = getShanghaiDateString();
    const yesterday = getYesterdayDateString(today);
    const list = this.checkins.get(userId) ?? [];
    const latest = list[0];
    if (latest?.date === today) {
      return Promise.resolve({
        ok: true,
        alreadyCheckedIn: true,
        creditsAwarded: 0,
        streakDays: latest.streak,
        balance: user.creditBalance,
      });
    }

    const streakDays = latest?.date === yesterday ? latest.streak + 1 : 1;
    const creditsAwarded = computeCheckinReward(streakDays, this.policy);
    list.unshift({ date: today, streak: streakDays, credits: creditsAwarded });
    this.checkins.set(userId, list);

    const now = new Date().toISOString();
    const nextBalance = user.creditBalance + creditsAwarded;
    this.users.set(userId, {
      ...user,
      creditBalance: nextBalance,
      totalCreditsEarned: user.totalCreditsEarned + creditsAwarded,
      updatedAt: now,
    });
    if (creditsAwarded > 0) {
      this.ledger.unshift({
        id: this.ledgerSeq++,
        userId,
        delta: creditsAwarded,
        balanceAfter: nextBalance,
        kind: 'daily_checkin',
        refType: 'checkin',
        refId: today,
        note: `每日签到（连续 ${streakDays} 天）`,
        actorUserId: null,
        createdAt: now,
      });
    }
    return Promise.resolve({
      ok: true,
      alreadyCheckedIn: false,
      creditsAwarded,
      streakDays,
      balance: nextBalance,
    });
  }

  reserveCredits(
    userId: string,
    credits: number,
    _reservationId: string,
    _note: string,
  ): Promise<{ reserved: number; balanceAfter: number }> {
    const user = this.users.get(userId);
    if (!user) return Promise.reject(new RepositoryError('用户不存在', 404, 'USER_NOT_FOUND'));
    if (user.status === 'disabled') {
      return Promise.reject(
        new RepositoryError('当前账号已被禁用，请联系管理员', 403, 'ACCOUNT_DISABLED'),
      );
    }
    const safeCredits = Math.max(0, Math.floor(credits));
    if (user.creditBalance < safeCredits) {
      return Promise.reject(
        new RepositoryError(
          `积分不足：预计至少需要 ${safeCredits} 积分，当前余额 ${user.creditBalance} 积分`,
          402,
          'INSUFFICIENT_CREDITS',
          { requiredCredits: safeCredits, balance: user.creditBalance },
        ),
      );
    }
    if (safeCredits === 0) {
      return Promise.resolve({ reserved: 0, balanceAfter: user.creditBalance });
    }
    const nextBalance = user.creditBalance - safeCredits;
    this.users.set(userId, {
      ...user,
      creditBalance: nextBalance,
      totalCreditsSpent: user.totalCreditsSpent + safeCredits,
      updatedAt: new Date().toISOString(),
    });
    return Promise.resolve({ reserved: safeCredits, balanceAfter: nextBalance });
  }

  async settleReservedCall(
    entry: CallLogInput,
    settlement?: CallSettlementSpec,
  ): Promise<SettledCallResult> {
    if (!settlement) {
      const logId = await this.recordCallLog(entry);
      return { logId, creditsCharged: entry.creditsCharged, balanceAfter: null };
    }

    const user = this.users.get(settlement.userId);
    if (!user) {
      const logId = await this.recordCallLog({ ...entry, creditsCharged: 0 });
      return { logId, creditsCharged: 0, balanceAfter: null };
    }

    const safeReserved = Math.max(0, Math.floor(settlement.reservedCredits));
    const safeDesired = Math.max(0, Math.floor(settlement.desiredCredits));
    let actualCharged: number;
    let nextBalance: number;
    let nextSpent: number;

    if (safeDesired <= safeReserved) {
      const refund = safeReserved - safeDesired;
      actualCharged = safeDesired;
      nextBalance = user.creditBalance + refund;
      nextSpent = Math.max(0, user.totalCreditsSpent - refund);
    } else {
      const extraNeeded = safeDesired - safeReserved;
      const extraCharged = Math.min(user.creditBalance, extraNeeded);
      actualCharged = safeReserved + extraCharged;
      nextBalance = user.creditBalance - extraCharged;
      nextSpent = user.totalCreditsSpent + extraCharged;
    }

    const now = new Date().toISOString();
    this.users.set(settlement.userId, {
      ...user,
      creditBalance: nextBalance,
      totalCreditsSpent: nextSpent,
      updatedAt: now,
    });

    const logId = await this.recordCallLog({ ...entry, creditsCharged: actualCharged });
    if (actualCharged > 0) {
      this.ledger.unshift({
        id: this.ledgerSeq++,
        userId: settlement.userId,
        delta: -actualCharged,
        balanceAfter: nextBalance,
        kind: 'usage_charge',
        refType: 'call_log',
        refId: String(logId),
        note: settlement.note,
        actorUserId: null,
        createdAt: now,
      });
    }

    return { logId, creditsCharged: actualCharged, balanceAfter: nextBalance };
  }

  chargeUsage(
    userId: string,
    credits: number,
    refId: string,
    note: string,
  ): Promise<{ balanceAfter: number }> {
    const user = this.users.get(userId);
    if (!user) return Promise.reject(new RepositoryError('用户不存在', 404, 'USER_NOT_FOUND'));
    const safeCredits = Math.max(0, Math.floor(credits));
    if (safeCredits === 0) return Promise.resolve({ balanceAfter: user.creditBalance });
    const nextBalance = Math.max(0, user.creditBalance - safeCredits);
    const actual = user.creditBalance - nextBalance;
    const now = new Date().toISOString();
    this.users.set(userId, {
      ...user,
      creditBalance: nextBalance,
      totalCreditsSpent: user.totalCreditsSpent + actual,
      updatedAt: now,
    });
    this.ledger.unshift({
      id: this.ledgerSeq++,
      userId,
      delta: -actual,
      balanceAfter: nextBalance,
      kind: 'usage_charge',
      refType: 'call_log',
      refId,
      note,
      actorUserId: null,
      createdAt: now,
    });
    return Promise.resolve({ balanceAfter: nextBalance });
  }

  adjustCredits(
    userId: string,
    delta: number,
    note: string,
    actorUserId: string,
  ): Promise<{ balanceAfter: number }> {
    const user = this.users.get(userId);
    if (!user) return Promise.reject(new RepositoryError('用户不存在', 404, 'USER_NOT_FOUND'));
    const safeDelta = Math.trunc(delta);
    const nextBalance = user.creditBalance + safeDelta;
    if (nextBalance < 0) {
      return Promise.reject(new RepositoryError('扣减后余额不能小于 0', 400, 'INVALID_BALANCE'));
    }
    const now = new Date().toISOString();
    this.users.set(userId, {
      ...user,
      creditBalance: nextBalance,
      totalCreditsEarned: user.totalCreditsEarned + (safeDelta > 0 ? safeDelta : 0),
      updatedAt: now,
    });
    this.ledger.unshift({
      id: this.ledgerSeq++,
      userId,
      delta: safeDelta,
      balanceAfter: nextBalance,
      kind: 'admin_adjust',
      refType: 'admin',
      refId: actorUserId,
      note: note || '管理员积分调整',
      actorUserId,
      createdAt: now,
    });
    return Promise.resolve({ balanceAfter: nextBalance });
  }

  listLedger(
    userId: string,
    limit = 30,
    offset = 0,
    kind?: CreditLedgerKind,
  ): Promise<PagedResult<CreditLedgerItem>> {
    const filtered = this.ledger.filter(
      (item) => item.userId === userId && (!kind || item.kind === kind),
    );
    const safeLimit = Math.min(100, Math.max(1, limit));
    const safeOffset = Math.max(0, offset);
    const page = filtered.slice(safeOffset, safeOffset + safeLimit).map((item) => {
      if (item.refType === 'call_log' && item.refId) {
        const matchedLog = this.logs.find((log) => String(log.id) === item.refId);
        if (matchedLog) {
          return {
            ...item,
            callLog: {
              id: matchedLog.id,
              operation: matchedLog.operation,
              modelId: matchedLog.modelId,
              modelName: matchedLog.modelName,
              status: matchedLog.status,
              totalTokens: matchedLog.totalTokens,
              elapsedMs: matchedLog.elapsedMs,
            },
          };
        }
      }
      return { ...item, callLog: null };
    });
    return Promise.resolve({
      total: filtered.length,
      items: page,
    });
  }

  recordCallLog(entry: CallLogInput): Promise<number> {
    const id = this.logSeq++;
    const user = entry.userId ? this.users.get(entry.userId) : undefined;
    this.logs.unshift({
      id,
      requestId: entry.requestId,
      userId: entry.userId,
      userName: user?.name ?? null,
      userEmail: user?.email ?? null,
      modelId: entry.modelId,
      modelName: entry.modelName,
      operation: entry.operation,
      status: entry.status,
      httpStatus: entry.httpStatus,
      errorCode: entry.errorCode,
      inputChars: entry.inputChars,
      outputChars: entry.outputChars,
      inputTokens: entry.inputTokens,
      outputTokens: entry.outputTokens,
      totalTokens: entry.totalTokens,
      tokenSource: entry.tokenSource,
      creditsCharged: entry.creditsCharged,
      queueWaitMs: entry.queueWaitMs,
      elapsedMs: entry.elapsedMs,
      upstreamVersion: entry.upstreamVersion,
      clientIp: entry.clientIp,
      createdAt: new Date().toISOString(),
    });
    return Promise.resolve(id);
  }

  listCallLogs(filter: CallLogFilter = {}): Promise<PagedResult<CallLogItem>> {
    const filtered = this.logs.filter((l) => {
      if (filter.userId?.trim() && l.userId !== filter.userId.trim()) return false;
      if (filter.modelId?.trim() && l.modelId !== filter.modelId.trim()) return false;
      if (filter.operation && l.operation !== filter.operation) return false;
      if (filter.status && l.status !== filter.status) return false;
      return true;
    });
    const offset = Math.max(0, filter.offset ?? 0);
    const limit = Math.min(100, Math.max(1, filter.limit ?? 30));
    return Promise.resolve({
      total: filtered.length,
      items: filtered.slice(offset, offset + limit),
    });
  }

  private aggregateLogs(userId?: string): {
    callsToday: number;
    totalCalls: number;
    totalTokens: number;
    totalCreditsSpent: number;
    successRate: number;
    byModel: AdminOverview['byModel'];
    byOperation: AdminOverview['byOperation'];
  } {
    const today = getShanghaiDateString();
    const scopedLogs = userId ? this.logs.filter((l) => l.userId === userId) : this.logs;
    let okCalls = 0;
    let callsToday = 0;
    let totalTokens = 0;
    let totalCreditsSpent = 0;
    const byModelMap = new Map<
      string,
      {
        modelId: string;
        modelName: string;
        calls: number;
        totalTokens: number;
        creditsCharged: number;
      }
    >();
    const byOpMap = new Map<
      string,
      { operation: string; calls: number; totalTokens: number; creditsCharged: number }
    >();

    for (const l of scopedLogs) {
      if (l.status === 'ok') okCalls += 1;
      if (getShanghaiDateString(new Date(l.createdAt)) === today) callsToday += 1;
      totalTokens += l.totalTokens;
      totalCreditsSpent += l.creditsCharged;

      const mid = l.modelId ?? 'default';
      const mEntry = byModelMap.get(mid) ?? {
        modelId: mid,
        modelName: l.modelName ?? mid,
        calls: 0,
        totalTokens: 0,
        creditsCharged: 0,
      };
      mEntry.calls += 1;
      mEntry.totalTokens += l.totalTokens;
      mEntry.creditsCharged += l.creditsCharged;
      byModelMap.set(mid, mEntry);

      const oEntry = byOpMap.get(l.operation) ?? {
        operation: l.operation,
        calls: 0,
        totalTokens: 0,
        creditsCharged: 0,
      };
      oEntry.calls += 1;
      oEntry.totalTokens += l.totalTokens;
      oEntry.creditsCharged += l.creditsCharged;
      byOpMap.set(l.operation, oEntry);
    }

    return {
      callsToday,
      totalCalls: scopedLogs.length,
      totalTokens,
      totalCreditsSpent,
      successRate:
        scopedLogs.length > 0 ? Math.round((okCalls / scopedLogs.length) * 10000) / 10000 : 1,
      byModel: [...byModelMap.values()].sort((a, b) => b.calls - a.calls),
      byOperation: [...byOpMap.values()].sort((a, b) => b.calls - a.calls),
    };
  }

  getAdminOverview(): Promise<AdminOverview> {
    const nowMs = Date.now();
    const activeUsers24h = [...this.users.values()].filter(
      (u) => nowMs - Date.parse(u.lastLoginAt) <= 86_400_000,
    ).length;

    return Promise.resolve({
      totalUsers: this.users.size,
      activeUsers24h,
      ...this.aggregateLogs(),
    });
  }

  async getAccountOverview(userId: string): Promise<AccountOverview | null> {
    const credits = await this.getAccountSummary(userId);
    if (!credits) return null;
    return {
      credits,
      ...this.aggregateLogs(userId),
    };
  }

  listModels(includeDisabled = false): Promise<DbModelRecord[]> {
    return Promise.resolve(
      [...this.models.values()]
        .filter((m) => includeDisabled || m.enabled)
        .sort(
          (a, b) =>
            Number(b.isDefault) - Number(a.isDefault) ||
            a.sortOrder - b.sortOrder ||
            a.id.localeCompare(b.id),
        )
        .map((m) => ({ ...m })),
    );
  }

  getModelById(id: string): Promise<DbModelRecord | null> {
    const m = this.models.get(id);
    return Promise.resolve(m ? { ...m } : null);
  }

  async getDefaultModel(): Promise<DbModelRecord | null> {
    const list = await this.listModels(false);
    return list[0] ?? null;
  }

  upsertModel(
    id: string,
    input: AdminModelUpsert,
    encryptedInlineKey?: string | null,
  ): Promise<DbModelRecord> {
    const existing = this.models.get(id);
    const otherEnabled = [...this.models.values()].filter((m) => m.enabled && m.id !== id);
    if (!input.enabled && existing?.enabled && otherEnabled.length === 0) {
      return Promise.reject(
        new RepositoryError('至少需要保留一个启用状态的模型', 400, 'LAST_ENABLED_MODEL'),
      );
    }
    if (input.isDefault && !input.enabled) {
      return Promise.reject(
        new RepositoryError('默认模型必须处于启用状态', 400, 'DEFAULT_MODEL_MUST_BE_ENABLED'),
      );
    }
    if (input.isDefault) {
      for (const m of this.models.values()) {
        if (m.id !== id && m.isDefault) m.isDefault = false;
      }
    } else if (existing?.isDefault && otherEnabled.length > 0) {
      const nextDef = otherEnabled.sort(
        (a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id),
      )[0];
      if (nextDef) nextDef.isDefault = true;
    }

    const normalizedUpstreamUrl = input.upstreamBaseUrl.replace(/\/+$/, '');
    const upstreamChanged = Boolean(existing && existing.upstreamBaseUrl !== normalizedUpstreamUrl);
    const nextIsDefault = input.isDefault || (otherEnabled.length === 0 && input.enabled);
    let nextEncrypted = existing?.apiKeyEncrypted ?? null;
    if (input.clearInlineApiKey || (upstreamChanged && encryptedInlineKey === undefined)) {
      nextEncrypted = null;
    } else if (encryptedInlineKey !== undefined) {
      nextEncrypted = encryptedInlineKey;
    }

    const now = new Date().toISOString();
    const record: DbModelRecord = {
      id,
      name: input.name,
      description: input.description,
      upstreamBaseUrl: input.upstreamBaseUrl.replace(/\/+$/, ''),
      authMode: input.authMode,
      apiKeyRef:
        input.authMode === 'file' ? input.apiKeyRef?.trim() || existing?.apiKeyRef || null : null,
      apiKeyEncrypted: nextEncrypted,
      hasInlineApiKey: Boolean(nextEncrypted),
      enabled: input.enabled,
      isDefault: nextIsDefault,
      sortOrder: input.sortOrder,
      supportsScan: input.supportsScan,
      supportsSurgical: input.supportsSurgical,
      supportsRewrite: input.supportsRewrite,
      scanCreditsPer1kTokens: input.scanCreditsPer1kTokens,
      inputCreditsPer1kTokens: input.inputCreditsPer1kTokens,
      outputCreditsPer1kTokens: input.outputCreditsPer1kTokens,
      minChargeCredits: input.minChargeCredits,
      maxConcurrency: input.maxConcurrency,
      scanTimeoutMs: input.scanTimeoutMs,
      surgicalTimeoutMs: input.surgicalTimeoutMs,
      rewriteTimeoutMs: input.rewriteTimeoutMs,
      warmTtlSec: input.warmTtlSec,
      healthCooldownSec: input.healthCooldownSec,
      healthPath: input.healthPath,
      authHeader: input.authHeader,
      authScheme: input.authScheme,
      notes: input.notes,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    this.models.set(id, record);
    return Promise.resolve({ ...record });
  }

  deleteModel(id: string): Promise<void> {
    const existing = this.models.get(id);
    if (!existing) return Promise.reject(new RepositoryError('模型不存在', 404, 'MODEL_NOT_FOUND'));
    const otherEnabled = [...this.models.values()].filter((m) => m.enabled && m.id !== id);
    if (existing.enabled && otherEnabled.length === 0) {
      return Promise.reject(
        new RepositoryError('不能删除最后一个启用的模型', 400, 'LAST_ENABLED_MODEL'),
      );
    }
    this.models.delete(id);
    if (existing.isDefault && otherEnabled.length > 0) {
      const nextDef = otherEnabled.sort(
        (a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id),
      )[0];
      if (nextDef) nextDef.isDefault = true;
    }
    return Promise.resolve();
  }

  getCreditsPolicy(): Promise<CreditsPolicySettings> {
    return Promise.resolve({ ...this.policy });
  }

  updateCreditsPolicy(patch: Partial<CreditsPolicySettings>): Promise<CreditsPolicySettings> {
    const next = CreditsPolicySettingsSchema.parse({ ...this.policy, ...patch });
    if (next.dailyCheckinMaxCredits < next.dailyCheckinCredits) {
      next.dailyCheckinMaxCredits = next.dailyCheckinCredits;
    }
    this.policy = next;
    return Promise.resolve({ ...this.policy });
  }

  getExistingRuntimeSecrets(): Promise<RuntimeSecretsRecord | null> {
    return Promise.resolve(this.runtimeSecrets ? { ...this.runtimeSecrets } : null);
  }

  getOrInitRuntimeSecrets(seedSecret?: string): Promise<RuntimeSecretsRecord> {
    if (!this.runtimeSecrets) {
      this.runtimeSecrets = {
        sessionSecret:
          seedSecret && seedSecret.length >= 32 ? seedSecret : randomBytes(32).toString('hex'),
      };
    }
    return Promise.resolve({ ...this.runtimeSecrets });
  }

  getStoredSystemConfig(): Promise<StoredSystemConfig | null> {
    if (!this.storedSystemConfig) return Promise.resolve(null);
    const parsed = StoredSystemConfigSchema.safeParse(this.storedSystemConfig);
    return Promise.resolve(parsed.success ? structuredClone(parsed.data) : null);
  }

  saveStoredSystemConfig(value: StoredSystemConfig): Promise<StoredSystemConfig> {
    this.storedSystemConfig = structuredClone(value);
    return Promise.resolve(structuredClone(this.storedSystemConfig));
  }

  private toPublicWord(rec: StoredSensitiveWordRecord): SensitiveWordItem {
    return {
      id: rec.id,
      word: rec.word,
      category: rec.category,
      severity: rec.severity,
      source: rec.source,
      enabled: rec.enabled,
      note: rec.note,
      createdAt: rec.createdAt,
      updatedAt: rec.updatedAt,
    };
  }

  listSensitiveWords(filter: SensitiveWordFilter = {}): Promise<PagedResult<SensitiveWordItem>> {
    const q = filter.query?.trim().toLowerCase() ?? '';
    const list = [...this.sensitiveWords.values()]
      .filter((w) => {
        if (q && !w.word.toLowerCase().includes(q) && !w.note.toLowerCase().includes(q)) {
          return false;
        }
        if (filter.category && w.category !== filter.category) return false;
        if (filter.severity && w.severity !== filter.severity) return false;
        if (filter.enabled !== undefined && w.enabled !== filter.enabled) return false;
        return true;
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id - a.id);

    const offset = Math.max(0, filter.offset ?? 0);
    const limit = Math.min(100, Math.max(1, filter.limit ?? 30));
    return Promise.resolve({
      total: list.length,
      items: list.slice(offset, offset + limit).map((w) => this.toPublicWord(w)),
    });
  }

  getSensitiveWordStats(): Promise<Omit<SensitiveWordStats, 'cache'>> {
    const byCat = new Map<string, { category: string; total: number; enabled: number }>();
    let enabledWords = 0;
    for (const w of this.sensitiveWords.values()) {
      if (w.enabled) enabledWords += 1;
      const entry = byCat.get(w.category) ?? { category: w.category, total: 0, enabled: 0 };
      entry.total += 1;
      if (w.enabled) entry.enabled += 1;
      byCat.set(w.category, entry);
    }
    return Promise.resolve({
      totalWords: this.sensitiveWords.size,
      enabledWords,
      byCategory: [...byCat.values()].sort((a, b) => b.total - a.total),
    });
  }

  listActiveSensitiveWords(): Promise<ActiveSensitiveWordEntry[]> {
    return Promise.resolve(
      [...this.sensitiveWords.values()]
        .filter((w) => w.enabled)
        .map((w) => ({
          word: w.word,
          wordNormalized: w.wordNormalized,
          category: w.category,
          severity: w.severity,
        })),
    );
  }

  getSensitiveWordsFingerprint(): Promise<SensitiveWordsFingerprint> {
    let maxUpdatedAt: string | null = null;
    for (const w of this.sensitiveWords.values()) {
      if (!maxUpdatedAt || w.updatedAt > maxUpdatedAt) {
        maxUpdatedAt = w.updatedAt;
      }
    }
    return Promise.resolve({
      count: this.sensitiveWords.size,
      maxUpdatedAt,
    });
  }

  createSensitiveWord(
    input: SensitiveWordCreate & { source?: string },
  ): Promise<SensitiveWordItem> {
    const word = input.word.trim();
    const norm = normalizeSensitiveWord(word);
    if ([...norm].length < 2) {
      return Promise.reject(
        new RepositoryError('敏感词规范化后长度至少需要 2 个字符', 400, 'VALIDATION_ERROR'),
      );
    }
    for (const existing of this.sensitiveWords.values()) {
      if (existing.wordNormalized === norm) {
        return Promise.reject(
          new RepositoryError(`敏感词「${word}」已存在`, 409, 'DUPLICATE_WORD'),
        );
      }
    }
    const id = this.wordSeq++;
    const now = new Date().toISOString();
    const rec: StoredSensitiveWordRecord = {
      id,
      word,
      wordNormalized: norm,
      category: input.category,
      severity: input.severity,
      source: input.source?.trim() || 'manual',
      enabled: input.enabled,
      note: input.note ?? '',
      createdAt: now,
      updatedAt: now,
    };
    this.sensitiveWords.set(id, rec);
    return Promise.resolve(this.toPublicWord(rec));
  }

  bulkImportSensitiveWords(
    input: SensitiveWordImport,
  ): Promise<{ inserted: number; skipped: number; total: number }> {
    const existingNorms = new Set([...this.sensitiveWords.values()].map((w) => w.wordNormalized));
    let inserted = 0;
    const now = new Date().toISOString();
    for (const raw of input.words) {
      const word = raw.trim();
      const norm = normalizeSensitiveWord(word);
      if ([...norm].length < 2 || [...word].length > 64) continue;
      if (existingNorms.has(norm)) continue;
      existingNorms.add(norm);
      const id = this.wordSeq++;
      this.sensitiveWords.set(id, {
        id,
        word,
        wordNormalized: norm,
        category: input.category,
        severity: input.severity,
        source: input.source,
        enabled: true,
        note: '',
        createdAt: now,
        updatedAt: now,
      });
      inserted += 1;
    }
    return Promise.resolve({
      inserted,
      skipped: Math.max(0, input.words.length - inserted),
      total: input.words.length,
    });
  }

  updateSensitiveWord(id: number, patch: SensitiveWordUpdate): Promise<SensitiveWordItem> {
    const existing = this.sensitiveWords.get(id);
    if (!existing) {
      return Promise.reject(new RepositoryError('敏感词不存在', 404, 'WORD_NOT_FOUND'));
    }
    const nextWord = patch.word !== undefined ? patch.word.trim() : existing.word;
    const nextNorm =
      patch.word !== undefined ? normalizeSensitiveWord(nextWord) : existing.wordNormalized;
    if ([...nextNorm].length < 2) {
      return Promise.reject(
        new RepositoryError('敏感词规范化后长度至少需要 2 个字符', 400, 'VALIDATION_ERROR'),
      );
    }
    for (const other of this.sensitiveWords.values()) {
      if (other.id !== id && other.wordNormalized === nextNorm) {
        return Promise.reject(
          new RepositoryError(`敏感词「${nextWord}」已存在`, 409, 'DUPLICATE_WORD'),
        );
      }
    }
    const next: StoredSensitiveWordRecord = {
      ...existing,
      word: nextWord,
      wordNormalized: nextNorm,
      category: patch.category ?? existing.category,
      severity: patch.severity ?? existing.severity,
      enabled: patch.enabled ?? existing.enabled,
      note: patch.note ?? existing.note,
      updatedAt: new Date().toISOString(),
    };
    this.sensitiveWords.set(id, next);
    return Promise.resolve(this.toPublicWord(next));
  }

  deleteSensitiveWord(id: number): Promise<void> {
    if (!this.sensitiveWords.delete(id)) {
      return Promise.reject(new RepositoryError('敏感词不存在', 404, 'WORD_NOT_FOUND'));
    }
    return Promise.resolve();
  }

  getSensitiveWordPolicy(): Promise<SensitiveWordPolicy> {
    return Promise.resolve({ ...this.sensitiveWordPolicy });
  }

  updateSensitiveWordPolicy(patch: Partial<SensitiveWordPolicy>): Promise<SensitiveWordPolicy> {
    this.sensitiveWordPolicy = SensitiveWordPolicySchema.parse({
      ...this.sensitiveWordPolicy,
      ...patch,
    });
    return Promise.resolve({ ...this.sensitiveWordPolicy });
  }
}
