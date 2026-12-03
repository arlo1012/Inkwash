import { randomBytes } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import type {
  AccountOverview,
  AdminModelUpsert,
  AdminOverview,
  AdminUserItem,
  AuthUser,
  CallLogItem,
  CallLogStatus,
  CheckinResponse,
  CreditLedgerItem,
  CreditLedgerKind,
  CreditsPolicySettings,
  CreditsSummary,
  EngineOperation,
  ModelAuthMode,
  SensitiveWordCategory,
  SensitiveWordCreate,
  SensitiveWordImport,
  SensitiveWordItem,
  SensitiveWordPolicy,
  SensitiveWordSeverity,
  SensitiveWordStats,
  SensitiveWordUpdate,
  UserApiKeyItem,
  UserRole,
  UserStatus,
} from '@inkwash/core';
import { CreditsPolicySettingsSchema, SensitiveWordPolicySchema } from '@inkwash/core';
import { matchesUserAllowEntry, type GatewayConfig } from '../config.js';
import { runMigrationsAndSeed } from './migrations.js';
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
  warm_ttl_sec?: number | null;
  health_cooldown_sec?: number | null;
  health_path?: string | null;
  auth_header?: string | null;
  auth_scheme?: string | null;
  notes?: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

interface PgApiKeyRow {
  id: string;
  user_id: string;
  user_name?: string | null;
  user_email?: string | null;
  name: string;
  key_prefix: string;
  status: string;
  last_used_at: Date | string | null;
  expires_at: Date | string | null;
  created_at: Date | string;
  revoked_at: Date | string | null;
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
    warmTtlSec:
      row.warm_ttl_sec !== undefined && row.warm_ttl_sec !== null ? Number(row.warm_ttl_sec) : 300,
    healthCooldownSec:
      row.health_cooldown_sec !== undefined && row.health_cooldown_sec !== null
        ? Number(row.health_cooldown_sec)
        : 20,
    healthPath: row.health_path?.trim() || '/health',
    authHeader: row.auth_header?.trim() || 'Authorization',
    authScheme:
      row.auth_scheme !== undefined && row.auth_scheme !== null ? row.auth_scheme : 'Bearer',
    notes: row.notes ?? '',
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function mapApiKeyRow(row: PgApiKeyRow, includeUser = false): UserApiKeyItem {
  return {
    id: row.id,
    userId: row.user_id,
    ...(includeUser ? { userName: row.user_name ?? null, userEmail: row.user_email ?? null } : {}),
    name: row.name,
    keyPrefix: row.key_prefix,
    status: row.status === 'revoked' ? 'revoked' : 'active',
    lastUsedAt: row.last_used_at ? toIso(row.last_used_at) : null,
    expiresAt: row.expires_at ? toIso(row.expires_at) : null,
    createdAt: toIso(row.created_at),
    revokedAt: row.revoked_at ? toIso(row.revoked_at) : null,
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
      billingEnabled: this.config.billingDefaults.billingEnabled,
      signupBonusCredits: this.config.billingDefaults.signupBonusCredits,
      dailyCheckinCredits: this.config.billingDefaults.dailyCheckinCredits,
      dailyCheckinStreakBonus: this.config.billingDefaults.dailyCheckinStreakBonus,
      dailyCheckinMaxCredits: this.config.billingDefaults.dailyCheckinMaxCredits,
    };
  }

  async ensureUser(user: AuthUser, _isEnvAdmin: boolean): Promise<UserRecord> {
    return this.withTx(async (client) => {
      const existingRes = await client.query<PgUserRow>(
        'SELECT * FROM users WHERE id = $1 FOR UPDATE',
        [user.id],
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        const policy = await this.readPolicy(client);
        const initialCredits = policy.signupBonusCredits;
        const role: UserRole = 'user';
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

      const nextRole: UserRole = existing.role === 'admin' ? 'admin' : 'user';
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
      conditions.push(
        `(u.id ILIKE $${idx} OR u.name ILIKE $${idx} OR u.email ILIKE $${idx} OR u.username ILIKE $${idx})`,
      );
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

  async hasActiveAdminForProviders(
    providers: readonly string[],
    adminAllowSet?: ReadonlySet<string>,
  ): Promise<boolean> {
    if (providers.length === 0) return false;
    const directRes = await this.pool.query<{ exists: boolean }>(
      `SELECT EXISTS(
         SELECT 1 FROM users
         WHERE status = 'active' AND role = 'admin' AND provider = ANY($1::text[])
       ) AS exists`,
      [providers],
    );
    if (directRes.rows[0]?.exists) return true;
    if (!adminAllowSet || adminAllowSet.size === 0) return false;
    const candidatesRes = await this.pool.query<PgUserRow>(
      `SELECT * FROM users WHERE status = 'active' AND provider = ANY($1::text[])`,
      [providers],
    );
    return candidatesRes.rows.some((row) =>
      matchesUserAllowEntry(
        {
          id: row.id,
          provider: row.provider,
          name: row.name,
          username: row.username ?? undefined,
          email: row.email ?? undefined,
        },
        adminAllowSet,
      ),
    );
  }

  async listUserApiKeys(userId: string): Promise<UserApiKeyItem[]> {
    const res = await this.pool.query<PgApiKeyRow>(
      `SELECT id, user_id, name, key_prefix, status, last_used_at, expires_at, created_at, revoked_at
       FROM user_api_keys
       WHERE user_id = $1
       ORDER BY created_at DESC`,
      [userId],
    );
    return res.rows.map((r) => mapApiKeyRow(r));
  }

  async createUserApiKey(input: ApiKeyCreateInput): Promise<UserApiKeyItem> {
    return this.withTx(async (client) => {
      await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [input.userId]);
      const countRes = await client.query<{ count: string }>(
        `SELECT COUNT(*) AS count
         FROM user_api_keys
         WHERE user_id = $1
           AND status = 'active'
           AND (expires_at IS NULL OR expires_at > NOW())`,
        [input.userId],
      );
      if (Number(countRes.rows[0]?.count ?? '0') >= input.maxActiveKeys) {
        throw new RepositoryError(
          `每个账号最多同时持有 ${input.maxActiveKeys} 个有效 API 密钥，请先吊销旧密钥`,
          409,
          'API_KEY_LIMIT_EXCEEDED',
        );
      }
      const res = await client.query<PgApiKeyRow>(
        `INSERT INTO user_api_keys (id, user_id, name, key_prefix, key_hash, status, expires_at)
         VALUES ($1, $2, $3, $4, $5, 'active', $6)
         RETURNING id, user_id, name, key_prefix, status, last_used_at, expires_at, created_at, revoked_at`,
        [input.id, input.userId, input.name, input.keyPrefix, input.keyHash, input.expiresAt],
      );
      return mapApiKeyRow(res.rows[0]!);
    });
  }

  async revokeUserApiKey(keyId: string, ownerUserId?: string): Promise<boolean> {
    const res = ownerUserId
      ? await this.pool.query(
          `UPDATE user_api_keys
           SET status = 'revoked', revoked_at = COALESCE(revoked_at, NOW())
           WHERE id = $1 AND user_id = $2`,
          [keyId, ownerUserId],
        )
      : await this.pool.query(
          `UPDATE user_api_keys
           SET status = 'revoked', revoked_at = COALESCE(revoked_at, NOW())
           WHERE id = $1`,
          [keyId],
        );
    return (res.rowCount ?? 0) > 0;
  }

  async listAdminApiKeys(filter: ApiKeyFilter = {}): Promise<PagedResult<UserApiKeyItem>> {
    const limit = Math.min(100, Math.max(1, filter.limit ?? 30));
    const offset = Math.max(0, filter.offset ?? 0);
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (filter.userId?.trim()) {
      params.push(filter.userId.trim());
      conditions.push(`k.user_id = $${params.length}`);
    }
    if (filter.status) {
      params.push(filter.status);
      conditions.push(`k.status = $${params.length}`);
    }
    if (filter.query?.trim()) {
      params.push(`%${filter.query.trim()}%`);
      const idx = params.length;
      conditions.push(
        `(k.name ILIKE $${idx} OR k.key_prefix ILIKE $${idx} OR k.user_id ILIKE $${idx} OR u.name ILIKE $${idx} OR u.email ILIKE $${idx})`,
      );
    }

    const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const countRes = await this.pool.query<{ count: string }>(
      `SELECT COUNT(*) AS count
       FROM user_api_keys k
       LEFT JOIN users u ON u.id = k.user_id
       ${whereClause}`,
      params,
    );
    params.push(limit, offset);
    const rowsRes = await this.pool.query<PgApiKeyRow>(
      `SELECT k.id, k.user_id, k.name, k.key_prefix, k.status, k.last_used_at, k.expires_at, k.created_at, k.revoked_at,
              u.name AS user_name, u.email AS user_email
       FROM user_api_keys k
       LEFT JOIN users u ON u.id = k.user_id
       ${whereClause}
       ORDER BY k.created_at DESC
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    return {
      total: Number(countRes.rows[0]?.count ?? '0'),
      items: rowsRes.rows.map((r) => mapApiKeyRow(r, true)),
    };
  }

  async findActiveApiKeyByHash(keyHash: string): Promise<ApiKeyAuthRecord | null> {
    const res = await this.pool.query<PgUserRow & { api_key_id: string }>(
      `SELECT u.*, k.id AS api_key_id
       FROM user_api_keys k
       INNER JOIN users u ON u.id = k.user_id
       WHERE k.key_hash = $1
         AND k.status = 'active'
         AND (k.expires_at IS NULL OR k.expires_at > NOW())
       LIMIT 1`,
      [keyHash],
    );
    const row = res.rows[0];
    if (!row) return null;
    return {
      apiKeyId: row.api_key_id,
      user: mapUserRow(row),
    };
  }

  async touchApiKeyLastUsed(keyId: string): Promise<void> {
    await this.pool.query('UPDATE user_api_keys SET last_used_at = NOW() WHERE id = $1', [keyId]);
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

  async reserveCredits(
    userId: string,
    credits: number,
    _reservationId: string,
    _note: string,
  ): Promise<{ reserved: number; balanceAfter: number }> {
    const safeCredits = Math.max(0, Math.floor(credits));
    return this.withTx(async (client) => {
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
      return { reserved: safeCredits, balanceAfter: nextBalance };
    });
  }

  async settleReservedCall(
    entry: CallLogInput,
    settlement?: CallSettlementSpec,
  ): Promise<SettledCallResult> {
    const insertCallLog = async (
      runner: PoolClient | Pool,
      creditsCharged: number,
    ): Promise<number> => {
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
    };

    if (!settlement) {
      const logId = await insertCallLog(this.pool, entry.creditsCharged);
      return { logId, creditsCharged: entry.creditsCharged, balanceAfter: null };
    }

    return this.withTx(async (client) => {
      const safeReserved = Math.max(0, Math.floor(settlement.reservedCredits));
      const safeDesired = Math.max(0, Math.floor(settlement.desiredCredits));
      const userRes = await client.query<{
        credit_balance: number;
        total_credits_spent: number;
      }>('SELECT credit_balance, total_credits_spent FROM users WHERE id = $1 FOR UPDATE', [
        settlement.userId,
      ]);
      const userRow = userRes.rows[0];
      if (!userRow) {
        const logId = await insertCallLog(client, 0);
        return { logId, creditsCharged: 0, balanceAfter: null };
      }

      const currentBalance = Number(userRow.credit_balance);
      const currentSpent = Number(userRow.total_credits_spent);
      let actualCharged: number;
      let nextBalance: number;
      let nextSpent: number;

      if (safeDesired <= safeReserved) {
        const refund = safeReserved - safeDesired;
        actualCharged = safeDesired;
        nextBalance = currentBalance + refund;
        nextSpent = Math.max(0, currentSpent - refund);
        if (refund > 0) {
          await client.query(
            `UPDATE users
             SET credit_balance = $2,
                 total_credits_spent = $3,
                 updated_at = NOW()
             WHERE id = $1`,
            [settlement.userId, nextBalance, nextSpent],
          );
        }
      } else {
        const extraNeeded = safeDesired - safeReserved;
        const extraCharged = Math.min(currentBalance, extraNeeded);
        actualCharged = safeReserved + extraCharged;
        nextBalance = currentBalance - extraCharged;
        nextSpent = currentSpent + extraCharged;
        if (extraCharged > 0) {
          await client.query(
            `UPDATE users
             SET credit_balance = $2,
                 total_credits_spent = $3,
                 updated_at = NOW()
             WHERE id = $1`,
            [settlement.userId, nextBalance, nextSpent],
          );
        }
      }

      const logId = await insertCallLog(client, actualCharged);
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
    kind?: CreditLedgerKind,
  ): Promise<PagedResult<CreditLedgerItem>> {
    const safeLimit = Math.min(100, Math.max(1, limit));
    const safeOffset = Math.max(0, offset);
    const filterParams: unknown[] = [userId];
    const kindClause = kind ? ` AND l.kind = $${filterParams.push(kind)}` : '';
    const countRes = await this.pool.query<{ count: string }>(
      `SELECT COUNT(*) AS count FROM credit_ledger l WHERE l.user_id = $1${kindClause}`,
      filterParams,
    );
    const limitIdx = filterParams.length + 1;
    const offsetIdx = filterParams.length + 2;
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
         ON l.ref_type = 'call_log'
        AND l.ref_id ~ '^[0-9]+$'
        AND cl.id = l.ref_id::bigint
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

  private async aggregateCallLogs(userId?: string): Promise<{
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
         FROM call_logs
         ${userClause}`,
        aggParams,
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

  async getAdminOverview(): Promise<AdminOverview> {
    const [usersRes, activeRes, callStats] = await Promise.all([
      this.pool.query<{ total_users: string }>('SELECT COUNT(*) AS total_users FROM users'),
      this.pool.query<{ active_24h: string }>(
        `SELECT COUNT(*) AS active_24h FROM users WHERE last_login_at >= NOW() - INTERVAL '24 hours'`,
      ),
      this.aggregateCallLogs(),
    ]);

    return {
      totalUsers: Number(usersRes.rows[0]?.total_users ?? '0'),
      activeUsers24h: Number(activeRes.rows[0]?.active_24h ?? '0'),
      ...callStats,
    };
  }

  async getAccountOverview(userId: string): Promise<AccountOverview | null> {
    const [credits, callStats] = await Promise.all([
      this.getAccountSummary(userId),
      this.aggregateCallLogs(userId),
    ]);
    if (!credits) return null;
    return {
      credits,
      ...callStats,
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

      const normalizedUpstreamUrl = input.upstreamBaseUrl.replace(/\/+$/, '');
      const upstreamChanged = Boolean(
        existing && existing.upstream_base_url !== normalizedUpstreamUrl,
      );

      let nextEncrypted = existing?.api_key_encrypted ?? null;
      if (input.clearInlineApiKey || (upstreamChanged && encryptedInlineKey === undefined)) {
        nextEncrypted = null;
      } else if (encryptedInlineKey !== undefined) {
        nextEncrypted = encryptedInlineKey;
      }

      const nextApiKeyRef =
        input.authMode === 'file' ? input.apiKeyRef?.trim() || existing?.api_key_ref || null : null;

      if (!existing) {
        const insertRes = await client.query<PgModelRow>(
          `INSERT INTO models (
            id, name, description, upstream_base_url, auth_mode, api_key_ref, api_key_encrypted,
            enabled, is_default, sort_order, supports_scan, supports_surgical, supports_rewrite,
            scan_credits_per_1k_tokens, input_credits_per_1k_tokens, output_credits_per_1k_tokens,
            min_charge_credits, max_concurrency, scan_timeout_ms, surgical_timeout_ms, rewrite_timeout_ms,
            warm_ttl_sec, health_cooldown_sec, health_path, auth_header, auth_scheme, notes
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27)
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
            input.warmTtlSec,
            input.healthCooldownSec,
            input.healthPath,
            input.authHeader,
            input.authScheme,
            input.notes,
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
          warm_ttl_sec = $22,
          health_cooldown_sec = $23,
          health_path = $24,
          auth_header = $25,
          auth_scheme = $26,
          notes = $27,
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
          input.warmTtlSec,
          input.healthCooldownSec,
          input.healthPath,
          input.authHeader,
          input.authScheme,
          input.notes,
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

  async updateCreditsPolicy(patch: Partial<CreditsPolicySettings>): Promise<CreditsPolicySettings> {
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

  async getExistingRuntimeSecrets(): Promise<RuntimeSecretsRecord | null> {
    const res = await this.pool.query<{ value: unknown }>(
      `SELECT value FROM system_settings WHERE key = 'runtime_secrets'`,
    );
    const val = res.rows[0]?.value as { sessionSecret?: unknown } | undefined;
    if (typeof val?.sessionSecret === 'string' && val.sessionSecret.length >= 32) {
      return { sessionSecret: val.sessionSecret };
    }
    return null;
  }

  async getOrInitRuntimeSecrets(seedSecret?: string): Promise<RuntimeSecretsRecord> {
    const candidate =
      seedSecret && seedSecret.length >= 32 ? seedSecret : randomBytes(32).toString('hex');
    await this.pool.query(
      `INSERT INTO system_settings (key, value)
       VALUES ('runtime_secrets', $1::jsonb)
       ON CONFLICT (key) DO NOTHING`,
      [JSON.stringify({ sessionSecret: candidate })],
    );
    const existing = await this.getExistingRuntimeSecrets();
    if (existing) return existing;
    const regenerated = candidate;
    await this.pool.query(
      `INSERT INTO system_settings (key, value, updated_at)
       VALUES ('runtime_secrets', $1::jsonb, NOW())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
      [JSON.stringify({ sessionSecret: regenerated })],
    );
    return { sessionSecret: regenerated };
  }

  async getStoredSystemConfig(): Promise<StoredSystemConfig | null> {
    const res = await this.pool.query<{ value: unknown }>(
      `SELECT value FROM system_settings WHERE key = 'system_config'`,
    );
    const raw = res.rows[0]?.value;
    if (!raw || typeof raw !== 'object') return null;
    const parsed = StoredSystemConfigSchema.safeParse(raw);
    if (!parsed.success) return null;
    return parsed.data;
  }

  async saveStoredSystemConfig(value: StoredSystemConfig): Promise<StoredSystemConfig> {
    await this.pool.query(
      `INSERT INTO system_settings (key, value, updated_at)
       VALUES ('system_config', $1::jsonb, NOW())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
      [JSON.stringify(value)],
    );
    return value;
  }

  private mapSensitiveWordRow(row: {
    id: string | number;
    word: string;
    category: string;
    severity: string;
    source: string;
    enabled: boolean;
    note: string;
    created_at: Date | string;
    updated_at: Date | string;
  }): SensitiveWordItem {
    return {
      id: Number(row.id),
      word: row.word,
      category: row.category as SensitiveWordCategory,
      severity: row.severity as SensitiveWordSeverity,
      source: row.source,
      enabled: Boolean(row.enabled),
      note: row.note ?? '',
      createdAt: toIso(row.created_at),
      updatedAt: toIso(row.updated_at),
    };
  }

  async listSensitiveWords(
    filter: SensitiveWordFilter = {},
  ): Promise<PagedResult<SensitiveWordItem>> {
    const conditions: string[] = [];
    const params: unknown[] = [];
    let idx = 1;

    if (filter.query?.trim()) {
      const q = `%${filter.query.trim().toLowerCase()}%`;
      conditions.push(`(LOWER(word) LIKE $${idx} OR LOWER(note) LIKE $${idx})`);
      params.push(q);
      idx += 1;
    }
    if (filter.category) {
      conditions.push(`category = $${idx}`);
      params.push(filter.category);
      idx += 1;
    }
    if (filter.severity) {
      conditions.push(`severity = $${idx}`);
      params.push(filter.severity);
      idx += 1;
    }
    if (filter.enabled !== undefined) {
      conditions.push(`enabled = $${idx}`);
      params.push(filter.enabled);
      idx += 1;
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const limit = Math.min(100, Math.max(1, filter.limit ?? 30));
    const offset = Math.max(0, filter.offset ?? 0);

    const [countRes, rowsRes] = await Promise.all([
      this.pool.query<{ total: string }>(
        `SELECT COUNT(*) AS total FROM sensitive_words ${whereClause}`,
        params,
      ),
      this.pool.query<{
        id: string;
        word: string;
        category: string;
        severity: string;
        source: string;
        enabled: boolean;
        note: string;
        created_at: Date | string;
        updated_at: Date | string;
      }>(
        `SELECT id, word, category, severity, source, enabled, note, created_at, updated_at
         FROM sensitive_words
         ${whereClause}
         ORDER BY updated_at DESC, id DESC
         LIMIT $${idx} OFFSET $${idx + 1}`,
        [...params, limit, offset],
      ),
    ]);

    return {
      total: Number(countRes.rows[0]?.total ?? '0'),
      items: rowsRes.rows.map((r) => this.mapSensitiveWordRow(r)),
    };
  }

  async getSensitiveWordStats(): Promise<Omit<SensitiveWordStats, 'cache'>> {
    const [aggRes, catRes] = await Promise.all([
      this.pool.query<{ total: string; enabled: string }>(
        `SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE enabled) AS enabled FROM sensitive_words`,
      ),
      this.pool.query<{ category: string; total: string; enabled: string }>(
        `SELECT category, COUNT(*) AS total, COUNT(*) FILTER (WHERE enabled) AS enabled
         FROM sensitive_words
         GROUP BY category
         ORDER BY total DESC`,
      ),
    ]);

    return {
      totalWords: Number(aggRes.rows[0]?.total ?? '0'),
      enabledWords: Number(aggRes.rows[0]?.enabled ?? '0'),
      byCategory: catRes.rows.map((r) => ({
        category: r.category,
        total: Number(r.total),
        enabled: Number(r.enabled),
      })),
    };
  }

  async listActiveSensitiveWords(): Promise<ActiveSensitiveWordEntry[]> {
    const res = await this.pool.query<{
      word: string;
      word_normalized: string;
      category: string;
      severity: string;
    }>(
      `SELECT word, word_normalized, category, severity
       FROM sensitive_words
       WHERE enabled = true`,
    );
    return res.rows.map((r) => ({
      word: r.word,
      wordNormalized: r.word_normalized,
      category: r.category as SensitiveWordCategory,
      severity: r.severity as SensitiveWordSeverity,
    }));
  }

  async getSensitiveWordsFingerprint(): Promise<SensitiveWordsFingerprint> {
    const res = await this.pool.query<{ count: string; max_updated: Date | string | null }>(
      `SELECT COUNT(*) AS count, MAX(updated_at) AS max_updated FROM sensitive_words`,
    );
    const row = res.rows[0];
    return {
      count: Number(row?.count ?? '0'),
      maxUpdatedAt: row?.max_updated ? toIso(row.max_updated) : null,
    };
  }

  async createSensitiveWord(
    input: SensitiveWordCreate & { source?: string },
  ): Promise<SensitiveWordItem> {
    const word = input.word.trim();
    const normalized = normalizeSensitiveWord(word);
    if ([...normalized].length < 2) {
      throw new RepositoryError('敏感词规范化后长度至少需要 2 个字符', 400, 'VALIDATION_ERROR');
    }
    try {
      const res = await this.pool.query<{
        id: string;
        word: string;
        category: string;
        severity: string;
        source: string;
        enabled: boolean;
        note: string;
        created_at: Date | string;
        updated_at: Date | string;
      }>(
        `INSERT INTO sensitive_words (word, word_normalized, category, severity, source, enabled, note)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id, word, category, severity, source, enabled, note, created_at, updated_at`,
        [
          word,
          normalized,
          input.category,
          input.severity,
          input.source?.trim() || 'manual',
          input.enabled,
          input.note ?? '',
        ],
      );
      return this.mapSensitiveWordRow(res.rows[0]!);
    } catch (err) {
      if ((err as { code?: string })?.code === '23505') {
        throw new RepositoryError(`敏感词「${word}」已存在`, 409, 'DUPLICATE_WORD');
      }
      throw err;
    }
  }

  async bulkImportSensitiveWords(
    input: SensitiveWordImport,
  ): Promise<{ inserted: number; skipped: number; total: number }> {
    const deduped = new Map<string, string>();
    for (const raw of input.words) {
      const word = raw.trim();
      const norm = normalizeSensitiveWord(word);
      if ([...norm].length < 2 || [...word].length > 64) continue;
      if (!deduped.has(norm)) {
        deduped.set(norm, word);
      }
    }

    const entries = [...deduped.entries()];
    if (entries.length === 0) {
      return { inserted: 0, skipped: input.words.length, total: input.words.length };
    }

    let inserted = 0;
    const chunkSize = 500;
    await this.withTx(async (client) => {
      for (let i = 0; i < entries.length; i += chunkSize) {
        const chunk = entries.slice(i, i + chunkSize);
        const valuesSql: string[] = [];
        const params: unknown[] = [];
        let p = 1;
        for (const [norm, word] of chunk) {
          valuesSql.push(`($${p}, $${p + 1}, $${p + 2}, $${p + 3}, $${p + 4}, true, '')`);
          params.push(word, norm, input.category, input.severity, input.source);
          p += 5;
        }
        const res = await client.query(
          `INSERT INTO sensitive_words (word, word_normalized, category, severity, source, enabled, note)
           VALUES ${valuesSql.join(', ')}
           ON CONFLICT (word_normalized) DO NOTHING`,
          params,
        );
        inserted += res.rowCount ?? 0;
      }
    });

    return {
      inserted,
      skipped: Math.max(0, input.words.length - inserted),
      total: input.words.length,
    };
  }

  async updateSensitiveWord(id: number, patch: SensitiveWordUpdate): Promise<SensitiveWordItem> {
    const existingRes = await this.pool.query<{
      id: string;
      word: string;
      word_normalized: string;
      category: string;
      severity: string;
      source: string;
      enabled: boolean;
      note: string;
    }>(`SELECT * FROM sensitive_words WHERE id = $1`, [id]);
    const existing = existingRes.rows[0];
    if (!existing) {
      throw new RepositoryError('敏感词不存在', 404, 'WORD_NOT_FOUND');
    }

    const nextWord = patch.word !== undefined ? patch.word.trim() : existing.word;
    const nextNorm =
      patch.word !== undefined ? normalizeSensitiveWord(nextWord) : existing.word_normalized;
    if ([...nextNorm].length < 2) {
      throw new RepositoryError('敏感词规范化后长度至少需要 2 个字符', 400, 'VALIDATION_ERROR');
    }

    try {
      const res = await this.pool.query<{
        id: string;
        word: string;
        category: string;
        severity: string;
        source: string;
        enabled: boolean;
        note: string;
        created_at: Date | string;
        updated_at: Date | string;
      }>(
        `UPDATE sensitive_words SET
           word = $2,
           word_normalized = $3,
           category = $4,
           severity = $5,
           enabled = $6,
           note = $7,
           updated_at = NOW()
         WHERE id = $1
         RETURNING id, word, category, severity, source, enabled, note, created_at, updated_at`,
        [
          id,
          nextWord,
          nextNorm,
          patch.category ?? existing.category,
          patch.severity ?? existing.severity,
          patch.enabled ?? existing.enabled,
          patch.note ?? existing.note,
        ],
      );
      return this.mapSensitiveWordRow(res.rows[0]!);
    } catch (err) {
      if ((err as { code?: string })?.code === '23505') {
        throw new RepositoryError(`敏感词「${nextWord}」已存在`, 409, 'DUPLICATE_WORD');
      }
      throw err;
    }
  }

  async deleteSensitiveWord(id: number): Promise<void> {
    const res = await this.pool.query(`DELETE FROM sensitive_words WHERE id = $1`, [id]);
    if ((res.rowCount ?? 0) === 0) {
      throw new RepositoryError('敏感词不存在', 404, 'WORD_NOT_FOUND');
    }
  }

  async getSensitiveWordPolicy(): Promise<SensitiveWordPolicy> {
    const res = await this.pool.query<{ value: unknown }>(
      `SELECT value FROM system_settings WHERE key = 'sensitive_words_policy'`,
    );
    const raw = res.rows[0]?.value;
    if (!raw || typeof raw !== 'object') {
      return SensitiveWordPolicySchema.parse({});
    }
    return SensitiveWordPolicySchema.parse(raw);
  }

  async updateSensitiveWordPolicy(
    patch: Partial<SensitiveWordPolicy>,
  ): Promise<SensitiveWordPolicy> {
    return this.withTx(async (client) => {
      const curRes = await client.query<{ value: unknown }>(
        `SELECT value FROM system_settings WHERE key = 'sensitive_words_policy'`,
      );
      const curRaw = curRes.rows[0]?.value;
      const cur =
        curRaw && typeof curRaw === 'object'
          ? SensitiveWordPolicySchema.parse(curRaw)
          : SensitiveWordPolicySchema.parse({});
      const next = SensitiveWordPolicySchema.parse({ ...cur, ...patch });
      await client.query(
        `INSERT INTO system_settings (key, value, updated_at)
         VALUES ('sensitive_words_policy', $1::jsonb, NOW())
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
        [JSON.stringify(next)],
      );
      return next;
    });
  }
}
