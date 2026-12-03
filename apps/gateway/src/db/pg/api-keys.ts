import type { UserApiKeyItem } from '@inkwash/core';
import {
  RepositoryError,
  type ApiKeyAuthRecord,
  type ApiKeyCreateInput,
  type ApiKeyFilter,
  type PagedResult,
} from '../repository.js';
import {
  clampPagination,
  mapPgApiKeyRow,
  mapPgUserRow,
  type PgApiKeyRow,
  type PgContext,
  type PgUserRow,
} from '../shared.js';

export async function listPgUserApiKeys(ctx: PgContext, userId: string): Promise<UserApiKeyItem[]> {
  const res = await ctx.pool.query<PgApiKeyRow>(
    `SELECT id, user_id, name, key_prefix, status, last_used_at, expires_at, created_at, revoked_at
     FROM user_api_keys
     WHERE user_id = $1
     ORDER BY created_at DESC`,
    [userId],
  );
  return res.rows.map((r) => mapPgApiKeyRow(r));
}

export async function createPgUserApiKey(
  ctx: PgContext,
  input: ApiKeyCreateInput,
): Promise<UserApiKeyItem> {
  return ctx.withTx(async (client) => {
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
    return mapPgApiKeyRow(res.rows[0]!);
  });
}

export async function revokePgUserApiKey(
  ctx: PgContext,
  keyId: string,
  ownerUserId?: string,
): Promise<boolean> {
  const res = ownerUserId
    ? await ctx.pool.query(
        `UPDATE user_api_keys
         SET status = 'revoked', revoked_at = COALESCE(revoked_at, NOW())
         WHERE id = $1 AND user_id = $2`,
        [keyId, ownerUserId],
      )
    : await ctx.pool.query(
        `UPDATE user_api_keys
         SET status = 'revoked', revoked_at = COALESCE(revoked_at, NOW())
         WHERE id = $1`,
        [keyId],
      );
  return (res.rowCount ?? 0) > 0;
}

export async function listPgAdminApiKeys(
  ctx: PgContext,
  filter: ApiKeyFilter = {},
): Promise<PagedResult<UserApiKeyItem>> {
  const { limit, offset } = clampPagination(filter.limit, filter.offset, 30);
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
  const countRes = await ctx.pool.query<{ count: string }>(
    `SELECT COUNT(*) AS count
     FROM user_api_keys k
     LEFT JOIN users u ON u.id = k.user_id
     ${whereClause}`,
    params,
  );
  params.push(limit, offset);
  const rowsRes = await ctx.pool.query<PgApiKeyRow>(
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
    items: rowsRes.rows.map((r) => mapPgApiKeyRow(r, true)),
  };
}

export async function findPgActiveApiKeyByHash(
  ctx: PgContext,
  keyHash: string,
): Promise<ApiKeyAuthRecord | null> {
  const res = await ctx.pool.query<PgUserRow & { api_key_id: string }>(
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
    user: mapPgUserRow(row),
  };
}

export async function touchPgApiKeyLastUsed(ctx: PgContext, keyId: string): Promise<void> {
  await ctx.pool.query('UPDATE user_api_keys SET last_used_at = NOW() WHERE id = $1', [keyId]);
}
