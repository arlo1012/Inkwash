import type { EngineOperation } from '@inkwash/core';
import { readRegularKeyFile, type GatewayConfig } from '../config.js';
import type { DbModelRecord, GatewayRepository } from '../db/repository.js';
import { decryptSecret } from '../security/secret-box.js';
import { SerialTaskQueue } from './task-queue.js';
import { InkwashUpstreamClient, UpstreamError, type UpstreamLogger } from './upstream.js';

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

  constructor(
    private readonly config: GatewayConfig,
    private readonly repository: GatewayRepository,
    private readonly defaultQueue: SerialTaskQueue,
    private readonly defaultClient: InkwashUpstreamClient,
    private readonly fetchImpl?: typeof fetch,
    private readonly logger?: UpstreamLogger,
  ) {}

  invalidate(modelId?: string): void {
    if (modelId) {
      this.cache.delete(modelId);
    } else {
      this.cache.clear();
    }
  }

  private resolveApiKey(model: DbModelRecord): string | null {
    switch (model.authMode) {
      case 'none':
        return null;
      case 'default':
        return this.config.inkwash.apiKey;
      case 'file': {
        if (!model.apiKeyRef) return null;
        try {
          return readRegularKeyFile(model.apiKeyRef, 'model.apiKeyRef');
        } catch (err) {
          this.logger?.warn(
            { modelId: model.id, err: err instanceof Error ? err.message : String(err) },
            'Failed to read model key file',
          );
          return null;
        }
      }
      case 'inline': {
        if (!model.apiKeyEncrypted) return null;
        return decryptSecret(model.apiKeyEncrypted, this.config.sessionSecret);
      }
    }
  }

  private buildRunner(model: DbModelRecord): ResolvedModelRunner {
    const apiKey = this.resolveApiKey(model);
    const fingerprint = [
      model.upstreamBaseUrl,
      model.authMode,
      apiKey ?? '',
      model.maxConcurrency,
      model.scanTimeoutMs,
      model.surgicalTimeoutMs,
      model.rewriteTimeoutMs,
    ].join('|');

    const cached = this.cache.get(model.id);
    if (cached && cached.fingerprint === fingerprint) {
      return { ...cached.runner, model };
    }

    const usesDefaultQueue =
      model.isDefault &&
      model.upstreamBaseUrl === this.config.inkwash.upstreamBaseUrl &&
      model.authMode === 'default' &&
      model.maxConcurrency === this.config.inkwash.globalMaxConcurrent;

    const queue = usesDefaultQueue
      ? this.defaultQueue
      : new SerialTaskQueue(this.config.inkwash.maxQueueDepth, {
          globalMaxConcurrent: model.maxConcurrency,
          actorMaxConcurrent: this.config.inkwash.actorMaxConcurrent,
          actorMaxQueued: this.config.inkwash.actorMaxQueued,
          globalRequestsPerMinute: this.config.inkwash.globalRequestsPerMinute,
        });

    const inkwashConfig: GatewayConfig['inkwash'] = {
      ...this.config.inkwash,
      upstreamBaseUrl: model.upstreamBaseUrl,
      apiKey,
      scanTimeoutMs: model.scanTimeoutMs,
      surgicalTimeoutMs: model.surgicalTimeoutMs,
      rewriteTimeoutMs: model.rewriteTimeoutMs,
      globalMaxConcurrent: model.maxConcurrency,
    };

    const client =
      usesDefaultQueue &&
      model.scanTimeoutMs === this.config.inkwash.scanTimeoutMs &&
      model.surgicalTimeoutMs === this.config.inkwash.surgicalTimeoutMs &&
      model.rewriteTimeoutMs === this.config.inkwash.rewriteTimeoutMs
        ? this.defaultClient
        : new InkwashUpstreamClient(inkwashConfig, queue, this.fetchImpl, this.logger, model.authMode);

    const runner: ResolvedModelRunner = { model, client, queue };
    this.cache.set(model.id, { fingerprint, runner });
    return runner;
  }

  private syntheticDefaultModel(): DbModelRecord {
    const now = new Date().toISOString();
    return {
      id: 'default',
      name: '默认引擎',
      description: '',
      upstreamBaseUrl: this.config.inkwash.upstreamBaseUrl,
      authMode: 'default',
      apiKeyRef: null,
      apiKeyEncrypted: null,
      hasInlineApiKey: false,
      enabled: Boolean(this.config.inkwash.upstreamBaseUrl),
      isDefault: true,
      sortOrder: 100,
      supportsScan: true,
      supportsSurgical: true,
      supportsRewrite: true,
      scanCreditsPer1kTokens: 1,
      inputCreditsPer1kTokens: 2,
      outputCreditsPer1kTokens: 6,
      minChargeCredits: 1,
      maxConcurrency: this.config.inkwash.globalMaxConcurrent,
      scanTimeoutMs: this.config.inkwash.scanTimeoutMs,
      surgicalTimeoutMs: this.config.inkwash.surgicalTimeoutMs,
      rewriteTimeoutMs: this.config.inkwash.rewriteTimeoutMs,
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
      model = await this.repository.getModelById(requestedModelId);
      if (!model) {
        throw new UpstreamError(`指定的模型「${requestedModelId}」不存在`, 400, 'MODEL_UNAVAILABLE');
      }
      if (!options?.allowDisabled && !model.enabled) {
        throw new UpstreamError(`模型「${model.name}」当前未启用`, 400, 'MODEL_UNAVAILABLE');
      }
    } else {
      model = await this.repository.getDefaultModel();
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

  async hasConfiguredEngine(): Promise<boolean> {
    const models = await this.repository.listModels(false);
    if (models.length === 0) return this.defaultClient.isConfigured;
    return models.some((m) => this.buildRunner(m).client.isConfigured);
  }
}
