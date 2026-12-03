import type { AdminUserItem, AuthUser, UserRole, UserStatus } from '@inkwash/core';
import { matchesUserAllowEntry } from '../../config.js';
import {
  RepositoryError,
  type PagedResult,
  type UserFilter,
  type UserRecord,
} from '../repository.js';
import { clampPagination, mapPgUserRow, toIso, type PgContext, type PgUserRow } from '../shared.js';
import { readPgCreditsPolicy } from './config.js';

export async function ensurePgUser(
  ctx: PgContext,
  user: AuthUser,
  _isEnvAdmin: boolean,
): Promise<UserRecord> {
  return ctx.withTx(async (client) => {
    const existingRes = await client.query<PgUserRow>(
      'SELECT * FROM users WHERE id = $1 FOR UPDATE',
      [user.id],
    );
    const existing = existingRes.rows[0];
    if (!existing) {
      const policy = await readPgCreditsPolicy(client, ctx.config);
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
      return mapPgUserRow(insertRes.rows[0]!);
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
    return mapPgUserRow(updateRes.rows[0]!);
  });
}

export async function getPgUserById(ctx: PgContext, userId: string): Promise<UserRecord | null> {
  const res = await ctx.pool.query<PgUserRow>('SELECT * FROM users WHERE id = $1', [userId]);
  return res.rows[0] ? mapPgUserRow(res.rows[0]) : null;
}

export async function listPgUsers(
  ctx: PgContext,
  filter: UserFilter = {},
): Promise<PagedResult<AdminUserItem>> {
  const { limit, offset } = clampPagination(filter.limit, filter.offset, 20);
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
  const countRes = await ctx.pool.query<{ count: string }>(
    `SELECT COUNT(*) AS count FROM users u ${whereClause}`,
    params,
  );
  const total = Number(countRes.rows[0]?.count ?? '0');

  params.push(limit, offset);
  const rowsRes = await ctx.pool.query<PgUserRow & { call_count: string }>(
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

export async function updatePgUser(
  ctx: PgContext,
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
    const existing = await getPgUserById(ctx, userId);
    if (!existing) throw new RepositoryError('用户不存在', 404, 'USER_NOT_FOUND');
    return existing;
  }
  sets.push('updated_at = NOW()');
  const res = await ctx.pool.query<PgUserRow>(
    `UPDATE users SET ${sets.join(', ')} WHERE id = $1 RETURNING *`,
    params,
  );
  if (!res.rows[0]) throw new RepositoryError('用户不存在', 404, 'USER_NOT_FOUND');
  return mapPgUserRow(res.rows[0]);
}

export async function hasPgActiveAdminForProviders(
  ctx: PgContext,
  providers: readonly string[],
  adminAllowSet?: ReadonlySet<string>,
): Promise<boolean> {
  if (providers.length === 0) return false;
  const directRes = await ctx.pool.query<{ exists: boolean }>(
    `SELECT EXISTS(
       SELECT 1 FROM users
       WHERE status = 'active' AND role = 'admin' AND provider = ANY($1::text[])
     ) AS exists`,
    [providers],
  );
  if (directRes.rows[0]?.exists) return true;
  if (!adminAllowSet || adminAllowSet.size === 0) return false;
  const candidatesRes = await ctx.pool.query<PgUserRow>(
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
