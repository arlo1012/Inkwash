import {
  SensitiveWordPolicySchema,
  type AccountOverview,
  type AdminModelUpsert,
  type AdminOverview,
  type AdminUserItem,
  type AuthUser,
  type CallLogItem,
  type CheckinResponse,
  type CreditLedgerItem,
  type CreditLedgerKind,
  type CreditsPolicySettings,
  type CreditsSummary,
  type EditTraceDetail,
  type EditTraceSummaryItem,
  type SensitiveWordCreate,
  type SensitiveWordImport,
  type SensitiveWordItem,
  type SensitiveWordPolicy,
  type SensitiveWordStats,
  type SensitiveWordUpdate,
  type UserApiKeyItem,
  type UserRole,
  type UserStatus,
} from '@inkwash/core';
import type { GatewayConfig } from '../config.js';
import {
  createMemoryUserApiKey,
  findMemoryActiveApiKeyByHash,
  listMemoryAdminApiKeys,
  listMemoryUserApiKeys,
  revokeMemoryUserApiKey,
  touchMemoryApiKeyLastUsed,
} from './memory/api-keys.js';
import {
  adjustMemoryCredits,
  chargeMemoryUsage,
  getMemoryAccountOverview,
  getMemoryAccountSummary,
  getMemoryAdminOverview,
  listMemoryCallLogs,
  listMemoryLedger,
  performMemoryDailyCheckin,
  reclaimExpiredMemoryReservations,
  recordMemoryCallLog,
  reserveMemoryCredits,
  settleMemoryReservedCall,
} from './memory/billing.js';
import {
  getMemoryCreditsPolicy,
  getMemoryExistingRuntimeSecrets,
  getMemoryStoredSystemConfig,
  getOrInitMemoryRuntimeSecrets,
  saveMemoryStoredSystemConfig,
  updateMemoryCreditsPolicy,
} from './memory/config.js';
import {
  deleteMemoryModel,
  getMemoryDefaultModel,
  getMemoryModelById,
  listMemoryModels,
  seedMemoryModels,
  upsertMemoryModel,
} from './memory/models.js';
import {
  bulkImportMemorySensitiveWords,
  createMemorySensitiveWord,
  deleteMemorySensitiveWord,
  getMemorySensitiveWordPolicy,
  getMemorySensitiveWordsFingerprint,
  getMemorySensitiveWordStats,
  listMemoryActiveSensitiveWords,
  listMemorySensitiveWords,
  updateMemorySensitiveWord,
  updateMemorySensitiveWordPolicy,
} from './memory/sensitive-words.js';
import {
  createMemoryEditTrace,
  deleteMemoryEditTrace,
  exportMemoryEditTraces,
  getMemoryEditTraceById,
  listMemoryEditTraces,
} from './memory/traces.js';
import {
  ensureMemoryUser,
  getMemoryUserById,
  hasMemoryActiveAdminForProviders,
  listMemoryUsers,
  updateMemoryUser,
} from './memory/users.js';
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
import { defaultCreditsPolicyFromConfig, type MemoryStore } from './shared.js';

export class MemoryGatewayRepository implements GatewayRepository {
  private readonly store: MemoryStore;

  constructor(config: GatewayConfig) {
    this.store = {
      config,
      users: new Map(),
      apiKeys: new Map(),
      models: new Map(),
      ledger: [],
      reservations: new Map(),
      checkins: new Map(),
      logs: [],
      traces: [],
      sensitiveWords: new Map(),
      policy: defaultCreditsPolicyFromConfig(config),
      sensitiveWordPolicy: SensitiveWordPolicySchema.parse({}),
      runtimeSecrets: null,
      storedSystemConfig: null,
      ledgerSeq: 1,
      logSeq: 1,
      wordSeq: 1,
    };
  }

  init(): Promise<void> {
    seedMemoryModels(this.store);
    return Promise.resolve();
  }

  close(): Promise<void> {
    return Promise.resolve();
  }

  ensureUser(user: AuthUser, isEnvAdmin: boolean): Promise<UserRecord> {
    return ensureMemoryUser(this.store, user, isEnvAdmin);
  }

  getUserById(userId: string): Promise<UserRecord | null> {
    return getMemoryUserById(this.store, userId);
  }

  listUsers(filter?: UserFilter): Promise<PagedResult<AdminUserItem>> {
    return listMemoryUsers(this.store, filter);
  }

  updateUser(userId: string, patch: { role?: UserRole; status?: UserStatus }): Promise<UserRecord> {
    return updateMemoryUser(this.store, userId, patch);
  }

  hasActiveAdminForProviders(
    providers: readonly string[],
    adminAllowSet?: ReadonlySet<string>,
  ): Promise<boolean> {
    return hasMemoryActiveAdminForProviders(this.store, providers, adminAllowSet);
  }

  listUserApiKeys(userId: string): Promise<UserApiKeyItem[]> {
    return listMemoryUserApiKeys(this.store, userId);
  }

  createUserApiKey(input: ApiKeyCreateInput): Promise<UserApiKeyItem> {
    return createMemoryUserApiKey(this.store, input);
  }

  revokeUserApiKey(keyId: string, ownerUserId?: string): Promise<boolean> {
    return revokeMemoryUserApiKey(this.store, keyId, ownerUserId);
  }

  listAdminApiKeys(filter?: ApiKeyFilter): Promise<PagedResult<UserApiKeyItem>> {
    return listMemoryAdminApiKeys(this.store, filter);
  }

  findActiveApiKeyByHash(keyHash: string): Promise<ApiKeyAuthRecord | null> {
    return findMemoryActiveApiKeyByHash(this.store, keyHash);
  }

  touchApiKeyLastUsed(keyId: string): Promise<void> {
    return touchMemoryApiKeyLastUsed(this.store, keyId);
  }

  getAccountSummary(userId: string): Promise<CreditsSummary | null> {
    return getMemoryAccountSummary(this.store, userId);
  }

  performDailyCheckin(userId: string): Promise<CheckinResponse> {
    return performMemoryDailyCheckin(this.store, userId);
  }

  reserveCredits(
    userId: string,
    credits: number,
    reservationId: string,
    note: string,
    ttlMs?: number,
  ): Promise<{ reserved: number; balanceAfter: number }> {
    return reserveMemoryCredits(this.store, userId, credits, reservationId, note, ttlMs);
  }

  settleReservedCall(
    entry: CallLogInput,
    settlement?: CallSettlementSpec,
  ): Promise<SettledCallResult> {
    return settleMemoryReservedCall(this.store, entry, settlement);
  }

  reclaimExpiredReservations(now?: Date): Promise<ReclaimedReservationsResult> {
    return reclaimExpiredMemoryReservations(this.store, now);
  }

  chargeUsage(
    userId: string,
    credits: number,
    refId: string,
    note: string,
  ): Promise<{ balanceAfter: number }> {
    return chargeMemoryUsage(this.store, userId, credits, refId, note);
  }

  adjustCredits(
    userId: string,
    delta: number,
    note: string,
    actorUserId: string,
  ): Promise<{ balanceAfter: number }> {
    return adjustMemoryCredits(this.store, userId, delta, note, actorUserId);
  }

  listLedger(
    userId: string,
    limit?: number,
    offset?: number,
    kind?: CreditLedgerKind,
  ): Promise<PagedResult<CreditLedgerItem>> {
    return listMemoryLedger(this.store, userId, limit, offset, kind);
  }

  recordCallLog(entry: CallLogInput): Promise<number> {
    return recordMemoryCallLog(this.store, entry);
  }

  listCallLogs(filter?: CallLogFilter): Promise<PagedResult<CallLogItem>> {
    return listMemoryCallLogs(this.store, filter);
  }

  getAdminOverview(): Promise<AdminOverview> {
    return getMemoryAdminOverview(this.store);
  }

  getAccountOverview(userId: string): Promise<AccountOverview | null> {
    return getMemoryAccountOverview(this.store, userId);
  }

  listModels(includeDisabled?: boolean): Promise<DbModelRecord[]> {
    return listMemoryModels(this.store, includeDisabled);
  }

  getModelById(id: string): Promise<DbModelRecord | null> {
    return getMemoryModelById(this.store, id);
  }

  getDefaultModel(): Promise<DbModelRecord | null> {
    return getMemoryDefaultModel(this.store);
  }

  upsertModel(
    id: string,
    input: AdminModelUpsert,
    encryptedInlineKey?: string | null,
  ): Promise<DbModelRecord> {
    return upsertMemoryModel(this.store, id, input, encryptedInlineKey);
  }

  deleteModel(id: string): Promise<void> {
    return deleteMemoryModel(this.store, id);
  }

  getCreditsPolicy(): Promise<CreditsPolicySettings> {
    return getMemoryCreditsPolicy(this.store);
  }

  updateCreditsPolicy(patch: Partial<CreditsPolicySettings>): Promise<CreditsPolicySettings> {
    return updateMemoryCreditsPolicy(this.store, patch);
  }

  getExistingRuntimeSecrets(): Promise<RuntimeSecretsRecord | null> {
    return getMemoryExistingRuntimeSecrets(this.store);
  }

  getOrInitRuntimeSecrets(seedSecret?: string): Promise<RuntimeSecretsRecord> {
    return getOrInitMemoryRuntimeSecrets(this.store, seedSecret);
  }

  getStoredSystemConfig(): Promise<StoredSystemConfig | null> {
    return getMemoryStoredSystemConfig(this.store);
  }

  saveStoredSystemConfig(value: StoredSystemConfig): Promise<StoredSystemConfig> {
    return saveMemoryStoredSystemConfig(this.store, value);
  }

  listSensitiveWords(filter?: SensitiveWordFilter): Promise<PagedResult<SensitiveWordItem>> {
    return listMemorySensitiveWords(this.store, filter);
  }

  getSensitiveWordStats(): Promise<Omit<SensitiveWordStats, 'cache'>> {
    return getMemorySensitiveWordStats(this.store);
  }

  listActiveSensitiveWords(): Promise<ActiveSensitiveWordEntry[]> {
    return listMemoryActiveSensitiveWords(this.store);
  }

  getSensitiveWordsFingerprint(): Promise<SensitiveWordsFingerprint> {
    return getMemorySensitiveWordsFingerprint(this.store);
  }

  createSensitiveWord(
    input: SensitiveWordCreate & { source?: string },
  ): Promise<SensitiveWordItem> {
    return createMemorySensitiveWord(this.store, input);
  }

  bulkImportSensitiveWords(
    input: SensitiveWordImport,
  ): Promise<{ inserted: number; skipped: number; total: number }> {
    return bulkImportMemorySensitiveWords(this.store, input);
  }

  updateSensitiveWord(id: number, patch: SensitiveWordUpdate): Promise<SensitiveWordItem> {
    return updateMemorySensitiveWord(this.store, id, patch);
  }

  deleteSensitiveWord(id: number): Promise<void> {
    return deleteMemorySensitiveWord(this.store, id);
  }

  getSensitiveWordPolicy(): Promise<SensitiveWordPolicy> {
    return getMemorySensitiveWordPolicy(this.store);
  }

  updateSensitiveWordPolicy(patch: Partial<SensitiveWordPolicy>): Promise<SensitiveWordPolicy> {
    return updateMemorySensitiveWordPolicy(this.store, patch);
  }

  createEditTrace(input: EditTraceCreateInput): Promise<EditTraceSummaryItem> {
    return createMemoryEditTrace(this.store, input);
  }

  listEditTraces(filter?: EditTraceFilter): Promise<PagedResult<EditTraceSummaryItem>> {
    return listMemoryEditTraces(this.store, filter);
  }

  getEditTraceById(id: string): Promise<EditTraceDetail | null> {
    return getMemoryEditTraceById(this.store, id);
  }

  deleteEditTrace(id: string): Promise<boolean> {
    return deleteMemoryEditTrace(this.store, id);
  }

  exportEditTraces(filter?: Omit<EditTraceFilter, 'limit' | 'offset'>): Promise<EditTraceDetail[]> {
    return exportMemoryEditTraces(this.store, filter);
  }
}
