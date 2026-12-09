import type { Pool, PoolClient } from 'pg';
import type {
  AccountOverview,
  AdminOverview,
  CallLogItem,
  CallLogStatus,
  CheckinResponse,
  CreditLedgerItem,
  CreditLedgerKind,
  CreditsSummary,
  EngineOperation,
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
  toIso,
  type PgContext,
  type PgUserRow,
} from '../shared.js';
import { readPgCreditsPolicy } from './config.js';
import { getPgUserById } from './users.js';

async function insertPgCallLog(
  runner: PoolClient | Pool,
  entry: CallLogInput,
  creditsCharged: number,
): Promise<number> {
  const res = await runner.query<{ id: string }>(
    `INSERT INTO call_logs (
      request_id, user_id, model_id, model_name, operation, status, http_status,
      error_code, input_chars, output_chars, input_tokens, output_tokens, total_tokens,
      token_source, credits_charged, queue_wait_ms, elapsed_ms, upstream_version, client_ip
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
    RETURNING id`,
    [
      entry.requestId,
      entry.userId,
      entry.modelId,
      entry.modelName,
      entry.operation,
      entry.status,
      entry.httpStatus,
      entry.errorCode,
      entry.inputChars,
      entry.outputChars,
      entry.inputTokens,
      entry.outputTokens,
      entry.totalTokens,
      entry.tokenSource,
      creditsCharged,
      entry.queueWaitMs,
      entry.elapsedMs,
      entry.upstreamVersion,
      entry.clientIp,
    ],
  );
  return Number(res.rows[0]!.id);
}

export async function getPgAccountSummary(
  ctx: PgContext,
  userId: string,
): Promise<CreditsSummary | null> {
  const user = await getPgUserById(ctx, userId);
  if (!user) return null;
  const policy = await readPgCreditsPolicy(ctx.pool, ctx.config);
  const today = getShanghaiDateString();
  const yesterday = getYesterdayDateString(today);
  const checkinRes = await ctx.pool.query<{
    checkin_date: Date | string;
    streak_days: number;
  }>(
    `SELECT checkin_date::text AS checkin_date, streak_days
     FROM daily_checkins
     WHERE user_id = $1
     ORDER BY checkin_date DESC
     LIMIT 1`,
    [userId],
  );
  const latest = checkinRes.rows[0];
  const latestDate = latest ? String(latest.checkin_date).slice(0, 10) : null;
  const checkedInToday = latestDate === today;
  const currentStreak =
    latestDate === today || latestDate === yesterday ? Number(latest?.streak_days ?? 0) : 0;
  const nextStreak = checkedInToday ? currentStreak : currentStreak + 1;
  return {
    balance: user.creditBalance,
    totalEarned: user.totalCreditsEarned,
    totalSpent: user.totalCreditsSpent,
    checkedInToday,
    currentStreak,
    nextCheckinReward: computeCheckinReward(nextStreak, policy),
    billingEnabled: policy.billingEnabled,
  };
}

export async function performPgDailyCheckin(
  ctx: PgContext,
  userId: string,
): Promise<CheckinResponse> {
  return ctx.withTx(async (client) => {
    const userRes = await client.query<PgUserRow>('SELECT * FROM users WHERE id = $1 FOR UPDATE', [
      userId,
    ]);
    const user = userRes.rows[0];
    if (!user) throw new RepositoryError('用户不存在', 404, 'USER_NOT_FOUND');
    if (user.status === 'disabled') {
      throw new RepositoryError('当前账号已被禁用', 403, 'ACCOUNT_DISABLED');
    }

    const policy = await readPgCreditsPolicy(client, ctx.config);
    const today = getShanghaiDateString();
    const yesterday = getYesterdayDateString(today);

    const recentRes = await client.query<{
      checkin_date: string;
      streak_days: number;
    }>(
      `SELECT checkin_date::text AS checkin_date, streak_days
       FROM daily_checkins
       WHERE user_id = $1
       ORDER BY checkin_date DESC
       LIMIT 1`,
      [userId],
    );
    const recent = recentRes.rows[0];
    const recentDate = recent ? String(recent.checkin_date).slice(0, 10) : null;
    if (recentDate === today) {
      return {
        ok: true,
        alreadyCheckedIn: true,
        creditsAwarded: 0,
        streakDays: Number(recent?.streak_days ?? 1),
        balance: Number(user.credit_balance),
      };
    }

    const streakDays = recentDate === yesterday ? Number(recent!.streak_days) + 1 : 1;
    const creditsAwarded = computeCheckinReward(streakDays, policy);

    await client.query(
      `INSERT INTO daily_checkins (user_id, checkin_date, streak_days, credits_awarded)
       VALUES ($1, $2::date, $3, $4)`,
      [userId, today, streakDays, creditsAwarded],
    );

    const updatedUserRes = await client.query<{ credit_balance: number }>(
      `UPDATE users
       SET credit_balance = credit_balance + $2,
           total_credits_earned = total_credits_earned + $2,
           updated_at = NOW()
       WHERE id = $1
       RETURNING credit_balance`,
      [userId, creditsAwarded],
    );
    const nextBalance = Number(updatedUserRes.rows[0]!.credit_balance);

    if (creditsAwarded > 0) {
      await client.query(
        `INSERT INTO credit_ledger (user_id, delta, balance_after, kind, ref_type, ref_id, note)
         VALUES ($1, $2, $3, 'daily_checkin', 'checkin', $4, $5)`,
        [userId, creditsAwarded, nextBalance, today, `每日签到（连续 ${streakDays} 天）`],
      );
    }

    return {
      ok: true,
      alreadyCheckedIn: false,
      creditsAwarded,
      streakDays,
      balance: nextBalance,
    };
  });
}

export async function reservePgCredits(
  ctx: PgContext,
  userId: string,
  credits: number,
  reservationId: string,
  note: string,
  ttlMs = DEFAULT_RESERVATION_TTL_MS,
): Promise<{ reserved: number; balanceAfter: number }> {
  const safeCredits = Math.max(0, Math.floor(credits));
  const safeTtlMs = Math.max(1, Math.floor(ttlMs));
  return ctx.withTx(async (client) => {
    const userRes = await client.query<{ credit_balance: number; status: string }>(
      'SELECT credit_balance, status FROM users WHERE id = $1 FOR UPDATE',
      [userId],
    );
    const row = userRes.rows[0];
    if (!row) throw new RepositoryError('用户不存在', 404, 'USER_NOT_FOUND');
    if (row.status === 'disabled') {
      throw new RepositoryError('当前账号已被禁用，请联系管理员', 403, 'ACCOUNT_DISABLED');
    }
    const current = Number(row.credit_balance);
    if (current < safeCredits) {
      throw new RepositoryError(
        `积分不足：预计至少需要 ${safeCredits} 积分，当前余额 ${current} 积分`,
        402,
        'INSUFFICIENT_CREDITS',
        { requiredCredits: safeCredits, balance: current },
      );
    }
    if (safeCredits === 0) return { reserved: 0, balanceAfter: current };
    const nextBalance = current - safeCredits;
    await client.query(
      `UPDATE users
       SET credit_balance = $2,
           total_credits_spent = total_credits_spent + $3,
           updated_at = NOW()
       WHERE id = $1`,
      [userId, nextBalance, safeCredits],
    );
    const expiresAt = new Date(Date.now() + safeTtlMs);
    await client.query(
      `INSERT INTO credit_reservations (reservation_id, user_id, credits, note, expires_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [reservationId, userId, safeCredits, note, expiresAt],
    );
    return { reserved: safeCredits, balanceAfter: nextBalance };
  });
}

export async function settlePgReservedCall(
  ctx: PgContext,
  entry: CallLogInput,
  settlement?: CallSettlementSpec,
): Promise<SettledCallResult> {
  if (!settlement) {
    const logId = await insertPgCallLog(ctx.pool, entry, entry.creditsCharged);
    return { logId, creditsCharged: entry.creditsCharged, balanceAfter: null };
  }

  return ctx.withTx(async (client) => {
    let effectiveReserved = settlement.reservedCredits;
    let alreadySettled = false;

    if (settlement.reservationId && settlement.reservedCredits > 0) {
      const claimRes = await client.query<{ credits: number }>(
        `UPDATE credit_reservations
         SET settled_at = NOW()
         WHERE reservation_id = $1 AND user_id = $2 AND settled_at IS NULL
         RETURNING credits`,
        [settlement.reservationId, settlement.userId],
      );
      if (claimRes.rows[0]) {
        effectiveReserved = Number(claimRes.rows[0].credits);
      } else {
        const existingRes = await client.query<{ settled_at: Date | string | null }>(
          'SELECT settled_at FROM credit_reservations WHERE reservation_id = $1',
          [settlement.reservationId],
        );
        if (existingRes.rows[0]?.settled_at) {
          alreadySettled = true;
        }
      }
    }

    const userRes = await client.query<{
      credit_balance: number;
      total_credits_spent: number;
    }>('SELECT credit_balance, total_credits_spent FROM users WHERE id = $1 FOR UPDATE', [
      settlement.userId,
    ]);
    const userRow = userRes.rows[0];
    if (!userRow) {
      const logId = await insertPgCallLog(client, entry, 0);
      return { logId, creditsCharged: 0, balanceAfter: null };
    }

    if (alreadySettled) {
      const currentBalance = Number(userRow.credit_balance);
      const logId = await insertPgCallLog(client, entry, 0);
      return { logId, creditsCharged: 0, balanceAfter: currentBalance };
    }

    const { actualCharged, nextBalance, nextSpent, balanceChanged } = computeSettlementAmounts(
      Number(userRow.credit_balance),
      Number(userRow.total_credits_spent),
      effectiveReserved,
      settlement.desiredCredits,
    );

    if (balanceChanged) {
      await client.query(
        `UPDATE users
         SET credit_balance = $2,
             total_credits_spent = $3,
             updated_at = NOW()
         WHERE id = $1`,
        [settlement.userId, nextBalance, nextSpent],
      );
    }

    const logId = await insertPgCallLog(client, entry, actualCharged);
    if (actualCharged > 0) {
      await client.query(
        `INSERT INTO credit_ledger (user_id, delta, balance_after, kind, ref_type, ref_id, note)
         VALUES ($1, $2, $3, 'usage_charge', 'call_log', $4, $5)`,
        [settlement.userId, -actualCharged, nextBalance, String(logId), settlement.note],
      );
    }
    return { logId, creditsCharged: actualCharged, balanceAfter: nextBalance };
  });
}

export async function reclaimExpiredPgReservations(
  ctx: PgContext,
  now: Date = new Date(),
): Promise<ReclaimedReservationsResult> {
  return ctx.withTx(async (client) => {
    const expiredRes = await client.query<{
      reservation_id: string;
      user_id: string;
      credits: number;
      note: string;
    }>(
      `WITH expired AS (
         SELECT reservation_id
         FROM credit_reservations
         WHERE settled_at IS NULL AND expires_at <= $1
         FOR UPDATE SKIP LOCKED
       )
       UPDATE credit_reservations cr
       SET settled_at = NOW()
       FROM expired
       WHERE cr.reservation_id = expired.reservation_id
       RETURNING cr.reservation_id, cr.user_id, cr.credits, cr.note`,
      [now],
    );
    if (expiredRes.rows.length === 0) {
      return { reclaimedCount: 0, refundedCredits: 0 };
    }

    const byUser = new Map<
      string,
      Array<{ reservationId: string; credits: number; note: string }>
    >();
    for (const row of expiredRes.rows) {
      const list = byUser.get(row.user_id) ?? [];
      list.push({
        reservationId: row.reservation_id,
        credits: Math.max(0, Number(row.credits)),
        note: row.note ?? '',
      });
      byUser.set(row.user_id, list);
    }

    let reclaimedCount = 0;
    let refundedCredits = 0;
    const sortedUserIds = [...byUser.keys()].sort();
    for (const userId of sortedUserIds) {
      const userRes = await client.query<{
        credit_balance: number;
        total_credits_spent: number;
      }>('SELECT credit_balance, total_credits_spent FROM users WHERE id = $1 FOR UPDATE', [
        userId,
      ]);
      const userRow = userRes.rows[0];
      if (!userRow) continue;

      const items = byUser.get(userId)!;
      const userRefund = items.reduce((sum, item) => sum + item.credits, 0);
      let runningBalance = Number(userRow.credit_balance);
      const nextBalance = runningBalance + userRefund;
      const nextSpent = Math.max(0, Number(userRow.total_credits_spent) - userRefund);

      if (userRefund > 0) {
        await client.query(
          `UPDATE users
           SET credit_balance = $2,
               total_credits_spent = $3,
               updated_at = NOW()
           WHERE id = $1`,
          [userId, nextBalance, nextSpent],
        );
      }

      for (const item of items) {
        reclaimedCount += 1;
        if (item.credits <= 0) continue;
        runningBalance += item.credits;
        refundedCredits += item.credits;
        const ledgerNote = item.note ? `${item.note}（超时自动退回）` : '预占积分超时自动退回';
        await client.query(
          `INSERT INTO credit_ledger (user_id, delta, balance_after, kind, ref_type, ref_id, note)
           VALUES ($1, $2, $3, 'refund', 'reservation_expired', $4, $5)`,
          [userId, item.credits, runningBalance, item.reservationId, ledgerNote],
        );
      }
    }

    return { reclaimedCount, refundedCredits };
  });
}

export async function chargePgUsage(
  ctx: PgContext,
  userId: string,
  credits: number,
  refId: string,
  note: string,
): Promise<{ balanceAfter: number }> {
  const safeCredits = Math.max(0, Math.floor(credits));
  return ctx.withTx(async (client) => {
    const userRes = await client.query<{ credit_balance: number }>(
      'SELECT credit_balance FROM users WHERE id = $1 FOR UPDATE',
      [userId],
    );
    if (!userRes.rows[0]) throw new RepositoryError('用户不存在', 404, 'USER_NOT_FOUND');
    const current = Number(userRes.rows[0].credit_balance);
    if (safeCredits === 0) return { balanceAfter: current };

    const nextBalance = Math.max(0, current - safeCredits);
    const actualCharged = current - nextBalance;
    await client.query(
      `UPDATE users
       SET credit_balance = $2,
           total_credits_spent = total_credits_spent + $3,
           updated_at = NOW()
       WHERE id = $1`,
      [userId, nextBalance, actualCharged],
    );
    await client.query(
      `INSERT INTO credit_ledger (user_id, delta, balance_after, kind, ref_type, ref_id, note)
       VALUES ($1, $2, $3, 'usage_charge', 'call_log', $4, $5)`,
      [userId, -actualCharged, nextBalance, refId, note],
    );
    return { balanceAfter: nextBalance };
  });
}

export async function adjustPgCredits(
  ctx: PgContext,
  userId: string,
  delta: number,
  note: string,
  actorUserId: string,
): Promise<{ balanceAfter: number }> {
  const safeDelta = Math.trunc(delta);
  return ctx.withTx(async (client) => {
    const userRes = await client.query<{ credit_balance: number }>(
      'SELECT credit_balance FROM users WHERE id = $1 FOR UPDATE',
      [userId],
    );
    if (!userRes.rows[0]) throw new RepositoryError('用户不存在', 404, 'USER_NOT_FOUND');
    const current = Number(userRes.rows[0].credit_balance);
    const nextBalance = current + safeDelta;
    if (nextBalance < 0) {
      throw new RepositoryError('扣减后余额不能小于 0', 400, 'INVALID_BALANCE');
    }
    await client.query(
      `UPDATE users
       SET credit_balance = $2,
           total_credits_earned = total_credits_earned + $3,
           updated_at = NOW()
       WHERE id = $1`,
      [userId, nextBalance, safeDelta > 0 ? safeDelta : 0],
    );
    await client.query(
      `INSERT INTO credit_ledger (user_id, delta, balance_after, kind, ref_type, ref_id, note, actor_user_id)
       VALUES ($1, $2, $3, 'admin_adjust', 'admin', $4, $5, $4)`,
      [userId, safeDelta, nextBalance, actorUserId, note || '管理员积分调整'],
    );
    return { balanceAfter: nextBalance };
  });
}

export async function listPgLedger(
  ctx: PgContext,
  userId: string,
  limit = 30,
  offset = 0,
  kind?: CreditLedgerKind,
): Promise<PagedResult<CreditLedgerItem>> {
  const { limit: safeLimit, offset: safeOffset } = clampPagination(limit, offset, 30);
  const filterParams: unknown[] = [userId];
  const kindClause = kind ? ` AND l.kind = $${filterParams.push(kind)}` : '';
  const countRes = await ctx.pool.query<{ count: string }>(
    `SELECT COUNT(*) AS count FROM credit_ledger l WHERE l.user_id = $1${kindClause}`,
    filterParams,
  );
  const limitIdx = filterParams.length + 1;
  const offsetIdx = filterParams.length + 2;
  const rowsRes = await ctx.pool.query<{
    id: string;
    user_id: string;
    delta: number;
    balance_after: number;
    kind: string;
    ref_type: string | null;
    ref_id: string | null;
    note: string;
    actor_user_id: string | null;
    created_at: Date | string;
    call_log_id: string | null;
    call_operation: string | null;
    call_model_id: string | null;
    call_model_name: string | null;
    call_status: string | null;
    call_total_tokens: number | null;
    call_elapsed_ms: number | null;
  }>(
    `SELECT l.*,
            cl.id AS call_log_id,
            cl.operation AS call_operation,
            cl.model_id AS call_model_id,
            cl.model_name AS call_model_name,
            cl.status AS call_status,
            cl.total_tokens AS call_total_tokens,
            cl.elapsed_ms AS call_elapsed_ms
     FROM credit_ledger l
     LEFT JOIN call_logs cl
       ON cl.id = (
         CASE
           WHEN l.ref_type = 'call_log' AND l.ref_id ~ '^[0-9]{1,18}$' THEN l.ref_id::bigint
           ELSE NULL
         END
       )
     WHERE l.user_id = $1${kindClause}
     ORDER BY l.created_at DESC, l.id DESC
     LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
    [...filterParams, safeLimit, safeOffset],
  );
  return {
    total: Number(countRes.rows[0]?.count ?? '0'),
    items: rowsRes.rows.map((r) => ({
      id: Number(r.id),
      userId: r.user_id,
      delta: Number(r.delta),
      balanceAfter: Number(r.balance_after),
      kind: r.kind as CreditLedgerKind,
      refType: r.ref_type,
      refId: r.ref_id,
      note: r.note,
      actorUserId: r.actor_user_id,
      createdAt: toIso(r.created_at),
      callLog:
        r.call_log_id && r.call_operation && r.call_status
          ? {
              id: Number(r.call_log_id),
              operation: r.call_operation as EngineOperation,
              modelId: r.call_model_id,
              modelName: r.call_model_name,
              status: r.call_status as CallLogStatus,
              totalTokens: Number(r.call_total_tokens ?? 0),
              elapsedMs: Number(r.call_elapsed_ms ?? 0),
            }
          : null,
    })),
  };
}

export async function recordPgCallLog(ctx: PgContext, entry: CallLogInput): Promise<number> {
  return insertPgCallLog(ctx.pool, entry, entry.creditsCharged);
}

export async function listPgCallLogs(
  ctx: PgContext,
  filter: CallLogFilter = {},
): Promise<PagedResult<CallLogItem>> {
  const { limit, offset } = clampPagination(filter.limit, filter.offset, 30);
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (filter.userId?.trim()) {
    params.push(filter.userId.trim());
    conditions.push(`l.user_id = $${params.length}`);
  }
  if (filter.modelId?.trim()) {
    params.push(filter.modelId.trim());
    conditions.push(`l.model_id = $${params.length}`);
  }
  if (filter.operation) {
    params.push(filter.operation);
    conditions.push(`l.operation = $${params.length}`);
  }
  if (filter.status) {
    params.push(filter.status);
    conditions.push(`l.status = $${params.length}`);
  }

  const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const countRes = await ctx.pool.query<{ count: string }>(
    `SELECT COUNT(*) AS count FROM call_logs l ${whereClause}`,
    params,
  );

  params.push(limit, offset);
  const rowsRes = await ctx.pool.query<{
    id: string;
    request_id: string;
    user_id: string | null;
    user_name: string | null;
    user_email: string | null;
    model_id: string | null;
    model_name: string | null;
    operation: string;
    status: string;
    http_status: number;
    error_code: string | null;
    input_chars: number;
    output_chars: number;
    input_tokens: number;
    output_tokens: number;
    total_tokens: number;
    token_source: string;
    credits_charged: number;
    queue_wait_ms: number;
    elapsed_ms: number;
    upstream_version: string | null;
    client_ip: string | null;
    created_at: Date | string;
  }>(
    `SELECT l.*, u.name AS user_name, u.email AS user_email
     FROM call_logs l
     LEFT JOIN users u ON u.id = l.user_id
     ${whereClause}
     ORDER BY l.created_at DESC, l.id DESC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );

  return {
    total: Number(countRes.rows[0]?.count ?? '0'),
    items: rowsRes.rows.map((r) => ({
      id: Number(r.id),
      requestId: r.request_id,
      userId: r.user_id,
      userName: r.user_name,
      userEmail: r.user_email,
      modelId: r.model_id,
      modelName: r.model_name,
      operation: r.operation as CallLogItem['operation'],
      status: r.status as CallLogItem['status'],
      httpStatus: Number(r.http_status),
      errorCode: r.error_code,
      inputChars: Number(r.input_chars),
      outputChars: Number(r.output_chars),
      inputTokens: Number(r.input_tokens),
      outputTokens: Number(r.output_tokens),
      totalTokens: Number(r.total_tokens),
      tokenSource: r.token_source as CallLogItem['tokenSource'],
      creditsCharged: Number(r.credits_charged),
      queueWaitMs: Number(r.queue_wait_ms),
      elapsedMs: Number(r.elapsed_ms),
      upstreamVersion: r.upstream_version,
      clientIp: r.client_ip,
      createdAt: toIso(r.created_at),
    })),
  };
}

async function aggregatePgCallLogs(
  ctx: PgContext,
  userId?: string,
): Promise<{
  callsToday: number;
  totalCalls: number;
  totalTokens: number;
  totalCreditsSpent: number;
  successRate: number;
  byModel: AdminOverview['byModel'];
  byOperation: AdminOverview['byOperation'];
}> {
  const today = getShanghaiDateString();
  const userClause = userId ? 'WHERE user_id = $2' : '';
  const aggParams = userId ? [today, userId] : [today];
  const breakWhere = userId ? 'WHERE user_id = $1' : '';
  const breakParams = userId ? [userId] : [];

  const [logsAggRes, byModelRes, byOpRes] = await Promise.all([
    ctx.pool.query<{
      total_calls: string;
      calls_today: string;
      ok_calls: string;
      total_tokens: string;
      total_credits: string;
    }>(
      `SELECT
         COUNT(*) AS total_calls,
         COUNT(*) FILTER (WHERE (created_at AT TIME ZONE 'Asia/Shanghai')::date = $1::date) AS calls_today,
         COUNT(*) FILTER (WHERE status = 'ok') AS ok_calls,
         COALESCE(SUM(total_tokens), 0) AS total_tokens,
         COALESCE(SUM(credits_charged), 0) AS total_credits
       FROM call_logs
       ${userClause}`,
      aggParams,
    ),
    ctx.pool.query<{
      model_id: string;
      model_name: string;
      calls: string;
      total_tokens: string;
      credits_charged: string;
    }>(
      `SELECT
         COALESCE(model_id, 'default') AS model_id,
         COALESCE(MAX(model_name), MAX(model_id), '默认模型') AS model_name,
         COUNT(*) AS calls,
         COALESCE(SUM(total_tokens), 0) AS total_tokens,
         COALESCE(SUM(credits_charged), 0) AS credits_charged
       FROM call_logs
       ${breakWhere}
       GROUP BY COALESCE(model_id, 'default')
       ORDER BY calls DESC`,
      breakParams,
    ),
    ctx.pool.query<{
      operation: string;
      calls: string;
      total_tokens: string;
      credits_charged: string;
    }>(
      `SELECT
         operation,
         COUNT(*) AS calls,
         COALESCE(SUM(total_tokens), 0) AS total_tokens,
         COALESCE(SUM(credits_charged), 0) AS credits_charged
       FROM call_logs
       ${breakWhere}
       GROUP BY operation
       ORDER BY calls DESC`,
      breakParams,
    ),
  ]);

  const agg = logsAggRes.rows[0];
  const totalCalls = Number(agg?.total_calls ?? '0');
  const okCalls = Number(agg?.ok_calls ?? '0');

  return {
    callsToday: Number(agg?.calls_today ?? '0'),
    totalCalls,
    totalTokens: Number(agg?.total_tokens ?? '0'),
    totalCreditsSpent: Number(agg?.total_credits ?? '0'),
    successRate: totalCalls > 0 ? Math.round((okCalls / totalCalls) * 10000) / 10000 : 1,
    byModel: byModelRes.rows.map((r) => ({
      modelId: r.model_id,
      modelName: r.model_name,
      calls: Number(r.calls),
      totalTokens: Number(r.total_tokens),
      creditsCharged: Number(r.credits_charged),
    })),
    byOperation: byOpRes.rows.map((r) => ({
      operation: r.operation,
      calls: Number(r.calls),
      totalTokens: Number(r.total_tokens),
      creditsCharged: Number(r.credits_charged),
    })),
  };
}

export async function getPgAdminOverview(ctx: PgContext): Promise<AdminOverview> {
  const [usersRes, activeRes, callStats] = await Promise.all([
    ctx.pool.query<{ total_users: string }>('SELECT COUNT(*) AS total_users FROM users'),
    ctx.pool.query<{ active_24h: string }>(
      `SELECT COUNT(*) AS active_24h FROM users WHERE last_login_at >= NOW() - INTERVAL '24 hours'`,
    ),
    aggregatePgCallLogs(ctx),
  ]);

  return {
    totalUsers: Number(usersRes.rows[0]?.total_users ?? '0'),
    activeUsers24h: Number(activeRes.rows[0]?.active_24h ?? '0'),
    ...callStats,
  };
}

export async function getPgAccountOverview(
  ctx: PgContext,
  userId: string,
): Promise<AccountOverview | null> {
  const [credits, callStats] = await Promise.all([
    getPgAccountSummary(ctx, userId),
    aggregatePgCallLogs(ctx, userId),
  ]);
  if (!credits) return null;
  return {
    credits,
    ...callStats,
  };
}
