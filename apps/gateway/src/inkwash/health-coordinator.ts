import { performance } from 'node:perf_hooks';
import type {
  AdminModelHealthTestResult,
  GatewayHealthResponse,
  GatewayHealthServiceMeta,
  ModelHealthStatus,
} from '@inkwash/core';
import type { DbModelRecord } from '../db/repository.js';
import { UpstreamError, type InkwashUpstreamClient } from './upstream.js';

export class EngineHealthLockError extends Error {
  readonly status = 503;
  readonly code: 'ENGINE_WARMING' | 'ENGINE_COOLDOWN';
  readonly state: 'warming' | 'cooldown_error';
  readonly retryAfterMs: number;

  constructor(
    message: string,
    code: 'ENGINE_WARMING' | 'ENGINE_COOLDOWN',
    state: 'warming' | 'cooldown_error',
    retryAfterMs: number,
  ) {
    super(message);
    this.name = 'EngineHealthLockError';
    this.code = code;
    this.state = state;
    this.retryAfterMs = retryAfterMs;
  }
}

interface ModelHealthEntry {
  endpointKey: string;
  lastWarmAtMs: number | null;
  cooldownUntilMs: number | null;
  lastError: string | null;
  lastServiceMeta?: GatewayHealthServiceMeta;
  inFlight: Promise<GatewayHealthResponse> | null;
}

const DEFAULT_WARMING_RETRY_MS = 3000;

function endpointKeyFor(model: DbModelRecord): string {
  return `${model.upstreamBaseUrl}|${model.healthPath}|${model.authMode}|${model.authHeader}|${model.authScheme}`;
}

export class ModelHealthCoordinator {
  private readonly entries = new Map<string, ModelHealthEntry>();

  private getOrResetEntry(model: DbModelRecord): ModelHealthEntry {
    const key = endpointKeyFor(model);
    const existing = this.entries.get(model.id);
    if (existing && existing.endpointKey === key) {
      return existing;
    }
    const fresh: ModelHealthEntry = {
      endpointKey: key,
      lastWarmAtMs: null,
      cooldownUntilMs: null,
      lastError: null,
      inFlight: null,
    };
    this.entries.set(model.id, fresh);
    return fresh;
  }

  remove(modelId: string): void {
    this.entries.delete(modelId);
  }

  clear(): void {
    this.entries.clear();
  }

  getStatus(model: DbModelRecord, now = Date.now()): ModelHealthStatus {
    const entry = this.getOrResetEntry(model);
    const warmTtlMs = Math.max(0, model.warmTtlSec) * 1000;
    const cooldownSec = Math.max(0, model.healthCooldownSec);

    if (entry.inFlight) {
      return {
        state: 'warming',
        lastWarmAt: entry.lastWarmAtMs ? new Date(entry.lastWarmAtMs).toISOString() : null,
        warmExpiresAt: null,
        cooldownUntil: null,
        lastError: entry.lastError,
        warmTtlSec: model.warmTtlSec,
        healthCooldownSec: cooldownSec,
      };
    }

    if (entry.cooldownUntilMs !== null && now < entry.cooldownUntilMs) {
      return {
        state: 'cooldown_error',
        lastWarmAt: entry.lastWarmAtMs ? new Date(entry.lastWarmAtMs).toISOString() : null,
        warmExpiresAt: null,
        cooldownUntil: new Date(entry.cooldownUntilMs).toISOString(),
        lastError: entry.lastError,
        warmTtlSec: model.warmTtlSec,
        healthCooldownSec: cooldownSec,
      };
    }

    if (warmTtlMs === 0) {
      return {
        state: 'warm',
        lastWarmAt: entry.lastWarmAtMs ? new Date(entry.lastWarmAtMs).toISOString() : null,
        warmExpiresAt: null,
        cooldownUntil: null,
        lastError: null,
        warmTtlSec: 0,
        healthCooldownSec: cooldownSec,
      };
    }

    if (entry.lastWarmAtMs !== null && now - entry.lastWarmAtMs < warmTtlMs) {
      return {
        state: 'warm',
        lastWarmAt: new Date(entry.lastWarmAtMs).toISOString(),
        warmExpiresAt: new Date(entry.lastWarmAtMs + warmTtlMs).toISOString(),
        cooldownUntil: null,
        lastError: null,
        warmTtlSec: model.warmTtlSec,
        healthCooldownSec: cooldownSec,
      };
    }

    return {
      state: 'cold',
      lastWarmAt: entry.lastWarmAtMs ? new Date(entry.lastWarmAtMs).toISOString() : null,
      warmExpiresAt: null,
      cooldownUntil: null,
      lastError: entry.lastError,
      warmTtlSec: model.warmTtlSec,
      healthCooldownSec: cooldownSec,
    };
  }

  recordActivity(model: DbModelRecord, now = Date.now()): void {
    const entry = this.getOrResetEntry(model);
    entry.lastWarmAtMs = now;
    entry.cooldownUntilMs = null;
    entry.lastError = null;
  }

  private startSingleFlightProbe(
    model: DbModelRecord,
    client: InkwashUpstreamClient,
    entry: ModelHealthEntry,
  ): Promise<GatewayHealthResponse> {
    if (entry.inFlight) return entry.inFlight;
    const warmTtlMs = Math.max(0, model.warmTtlSec) * 1000;
    const cooldownMs = Math.max(0, model.healthCooldownSec) * 1000;

    const promise = (async (): Promise<GatewayHealthResponse> => {
      const res = await client.probeHealth(model.healthPath);
      if (!res.ok) {
        throw new UpstreamError('去味服务健康检测未通过，请稍后重试', 502, 'SERVICE_UNAVAILABLE');
      }
      const now = Date.now();
      entry.lastWarmAtMs = now;
      entry.cooldownUntilMs = null;
      entry.lastError = null;
      entry.lastServiceMeta = res.service;
      return {
        ...res,
        state: 'warm',
        cached: false,
        warmExpiresAt: warmTtlMs > 0 ? new Date(now + warmTtlMs).toISOString() : null,
      };
    })();

    entry.inFlight = promise;
    promise.then(
      () => {
        if (entry.inFlight === promise) entry.inFlight = null;
      },
      (err: unknown) => {
        if (entry.inFlight === promise) entry.inFlight = null;
        const msg = err instanceof Error ? err.message : '引擎健康检测失败';
        entry.lastError = msg;
        if (cooldownMs > 0) {
          entry.cooldownUntilMs = Date.now() + cooldownMs;
        }
      },
    );
    return promise;
  }

  async checkHealth(
    model: DbModelRecord,
    client: InkwashUpstreamClient,
    options: { asyncTrigger: boolean; force?: boolean },
  ): Promise<GatewayHealthResponse> {
    const entry = this.getOrResetEntry(model);
    const now = Date.now();
    const status = this.getStatus(model, now);

    if (!options.force) {
      if (status.state === 'warm' && (model.warmTtlSec > 0 || entry.lastWarmAtMs !== null)) {
        return {
          ok: true,
          status: 'ready',
          configured: client.isConfigured,
          state: 'warm',
          cached: true,
          warmExpiresAt: status.warmExpiresAt,
          ...(entry.lastServiceMeta ? { service: entry.lastServiceMeta } : {}),
        };
      }
      if (status.state === 'cooldown_error' && entry.cooldownUntilMs !== null) {
        const retryAfterMs = Math.max(1000, entry.cooldownUntilMs - now);
        throw new EngineHealthLockError(
          '引擎健康检测失败，冷却退避中，请稍后重试',
          'ENGINE_COOLDOWN',
          'cooldown_error',
          retryAfterMs,
        );
      }
    } else if (entry.cooldownUntilMs !== null && !entry.inFlight) {
      // Explicit admin force-test clears failure cooldown before probing
      entry.cooldownUntilMs = null;
    }

    const pending = this.startSingleFlightProbe(model, client, entry);
    if (!options.asyncTrigger) {
      return pending;
    }
    // Suppress unhandled rejection when caller returns initializing early
    void pending.catch(() => undefined);
    return Promise.race([
      pending,
      new Promise<GatewayHealthResponse>((resolve) => {
        setImmediate(() =>
          resolve({
            ok: true,
            status: 'initializing',
            configured: client.isConfigured,
            state: 'warming',
            retryAfterMs: DEFAULT_WARMING_RETRY_MS,
          }),
        );
      }),
    ]);
  }

  /**
   * Enforces the global per-model cold/warming/cooldown lock BEFORE credit reservation or queueing.
   * - warm (or warmTtlSec === 0): returns immediately.
   * - cooldown_error: throws 503 ENGINE_COOLDOWN (0 upstream calls).
   * - cold: triggers ONE single-flight background warmup probe and throws 503 ENGINE_WARMING.
   * - warming: reuses existing probe (0 new upstream calls) and throws 503 ENGINE_WARMING.
   */
  assertReadyForInference(model: DbModelRecord, client: InkwashUpstreamClient): void {
    const entry = this.getOrResetEntry(model);
    const now = Date.now();
    const status = this.getStatus(model, now);

    if (status.state === 'warm') {
      return;
    }

    if (status.state === 'cooldown_error' && entry.cooldownUntilMs !== null) {
      const retryAfterMs = Math.max(1000, entry.cooldownUntilMs - now);
      throw new EngineHealthLockError(
        '引擎健康检测失败，冷却退避中，请稍后重试',
        'ENGINE_COOLDOWN',
        'cooldown_error',
        retryAfterMs,
      );
    }

    if (status.state === 'cold') {
      const bg = this.startSingleFlightProbe(model, client, entry);
      void bg.catch(() => undefined);
    }

    throw new EngineHealthLockError(
      '引擎正处于冷却唤醒阶段，正在执行健康检测，请稍后重试',
      'ENGINE_WARMING',
      'warming',
      DEFAULT_WARMING_RETRY_MS,
    );
  }

  async runAdminHealthTest(
    model: DbModelRecord,
    client: InkwashUpstreamClient,
  ): Promise<AdminModelHealthTestResult> {
    const t0 = performance.now();
    try {
      const res = await this.checkHealth(model, client, { asyncTrigger: false, force: true });
      const latencyMs = Math.round(performance.now() - t0);
      return {
        ok: res.ok,
        status: res.status,
        latencyMs,
        healthLockState: this.getStatus(model),
        ...(res.service ? { service: res.service } : {}),
        error: null,
        errorCode: null,
      };
    } catch (err) {
      const latencyMs = Math.round(performance.now() - t0);
      const message = err instanceof Error ? err.message : '健康探测失败';
      const errorCode =
        err instanceof UpstreamError || err instanceof EngineHealthLockError
          ? err.code
          : 'HEALTH_TEST_FAILED';
      return {
        ok: false,
        status: 'error',
        latencyMs,
        healthLockState: this.getStatus(model),
        error: message,
        errorCode,
      };
    }
  }
}
