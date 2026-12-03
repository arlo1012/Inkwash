import type { AdminModelUpsert } from '@inkwash/core';
import { RepositoryError, type DbModelRecord } from '../repository.js';
import {
  mapPgModelRow,
  resolveModelUpsertCredentials,
  type PgContext,
  type PgModelRow,
} from '../shared.js';

export async function listPgModels(
  ctx: PgContext,
  includeDisabled = false,
): Promise<DbModelRecord[]> {
  const res = await ctx.pool.query<PgModelRow>(
    `SELECT * FROM models
     ${includeDisabled ? '' : 'WHERE enabled = true'}
     ORDER BY is_default DESC, sort_order ASC, id ASC`,
  );
  return res.rows.map(mapPgModelRow);
}

export async function getPgModelById(ctx: PgContext, id: string): Promise<DbModelRecord | null> {
  const res = await ctx.pool.query<PgModelRow>('SELECT * FROM models WHERE id = $1', [id]);
  return res.rows[0] ? mapPgModelRow(res.rows[0]) : null;
}

export async function getPgDefaultModel(ctx: PgContext): Promise<DbModelRecord | null> {
  const res = await ctx.pool.query<PgModelRow>(
    `SELECT * FROM models
     WHERE enabled = true
     ORDER BY is_default DESC, sort_order ASC, id ASC
     LIMIT 1`,
  );
  return res.rows[0] ? mapPgModelRow(res.rows[0]) : null;
}

export async function upsertPgModel(
  ctx: PgContext,
  id: string,
  input: AdminModelUpsert,
  encryptedInlineKey?: string | null,
): Promise<DbModelRecord> {
  return ctx.withTx(async (client) => {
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
    const { normalizedUpstreamUrl, nextEncrypted, nextApiKeyRef } = resolveModelUpsertCredentials(
      input,
      existing
        ? {
            upstreamBaseUrl: existing.upstream_base_url,
            apiKeyEncrypted: existing.api_key_encrypted,
            apiKeyRef: existing.api_key_ref,
          }
        : null,
      encryptedInlineKey,
    );

    const commonParams = [
      id,
      input.name,
      input.description,
      normalizedUpstreamUrl,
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
    ];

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
        commonParams,
      );
      return mapPgModelRow(insertRes.rows[0]!);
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
      commonParams,
    );
    return mapPgModelRow(updateRes.rows[0]!);
  });
}

export async function deletePgModel(ctx: PgContext, id: string): Promise<void> {
  await ctx.withTx(async (client) => {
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
