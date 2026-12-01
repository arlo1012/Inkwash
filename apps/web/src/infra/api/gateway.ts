import {
  AuthUserSchema,
  GatewayCapabilitiesSchema,
  GatewayHealthResponseSchema,
  RawScanResponseSchema,
  RawSurgicalBatchResponseSchema,
  RewriteJobStateSchema,
  type AuthUser,
  type GatewayCapabilities,
  type GatewayHealthResponse,
  type GatewayRewriteJobRequest,
  type GatewayScanRequest,
  type GatewaySurgicalBatchRequest,
  type RawScanResponse,
  type RawSurgicalBatchResponse,
  type RewriteJobState,
} from '@deai-studio/core';
import { z } from 'zod';

export class GatewayApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = 'GatewayApiError';
    this.status = status;
    this.code = code;
  }
}

async function requestGateway<T>(
  path: string,
  schema: z.ZodType<T>,
  options?: {
    method?: 'GET' | 'POST' | 'DELETE';
    body?: unknown;
    signal?: AbortSignal;
    headers?: Record<string, string>;
  },
  retried = false,
): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(options?.headers ?? {}),
  };
  if (options?.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  let res: Response;
  try {
    res = await fetch(path, {
      method: options?.method ?? 'GET',
      credentials: 'include',
      headers,
      ...(options?.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
      signal: options?.signal,
    });
  } catch {
    if (options?.signal?.aborted) {
      throw new GatewayApiError('请求已取消', 499, 'ABORTED');
    }
    throw new GatewayApiError('无法连接服务，请检查网络或稍后重试', 503, 'SERVICE_UNREACHABLE');
  }

  const rawText = await res.text().catch(() => '');
  let parsedJson: unknown = null;
  try {
    parsedJson = rawText ? JSON.parse(rawText) : null;
  } catch {
    parsedJson = null;
  }

  if (!res.ok) {
    const errObj =
      parsedJson && typeof parsedJson === 'object'
        ? (parsedJson as { error?: string; code?: string })
        : {};
    // The gateway issues an anonymous caller cookie on first use; retry once with it.
    if (res.status === 428 && errObj.code === 'ANONYMOUS_SESSION_REQUIRED' && !retried) {
      return requestGateway(path, schema, options, true);
    }
    throw new GatewayApiError(
      errObj.error ?? `服务响应异常 (${res.status})`,
      res.status,
      errObj.code ?? `HTTP_${res.status}`,
    );
  }

  const validated = schema.safeParse(parsedJson);
  if (!validated.success) {
    throw new GatewayApiError('服务响应格式异常，请稍后重试', 502, 'INVALID_RESPONSE');
  }
  return validated.data;
}

export function fetchCapabilities(signal?: AbortSignal): Promise<GatewayCapabilities> {
  return requestGateway('/api/capabilities', GatewayCapabilitiesSchema, { signal });
}

export function logoutSession(): Promise<{ ok: boolean }> {
  return requestGateway('/api/auth/logout', z.object({ ok: z.boolean() }), { method: 'POST' });
}

export function submitPasscodeLogin(
  passcode: string,
): Promise<{ ok: boolean; user: AuthUser }> {
  return requestGateway(
    '/api/auth/passcode',
    z.object({ ok: z.boolean(), user: AuthUserSchema }),
    {
      method: 'POST',
      body: { passcode },
    },
  );
}

export function fetchDeaiHealth(
  asyncPrewarm = false,
  signal?: AbortSignal,
): Promise<GatewayHealthResponse> {
  const query = asyncPrewarm ? '?async=true' : '';
  return requestGateway(`/api/inkwash/health${query}`, GatewayHealthResponseSchema, { signal });
}

const ScanEnvelopeSchema = z.object({
  data: RawScanResponseSchema,
  elapsedMs: z.number(),
  queueWaitMs: z.number().default(0),
});

export function requestDeaiScan(
  payload: GatewayScanRequest,
  signal?: AbortSignal,
): Promise<{ data: RawScanResponse; elapsedMs: number; queueWaitMs: number }> {
  return requestGateway('/api/inkwash/scan', ScanEnvelopeSchema, {
    method: 'POST',
    body: payload,
    signal,
  });
}

export function startDeaiRewriteJob(
  payload: GatewayRewriteJobRequest,
  signal?: AbortSignal,
  clientOpId?: string,
): Promise<RewriteJobState> {
  return requestGateway('/api/inkwash/jobs/rewrite', RewriteJobStateSchema, {
    method: 'POST',
    body: payload,
    signal,
    ...(clientOpId ? { headers: { 'X-Client-Op-Id': clientOpId } } : {}),
  });
}

export function getDeaiRewriteJob(jobId: string, signal?: AbortSignal): Promise<RewriteJobState> {
  return requestGateway(`/api/inkwash/jobs/${encodeURIComponent(jobId)}`, RewriteJobStateSchema, {
    signal,
  });
}

export function cancelDeaiRewriteJobByOp(clientOpId: string): Promise<{ ok: boolean }> {
  return requestGateway(
    `/api/inkwash/jobs/by-op/${encodeURIComponent(clientOpId)}`,
    z.object({ ok: z.boolean() }),
    { method: 'DELETE' },
  );
}

export function cancelDeaiRewriteJob(jobId: string): Promise<{ ok: boolean }> {
  return requestGateway(
    `/api/inkwash/jobs/${encodeURIComponent(jobId)}`,
    z.object({ ok: z.boolean() }),
    {
      method: 'DELETE',
    },
  );
}

const SurgicalBatchEnvelopeSchema = z.object({
  data: RawSurgicalBatchResponseSchema,
  elapsedMs: z.number(),
  queueWaitMs: z.number().default(0),
});

export function requestDeaiSurgicalBatch(
  payload: GatewaySurgicalBatchRequest,
  signal?: AbortSignal,
): Promise<{ data: RawSurgicalBatchResponse; elapsedMs: number; queueWaitMs: number }> {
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

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new GatewayApiError('已中止整章精修任务', 499, 'ABORTED'));
      return;
    }
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new GatewayApiError('已中止整章精修任务', 499, 'ABORTED'));
    };
    const timer = window.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Starts a rewrite job and polls it to completion (G11):
 * - a client operation id lets the job be cancelled even if the start response is lost;
 * - every wait removes its own abort listener;
 * - transient polling failures are retried with backoff instead of abandoning the job.
 */
export async function runAndPollDeaiRewriteJob(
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
    const cancel = jobId ? cancelDeaiRewriteJob(jobId) : cancelDeaiRewriteJobByOp(opId);
    void cancel.catch(() => undefined);
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    let state = await startDeaiRewriteJob(payload, signal, opId);
    jobId = state.jobId;
    options?.onProgress?.(state);

    let failures = 0;
    while (state.status === 'queued' || state.status === 'running') {
      await delay(failures === 0 ? 1800 : Math.min(15000, 1800 * 2 ** failures), signal);
      try {
        state = await getDeaiRewriteJob(jobId, signal);
        failures = 0;
        options?.onProgress?.(state);
      } catch (err) {
        if (signal?.aborted) throw err;
        if (err instanceof GatewayApiError && (err.status === 404 || err.status === 401)) throw err;
        failures += 1;
        if (failures > 6) {
          void cancelDeaiRewriteJob(jobId).catch(() => undefined);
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
