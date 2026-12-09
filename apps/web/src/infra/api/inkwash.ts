import {
  GatewayHealthResponseSchema,
  RawScanResponseSchema,
  RawSurgicalBatchResponseSchema,
  RewriteJobStateSchema,
  SensitiveWordCheckResultSchema,
  UsageBillingSummarySchema,
  type GatewayHealthResponse,
  type GatewayRewriteJobRequest,
  type GatewayScanRequest,
  type GatewaySurgicalBatchRequest,
  type RawScanResponse,
  type RawSurgicalBatchResponse,
  type RewriteJobState,
  type SensitiveWordCheckResult,
  type UsageBillingSummary,
} from '@inkwash/core';
import { z } from 'zod';
import { abortableDelay, GatewayApiError, requestGateway } from './http';

export function fetchInkwashHealth(
  asyncPrewarm = false,
  signal?: AbortSignal,
  modelId?: string,
): Promise<GatewayHealthResponse> {
  const params = new URLSearchParams();
  if (asyncPrewarm) params.set('async', 'true');
  if (modelId) params.set('modelId', modelId);
  const qs = params.toString();
  return requestGateway(`/api/inkwash/health${qs ? `?${qs}` : ''}`, GatewayHealthResponseSchema, {
    signal,
    timeoutMs: asyncPrewarm ? 15_000 : 30_000,
  });
}

/**
 * Polls `/api/inkwash/health?async=true` until the target model transitions to `ready`
 * or a bounded timeout / abort / cooldown error occurs.
 */
export async function waitForEngineReady(options?: {
  modelId?: string;
  signal?: AbortSignal;
  initialDelayMs?: number;
  maxWaitMs?: number;
}): Promise<GatewayHealthResponse> {
  const signal = options?.signal;
  const maxWaitMs = Math.max(5_000, options?.maxWaitMs ?? 180_000);
  const startedAt = Date.now();
  let nextDelayMs = Math.max(500, Math.min(10_000, options?.initialDelayMs ?? 3000));

  while (Date.now() - startedAt < maxWaitMs) {
    await abortableDelay(nextDelayMs, signal, '已中止引擎唤醒等待');
    const res = await fetchInkwashHealth(true, signal, options?.modelId);
    if (res.ok && res.status === 'ready') {
      return res;
    }
    nextDelayMs = Math.max(1000, Math.min(10_000, res.retryAfterMs ?? 3000));
  }

  throw new GatewayApiError(
    '引擎唤醒等待超时，请稍后再试或联系管理员检查节点状态',
    503,
    'ENGINE_WARMING_TIMEOUT',
  );
}

const ScanEnvelopeSchema = z.object({
  data: RawScanResponseSchema,
  elapsedMs: z.number(),
  queueWaitMs: z.number().default(0),
  billing: UsageBillingSummarySchema.optional(),
});

export function requestInkwashScan(
  payload: GatewayScanRequest,
  signal?: AbortSignal,
): Promise<{
  data: RawScanResponse;
  elapsedMs: number;
  queueWaitMs: number;
  billing?: UsageBillingSummary;
}> {
  return requestGateway('/api/inkwash/scan', ScanEnvelopeSchema, {
    method: 'POST',
    body: payload,
    signal,
  });
}

export function startInkwashRewriteJob(
  payload: GatewayRewriteJobRequest,
  signal?: AbortSignal,
  clientOpId?: string,
): Promise<RewriteJobState> {
  return requestGateway('/api/inkwash/jobs/rewrite', RewriteJobStateSchema, {
    method: 'POST',
    body: payload,
    signal,
    timeoutMs: 30_000,
    ...(clientOpId ? { headers: { 'X-Client-Op-Id': clientOpId } } : {}),
  });
}

export function getInkwashRewriteJob(
  jobId: string,
  signal?: AbortSignal,
): Promise<RewriteJobState> {
  return requestGateway(`/api/inkwash/jobs/${encodeURIComponent(jobId)}`, RewriteJobStateSchema, {
    signal,
    timeoutMs: 15_000,
  });
}

export function cancelInkwashRewriteJobByOp(clientOpId: string): Promise<{ ok: boolean }> {
  return requestGateway(
    `/api/inkwash/jobs/by-op/${encodeURIComponent(clientOpId)}`,
    z.object({ ok: z.boolean() }),
    { method: 'DELETE', timeoutMs: 15_000 },
  );
}

export function cancelInkwashRewriteJob(jobId: string): Promise<{ ok: boolean }> {
  return requestGateway(
    `/api/inkwash/jobs/${encodeURIComponent(jobId)}`,
    z.object({ ok: z.boolean() }),
    { method: 'DELETE', timeoutMs: 15_000 },
  );
}

const SurgicalBatchEnvelopeSchema = z.object({
  data: RawSurgicalBatchResponseSchema,
  elapsedMs: z.number(),
  queueWaitMs: z.number().default(0),
  billing: UsageBillingSummarySchema.optional(),
});

export function requestInkwashSurgicalBatch(
  payload: GatewaySurgicalBatchRequest,
  signal?: AbortSignal,
): Promise<{
  data: RawSurgicalBatchResponse;
  elapsedMs: number;
  queueWaitMs: number;
  billing?: UsageBillingSummary;
}> {
  return requestGateway('/api/inkwash/surgical-batch', SurgicalBatchEnvelopeSchema, {
    method: 'POST',
    body: payload,
    signal,
  });
}

function newClientOpId(): string {
  const raw =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '')
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
  return `op_${raw.slice(0, 24)}`;
}

/**
 * Starts a rewrite job and polls it to completion:
 * - a client operation id lets the job be cancelled even if the start response is lost;
 * - every wait removes its own abort listener;
 * - transient polling failures are retried with backoff instead of abandoning the job.
 */
export async function runAndPollInkwashRewriteJob(
  payload: GatewayRewriteJobRequest,
  options?: {
    signal?: AbortSignal;
    onProgress?: (state: RewriteJobState) => void;
  },
): Promise<RewriteJobState> {
  const signal = options?.signal;
  const opId = newClientOpId();
  let jobId: string | null = null;

  const onAbort = () => {
    const cancel = jobId ? cancelInkwashRewriteJob(jobId) : cancelInkwashRewriteJobByOp(opId);
    void cancel.catch(() => undefined);
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    let state = await startInkwashRewriteJob(payload, signal, opId);
    jobId = state.jobId;
    options?.onProgress?.(state);

    let failures = 0;
    while (state.status === 'queued' || state.status === 'running') {
      await abortableDelay(
        failures === 0 ? 1800 : Math.min(15000, 1800 * 2 ** failures),
        signal,
        '已中止整章精修任务',
      );
      try {
        state = await getInkwashRewriteJob(jobId, signal);
        failures = 0;
        options?.onProgress?.(state);
      } catch (err) {
        if (signal?.aborted) throw err;
        if (err instanceof GatewayApiError && (err.status === 404 || err.status === 401)) throw err;
        failures += 1;
        if (failures > 6) {
          void cancelInkwashRewriteJob(jobId).catch(() => undefined);
          throw new GatewayApiError(
            '多次无法获取任务进度，已取消该任务，请稍后重试',
            503,
            'POLL_FAILED',
          );
        }
      }
    }
    return state;
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}

export function checkSensitiveWords(text: string): Promise<SensitiveWordCheckResult> {
  return requestGateway('/api/inkwash/sensitive-check', SensitiveWordCheckResultSchema, {
    method: 'POST',
    body: { text },
  });
}
