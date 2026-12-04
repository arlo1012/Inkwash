import type { Pool, PoolClient } from 'pg';
import type {
  AdminModelUpsert,
  CallLogItem,
  CreditLedgerItem,
  CreditsPolicySettings,
  EditTraceDetail,
  ModelAuthMode,
  SensitiveWordCategory,
  SensitiveWordItem,
  SensitiveWordPolicy,
  SensitiveWordSeverity,
  UserApiKeyItem,
} from '@inkwash/core';
import type { GatewayConfig } from '../config.js';
import {
  normalizeSensitiveWord,
  type DbModelRecord,
  type RuntimeSecretsRecord,
  type StoredSystemConfig,
  type UserRecord,
} from './repository.js';

export function clampPagination(
  limit: number | undefined,
  offset: number | undefined,
  defaultLimit = 30,
  maxLimit = 100,
): { limit: number; offset: number } {
  return {
    limit: Math.min(maxLimit, Math.max(1, limit ?? defaultLimit)),
    offset: Math.max(0, offset ?? 0),
  };
}

export function toIso(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString();
}

export function defaultCreditsPolicyFromConfig(config: GatewayConfig): CreditsPolicySettings {
  return {
    billingEnabled: config.billingDefaults.billingEnabled,
    signupBonusCredits: config.billingDefaults.signupBonusCredits,
    dailyCheckinCredits: config.billingDefaults.dailyCheckinCredits,
    dailyCheckinStreakBonus: config.billingDefaults.dailyCheckinStreakBonus,
    dailyCheckinMaxCredits: config.billingDefaults.dailyCheckinMaxCredits,
  };
}

export function computeSettlementAmounts(
  currentBalance: number,
  currentSpent: number,
  reservedCredits: number,
  desiredCredits: number,
): {
  actualCharged: number;
  nextBalance: number;
  nextSpent: number;
  balanceChanged: boolean;
} {
  const safeReserved = Math.max(0, Math.floor(reservedCredits));
  const safeDesired = Math.max(0, Math.floor(desiredCredits));

  if (safeDesired <= safeReserved) {
    const refund = safeReserved - safeDesired;
    return {
      actualCharged: safeDesired,
      nextBalance: currentBalance + refund,
      nextSpent: Math.max(0, currentSpent - refund),
      balanceChanged: refund > 0,
    };
  }

  const extraNeeded = safeDesired - safeReserved;
  const extraCharged = Math.min(currentBalance, extraNeeded);
  return {
    actualCharged: safeReserved + extraCharged,
    nextBalance: currentBalance - extraCharged,
    nextSpent: currentSpent + extraCharged,
    balanceChanged: extraCharged > 0,
  };
}

export function resolveModelUpsertCredentials(
  input: AdminModelUpsert,
  existing: {
    upstreamBaseUrl: string;
    apiKeyEncrypted: string | null;
    apiKeyRef: string | null;
  } | null,
  encryptedInlineKey?: string | null,
): {
  normalizedUpstreamUrl: string;
  nextEncrypted: string | null;
  nextApiKeyRef: string | null;
} {
  const normalizedUpstreamUrl = input.upstreamBaseUrl.replace(/\/+$/, '');
  const upstreamChanged = Boolean(existing && existing.upstreamBaseUrl !== normalizedUpstreamUrl);

  let nextEncrypted = existing?.apiKeyEncrypted ?? null;
  if (input.clearInlineApiKey || (upstreamChanged && encryptedInlineKey === undefined)) {
    nextEncrypted = null;
  } else if (encryptedInlineKey !== undefined) {
    nextEncrypted = encryptedInlineKey;
  }

  const nextApiKeyRef =
    input.authMode === 'file' ? input.apiKeyRef?.trim() || existing?.apiKeyRef || null : null;

  return { normalizedUpstreamUrl, nextEncrypted, nextApiKeyRef };
}

export function dedupeImportSensitiveWords(words: readonly string[]): Map<string, string> {
  const deduped = new Map<string, string>();
  for (const raw of words) {
    const word = raw.trim();
    const norm = normalizeSensitiveWord(word);
    if ([...norm].length < 2 || [...word].length > 64) continue;
    if (!deduped.has(norm)) {
      deduped.set(norm, word);
    }
  }
  return deduped;
}

export interface PgContext {
  pool: Pool;
  config: GatewayConfig;
  withTx: <T>(fn: (client: PoolClient) => Promise<T>) => Promise<T>;
}

export interface PgUserRow {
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

export interface PgModelRow {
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

export interface PgApiKeyRow {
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

export interface PgSensitiveWordRow {
  id: string | number;
  word: string;
  category: string;
  severity: string;
  source: string;
  enabled: boolean;
  note: string;
  created_at: Date | string;
  updated_at: Date | string;
}

export function mapPgUserRow(row: PgUserRow): UserRecord {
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

export function mapPgModelRow(row: PgModelRow): DbModelRecord {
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

export function mapPgApiKeyRow(row: PgApiKeyRow, includeUser = false): UserApiKeyItem {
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

export function mapPgSensitiveWordRow(row: PgSensitiveWordRow): SensitiveWordItem {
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

export interface StoredSensitiveWordRecord extends SensitiveWordItem {
  wordNormalized: string;
}

export interface StoredApiKeyRecord extends UserApiKeyItem {
  keyHash: string;
}

export interface StoredCreditReservation {
  reservationId: string;
  userId: string;
  credits: number;
  note: string;
  createdAtMs: number;
  expiresAtMs: number;
  settledAtMs: number | null;
}

export const DEFAULT_RESERVATION_TTL_MS = 30 * 60_000;

export interface MemoryStore {
  readonly config: GatewayConfig;
  readonly users: Map<string, UserRecord>;
  readonly apiKeys: Map<string, StoredApiKeyRecord>;
  readonly models: Map<string, DbModelRecord>;
  readonly ledger: CreditLedgerItem[];
  readonly reservations: Map<string, StoredCreditReservation>;
  readonly checkins: Map<string, { date: string; streak: number; credits: number }[]>;
  readonly logs: CallLogItem[];
  readonly traces: EditTraceDetail[];
  readonly sensitiveWords: Map<number, StoredSensitiveWordRecord>;
  policy: CreditsPolicySettings;
  sensitiveWordPolicy: SensitiveWordPolicy;
  runtimeSecrets: RuntimeSecretsRecord | null;
  storedSystemConfig: StoredSystemConfig | null;
  ledgerSeq: number;
  logSeq: number;
  wordSeq: number;
}
