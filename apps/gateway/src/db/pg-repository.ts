import { Pool, type PoolClient } from 'pg';
import type { GatewayConfig } from '../config.js';
import { runMigrationsAndSeed } from './migrations.js';
import * as apiKeys from './pg/api-keys.js';
import * as billing from './pg/billing.js';
import * as cfg from './pg/config.js';
import * as models from './pg/models.js';
import * as sw from './pg/sensitive-words.js';
import * as traces from './pg/traces.js';
import * as users from './pg/users.js';
import type { GatewayRepository } from './repository.js';
import type { PgContext } from './shared.js';

type RepoFns = Omit<GatewayRepository, 'init' | 'close'>;

type BoundImpls<Ctx> = {
  [K in keyof RepoFns]-?: (ctx: Ctx, ...args: Parameters<NonNullable<RepoFns[K]>>) => ReturnType<NonNullable<RepoFns[K]>>;
};

const PG_IMPLS: BoundImpls<PgContext> = {
  ensureUser: users.ensurePgUser,
  getUserById: users.getPgUserById,
  listUsers: users.listPgUsers,
  updateUser: users.updatePgUser,
  hasActiveAdminForProviders: users.hasPgActiveAdminForProviders,
  listUserApiKeys: apiKeys.listPgUserApiKeys,
  createUserApiKey: apiKeys.createPgUserApiKey,
  revokeUserApiKey: apiKeys.revokePgUserApiKey,
  listAdminApiKeys: apiKeys.listPgAdminApiKeys,
  findActiveApiKeyByHash: apiKeys.findPgActiveApiKeyByHash,
  touchApiKeyLastUsed: apiKeys.touchPgApiKeyLastUsed,
  getAccountSummary: billing.getPgAccountSummary,
  performDailyCheckin: billing.performPgDailyCheckin,
  reserveCredits: billing.reservePgCredits,
  settleReservedCall: billing.settlePgReservedCall,
  reclaimExpiredReservations: billing.reclaimExpiredPgReservations,
  chargeUsage: billing.chargePgUsage,
  adjustCredits: billing.adjustPgCredits,
  listLedger: billing.listPgLedger,
  recordCallLog: billing.recordPgCallLog,
  listCallLogs: billing.listPgCallLogs,
  getAdminOverview: billing.getPgAdminOverview,
  getAccountOverview: billing.getPgAccountOverview,
  listModels: models.listPgModels,
  getModelById: models.getPgModelById,
  getDefaultModel: models.getPgDefaultModel,
  upsertModel: models.upsertPgModel,
  deleteModel: models.deletePgModel,
  getCreditsPolicy: cfg.getPgCreditsPolicy,
  updateCreditsPolicy: cfg.updatePgCreditsPolicy,
  getExistingRuntimeSecrets: cfg.getPgExistingRuntimeSecrets,
  getOrInitRuntimeSecrets: cfg.getOrInitPgRuntimeSecrets,
  getStoredSystemConfig: cfg.getPgStoredSystemConfig,
  saveStoredSystemConfig: cfg.savePgStoredSystemConfig,
  listSensitiveWords: sw.listPgSensitiveWords,
  getSensitiveWordStats: sw.getPgSensitiveWordStats,
  listActiveSensitiveWords: sw.listPgActiveSensitiveWords,
  getSensitiveWordsFingerprint: sw.getPgSensitiveWordsFingerprint,
  createSensitiveWord: sw.createPgSensitiveWord,
  bulkImportSensitiveWords: sw.bulkImportPgSensitiveWords,
  updateSensitiveWord: sw.updatePgSensitiveWord,
  deleteSensitiveWord: sw.deletePgSensitiveWord,
  getSensitiveWordPolicy: sw.getPgSensitiveWordPolicy,
  updateSensitiveWordPolicy: sw.updatePgSensitiveWordPolicy,
  createEditTrace: traces.createPgEditTrace,
  listEditTraces: traces.listPgEditTraces,
  getEditTraceById: traces.getPgEditTraceById,
  deleteEditTrace: traces.deletePgEditTrace,
  exportEditTraces: traces.exportPgEditTraces,
};

export interface PostgresGatewayRepository extends GatewayRepository {}

export class PostgresGatewayRepository implements GatewayRepository {
  private readonly pool: Pool;
  private readonly ctx: PgContext;

  constructor(
    connectionString: string,
    private readonly config: GatewayConfig,
  ) {
    this.pool = new Pool({
      connectionString,
      max: Number(process.env.PG_POOL_MAX ?? 10) || 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
    });
    this.ctx = {
      pool: this.pool,
      config: this.config,
      withTx: <T>(fn: (client: PoolClient) => Promise<T>) => this.withTx(fn),
    };
    const self = this as unknown as Record<string, unknown>;
    for (const [name, fn] of Object.entries(PG_IMPLS)) {
      self[name] = (...args: unknown[]) => (fn as (c: PgContext, ...a: unknown[]) => unknown)(this.ctx, ...args);
    }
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
}
