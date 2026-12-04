import type {
  AccountOverview,
  AdminOverview,
  CallLogItem,
  CheckinResponse,
  CreditLedgerItem,
  CreditLedgerKind,
  CreditsSummary,
} from '@inkwash/core';
import {
  computeCheckinReward,
  getShanghaiDateString,
  getYesterdayDateString,
  RepositoryError,
  type CallLogFilter,
  type CallLogInput,
  type CallSettlementSpec,
  type PagedResult,
  type ReclaimedReservationsResult,
  type SettledCallResult,
} from '../repository.js';
import {
  clampPagination,
  computeSettlementAmounts,
  DEFAULT_RESERVATION_TTL_MS,
  type MemoryStore,
} from '../shared.js';

export function getMemoryAccountSummary(
  store: MemoryStore,
  userId: string,
): Promise<CreditsSummary | null> {
  const user = store.users.get(userId);
  if (!user) return Promise.resolve(null);
  const today = getShanghaiDateString();
  const yesterday = getYesterdayDateString(today);
  const list = store.checkins.get(userId) ?? [];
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
    nextCheckinReward: computeCheckinReward(nextStreak, store.policy),
    billingEnabled: store.policy.billingEnabled,
  });
}

export function performMemoryDailyCheckin(
  store: MemoryStore,
  userId: string,
): Promise<CheckinResponse> {
  const user = store.users.get(userId);
  if (!user) return Promise.reject(new RepositoryError('用户不存在', 404, 'USER_NOT_FOUND'));
  if (user.status === 'disabled') {
    return Promise.reject(new RepositoryError('当前账号已被禁用', 403, 'ACCOUNT_DISABLED'));
  }
  const today = getShanghaiDateString();
  const yesterday = getYesterdayDateString(today);
  const list = store.checkins.get(userId) ?? [];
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
  const creditsAwarded = computeCheckinReward(streakDays, store.policy);
  list.unshift({ date: today, streak: streakDays, credits: creditsAwarded });
  store.checkins.set(userId, list);

  const now = new Date().toISOString();
  const nextBalance = user.creditBalance + creditsAwarded;
  store.users.set(userId, {
    ...user,
    creditBalance: nextBalance,
    totalCreditsEarned: user.totalCreditsEarned + creditsAwarded,
    updatedAt: now,
  });
  if (creditsAwarded > 0) {
    store.ledger.unshift({
      id: store.ledgerSeq++,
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

export function reserveMemoryCredits(
  store: MemoryStore,
  userId: string,
  credits: number,
  reservationId: string,
  note: string,
  ttlMs = DEFAULT_RESERVATION_TTL_MS,
): Promise<{ reserved: number; balanceAfter: number }> {
  const user = store.users.get(userId);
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
  const nowMs = Date.now();
  const safeTtlMs = Math.max(1, Math.floor(ttlMs));
  const nextBalance = user.creditBalance - safeCredits;
  store.users.set(userId, {
    ...user,
    creditBalance: nextBalance,
    totalCreditsSpent: user.totalCreditsSpent + safeCredits,
    updatedAt: new Date(nowMs).toISOString(),
  });
  store.reservations.set(reservationId, {
    reservationId,
    userId,
    credits: safeCredits,
    note,
    createdAtMs: nowMs,
    expiresAtMs: nowMs + safeTtlMs,
    settledAtMs: null,
  });
  return Promise.resolve({ reserved: safeCredits, balanceAfter: nextBalance });
}

export function recordMemoryCallLog(store: MemoryStore, entry: CallLogInput): Promise<number> {
  const id = store.logSeq++;
  const user = entry.userId ? store.users.get(entry.userId) : undefined;
  store.logs.unshift({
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

export async function settleMemoryReservedCall(
  store: MemoryStore,
  entry: CallLogInput,
  settlement?: CallSettlementSpec,
): Promise<SettledCallResult> {
  if (!settlement) {
    const logId = await recordMemoryCallLog(store, entry);
    return { logId, creditsCharged: entry.creditsCharged, balanceAfter: null };
  }

  let effectiveReserved = settlement.reservedCredits;
  let alreadySettled = false;
  if (settlement.reservationId && settlement.reservedCredits > 0) {
    const reservation = store.reservations.get(settlement.reservationId);
    if (reservation) {
      if (reservation.settledAtMs !== null) {
        alreadySettled = true;
      } else if (reservation.userId === settlement.userId) {
        reservation.settledAtMs = Date.now();
        effectiveReserved = reservation.credits;
      }
    }
  }

  const user = store.users.get(settlement.userId);
  if (!user) {
    const logId = await recordMemoryCallLog(store, { ...entry, creditsCharged: 0 });
    return { logId, creditsCharged: 0, balanceAfter: null };
  }

  if (alreadySettled) {
    const logId = await recordMemoryCallLog(store, { ...entry, creditsCharged: 0 });
    return { logId, creditsCharged: 0, balanceAfter: user.creditBalance };
  }

  const { actualCharged, nextBalance, nextSpent } = computeSettlementAmounts(
    user.creditBalance,
    user.totalCreditsSpent,
    effectiveReserved,
    settlement.desiredCredits,
  );

  const now = new Date().toISOString();
  store.users.set(settlement.userId, {
    ...user,
    creditBalance: nextBalance,
    totalCreditsSpent: nextSpent,
    updatedAt: now,
  });

  const logId = await recordMemoryCallLog(store, { ...entry, creditsCharged: actualCharged });
  if (actualCharged > 0) {
    store.ledger.unshift({
      id: store.ledgerSeq++,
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

export function reclaimExpiredMemoryReservations(
  store: MemoryStore,
  now: Date = new Date(),
): Promise<ReclaimedReservationsResult> {
  const nowMs = now.getTime();
  const nowIso = now.toISOString();
  let reclaimedCount = 0;
  let refundedCredits = 0;

  for (const reservation of store.reservations.values()) {
    if (reservation.settledAtMs !== null || reservation.expiresAtMs > nowMs) continue;
    reservation.settledAtMs = nowMs;
    const user = store.users.get(reservation.userId);
    if (!user) continue;

    reclaimedCount += 1;
    const refund = Math.max(0, reservation.credits);
    if (refund <= 0) continue;

    const nextBalance = user.creditBalance + refund;
    const nextSpent = Math.max(0, user.totalCreditsSpent - refund);
    store.users.set(reservation.userId, {
      ...user,
      creditBalance: nextBalance,
      totalCreditsSpent: nextSpent,
      updatedAt: nowIso,
    });
    refundedCredits += refund;
    store.ledger.unshift({
      id: store.ledgerSeq++,
      userId: reservation.userId,
      delta: refund,
      balanceAfter: nextBalance,
      kind: 'refund',
      refType: 'reservation_expired',
      refId: reservation.reservationId,
      note: reservation.note ? `${reservation.note}（超时自动退回）` : '预占积分超时自动退回',
      actorUserId: null,
      createdAt: nowIso,
    });
  }

  return Promise.resolve({ reclaimedCount, refundedCredits });
}

export function chargeMemoryUsage(
  store: MemoryStore,
  userId: string,
  credits: number,
  refId: string,
  note: string,
): Promise<{ balanceAfter: number }> {
  const user = store.users.get(userId);
  if (!user) return Promise.reject(new RepositoryError('用户不存在', 404, 'USER_NOT_FOUND'));
  const safeCredits = Math.max(0, Math.floor(credits));
  if (safeCredits === 0) return Promise.resolve({ balanceAfter: user.creditBalance });
  const nextBalance = Math.max(0, user.creditBalance - safeCredits);
  const actual = user.creditBalance - nextBalance;
  const now = new Date().toISOString();
  store.users.set(userId, {
    ...user,
    creditBalance: nextBalance,
    totalCreditsSpent: user.totalCreditsSpent + actual,
    updatedAt: now,
  });
  store.ledger.unshift({
    id: store.ledgerSeq++,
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

export function adjustMemoryCredits(
  store: MemoryStore,
  userId: string,
  delta: number,
  note: string,
  actorUserId: string,
): Promise<{ balanceAfter: number }> {
  const user = store.users.get(userId);
  if (!user) return Promise.reject(new RepositoryError('用户不存在', 404, 'USER_NOT_FOUND'));
  const safeDelta = Math.trunc(delta);
  const nextBalance = user.creditBalance + safeDelta;
  if (nextBalance < 0) {
    return Promise.reject(new RepositoryError('扣减后余额不能小于 0', 400, 'INVALID_BALANCE'));
  }
  const now = new Date().toISOString();
  store.users.set(userId, {
    ...user,
    creditBalance: nextBalance,
    totalCreditsEarned: user.totalCreditsEarned + (safeDelta > 0 ? safeDelta : 0),
    updatedAt: now,
  });
  store.ledger.unshift({
    id: store.ledgerSeq++,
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

export function listMemoryLedger(
  store: MemoryStore,
  userId: string,
  limit = 30,
  offset = 0,
  kind?: CreditLedgerKind,
): Promise<PagedResult<CreditLedgerItem>> {
  const filtered = store.ledger.filter(
    (item) => item.userId === userId && (!kind || item.kind === kind),
  );
  const { limit: safeLimit, offset: safeOffset } = clampPagination(limit, offset, 30);
  const page = filtered.slice(safeOffset, safeOffset + safeLimit).map((item) => {
    if (item.refType === 'call_log' && item.refId) {
      const matchedLog = store.logs.find((log) => String(log.id) === item.refId);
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

export function listMemoryCallLogs(
  store: MemoryStore,
  filter: CallLogFilter = {},
): Promise<PagedResult<CallLogItem>> {
  const filtered = store.logs.filter((l) => {
    if (filter.userId?.trim() && l.userId !== filter.userId.trim()) return false;
    if (filter.modelId?.trim() && l.modelId !== filter.modelId.trim()) return false;
    if (filter.operation && l.operation !== filter.operation) return false;
    if (filter.status && l.status !== filter.status) return false;
    return true;
  });
  const { limit, offset } = clampPagination(filter.limit, filter.offset, 30);
  return Promise.resolve({
    total: filtered.length,
    items: filtered.slice(offset, offset + limit),
  });
}

function aggregateMemoryLogs(
  store: MemoryStore,
  userId?: string,
): {
  callsToday: number;
  totalCalls: number;
  totalTokens: number;
  totalCreditsSpent: number;
  successRate: number;
  byModel: AdminOverview['byModel'];
  byOperation: AdminOverview['byOperation'];
} {
  const today = getShanghaiDateString();
  const scopedLogs = userId ? store.logs.filter((l) => l.userId === userId) : store.logs;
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

export function getMemoryAdminOverview(store: MemoryStore): Promise<AdminOverview> {
  const nowMs = Date.now();
  const activeUsers24h = [...store.users.values()].filter(
    (u) => nowMs - Date.parse(u.lastLoginAt) <= 86_400_000,
  ).length;

  return Promise.resolve({
    totalUsers: store.users.size,
    activeUsers24h,
    ...aggregateMemoryLogs(store),
  });
}

export async function getMemoryAccountOverview(
  store: MemoryStore,
  userId: string,
): Promise<AccountOverview | null> {
  const credits = await getMemoryAccountSummary(store, userId);
  if (!credits) return null;
  return {
    credits,
    ...aggregateMemoryLogs(store, userId),
  };
}
