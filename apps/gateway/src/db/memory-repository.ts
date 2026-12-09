import { SensitiveWordPolicySchema } from '@inkwash/core';
import type { GatewayConfig } from '../config.js';
import * as apiKeys from './memory/api-keys.js';
import * as billing from './memory/billing.js';
import * as cfg from './memory/config.js';
import * as models from './memory/models.js';
import * as sw from './memory/sensitive-words.js';
import * as traces from './memory/traces.js';
import * as users from './memory/users.js';
import type { GatewayRepository } from './repository.js';
import { defaultCreditsPolicyFromConfig, type MemoryStore } from './shared.js';

type RepoFns = Omit<GatewayRepository, 'init' | 'close'>;

type BoundImpls<Ctx> = {
  [K in keyof RepoFns]-?: (ctx: Ctx, ...args: Parameters<NonNullable<RepoFns[K]>>) => ReturnType<NonNullable<RepoFns[K]>>;
};

const MEMORY_IMPLS: BoundImpls<MemoryStore> = {
  ensureUser: users.ensureMemoryUser,
  getUserById: users.getMemoryUserById,
  listUsers: users.listMemoryUsers,
  updateUser: users.updateMemoryUser,
  hasActiveAdminForProviders: users.hasMemoryActiveAdminForProviders,
  listUserApiKeys: apiKeys.listMemoryUserApiKeys,
  createUserApiKey: apiKeys.createMemoryUserApiKey,
  revokeUserApiKey: apiKeys.revokeMemoryUserApiKey,
  listAdminApiKeys: apiKeys.listMemoryAdminApiKeys,
  findActiveApiKeyByHash: apiKeys.findMemoryActiveApiKeyByHash,
  touchApiKeyLastUsed: apiKeys.touchMemoryApiKeyLastUsed,
  getAccountSummary: billing.getMemoryAccountSummary,
  performDailyCheckin: billing.performMemoryDailyCheckin,
  reserveCredits: billing.reserveMemoryCredits,
  settleReservedCall: billing.settleMemoryReservedCall,
  reclaimExpiredReservations: billing.reclaimExpiredMemoryReservations,
  chargeUsage: billing.chargeMemoryUsage,
  adjustCredits: billing.adjustMemoryCredits,
  listLedger: billing.listMemoryLedger,
  recordCallLog: billing.recordMemoryCallLog,
  listCallLogs: billing.listMemoryCallLogs,
  getAdminOverview: billing.getMemoryAdminOverview,
  getAccountOverview: billing.getMemoryAccountOverview,
  listModels: models.listMemoryModels,
  getModelById: models.getMemoryModelById,
  getDefaultModel: models.getMemoryDefaultModel,
  upsertModel: models.upsertMemoryModel,
  deleteModel: models.deleteMemoryModel,
  getCreditsPolicy: cfg.getMemoryCreditsPolicy,
  updateCreditsPolicy: cfg.updateMemoryCreditsPolicy,
  getExistingRuntimeSecrets: cfg.getMemoryExistingRuntimeSecrets,
  getOrInitRuntimeSecrets: cfg.getOrInitMemoryRuntimeSecrets,
  getStoredSystemConfig: cfg.getMemoryStoredSystemConfig,
  saveStoredSystemConfig: cfg.saveMemoryStoredSystemConfig,
  listSensitiveWords: sw.listMemorySensitiveWords,
  getSensitiveWordStats: sw.getMemorySensitiveWordStats,
  listActiveSensitiveWords: sw.listMemoryActiveSensitiveWords,
  getSensitiveWordsFingerprint: sw.getMemorySensitiveWordsFingerprint,
  createSensitiveWord: sw.createMemorySensitiveWord,
  bulkImportSensitiveWords: sw.bulkImportMemorySensitiveWords,
  updateSensitiveWord: sw.updateMemorySensitiveWord,
  deleteSensitiveWord: sw.deleteMemorySensitiveWord,
  getSensitiveWordPolicy: sw.getMemorySensitiveWordPolicy,
  updateSensitiveWordPolicy: sw.updateMemorySensitiveWordPolicy,
  createEditTrace: traces.createMemoryEditTrace,
  listEditTraces: traces.listMemoryEditTraces,
  getEditTraceById: traces.getMemoryEditTraceById,
  deleteEditTrace: traces.deleteMemoryEditTrace,
  exportEditTraces: traces.exportMemoryEditTraces,
};

export interface MemoryGatewayRepository extends GatewayRepository {}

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
    const self = this as unknown as Record<string, unknown>;
    for (const [name, fn] of Object.entries(MEMORY_IMPLS)) {
      self[name] = (...args: unknown[]) => (fn as (s: MemoryStore, ...a: unknown[]) => unknown)(this.store, ...args);
    }
  }

  init(): Promise<void> {
    models.seedMemoryModels(this.store);
    return Promise.resolve();
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}
