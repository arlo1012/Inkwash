import { Pool, type PoolClient } from 'pg';
import type {
  AccountOverview,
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
  EditTraceDetail,
  EditTraceSummaryItem,
  SensitiveWordCreate,
  SensitiveWordImport,
  SensitiveWordItem,
  SensitiveWordPolicy,
  SensitiveWordStats,
  SensitiveWordUpdate,
  UserApiKeyItem,
  UserRole,
  UserStatus,
} from '@inkwash/core';
import type { GatewayConfig } from '../config.js';
import { runMigrationsAndSeed } from './migrations.js';
import {
  createPgUserApiKey,
  findPgActiveApiKeyByHash,
  listPgAdminApiKeys,
  listPgUserApiKeys,
  revokePgUserApiKey,
  touchPgApiKeyLastUsed,
} from './pg/api-keys.js';
import {
  adjustPgCredits,
  chargePgUsage,
  getPgAccountOverview,
  getPgAccountSummary,
  getPgAdminOverview,
  listPgCallLogs,
  listPgLedger,
  performPgDailyCheckin,
  reclaimExpiredPgReservations,
  recordPgCallLog,
  reservePgCredits,
  settlePgReservedCall,
} from './pg/billing.js';
import {
  getOrInitPgRuntimeSecrets,
  getPgCreditsPolicy,
  getPgExistingRuntimeSecrets,
  getPgStoredSystemConfig,
  savePgStoredSystemConfig,
  updatePgCreditsPolicy,
} from './pg/config.js';
import {
  deletePgModel,
  getPgDefaultModel,
  getPgModelById,
  listPgModels,
  upsertPgModel,
} from './pg/models.js';
import {
  bulkImportPgSensitiveWords,
  createPgSensitiveWord,
  deletePgSensitiveWord,
  getPgSensitiveWordPolicy,
  getPgSensitiveWordsFingerprint,
  getPgSensitiveWordStats,
  listPgActiveSensitiveWords,
  listPgSensitiveWords,
  updatePgSensitiveWord,
  updatePgSensitiveWordPolicy,
} from './pg/sensitive-words.js';
import {
  createPgEditTrace,
  deletePgEditTrace,
  exportPgEditTraces,
  getPgEditTraceById,
  listPgEditTraces,
} from './pg/traces.js';
import {
  ensurePgUser,
  getPgUserById,
  hasPgActiveAdminForProviders,
  listPgUsers,
  updatePgUser,
} from './pg/users.js';
import type {
  ActiveSensitiveWordEntry,
  ApiKeyAuthRecord,
  ApiKeyCreateInput,
  ApiKeyFilter,
  CallLogFilter,
  CallLogInput,
  CallSettlementSpec,
  DbModelRecord,
  EditTraceCreateInput,
  EditTraceFilter,
  GatewayRepository,
  PagedResult,
  ReclaimedReservationsResult,
  RuntimeSecretsRecord,
  SensitiveWordFilter,
  SensitiveWordsFingerprint,
  SettledCallResult,
  StoredSystemConfig,
  UserFilter,
  UserRecord,
} from './repository.js';
import type { PgContext } from './shared.js';

export class PostgresGatewayRepository implements GatewayRepository {
  private readonly pool: Pool;
  private readonly ctx: PgContext;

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
    this.ctx = {
      pool: this.pool,
      config: this.config,
      withTx: <T>(fn: (client: PoolClient) => Promise<T>) => this.withTx(fn),
    };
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

  ensureUser(user: AuthUser, isEnvAdmin: boolean): Promise<UserRecord> {
    return ensurePgUser(this.ctx, user, isEnvAdmin);
  }

  getUserById(userId: string): Promise<UserRecord | null> {
    return getPgUserById(this.ctx, userId);
  }

  listUsers(filter?: UserFilter): Promise<PagedResult<AdminUserItem>> {
    return listPgUsers(this.ctx, filter);
  }

  updateUser(userId: string, patch: { role?: UserRole; status?: UserStatus }): Promise<UserRecord> {
    return updatePgUser(this.ctx, userId, patch);
  }

  hasActiveAdminForProviders(
    providers: readonly string[],
    adminAllowSet?: ReadonlySet<string>,
  ): Promise<boolean> {
    return hasPgActiveAdminForProviders(this.ctx, providers, adminAllowSet);
  }

  listUserApiKeys(userId: string): Promise<UserApiKeyItem[]> {
    return listPgUserApiKeys(this.ctx, userId);
  }

  createUserApiKey(input: ApiKeyCreateInput): Promise<UserApiKeyItem> {
    return createPgUserApiKey(this.ctx, input);
  }

  revokeUserApiKey(keyId: string, ownerUserId?: string): Promise<boolean> {
    return revokePgUserApiKey(this.ctx, keyId, ownerUserId);
  }

  listAdminApiKeys(filter?: ApiKeyFilter): Promise<PagedResult<UserApiKeyItem>> {
    return listPgAdminApiKeys(this.ctx, filter);
  }

  findActiveApiKeyByHash(keyHash: string): Promise<ApiKeyAuthRecord | null> {
    return findPgActiveApiKeyByHash(this.ctx, keyHash);
  }

  touchApiKeyLastUsed(keyId: string): Promise<void> {
    return touchPgApiKeyLastUsed(this.ctx, keyId);
  }

  getAccountSummary(userId: string): Promise<CreditsSummary | null> {
    return getPgAccountSummary(this.ctx, userId);
  }

  performDailyCheckin(userId: string): Promise<CheckinResponse> {
    return performPgDailyCheckin(this.ctx, userId);
  }

  reserveCredits(
    userId: string,
    credits: number,
    reservationId: string,
    note: string,
    ttlMs?: number,
  ): Promise<{ reserved: number; balanceAfter: number }> {
    return reservePgCredits(this.ctx, userId, credits, reservationId, note, ttlMs);
  }

  settleReservedCall(
    entry: CallLogInput,
    settlement?: CallSettlementSpec,
  ): Promise<SettledCallResult> {
    return settlePgReservedCall(this.ctx, entry, settlement);
  }

  reclaimExpiredReservations(now?: Date): Promise<ReclaimedReservationsResult> {
    return reclaimExpiredPgReservations(this.ctx, now);
  }

  chargeUsage(
    userId: string,
    credits: number,
    refId: string,
    note: string,
  ): Promise<{ balanceAfter: number }> {
    return chargePgUsage(this.ctx, userId, credits, refId, note);
  }

  adjustCredits(
    userId: string,
    delta: number,
    note: string,
    actorUserId: string,
  ): Promise<{ balanceAfter: number }> {
    return adjustPgCredits(this.ctx, userId, delta, note, actorUserId);
  }

  listLedger(
    userId: string,
    limit?: number,
    offset?: number,
    kind?: CreditLedgerKind,
  ): Promise<PagedResult<CreditLedgerItem>> {
    return listPgLedger(this.ctx, userId, limit, offset, kind);
  }

  recordCallLog(entry: CallLogInput): Promise<number> {
    return recordPgCallLog(this.ctx, entry);
  }

  listCallLogs(filter?: CallLogFilter): Promise<PagedResult<CallLogItem>> {
    return listPgCallLogs(this.ctx, filter);
  }

  getAdminOverview(): Promise<AdminOverview> {
    return getPgAdminOverview(this.ctx);
  }

  getAccountOverview(userId: string): Promise<AccountOverview | null> {
    return getPgAccountOverview(this.ctx, userId);
  }

  listModels(includeDisabled?: boolean): Promise<DbModelRecord[]> {
    return listPgModels(this.ctx, includeDisabled);
  }

  getModelById(id: string): Promise<DbModelRecord | null> {
    return getPgModelById(this.ctx, id);
  }

  getDefaultModel(): Promise<DbModelRecord | null> {
    return getPgDefaultModel(this.ctx);
  }

  upsertModel(
    id: string,
    input: AdminModelUpsert,
    encryptedInlineKey?: string | null,
  ): Promise<DbModelRecord> {
    return upsertPgModel(this.ctx, id, input, encryptedInlineKey);
  }

  deleteModel(id: string): Promise<void> {
    return deletePgModel(this.ctx, id);
  }

  getCreditsPolicy(): Promise<CreditsPolicySettings> {
    return getPgCreditsPolicy(this.ctx);
  }

  updateCreditsPolicy(patch: Partial<CreditsPolicySettings>): Promise<CreditsPolicySettings> {
    return updatePgCreditsPolicy(this.ctx, patch);
  }

  getExistingRuntimeSecrets(): Promise<RuntimeSecretsRecord | null> {
    return getPgExistingRuntimeSecrets(this.ctx);
  }

  getOrInitRuntimeSecrets(seedSecret?: string): Promise<RuntimeSecretsRecord> {
    return getOrInitPgRuntimeSecrets(this.ctx, seedSecret);
  }

  getStoredSystemConfig(): Promise<StoredSystemConfig | null> {
    return getPgStoredSystemConfig(this.ctx);
  }

  saveStoredSystemConfig(value: StoredSystemConfig): Promise<StoredSystemConfig> {
    return savePgStoredSystemConfig(this.ctx, value);
  }

  listSensitiveWords(filter?: SensitiveWordFilter): Promise<PagedResult<SensitiveWordItem>> {
    return listPgSensitiveWords(this.ctx, filter);
  }

  getSensitiveWordStats(): Promise<Omit<SensitiveWordStats, 'cache'>> {
    return getPgSensitiveWordStats(this.ctx);
  }

  listActiveSensitiveWords(): Promise<ActiveSensitiveWordEntry[]> {
    return listPgActiveSensitiveWords(this.ctx);
  }

  getSensitiveWordsFingerprint(): Promise<SensitiveWordsFingerprint> {
    return getPgSensitiveWordsFingerprint(this.ctx);
  }

  createSensitiveWord(
    input: SensitiveWordCreate & { source?: string },
  ): Promise<SensitiveWordItem> {
    return createPgSensitiveWord(this.ctx, input);
  }

  bulkImportSensitiveWords(
    input: SensitiveWordImport,
  ): Promise<{ inserted: number; skipped: number; total: number }> {
    return bulkImportPgSensitiveWords(this.ctx, input);
  }

  updateSensitiveWord(id: number, patch: SensitiveWordUpdate): Promise<SensitiveWordItem> {
    return updatePgSensitiveWord(this.ctx, id, patch);
  }

  deleteSensitiveWord(id: number): Promise<void> {
    return deletePgSensitiveWord(this.ctx, id);
  }

  getSensitiveWordPolicy(): Promise<SensitiveWordPolicy> {
    return getPgSensitiveWordPolicy(this.ctx);
  }

  updateSensitiveWordPolicy(patch: Partial<SensitiveWordPolicy>): Promise<SensitiveWordPolicy> {
    return updatePgSensitiveWordPolicy(this.ctx, patch);
  }

  createEditTrace(input: EditTraceCreateInput): Promise<EditTraceSummaryItem> {
    return createPgEditTrace(this.ctx, input);
  }

  listEditTraces(filter?: EditTraceFilter): Promise<PagedResult<EditTraceSummaryItem>> {
    return listPgEditTraces(this.ctx, filter);
  }

  getEditTraceById(id: string): Promise<EditTraceDetail | null> {
    return getPgEditTraceById(this.ctx, id);
  }

  deleteEditTrace(id: string): Promise<boolean> {
    return deletePgEditTrace(this.ctx, id);
  }

  exportEditTraces(filter?: Omit<EditTraceFilter, 'limit' | 'offset'>): Promise<EditTraceDetail[]> {
    return exportPgEditTraces(this.ctx, filter);
  }
}
