import type { Pool } from 'pg';
import type { CreditsPolicySettings } from '@inkwash/core';
import type { GatewayConfig } from '../config.js';

const SECONDARY_FALLBACK_URL = 'https://engine.example.com';

export async function runMigrationsAndSeed(pool: Pool, config: GatewayConfig): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    await client.query(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        name TEXT NOT NULL,
        username TEXT,
        email TEXT,
        avatar_url TEXT,
        role TEXT NOT NULL DEFAULT 'user',
        status TEXT NOT NULL DEFAULT 'active',
        credit_balance INTEGER NOT NULL DEFAULT 0,
        total_credits_earned INTEGER NOT NULL DEFAULT 0,
        total_credits_spent INTEGER NOT NULL DEFAULT 0,
        last_login_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS models (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        upstream_base_url TEXT NOT NULL,
        auth_mode TEXT NOT NULL DEFAULT 'default',
        api_key_ref TEXT,
        api_key_encrypted TEXT,
        enabled BOOLEAN NOT NULL DEFAULT true,
        is_default BOOLEAN NOT NULL DEFAULT false,
        sort_order INTEGER NOT NULL DEFAULT 100,
        supports_scan BOOLEAN NOT NULL DEFAULT true,
        supports_surgical BOOLEAN NOT NULL DEFAULT true,
        supports_rewrite BOOLEAN NOT NULL DEFAULT true,
        scan_credits_per_1k_tokens INTEGER NOT NULL DEFAULT 1,
        input_credits_per_1k_tokens INTEGER NOT NULL DEFAULT 2,
        output_credits_per_1k_tokens INTEGER NOT NULL DEFAULT 6,
        min_charge_credits INTEGER NOT NULL DEFAULT 1,
        max_concurrency INTEGER NOT NULL DEFAULT 1,
        scan_timeout_ms INTEGER NOT NULL DEFAULT 210000,
        surgical_timeout_ms INTEGER NOT NULL DEFAULT 240000,
        rewrite_timeout_ms INTEGER NOT NULL DEFAULT 480000,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS credit_ledger (
        id BIGSERIAL PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        delta INTEGER NOT NULL,
        balance_after INTEGER NOT NULL,
        kind TEXT NOT NULL,
        ref_type TEXT,
        ref_id TEXT,
        note TEXT NOT NULL DEFAULT '',
        actor_user_id TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_credit_ledger_user_created ON credit_ledger(user_id, created_at DESC);
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS daily_checkins (
        id BIGSERIAL PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        checkin_date DATE NOT NULL,
        streak_days INTEGER NOT NULL DEFAULT 1,
        credits_awarded INTEGER NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (user_id, checkin_date)
      );
      CREATE INDEX IF NOT EXISTS idx_daily_checkins_user_date ON daily_checkins(user_id, checkin_date DESC);
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS call_logs (
        id BIGSERIAL PRIMARY KEY,
        request_id TEXT NOT NULL,
        user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
        model_id TEXT,
        model_name TEXT,
        operation TEXT NOT NULL,
        status TEXT NOT NULL,
        http_status INTEGER NOT NULL,
        error_code TEXT,
        input_chars INTEGER NOT NULL DEFAULT 0,
        output_chars INTEGER NOT NULL DEFAULT 0,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        total_tokens INTEGER NOT NULL DEFAULT 0,
        token_source TEXT NOT NULL DEFAULT 'estimated',
        credits_charged INTEGER NOT NULL DEFAULT 0,
        queue_wait_ms INTEGER NOT NULL DEFAULT 0,
        elapsed_ms INTEGER NOT NULL DEFAULT 0,
        upstream_version TEXT,
        client_ip TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_call_logs_created ON call_logs(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_call_logs_user_created ON call_logs(user_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_call_logs_model_created ON call_logs(model_id, created_at DESC);
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS system_settings (
        key TEXT PRIMARY KEY,
        value JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    const defaultPolicy: CreditsPolicySettings = {
      billingEnabled: true,
      signupBonusCredits: config.billingDefaults.signupBonusCredits,
      dailyCheckinCredits: config.billingDefaults.dailyCheckinCredits,
      dailyCheckinStreakBonus: 10,
      dailyCheckinMaxCredits: Math.max(config.billingDefaults.dailyCheckinCredits, 100),
    };

    await client.query(
      `INSERT INTO system_settings (key, value) VALUES ('credits_policy', $1::jsonb)
       ON CONFLICT (key) DO NOTHING`,
      [JSON.stringify(defaultPolicy)],
    );

    const modelCountRes = await client.query<{ count: string }>('SELECT COUNT(*) AS count FROM models');
    const modelCount = Number(modelCountRes.rows[0]?.count ?? '0');

    if (modelCount === 0 && config.inkwash.upstreamBaseUrl) {
      await client.query(
        `INSERT INTO models (
          id, name, description, upstream_base_url, auth_mode, enabled, is_default,
          sort_order, supports_scan, supports_surgical, supports_rewrite,
          scan_credits_per_1k_tokens, input_credits_per_1k_tokens, output_credits_per_1k_tokens,
          min_charge_credits, max_concurrency, scan_timeout_ms, surgical_timeout_ms, rewrite_timeout_ms
        ) VALUES ($1, $2, $3, $4, 'default', true, true, 10, true, true, true, 1, 2, 6, 1, $5, $6, $7, $8)`,
        [
          'v1',
          'Inkwash v1 (主力版)',
          'Inkwash 推理与检测引擎',
          config.inkwash.upstreamBaseUrl,
          config.inkwash.globalMaxConcurrent,
          config.inkwash.scanTimeoutMs,
          config.inkwash.surgicalTimeoutMs,
          config.inkwash.rewriteTimeoutMs,
        ],
      );

      if (config.inkwash.upstreamBaseUrl !== SECONDARY_FALLBACK_URL) {
        await client.query(
          `INSERT INTO models (
            id, name, description, upstream_base_url, auth_mode, enabled, is_default,
            sort_order, supports_scan, supports_surgical, supports_rewrite,
            scan_credits_per_1k_tokens, input_credits_per_1k_tokens, output_credits_per_1k_tokens,
            min_charge_credits, max_concurrency, scan_timeout_ms, surgical_timeout_ms, rewrite_timeout_ms
          ) VALUES ($1, $2, $3, $4, 'default', false, false, 20, true, true, true, 1, 2, 6, 1, $5, $6, $7, $8)`,
          [
            'v2',
            'Inkwash v2 (实验备用)',
            'V5 实验服务节点，默认禁用，可在后台启用或切换路由',
            SECONDARY_FALLBACK_URL,
            config.inkwash.globalMaxConcurrent,
            config.inkwash.scanTimeoutMs,
            config.inkwash.surgicalTimeoutMs,
            config.inkwash.rewriteTimeoutMs,
          ],
        );
      }
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
