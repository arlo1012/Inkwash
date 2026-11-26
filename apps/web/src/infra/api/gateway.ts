import {
  GatewayCapabilitiesSchema,
  GatewayHealthResponseSchema,
  RawScanResponseSchema,
  RawSurgicalBatchResponseSchema,
  RewriteJobStateSchema,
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
  },
): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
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

export function fetchDeaiHealth(
  asyncPrewarm = false,
  signal?: AbortSignal,
): Promise<GatewayHealthResponse> {
  const query = asyncPrewarm ? '?async=true' : '';
  return requestGateway(`/api/deai/health${query}`, GatewayHealthResponseSchema, { signal });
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
  return requestGateway('/api/deai/scan', ScanEnvelopeSchema, {
    method: 'POST',
    body: payload,
    signal,
  });
}

export function startDeaiRewriteJob(
  payload: GatewayRewriteJobRequest,
  signal?: AbortSignal,
): Promise<RewriteJobState> {
  return requestGateway('/api/deai/jobs/rewrite', RewriteJobStateSchema, {
    method: 'POST',
    body: payload,
    signal,
  });
}

export function getDeaiRewriteJob(
  jobId: string,
  signal?: AbortSignal,
): Promise<RewriteJobState> {
  return requestGateway(`/api/deai/jobs/${encodeURIComponent(jobId)}`, RewriteJobStateSchema, {
    signal,
  });
}

export function cancelDeaiRewriteJob(jobId: string): Promise<{ ok: boolean }> {
  return requestGateway(`/api/deai/jobs/${encodeURIComponent(jobId)}`, z.object({ ok: z.boolean() }), {
    method: 'DELETE',
  });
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
  return requestGateway('/api/deai/surgical-batch', SurgicalBatchEnvelopeSchema, {
    method: 'POST',
    body: payload,
    signal,
  });
}

export async function runAndPollDeaiRewriteJob(
  payload: GatewayRewriteJobRequest,
  options?: {
    signal?: AbortSignal;
    onProgress?: (state: RewriteJobState) => void;
  },
): Promise<RewriteJobState> {
  let state = await startDeaiRewriteJob(payload, options?.signal);
  options?.onProgress?.(state);

  const onAbort = () => {
    void cancelDeaiRewriteJob(state.jobId).catch(() => undefined);
  };
  options?.signal?.addEventListener('abort', onAbort, { once: true });

  try {
    while (state.status === 'queued' || state.status === 'running') {
      await new Promise<void>((resolve, reject) => {
        const timer = window.setTimeout(resolve, 1800);
        options?.signal?.addEventListener(
          'abort',
          () => {
            window.clearTimeout(timer);
            reject(new GatewayApiError('已中止整章去味任务', 499, 'ABORTED'));
          },
          { once: true },
        );
      });
      state = await getDeaiRewriteJob(state.jobId, options?.signal);
      options?.onProgress?.(state);
    }
    return state;
  } finally {
    options?.signal?.removeEventListener('abort', onAbort);
  }
}
