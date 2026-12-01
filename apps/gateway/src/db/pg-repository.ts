import { Pool, type PoolClient } from 'pg';
import type {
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
  ModelAuthMode,
  UserRole,
  UserStatus,
} from '@inkwash/core';
import { CreditsPolicySettingsSchema } from '@inkwash/core';
import type { GatewayConfig } from '../config.js';
import { runMigrationsAndSeed } from './migrations.js';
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

interface PgUserRow {
  id: string;
  provider: string;
  name: string;
  username: string | null;
  email: string | null;
  avatar_url: string | null;
  role: string;
  status: string;
  credit_balance: number;
  total_credits_earned: number;
  total_credits_spent: number;
  last_login_at: Date | string;
  created_at: Date | string;
  updated_at: Date | string;
}

interface PgModelRow {
  id: string;
  name: string;
  description: string;
  upstream_base_url: string;
  auth_mode: string;
  api_key_ref: string | null;
  api_key_encrypted: string | null;
  enabled: boolean;
  is_default: boolean;
  sort_order: number;
  supports_scan: boolean;
  supports_surgical: boolean;
  supports_rewrite: boolean;
  scan_credits_per_1k_tokens: number;
  input_credits_per_1k_tokens: number;
  output_credits_per_1k_tokens: number;
  min_charge_credits: number;
  max_concurrency: number;
  scan_timeout_ms: number;
  surgical_timeout_ms: number;
  rewrite_timeout_ms: number;
  created_at: Date | string;
  updated_at: Date | string;
}

function toIso(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

function mapUserRow(row: PgUserRow): UserRecord {
  return {
    id: row.id,
    provider: row.provider,
    name: row.name,
    username: row.username,
    email: row.email,
    avatarUrl: row.avatar_url,
    role: row.role === 'admin' ? 'admin' : 'user',
    status: row.status === 'disabled' ? 'disabled' : 'active',
    creditBalance: Number(row.credit_balance),
    totalCreditsEarned: Number(row.total_credits_earned),
    totalCreditsSpent: Number(row.total_credits_spent),
    lastLoginAt: toIso(row.last_login_at),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function mapModelRow(row: PgModelRow): DbModelRecord {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    upstreamBaseUrl: row.upstream_base_url,
    authMode: row.auth_mode as ModelAuthMode,
    apiKeyRef: row.api_key_ref,
    apiKeyEncrypted: row.api_key_encrypted,
    hasInlineApiKey: Boolean(row.api_key_encrypted),
    enabled: Boolean(row.enabled),
    isDefault: Boolean(row.is_default),
    sortOrder: Number(row.sort_order),
    supportsScan: Boolean(row.supports_scan),
    supportsSurgical: Boolean(row.supports_surgical),
    supportsRewrite: Boolean(row.supports_rewrite),
    scanCreditsPer1kTokens: Number(row.scan_credits_per_1k_tokens),
    inputCreditsPer1kTokens: Number(row.input_credits_per_1k_tokens),
    outputCreditsPer1kTokens: Number(row.output_credits_per_1k_tokens),
    minChargeCredits: Number(row.min_charge_credits),
    maxConcurrency: Number(row.max_concurrency),
    scanTimeoutMs: Number(row.scan_timeout_ms),
    surgicalTimeoutMs: Number(row.surgical_timeout_ms),
    rewriteTimeoutMs: Number(row.rewrite_timeout_ms),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

export class PostgresGatewayRepository implements GatewayRepository {
  private readonly pool: Pool;

  constructor(
    connectionString: string,
    private readonly config: GatewayConfig,
  ) {
    this.pool = new Pool({
      connectionString,
      max: 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
    });
  }

  async init(): Promise<void> {
    await runMigrationsAndSeed(this.pool, this.config);
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  private async withTx<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  private async readPolicy(client: PoolClient | Pool): Promise<CreditsPolicySettings> {
    const res = await client.query<{ value: unknown }>(
      `SELECT value FROM system_settings WHERE key = 'credits_policy'`,
    );
    const parsed = CreditsPolicySettingsSchema.safeParse(res.rows[0]?.value);
    if (parsed.success) return parsed.data;
    return {
      billingEnabled: true,
      signupBonusCredits: this.config.billingDefaults.signupBonusCredits,
      dailyCheckinCredits: this.config.billingDefaults.dailyCheckinCredits,
      dailyCheckinStreakBonus: 10,
      dailyCheckinMaxCredits: Math.max(this.config.billingDefaults.dailyCheckinCredits, 100),
    };
  }

  async ensureUser(user: AuthUser, isEnvAdmin: boolean): Promise<UserRecord> {
    return this.withTx(async (client) => {
      const existingRes = await client.query<PgUserRow>(
        'SELECT * FROM users WHERE id = $1 FOR UPDATE',
        [user.id],
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        const policy = await this.readPolicy(client);
        const initialCredits = policy.signupBonusCredits;
        const role: UserRole = isEnvAdmin ? 'admin' : 'user';
        const insertRes = await client.query<PgUserRow>(
          `INSERT INTO users (
            id, provider, name, username, email, avatar_url, role, status,
            credit_balance, total_credits_earned, total_credits_spent, last_login_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'active', $8, $8, 0, NOW())
          RETURNING *`,
          [
            user.id,
            user.provider,
            user.name,
            user.username ?? null,
            user.email ?? null,
            user.avatarUrl ?? null,
            role,
            initialCredits,
          ],
        );
        if (initialCredits > 0) {
          await client.query(
            `INSERT INTO credit_ledger (user_id, delta, balance_after, kind, ref_type, ref_id, note)
             VALUES ($1, $2, $3, 'signup_bonus', 'user', $1, '首次登录赠送体验积分')`,
            [user.id, initialCredits, initialCredits],
          );
        }
        return mapUserRow(insertRes.rows[0]!);
      }

      const nextRole: UserRole = isEnvAdmin ? 'admin' : (existing.role === 'admin' ? 'admin' : 'user');
      const updateRes = await client.query<PgUserRow>(
        `UPDATE users
         SET provider = $2,
             name = $3,
             username = $4,
             email = $5,
             avatar_url = $6,
             role = $7,
             last_login_at = NOW(),
             updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [
          user.id,
          user.provider,
          user.name,
          user.username ?? existing.username,
          user.email ?? existing.email,
          user.avatarUrl ?? existing.avatar_url,
          nextRole,
        ],
      );
      return mapUserRow(updateRes.rows[0]!);
    });
  }

  async getUserById(userId: string): Promise<UserRecord | null> {
    const res = await this.pool.query<PgUserRow>('SELECT * FROM users WHERE id = $1', [userId]);
    return res.rows[0] ? mapUserRow(res.rows[0]) : null;
  }

  async listUsers(filter: UserFilter = {}): Promise<PagedResult<AdminUserItem>> {
    const limit = Math.min(100, Math.max(1, filter.limit ?? 20));
    const offset = Math.max(0, filter.offset ?? 0);
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (filter.query?.trim()) {
      params.push(`%${filter.query.trim()}%`);
      const idx = params.length;
      conditions.push(`(u.id ILIKE $${idx} OR u.name ILIKE $${idx} OR u.email ILIKE $${idx} OR u.username ILIKE $${idx})`);
    }
    if (filter.role) {
      params.push(filter.role);
      conditions.push(`u.role = $${params.length}`);
    }
    if (filter.status) {
      params.push(filter.status);
      conditions.push(`u.status = $${params.length}`);
    }

    const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const countRes = await this.pool.query<{ count: string }>(
      `SELECT COUNT(*) AS count FROM users u ${whereClause}`,
      params,
    );
    const total = Number(countRes.rows[0]?.count ?? '0');

    params.push(limit, offset);
    const rowsRes = await this.pool.query<PgUserRow & { call_count: string }>(
      `SELECT u.*, COALESCE(c.cnt, 0) AS call_count
       FROM users u
       LEFT JOIN (SELECT user_id, COUNT(*) AS cnt FROM call_logs GROUP BY user_id) c
         ON c.user_id = u.id
       ${whereClause}
       ORDER BY u.last_login_at DESC, u.created_at DESC
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );

    const items: AdminUserItem[] = rowsRes.rows.map((row) => ({
      id: row.id,
      provider: row.provider,
      name: row.name,
      username: row.username,
      email: row.email,
      avatarUrl: row.avatar_url,
      role: row.role === 'admin' ? 'admin' : 'user',
      status: row.status === 'disabled' ? 'disabled' : 'active',
      creditBalance: Number(row.credit_balance),
      totalCreditsEarned: Number(row.total_credits_earned),
      totalCreditsSpent: Number(row.total_credits_spent),
      callCount: Number(row.call_count ?? '0'),
      lastLoginAt: toIso(row.last_login_at),
      createdAt: toIso(row.created_at),
    }));

    return { items, total };
  }

  async updateUser(
    userId: string,
    patch: { role?: UserRole; status?: UserStatus },
  ): Promise<UserRecord> {
    const sets: string[] = [];
    const params: unknown[] = [userId];
    if (patch.role) {
      params.push(patch.role);
      sets.push(`role = $${params.length}`);
    }
    if (patch.status) {
      params.push(patch.status);
      sets.push(`status = $${params.length}`);
    }
    if (!sets.length) {
      const existing = await this.getUserById(userId);
      if (!existing) throw new RepositoryError('用户不存在', 404, 'USER_NOT_FOUND');
      return existing;
    }
    sets.push('updated_at = NOW()');
    const res = await this.pool.query<PgUserRow>(
      `UPDATE users SET ${sets.join(', ')} WHERE id = $1 RETURNING *`,
      params,
    );
    if (!res.rows[0]) throw new RepositoryError('用户不存在', 404, 'USER_NOT_FOUND');
    return mapUserRow(res.rows[0]);
  }

  async getAccountSummary(userId: string): Promise<CreditsSummary | null> {
    const user = await this.getUserById(userId);
    if (!user) return null;
    const policy = await this.readPolicy(this.pool);
    const today = getShanghaiDateString();
    const yesterday = getYesterdayDateString(today);
    const checkinRes = await this.pool.query<{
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

  async performDailyCheckin(userId: string): Promise<CheckinResponse> {
    return this.withTx(async (client) => {
      const userRes = await client.query<PgUserRow>(
        'SELECT * FROM users WHERE id = $1 FOR UPDATE',
        [userId],
      );
      const user = userRes.rows[0];
      if (!user) throw new RepositoryError('用户不存在', 404, 'USER_NOT_FOUND');
      if (user.status === 'disabled') {
        throw new RepositoryError('当前账号已被禁用', 403, 'ACCOUNT_DISABLED');
      }

      const policy = await this.readPolicy(client);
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

  async chargeUsage(
    userId: string,
    credits: number,
    refId: string,
    note: string,
  ): Promise<{ balanceAfter: number }> {
    const safeCredits = Math.max(0, Math.floor(credits));
    return this.withTx(async (client) => {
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

  async adjustCredits(
    userId: string,
    delta: number,
    note: string,
    actorUserId: string,
  ): Promise<{ balanceAfter: number }> {
    const safeDelta = Math.trunc(delta);
    return this.withTx(async (client) => {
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

  async listLedger(
    userId: string,
    limit = 30,
    offset = 0,
  ): Promise<PagedResult<CreditLedgerItem>> {
    const safeLimit = Math.min(100, Math.max(1, limit));
    const safeOffset = Math.max(0, offset);
    const countRes = await this.pool.query<{ count: string }>(
      'SELECT COUNT(*) AS count FROM credit_ledger WHERE user_id = $1',
      [userId],
    );
    const rowsRes = await this.pool.query<{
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
    }>(
      `SELECT * FROM credit_ledger
       WHERE user_id = $1
       ORDER BY created_at DESC, id DESC
       LIMIT $2 OFFSET $3`,
      [userId, safeLimit, safeOffset],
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
      })),
    };
  }

  async recordCallLog(entry: CallLogInput): Promise<number> {
    const res = await this.pool.query<{ id: string }>(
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
        entry.creditsCharged,
        entry.queueWaitMs,
        entry.elapsedMs,
        entry.upstreamVersion,
        entry.clientIp,
      ],
    );
    return Number(res.rows[0]!.id);
  }

  async listCallLogs(filter: CallLogFilter = {}): Promise<PagedResult<CallLogItem>> {
    const limit = Math.min(100, Math.max(1, filter.limit ?? 30));
    const offset = Math.max(0, filter.offset ?? 0);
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
    const countRes = await this.pool.query<{ count: string }>(
      `SELECT COUNT(*) AS count FROM call_logs l ${whereClause}`,
      params,
    );

    params.push(limit, offset);
    const rowsRes = await this.pool.query<{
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

  async getAdminOverview(): Promise<AdminOverview> {
    const today = getShanghaiDateString();
    const [usersRes, activeRes, logsAggRes, byModelRes, byOpRes] = await Promise.all([
      this.pool.query<{ total_users: string }>('SELECT COUNT(*) AS total_users FROM users'),
      this.pool.query<{ active_24h: string }>(
        `SELECT COUNT(*) AS active_24h FROM users WHERE last_login_at >= NOW() - INTERVAL '24 hours'`,
      ),
      this.pool.query<{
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
         FROM call_logs`,
        [today],
      ),
      this.pool.query<{
        model_id: string;
        model_name: string;
        calls: string;
        total_tokens: string;
        credits_charged: string;
      }>(
        `SELECT
           COALESCE(model_id, 'default') AS model_id,
           COALESCE(MAX(model_name), COALESCE(model_id, '默认模型')) AS model_name,
           COUNT(*) AS calls,
           COALESCE(SUM(total_tokens), 0) AS total_tokens,
           COALESCE(SUM(credits_charged), 0) AS credits_charged
         FROM call_logs
         GROUP BY COALESCE(model_id, 'default')
         ORDER BY calls DESC`,
      ),
      this.pool.query<{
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
         GROUP BY operation
         ORDER BY calls DESC`,
      ),
    ]);

    const agg = logsAggRes.rows[0];
    const totalCalls = Number(agg?.total_calls ?? '0');
    const okCalls = Number(agg?.ok_calls ?? '0');

    return {
      totalUsers: Number(usersRes.rows[0]?.total_users ?? '0'),
      activeUsers24h: Number(activeRes.rows[0]?.active_24h ?? '0'),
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

  async listModels(includeDisabled = false): Promise<DbModelRecord[]> {
    const res = await this.pool.query<PgModelRow>(
      `SELECT * FROM models
       ${includeDisabled ? '' : 'WHERE enabled = true'}
       ORDER BY is_default DESC, sort_order ASC, id ASC`,
    );
    return res.rows.map(mapModelRow);
  }

  async getModelById(id: string): Promise<DbModelRecord | null> {
    const res = await this.pool.query<PgModelRow>('SELECT * FROM models WHERE id = $1', [id]);
    return res.rows[0] ? mapModelRow(res.rows[0]) : null;
  }

  async getDefaultModel(): Promise<DbModelRecord | null> {
    const res = await this.pool.query<PgModelRow>(
      `SELECT * FROM models
       WHERE enabled = true
       ORDER BY is_default DESC, sort_order ASC, id ASC
       LIMIT 1`,
    );
    return res.rows[0] ? mapModelRow(res.rows[0]) : null;
  }

  async upsertModel(
    id: string,
    input: AdminModelUpsert,
    encryptedInlineKey?: string | null,
  ): Promise<DbModelRecord> {
    return this.withTx(async (client) => {
      const existingRes = await client.query<PgModelRow>(
        'SELECT * FROM models WHERE id = $1 FOR UPDATE',
        [id],
      );
      const existing = existingRes.rows[0];

      const enabledCountRes = await client.query<{ count: string }>(
        'SELECT COUNT(*) AS count FROM models WHERE enabled = true AND id <> $1',
        [id],
      );
      const otherEnabledCount = Number(enabledCountRes.rows[0]?.count ?? '0');

      if (!input.enabled && otherEnabledCount === 0 && existing?.enabled) {
        throw new RepositoryError('至少需要保留一个启用状态的模型', 400, 'LAST_ENABLED_MODEL');
      }
      if (input.isDefault && !input.enabled) {
        throw new RepositoryError('默认模型必须处于启用状态', 400, 'DEFAULT_MODEL_MUST_BE_ENABLED');
      }

      if (input.isDefault) {
        await client.query('UPDATE models SET is_default = false WHERE id <> $1', [id]);
      } else if (existing?.is_default && otherEnabledCount > 0) {
        // Keep a single enabled default if caller unsets default explicitly.
        await client.query(
          `UPDATE models SET is_default = true
           WHERE id = (
             SELECT id FROM models WHERE enabled = true AND id <> $1
             ORDER BY sort_order ASC, id ASC LIMIT 1
           )`,
          [id],
        );
      }

      const nextIsDefault = input.isDefault || (otherEnabledCount === 0 && input.enabled);

      let nextEncrypted = existing?.api_key_encrypted ?? null;
      if (input.clearInlineApiKey) {
        nextEncrypted = null;
      } else if (encryptedInlineKey !== undefined) {
        nextEncrypted = encryptedInlineKey;
      }

      const nextApiKeyRef =
        input.authMode === 'file' ? (input.apiKeyRef?.trim() || existing?.api_key_ref || null) : null;

      if (!existing) {
        const insertRes = await client.query<PgModelRow>(
          `INSERT INTO models (
            id, name, description, upstream_base_url, auth_mode, api_key_ref, api_key_encrypted,
            enabled, is_default, sort_order, supports_scan, supports_surgical, supports_rewrite,
            scan_credits_per_1k_tokens, input_credits_per_1k_tokens, output_credits_per_1k_tokens,
            min_charge_credits, max_concurrency, scan_timeout_ms, surgical_timeout_ms, rewrite_timeout_ms
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)
          RETURNING *`,
          [
            id,
            input.name,
            input.description,
            input.upstreamBaseUrl.replace(/\/+$/, ''),
            input.authMode,
            nextApiKeyRef,
            nextEncrypted,
            input.enabled,
            nextIsDefault,
            input.sortOrder,
            input.supportsScan,
            input.supportsSurgical,
            input.supportsRewrite,
            input.scanCreditsPer1kTokens,
            input.inputCreditsPer1kTokens,
            input.outputCreditsPer1kTokens,
            input.minChargeCredits,
            input.maxConcurrency,
            input.scanTimeoutMs,
            input.surgicalTimeoutMs,
            input.rewriteTimeoutMs,
          ],
        );
        return mapModelRow(insertRes.rows[0]!);
      }

      const updateRes = await client.query<PgModelRow>(
        `UPDATE models SET
          name = $2,
          description = $3,
          upstream_base_url = $4,
          auth_mode = $5,
          api_key_ref = $6,
          api_key_encrypted = $7,
          enabled = $8,
          is_default = $9,
          sort_order = $10,
          supports_scan = $11,
          supports_surgical = $12,
          supports_rewrite = $13,
          scan_credits_per_1k_tokens = $14,
          input_credits_per_1k_tokens = $15,
          output_credits_per_1k_tokens = $16,
          min_charge_credits = $17,
          max_concurrency = $18,
          scan_timeout_ms = $19,
          surgical_timeout_ms = $20,
          rewrite_timeout_ms = $21,
          updated_at = NOW()
        WHERE id = $1
        RETURNING *`,
        [
          id,
          input.name,
          input.description,
          input.upstreamBaseUrl.replace(/\/+$/, ''),
          input.authMode,
          nextApiKeyRef,
          nextEncrypted,
          input.enabled,
          nextIsDefault,
          input.sortOrder,
          input.supportsScan,
          input.supportsSurgical,
          input.supportsRewrite,
          input.scanCreditsPer1kTokens,
          input.inputCreditsPer1kTokens,
          input.outputCreditsPer1kTokens,
          input.minChargeCredits,
          input.maxConcurrency,
          input.scanTimeoutMs,
          input.surgicalTimeoutMs,
          input.rewriteTimeoutMs,
        ],
      );
      return mapModelRow(updateRes.rows[0]!);
    });
  }

  async deleteModel(id: string): Promise<void> {
    await this.withTx(async (client) => {
      const targetRes = await client.query<PgModelRow>(
        'SELECT * FROM models WHERE id = $1 FOR UPDATE',
        [id],
      );
      const target = targetRes.rows[0];
      if (!target) throw new RepositoryError('模型不存在', 404, 'MODEL_NOT_FOUND');

      const otherEnabledRes = await client.query<{ count: string }>(
        'SELECT COUNT(*) AS count FROM models WHERE enabled = true AND id <> $1',
        [id],
      );
      if (target.enabled && Number(otherEnabledRes.rows[0]?.count ?? '0') === 0) {
        throw new RepositoryError('不能删除最后一个启用的模型', 400, 'LAST_ENABLED_MODEL');
      }

      await client.query('DELETE FROM models WHERE id = $1', [id]);
      if (target.is_default) {
        await client.query(
          `UPDATE models SET is_default = true
           WHERE id = (
             SELECT id FROM models WHERE enabled = true
             ORDER BY sort_order ASC, id ASC LIMIT 1
           )`,
        );
      }
    });
  }

  async getCreditsPolicy(): Promise<CreditsPolicySettings> {
    return this.readPolicy(this.pool);
  }

  async updateCreditsPolicy(
    patch: Partial<CreditsPolicySettings>,
  ): Promise<CreditsPolicySettings> {
    return this.withTx(async (client) => {
      const current = await this.readPolicy(client);
      const next = CreditsPolicySettingsSchema.parse({ ...current, ...patch });
      if (next.dailyCheckinMaxCredits < next.dailyCheckinCredits) {
        next.dailyCheckinMaxCredits = next.dailyCheckinCredits;
      }
      await client.query(
        `INSERT INTO system_settings (key, value, updated_at)
         VALUES ('credits_policy', $1::jsonb, NOW())
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
        [JSON.stringify(next)],
      );
      return next;
    });
  }
}
