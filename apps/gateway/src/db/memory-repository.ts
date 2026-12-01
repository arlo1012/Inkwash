import type {
  AdminModelUpsert,
  AdminOverview,
  AdminUserItem,
  AuthUser,
  CallLogItem,
  CheckinResponse,
  CreditLedgerItem,
  CreditsPolicySettings,
  CreditsSummary,
  UserRole,
  UserStatus,
} from '@inkwash/core';
import { CreditsPolicySettingsSchema } from '@inkwash/core';
import type { GatewayConfig } from '../config.js';
import {
  computeCheckinReward,
  getShanghaiDateString,
  getYesterdayDateString,
  RepositoryError,
  type CallLogFilter,
  type CallLogInput,
  type DbModelRecord,
  type GatewayRepository,
  type PagedResult,
  type UserFilter,
  type UserRecord,
} from './repository.js';

export class MemoryGatewayRepository implements GatewayRepository {
  private readonly users = new Map<string, UserRecord>();
  private readonly models = new Map<string, DbModelRecord>();
  private readonly ledger: CreditLedgerItem[] = [];
  private readonly checkins = new Map<string, { date: string; streak: number; credits: number }[]>();
  private readonly logs: CallLogItem[] = [];
  private policy: CreditsPolicySettings;
  private ledgerSeq = 1;
  private logSeq = 1;

  constructor(private readonly config: GatewayConfig) {
    this.policy = {
      billingEnabled: true,
      signupBonusCredits: config.billingDefaults.signupBonusCredits,
      dailyCheckinCredits: config.billingDefaults.dailyCheckinCredits,
      dailyCheckinStreakBonus: 10,
      dailyCheckinMaxCredits: Math.max(config.billingDefaults.dailyCheckinCredits, 100),
    };
  }

  init(): Promise<void> {
    if (this.models.size === 0 && this.config.inkwash.upstreamBaseUrl) {
      const now = new Date().toISOString();
      this.models.set('v1', {
        id: 'v1',
        name: 'Inkwash v1 (主力版)',
        description: '默认配置上游服务',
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
        createdAt: now,
        updatedAt: now,
      });
    }
    return Promise.resolve();
  }

  close(): Promise<void> {
    return Promise.resolve();
  }

  ensureUser(user: AuthUser, isEnvAdmin: boolean): Promise<UserRecord> {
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
        role: isEnvAdmin ? 'admin' : 'user',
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
      role: isEnvAdmin ? 'admin' : existing.role,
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

  updateUser(
    userId: string,
    patch: { role?: UserRole; status?: UserStatus },
  ): Promise<UserRecord> {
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
  ): Promise<PagedResult<CreditLedgerItem>> {
    const filtered = this.ledger.filter((item) => item.userId === userId);
    const safeLimit = Math.min(100, Math.max(1, limit));
    const safeOffset = Math.max(0, offset);
    return Promise.resolve({
      total: filtered.length,
      items: filtered.slice(safeOffset, safeOffset + safeLimit),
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

  getAdminOverview(): Promise<AdminOverview> {
    const nowMs = Date.now();
    const today = getShanghaiDateString();
    let okCalls = 0;
    let callsToday = 0;
    let totalTokens = 0;
    let totalCreditsSpent = 0;
    const byModelMap = new Map<
      string,
      { modelId: string; modelName: string; calls: number; totalTokens: number; creditsCharged: number }
    >();
    const byOpMap = new Map<
      string,
      { operation: string; calls: number; totalTokens: number; creditsCharged: number }
    >();

    for (const l of this.logs) {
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

    const activeUsers24h = [...this.users.values()].filter(
      (u) => nowMs - Date.parse(u.lastLoginAt) <= 86_400_000,
    ).length;

    return Promise.resolve({
      totalUsers: this.users.size,
      activeUsers24h,
      callsToday,
      totalCalls: this.logs.length,
      totalTokens,
      totalCreditsSpent,
      successRate:
        this.logs.length > 0 ? Math.round((okCalls / this.logs.length) * 10000) / 10000 : 1,
      byModel: [...byModelMap.values()],
      byOperation: [...byOpMap.values()],
    });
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

    const nextIsDefault = input.isDefault || (otherEnabled.length === 0 && input.enabled);
    let nextEncrypted = existing?.apiKeyEncrypted ?? null;
    if (input.clearInlineApiKey) nextEncrypted = null;
    else if (encryptedInlineKey !== undefined) nextEncrypted = encryptedInlineKey;

    const now = new Date().toISOString();
    const record: DbModelRecord = {
      id,
      name: input.name,
      description: input.description,
      upstreamBaseUrl: input.upstreamBaseUrl.replace(/\/+$/, ''),
      authMode: input.authMode,
      apiKeyRef:
        input.authMode === 'file' ? (input.apiKeyRef?.trim() || existing?.apiKeyRef || null) : null,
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

  updateCreditsPolicy(
    patch: Partial<CreditsPolicySettings>,
  ): Promise<CreditsPolicySettings> {
    const next = CreditsPolicySettingsSchema.parse({ ...this.policy, ...patch });
    if (next.dailyCheckinMaxCredits < next.dailyCheckinCredits) {
      next.dailyCheckinMaxCredits = next.dailyCheckinCredits;
    }
    this.policy = next;
    return Promise.resolve({ ...this.policy });
  }
}
