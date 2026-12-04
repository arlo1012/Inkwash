import type { Pool } from 'pg';
import type { CreditsPolicySettings } from '@inkwash/core';
import type { GatewayConfig } from '../config.js';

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
        scan_timeout_ms INTEGER NOT NULL DEFAULT 300000,
        surgical_timeout_ms INTEGER NOT NULL DEFAULT 360000,
        rewrite_timeout_ms INTEGER NOT NULL DEFAULT 600000,
        warm_ttl_sec INTEGER NOT NULL DEFAULT 300,
        health_cooldown_sec INTEGER NOT NULL DEFAULT 20,
        health_path TEXT NOT NULL DEFAULT '/health',
        auth_header TEXT NOT NULL DEFAULT 'Authorization',
        auth_scheme TEXT NOT NULL DEFAULT 'Bearer',
        notes TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      ALTER TABLE models ADD COLUMN IF NOT EXISTS warm_ttl_sec INTEGER NOT NULL DEFAULT 300;
      ALTER TABLE models ADD COLUMN IF NOT EXISTS health_cooldown_sec INTEGER NOT NULL DEFAULT 20;
      ALTER TABLE models ADD COLUMN IF NOT EXISTS health_path TEXT NOT NULL DEFAULT '/health';
      ALTER TABLE models ADD COLUMN IF NOT EXISTS auth_header TEXT NOT NULL DEFAULT 'Authorization';
      ALTER TABLE models ADD COLUMN IF NOT EXISTS auth_scheme TEXT NOT NULL DEFAULT 'Bearer';
      ALTER TABLE models ADD COLUMN IF NOT EXISTS notes TEXT NOT NULL DEFAULT '';
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS user_api_keys (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        key_prefix TEXT NOT NULL,
        key_hash TEXT NOT NULL UNIQUE,
        status TEXT NOT NULL DEFAULT 'active',
        last_used_at TIMESTAMPTZ,
        expires_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        revoked_at TIMESTAMPTZ
      );
      CREATE INDEX IF NOT EXISTS idx_user_api_keys_user_status ON user_api_keys(user_id, status, created_at DESC);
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
      CREATE TABLE IF NOT EXISTS credit_reservations (
        reservation_id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        credits INTEGER NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        expires_at TIMESTAMPTZ NOT NULL,
        settled_at TIMESTAMPTZ
      );
      CREATE INDEX IF NOT EXISTS idx_credit_reservations_open_expires
        ON credit_reservations(expires_at) WHERE settled_at IS NULL;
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

    await client.query(`
      CREATE TABLE IF NOT EXISTS sensitive_words (
        id BIGSERIAL PRIMARY KEY,
        word TEXT NOT NULL,
        word_normalized TEXT NOT NULL UNIQUE,
        category TEXT NOT NULL DEFAULT 'general',
        severity TEXT NOT NULL DEFAULT 'block',
        source TEXT NOT NULL DEFAULT 'manual',
        enabled BOOLEAN NOT NULL DEFAULT true,
        note TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_sensitive_words_enabled_cat ON sensitive_words(enabled, category);
      CREATE INDEX IF NOT EXISTS idx_sensitive_words_updated ON sensitive_words(updated_at DESC);
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS edit_traces (
        id TEXT PRIMARY KEY,
        user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
        project_title TEXT NOT NULL,
        model_id TEXT,
        verdict TEXT NOT NULL DEFAULT 'other',
        zhuque_result TEXT NOT NULL DEFAULT '',
        tags JSONB NOT NULL DEFAULT '[]'::jsonb,
        note TEXT NOT NULL DEFAULT '',
        revision_count INTEGER NOT NULL DEFAULT 0,
        turn_count INTEGER NOT NULL DEFAULT 0,
        duration_sec INTEGER NOT NULL DEFAULT 0,
        initial_seg_ai DOUBLE PRECISION,
        final_seg_ai DOUBLE PRECISION,
        initial_win_max DOUBLE PRECISION,
        final_win_max DOUBLE PRECISION,
        payload_bytes INTEGER NOT NULL DEFAULT 0,
        payload JSONB NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_edit_traces_created ON edit_traces(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_edit_traces_verdict_created ON edit_traces(verdict, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_edit_traces_user_created ON edit_traces(user_id, created_at DESC);
    `);

    await client.query(
      `INSERT INTO system_settings (key, value)
       VALUES ('sensitive_words_policy', $1::jsonb)
       ON CONFLICT (key) DO NOTHING`,
      [
        JSON.stringify({
          enabled: true,
          enforceOnScan: true,
          enforceOnRewrite: true,
          action: 'block',
          ignoreSpaces: true,
        }),
      ],
    );

    const defaultPolicy: CreditsPolicySettings = {
      billingEnabled: config.billingDefaults.billingEnabled,
      signupBonusCredits: config.billingDefaults.signupBonusCredits,
      dailyCheckinCredits: config.billingDefaults.dailyCheckinCredits,
      dailyCheckinStreakBonus: config.billingDefaults.dailyCheckinStreakBonus,
      dailyCheckinMaxCredits: config.billingDefaults.dailyCheckinMaxCredits,
    };

    await client.query(
      `INSERT INTO system_settings (key, value) VALUES ('credits_policy', $1::jsonb)
       ON CONFLICT (key) DO NOTHING`,
      [JSON.stringify(defaultPolicy)],
    );

    const modelCountRes = await client.query<{ count: string }>(
      'SELECT COUNT(*) AS count FROM models',
    );
    const modelCount = Number(modelCountRes.rows[0]?.count ?? '0');

    if (modelCount === 0) {
      if (config.inkwash.seedModels.length > 0) {
        for (const seed of config.inkwash.seedModels) {
          await client.query(
            `INSERT INTO models (
              id, name, description, upstream_base_url, auth_mode, api_key_ref, enabled, is_default,
              sort_order, supports_scan, supports_surgical, supports_rewrite,
              scan_credits_per_1k_tokens, input_credits_per_1k_tokens, output_credits_per_1k_tokens,
              min_charge_credits, max_concurrency, scan_timeout_ms, surgical_timeout_ms, rewrite_timeout_ms,
              warm_ttl_sec, health_cooldown_sec, health_path, auth_header, auth_scheme, notes
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26)
            ON CONFLICT (id) DO NOTHING`,
            [
              seed.id,
              seed.name,
              seed.description,
              seed.upstreamBaseUrl.replace(/\/+$/, ''),
              seed.authMode,
              seed.authMode === 'file' ? (seed.apiKeyRef ?? null) : null,
              seed.enabled,
              seed.isDefault,
              seed.sortOrder,
              seed.supportsScan,
              seed.supportsSurgical,
              seed.supportsRewrite,
              seed.scanCreditsPer1kTokens,
              seed.inputCreditsPer1kTokens,
              seed.outputCreditsPer1kTokens,
              seed.minChargeCredits,
              seed.maxConcurrency,
              seed.scanTimeoutMs,
              seed.surgicalTimeoutMs,
              seed.rewriteTimeoutMs,
              seed.warmTtlSec,
              seed.healthCooldownSec,
              seed.healthPath,
              seed.authHeader,
              seed.authScheme,
              seed.notes,
            ],
          );
        }
      } else if (config.inkwash.upstreamBaseUrl) {
        await client.query(
          `INSERT INTO models (
            id, name, description, upstream_base_url, auth_mode, enabled, is_default,
            sort_order, supports_scan, supports_surgical, supports_rewrite,
            scan_credits_per_1k_tokens, input_credits_per_1k_tokens, output_credits_per_1k_tokens,
            min_charge_credits, max_concurrency, scan_timeout_ms, surgical_timeout_ms, rewrite_timeout_ms,
            warm_ttl_sec, health_cooldown_sec
          ) VALUES ($1, $2, '', $3, 'default', true, true, 10, true, true, true, 1, 2, 6, 1, $4, $5, $6, $7, $8, $9)`,
          [
            config.inkwash.defaultModelId,
            config.inkwash.defaultModelName,
            config.inkwash.upstreamBaseUrl,
            config.inkwash.globalMaxConcurrent,
            config.inkwash.scanTimeoutMs,
            config.inkwash.surgicalTimeoutMs,
            config.inkwash.rewriteTimeoutMs,
            config.inkwash.warmTtlSec,
            config.inkwash.healthCooldownSec,
          ],
        );
      }
    } else {
      const migratedRes = await client.query<{ key: string }>(
        `INSERT INTO system_settings (key, value)
         VALUES ('migration_model_timeouts_v2', '{"applied":true}'::jsonb)
         ON CONFLICT (key) DO NOTHING
         RETURNING key`,
      );
      if (migratedRes.rowCount && migratedRes.rowCount > 0) {
        await client.query(`
          UPDATE models
          SET
            scan_timeout_ms = CASE WHEN scan_timeout_ms = 210000 THEN 300000 ELSE scan_timeout_ms END,
            surgical_timeout_ms = CASE WHEN surgical_timeout_ms = 240000 THEN 360000 ELSE surgical_timeout_ms END,
            rewrite_timeout_ms = CASE WHEN rewrite_timeout_ms = 480000 THEN 600000 ELSE rewrite_timeout_ms END,
            updated_at = NOW()
          WHERE scan_timeout_ms = 210000 OR surgical_timeout_ms = 240000 OR rewrite_timeout_ms = 480000
        `);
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
