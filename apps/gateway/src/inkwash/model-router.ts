import type { EngineOperation, ModelHealthStatus } from '@inkwash/core';
import { hasSameHttpOrigin, readSandboxedModelKeyFile, type GatewayConfig } from '../config.js';
import type { DbModelRecord, GatewayRepository } from '../db/repository.js';
import { decryptSecret } from '../security/secret-box.js';
import { TtlCache } from '../state-store.js';
import { ModelHealthCoordinator } from './health-coordinator.js';
import { type ActorConcurrencyTracker, SerialTaskQueue } from './task-queue.js';
import {
  InkwashUpstreamClient,
  UpstreamError,
  type UpstreamDnsLookup,
  type UpstreamLogger,
} from './upstream.js';

export interface ResolvedModelRunner {
  model: DbModelRecord;
  client: InkwashUpstreamClient;
  queue: SerialTaskQueue;
}

interface CachedRunner {
  fingerprint: string;
  runner: ResolvedModelRunner;
}

export class ModelRouter {
  private readonly cache = new Map<string, CachedRunner>();
  private readonly modelRowCache = new TtlCache<string, DbModelRecord | null>(128, 3_000);
  private readonly modelQueues = new Map<string, SerialTaskQueue>();
  readonly healthCoordinator = new ModelHealthCoordinator();

  constructor(
    private readonly getConfig: () => GatewayConfig,
    private readonly repository: GatewayRepository,
    private readonly defaultQueue: SerialTaskQueue,
    private readonly defaultClient: InkwashUpstreamClient,
    private readonly fetchImpl?: typeof fetch,
    private readonly logger?: UpstreamLogger,
    private readonly actorTracker?: ActorConcurrencyTracker,
    private readonly decryptStoredSecret?: (encrypted: string | null, label: string) => string,
    private readonly dnsLookup?: UpstreamDnsLookup,
  ) {}

  invalidate(modelId?: string): void {
    this.modelRowCache.clear();
    if (modelId) {
      this.cache.delete(modelId);
    } else {
      this.cache.clear();
    }
  }

  removeModelQueue(modelId: string): void {
    this.modelRowCache.clear();
    this.cache.delete(modelId);
    this.healthCoordinator.remove(modelId);
    const existing = this.modelQueues.get(modelId);
    if (existing) {
      existing.dispose();
      this.modelQueues.delete(modelId);
    }
  }

  getHealthStatus(model: DbModelRecord): ModelHealthStatus {
    return this.healthCoordinator.getStatus(model);
  }

  updateQueueLimits(nextLimits: {
    maxDepth: number;
    actorMaxConcurrent: number;
    actorMaxQueued: number;
    globalRequestsPerMinute: number;
  }): void {
    for (const queue of this.modelQueues.values()) {
      queue.updateLimits(nextLimits);
    }
  }

  dispose(): void {
    for (const queue of this.modelQueues.values()) {
      queue.dispose();
    }
    this.modelQueues.clear();
    this.cache.clear();
  }

  private resolveApiKey(model: DbModelRecord): string | null {
    const config = this.getConfig();
    switch (model.authMode) {
      case 'none':
        return null;
      case 'default': {
        const bootOriginUrl = config.inkwash.bootUpstreamBaseUrl ?? config.inkwash.upstreamBaseUrl;
        if (!hasSameHttpOrigin(model.upstreamBaseUrl, bootOriginUrl)) {
          this.logger?.warn(
            { modelId: model.id },
            'Blocked default API key attachment to non-matching upstream origin',
          );
          return null;
        }
        return config.inkwash.apiKey;
      }
      case 'file': {
        if (!model.apiKeyRef) return null;
        try {
          return readSandboxedModelKeyFile(
            model.apiKeyRef,
            config.inkwash.modelKeysDir,
            'model.apiKeyRef',
          );
        } catch (err) {
          this.logger?.warn(
            { modelId: model.id, err: err instanceof Error ? err.message : String(err) },
            'Failed to read sandboxed model key file',
          );
          return null;
        }
      }
      case 'inline': {
        if (!model.apiKeyEncrypted) return null;
        if (this.decryptStoredSecret) {
          const plain = this.decryptStoredSecret(
            model.apiKeyEncrypted,
            `model:${model.id}:inlineApiKey`,
          );
          return plain || null;
        }
        return decryptSecret(model.apiKeyEncrypted, config.sessionSecret);
      }
    }
  }

  private getOrCreateModelQueue(model: DbModelRecord, config: GatewayConfig): SerialTaskQueue {
    let queue = this.modelQueues.get(model.id);
    if (queue) {
      queue.updateLimits({
        maxDepth: config.inkwash.maxQueueDepth,
        globalMaxConcurrent: model.maxConcurrency,
        actorMaxConcurrent: config.inkwash.actorMaxConcurrent,
        actorMaxQueued: config.inkwash.actorMaxQueued,
        globalRequestsPerMinute: config.inkwash.globalRequestsPerMinute,
      });
      return queue;
    }
    queue = new SerialTaskQueue(config.inkwash.maxQueueDepth, {
      globalMaxConcurrent: model.maxConcurrency,
      actorMaxConcurrent: config.inkwash.actorMaxConcurrent,
      actorMaxQueued: config.inkwash.actorMaxQueued,
      globalRequestsPerMinute: config.inkwash.globalRequestsPerMinute,
      actorTracker: this.actorTracker,
    });
    this.modelQueues.set(model.id, queue);
    return queue;
  }

  private buildRunner(model: DbModelRecord): ResolvedModelRunner {
    const config = this.getConfig();
    const apiKey = this.resolveApiKey(model);
    const fingerprint = [
      model.upstreamBaseUrl,
      model.authMode,
      apiKey ?? '',
      config.inkwash.modalProxyKey ?? '',
      config.inkwash.modalProxySecret ?? '',
      model.maxConcurrency,
      model.scanTimeoutMs,
      model.surgicalTimeoutMs,
      model.rewriteTimeoutMs,
      model.healthPath,
      model.authHeader,
      model.authScheme,
      config.inkwash.maxQueueDepth,
      config.inkwash.actorMaxConcurrent,
      config.inkwash.actorMaxQueued,
      config.inkwash.globalRequestsPerMinute,
    ].join('|');

    const cached = this.cache.get(model.id);
    if (cached && cached.fingerprint === fingerprint) {
      return { ...cached.runner, model };
    }

    const usesDefaultQueue =
      model.isDefault &&
      model.upstreamBaseUrl === config.inkwash.upstreamBaseUrl &&
      model.authMode === 'default' &&
      model.maxConcurrency === config.inkwash.globalMaxConcurrent;

    const queue = usesDefaultQueue ? this.defaultQueue : this.getOrCreateModelQueue(model, config);

    const inkwashConfig: GatewayConfig['inkwash'] = {
      ...config.inkwash,
      bootUpstreamBaseUrl: config.inkwash.bootUpstreamBaseUrl ?? config.inkwash.upstreamBaseUrl,
      upstreamBaseUrl: model.upstreamBaseUrl,
      apiKey,
      scanTimeoutMs: model.scanTimeoutMs,
      surgicalTimeoutMs: model.surgicalTimeoutMs,
      rewriteTimeoutMs: model.rewriteTimeoutMs,
      globalMaxConcurrent: model.maxConcurrency,
    };

    const usesDefaultProtocol =
      model.healthPath === '/health' &&
      model.authHeader === 'Authorization' &&
      model.authScheme === 'Bearer';

    const client =
      usesDefaultQueue &&
      usesDefaultProtocol &&
      model.scanTimeoutMs === config.inkwash.scanTimeoutMs &&
      model.surgicalTimeoutMs === config.inkwash.surgicalTimeoutMs &&
      model.rewriteTimeoutMs === config.inkwash.rewriteTimeoutMs
        ? this.defaultClient
        : new InkwashUpstreamClient(
            inkwashConfig,
            queue,
            this.fetchImpl,
            this.logger,
            model.authMode,
            this.dnsLookup,
            {
              healthPath: model.healthPath,
              authHeader: model.authHeader,
              authScheme: model.authScheme,
            },
          );

    const runner: ResolvedModelRunner = { model, client, queue };
    this.cache.set(model.id, { fingerprint, runner });
    return runner;
  }

  private syntheticDefaultModel(): DbModelRecord {
    const config = this.getConfig();
    const now = new Date().toISOString();
    return {
      id: config.inkwash.defaultModelId,
      name: config.inkwash.defaultModelName,
      description: '',
      upstreamBaseUrl: config.inkwash.upstreamBaseUrl,
      authMode: 'default',
      apiKeyRef: null,
      apiKeyEncrypted: null,
      hasInlineApiKey: false,
      enabled: Boolean(config.inkwash.upstreamBaseUrl),
      isDefault: true,
      sortOrder: 100,
      supportsScan: true,
      supportsSurgical: true,
      supportsRewrite: true,
      scanCreditsPer1kTokens: 1,
      inputCreditsPer1kTokens: 2,
      outputCreditsPer1kTokens: 6,
      minChargeCredits: 1,
      maxConcurrency: config.inkwash.globalMaxConcurrent,
      scanTimeoutMs: config.inkwash.scanTimeoutMs,
      surgicalTimeoutMs: config.inkwash.surgicalTimeoutMs,
      rewriteTimeoutMs: config.inkwash.rewriteTimeoutMs,
      warmTtlSec: config.inkwash.warmTtlSec,
      healthCooldownSec: config.inkwash.healthCooldownSec,
      healthPath: '/health',
      authHeader: 'Authorization',
      authScheme: 'Bearer',
      notes: '',
      createdAt: now,
      updatedAt: now,
    };
  }

  async resolve(
    requestedModelId?: string,
    options?: { allowDisabled?: boolean; operation?: EngineOperation },
  ): Promise<ResolvedModelRunner> {
    let model: DbModelRecord | null = null;
    if (requestedModelId) {
      const cachedRow = this.modelRowCache.get(`id:${requestedModelId}`);
      model = cachedRow !== undefined ? cachedRow : await this.repository.getModelById(requestedModelId);
      if (cachedRow === undefined) this.modelRowCache.set(`id:${requestedModelId}`, model);
      if (!model) {
        throw new UpstreamError(
          `指定的模型「${requestedModelId}」不存在`,
          400,
          'MODEL_UNAVAILABLE',
        );
      }
      if (!options?.allowDisabled && !model.enabled) {
        throw new UpstreamError(`模型「${model.name}」当前未启用`, 400, 'MODEL_UNAVAILABLE');
      }
    } else {
      const cachedDefault = this.modelRowCache.get('__default__');
      model = cachedDefault !== undefined ? cachedDefault : await this.repository.getDefaultModel();
      if (cachedDefault === undefined) this.modelRowCache.set('__default__', model);
      if (!model) {
        return {
          model: this.syntheticDefaultModel(),
          client: this.defaultClient,
          queue: this.defaultQueue,
        };
      }
    }

    if (options?.operation) {
      const supported =
        options.operation === 'scan'
          ? model.supportsScan
          : options.operation === 'rewrite'
            ? model.supportsRewrite
            : model.supportsSurgical;
      if (!supported) {
        throw new UpstreamError(
          `模型「${model.name}」不支持当前操作 (${options.operation})`,
          400,
          'MODEL_OPERATION_UNSUPPORTED',
        );
      }
    }

    return this.buildRunner(model);
  }

  async hasConfiguredEngine(preloadedModels?: DbModelRecord[]): Promise<boolean> {
    const models = preloadedModels ?? (await this.repository.listModels(false));
    if (models.length === 0) return this.defaultClient.isConfigured;
    return models.some((m) => this.buildRunner(m).client.isConfigured);
  }
}
