import { performance } from 'node:perf_hooks';
import type {
  GatewayHealthResponse,
  GatewayRewriteJobRequest,
  GatewayScanRequest,
  GatewaySurgicalBatchRequest,
  GatewaySurgicalRequest,
  RawRewriteResponse,
  RawScanResponse,
  RawSurgicalBatchResponse,
} from '@deai-studio/core';
import {
  RawRewriteResponseSchema,
  RawScanResponseSchema,
  RawSurgicalBatchResponseSchema,
  redactSecret,
} from '@deai-studio/core';
import type { GatewayConfig } from '../config.js';
import type { SerialTaskQueue } from './task-queue.js';

export class UpstreamError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = 'UpstreamError';
    this.status = status;
    this.code = code;
  }
}

export interface UpstreamLogger {
  warn(obj: Record<string, unknown>, msg: string): void;
}

const PREWARM_DEDUP_MS = 210_000;

export class DeaiUpstreamClient {
  private inFlightInitAt: number | null = null;
  private readonly fetchImpl: typeof fetch;

  constructor(
    private readonly config: GatewayConfig['deai'],
    private readonly queue: SerialTaskQueue,
    fetchImpl?: typeof fetch,
    private readonly logger?: UpstreamLogger,
  ) {
    this.fetchImpl = fetchImpl ?? fetch;
  }

  get isConfigured(): boolean {
    return Boolean(this.config.upstreamBaseUrl && this.config.apiKey);
  }

  private requireApiKey(): string {
    if (!this.config.apiKey) {
      this.logger?.warn({ code: 'SERVICE_UNCONFIGURED' }, 'De-AI backend credentials missing');
      throw new UpstreamError('去味服务暂未就绪，请联系管理员', 503, 'SERVICE_UNAVAILABLE');
    }
    return this.config.apiKey;
  }

  private async requestJson(
    path: string,
    options: {
      method: 'GET' | 'POST';
      body?: unknown;
      requireAuth: boolean;
      timeoutMs: number;
      signal?: AbortSignal;
    },
  ): Promise<{ data: unknown; elapsedMs: number }> {
    const url = `${this.config.upstreamBaseUrl}${path}`;
    const headers: Record<string, string> = { Accept: 'application/json' };
    const apiKey = options.requireAuth ? this.requireApiKey() : null;
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';

    const timeoutSignal = AbortSignal.timeout(options.timeoutMs);
    const combinedSignal = options.signal
      ? AbortSignal.any([options.signal, timeoutSignal])
      : timeoutSignal;

    const t0 = performance.now();
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method: options.method,
        headers,
        ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
        redirect: 'follow',
        signal: combinedSignal,
      });
    } catch (err) {
      const elapsedMs = Math.round(performance.now() - t0);
      if (options.signal?.aborted) {
        throw new UpstreamError('请求已取消', 499, 'REQUEST_CANCELLED');
      }
      if (err instanceof DOMException && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
        this.logger?.warn({ path, elapsedMs, timeoutMs: options.timeoutMs }, 'De-AI request timeout');
        throw new UpstreamError('服务响应超时，请稍后重试', 504, 'SERVICE_TIMEOUT');
      }
      const rawMsg = err instanceof Error ? err.message : String(err);
      this.logger?.warn(
        { path, elapsedMs, err: redactSecret(rawMsg, apiKey ?? undefined) },
        'De-AI network failure',
      );
      throw new UpstreamError('去味服务暂时不可用，请稍后重试', 502, 'SERVICE_UNAVAILABLE');
    }

    const rawText = redactSecret(await res.text().catch(() => ''), apiKey ?? undefined);
    const elapsedMs = Math.round(performance.now() - t0);
    let parsed: unknown = null;
    try {
      parsed = rawText ? JSON.parse(rawText) : null;
    } catch {
      parsed = null;
    }

    if (!res.ok) {
      this.logger?.warn(
        { path, status: res.status, elapsedMs, bodyPreview: rawText.slice(0, 300) },
        'De-AI service returned non-OK status',
      );
      if (res.status === 401 || res.status === 403) {
        throw new UpstreamError('去味服务暂不可用，请联系管理员', 502, 'SERVICE_UNAVAILABLE');
      }
      if (res.status === 429) {
        throw new UpstreamError('当前请求较多，请稍后再试', 429, 'SERVICE_BUSY');
      }
      if (res.status >= 400 && res.status < 500) {
        throw new UpstreamError('请求参数不符合服务要求，请检查正文内容后重试', 400, 'BAD_REQUEST');
      }
      throw new UpstreamError('服务处理失败，请稍后重试', 502, 'SERVICE_ERROR');
    }

    return { data: parsed, elapsedMs };
  }

  async health(asyncTrigger: boolean): Promise<GatewayHealthResponse> {
    if (asyncTrigger) {
      const now = Date.now();
      if (this.inFlightInitAt === null || now - this.inFlightInitAt >= PREWARM_DEDUP_MS) {
        this.inFlightInitAt = now;
        void this.requestJson('/health', {
          method: 'GET',
          requireAuth: false,
          timeoutMs: 240_000,
        })
          .catch(() => undefined)
          .finally(() => {
            this.inFlightInitAt = null;
          });
      }
      return {
        ok: true,
        status: 'initializing',
        configured: this.isConfigured,
      };
    }

    const { data } = await this.requestJson('/health', {
      method: 'GET',
      requireAuth: false,
      timeoutMs: 240_000,
    });
    const serviceObj =
      data && typeof data === 'object' && !Array.isArray(data)
        ? (data as Record<string, unknown>)
        : null;
    return {
      ok: serviceObj?.status === 'ok',
      status: 'ready',
      configured: this.isConfigured,
    };
  }

  async scan(
    taskId: string,
    payload: GatewayScanRequest,
    signal?: AbortSignal,
  ): Promise<{ data: RawScanResponse; elapsedMs: number; queueWaitMs: number }> {
    return this.queue.enqueue(taskId, async ({ queueWaitMs }) => {
      const { data, elapsedMs } = await this.requestJson('/v1/jev/scan', {
        method: 'POST',
        body: payload,
        requireAuth: true,
        timeoutMs: this.config.scanTimeoutMs,
        signal,
      });
      const parsed = RawScanResponseSchema.safeParse(data);
      if (!parsed.success) {
        this.logger?.warn({ taskId, issues: parsed.error.issues }, 'Invalid scan response schema');
        throw new UpstreamError('检测服务返回数据异常，请稍后重试', 502, 'SERVICE_INVALID_RESPONSE');
      }
      return { data: parsed.data, elapsedMs, queueWaitMs };
    });
  }

  async rewrite(
    taskId: string,
    payload: GatewayRewriteJobRequest,
    signal?: AbortSignal,
  ): Promise<{ data: RawRewriteResponse; elapsedMs: number; queueWaitMs: number }> {
    return this.queue.enqueue(taskId, async ({ queueWaitMs }) => {
      const { data, elapsedMs } = await this.requestJson('/v1/rewrite', {
        method: 'POST',
        body: payload,
        requireAuth: true,
        timeoutMs: this.config.rewriteTimeoutMs,
        signal,
      });
      const parsed = RawRewriteResponseSchema.safeParse(data);
      if (!parsed.success) {
        this.logger?.warn({ taskId, issues: parsed.error.issues }, 'Invalid rewrite response schema');
        throw new UpstreamError('去味服务返回数据异常，请稍后重试', 502, 'SERVICE_INVALID_RESPONSE');
      }
      return { data: parsed.data, elapsedMs, queueWaitMs };
    });
  }

  async surgical(
    taskId: string,
    payload: GatewaySurgicalRequest,
    signal?: AbortSignal,
  ): Promise<{ data: Record<string, unknown>; elapsedMs: number; queueWaitMs: number }> {
    return this.queue.enqueue(taskId, async ({ queueWaitMs }) => {
      const { data, elapsedMs } = await this.requestJson('/v1/rewrite/surgical', {
        method: 'POST',
        body: payload,
        requireAuth: true,
        timeoutMs: this.config.scanTimeoutMs,
        signal,
      });
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        this.logger?.warn({ taskId }, 'Invalid surgical response shape');
        throw new UpstreamError('精修服务返回数据异常，请稍后重试', 502, 'SERVICE_INVALID_RESPONSE');
      }
      return { data: data as Record<string, unknown>, elapsedMs, queueWaitMs };
    });
  }

  async surgicalBatch(
    taskId: string,
    payload: GatewaySurgicalBatchRequest,
    signal?: AbortSignal,
  ): Promise<{ data: RawSurgicalBatchResponse; elapsedMs: number; queueWaitMs: number }> {
    return this.queue.enqueue(taskId, async ({ queueWaitMs }) => {
      const { data, elapsedMs } = await this.requestJson('/v1/rewrite/surgical-batch', {
        method: 'POST',
        body: payload,
        requireAuth: true,
        timeoutMs: this.config.scanTimeoutMs,
        signal,
      });
      const parsed = RawSurgicalBatchResponseSchema.safeParse(data);
      if (!parsed.success) {
        this.logger?.warn(
          { taskId, issues: parsed.error.issues },
          'Invalid surgical-batch response schema',
        );
        throw new UpstreamError('批量精修返回数据异常，请稍后重试', 502, 'SERVICE_INVALID_RESPONSE');
      }
      return { data: parsed.data, elapsedMs, queueWaitMs };
    });
  }
}
