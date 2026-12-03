import { randomBytes } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { CreditsPolicySettingsSchema, type CreditsPolicySettings } from '@inkwash/core';
import type { GatewayConfig } from '../../config.js';
import {
  StoredSystemConfigSchema,
  type RuntimeSecretsRecord,
  type StoredSystemConfig,
} from '../repository.js';
import { defaultCreditsPolicyFromConfig, type PgContext } from '../shared.js';

export async function readPgCreditsPolicy(
  client: PoolClient | Pool,
  config: GatewayConfig,
): Promise<CreditsPolicySettings> {
  const res = await client.query<{ value: unknown }>(
    `SELECT value FROM system_settings WHERE key = 'credits_policy'`,
  );
  const parsed = CreditsPolicySettingsSchema.safeParse(res.rows[0]?.value);
  if (parsed.success) return parsed.data;
  return defaultCreditsPolicyFromConfig(config);
}

export async function getPgCreditsPolicy(ctx: PgContext): Promise<CreditsPolicySettings> {
  return readPgCreditsPolicy(ctx.pool, ctx.config);
}

export async function updatePgCreditsPolicy(
  ctx: PgContext,
  patch: Partial<CreditsPolicySettings>,
): Promise<CreditsPolicySettings> {
  return ctx.withTx(async (client) => {
    const current = await readPgCreditsPolicy(client, ctx.config);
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

export async function getPgExistingRuntimeSecrets(
  ctx: PgContext,
): Promise<RuntimeSecretsRecord | null> {
  const res = await ctx.pool.query<{ value: unknown }>(
    `SELECT value FROM system_settings WHERE key = 'runtime_secrets'`,
  );
  const val = res.rows[0]?.value as { sessionSecret?: unknown } | undefined;
  if (typeof val?.sessionSecret === 'string' && val.sessionSecret.length >= 32) {
    return { sessionSecret: val.sessionSecret };
  }
  return null;
}

export async function getOrInitPgRuntimeSecrets(
  ctx: PgContext,
  seedSecret?: string,
): Promise<RuntimeSecretsRecord> {
  const candidate =
    seedSecret && seedSecret.length >= 32 ? seedSecret : randomBytes(32).toString('hex');
  await ctx.pool.query(
    `INSERT INTO system_settings (key, value)
     VALUES ('runtime_secrets', $1::jsonb)
     ON CONFLICT (key) DO NOTHING`,
    [JSON.stringify({ sessionSecret: candidate })],
  );
  const existing = await getPgExistingRuntimeSecrets(ctx);
  if (existing) return existing;
  await ctx.pool.query(
    `INSERT INTO system_settings (key, value, updated_at)
     VALUES ('runtime_secrets', $1::jsonb, NOW())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [JSON.stringify({ sessionSecret: candidate })],
  );
  return { sessionSecret: candidate };
}

export async function getPgStoredSystemConfig(ctx: PgContext): Promise<StoredSystemConfig | null> {
  const res = await ctx.pool.query<{ value: unknown }>(
    `SELECT value FROM system_settings WHERE key = 'system_config'`,
  );
  const raw = res.rows[0]?.value;
  if (!raw || typeof raw !== 'object') return null;
  const parsed = StoredSystemConfigSchema.safeParse(raw);
  if (!parsed.success) return null;
  return parsed.data;
}

export async function savePgStoredSystemConfig(
  ctx: PgContext,
  value: StoredSystemConfig,
): Promise<StoredSystemConfig> {
  await ctx.pool.query(
    `INSERT INTO system_settings (key, value, updated_at)
     VALUES ('system_config', $1::jsonb, NOW())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [JSON.stringify(value)],
  );
  return value;
}
