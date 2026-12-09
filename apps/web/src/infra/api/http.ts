import type { z } from 'zod';

export class GatewayApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfterMs?: number;
  readonly state?: string;

  constructor(
    message: string,
    status: number,
    code: string,
    meta?: { retryAfterMs?: number; state?: string },
  ) {
    super(message);
    this.name = 'GatewayApiError';
    this.status = status;
    this.code = code;
    this.retryAfterMs = meta?.retryAfterMs;
    this.state = meta?.state;
  }
}

export interface RequestGatewayOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  signal?: AbortSignal;
  headers?: Record<string, string>;
  /** Optional per-request timeout covering both connection and response body read. */
  timeoutMs?: number;
}

export async function requestGateway<T>(
  path: string,
  schema: z.ZodType<T>,
  options?: RequestGatewayOptions,
  retried = false,
): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(options?.headers ?? {}),
  };
  if (options?.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  const callerSignal = options?.signal;
  const timeoutMs = options?.timeoutMs;
  let controller: AbortController | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let timedOut = false;
  let onCallerAbort: (() => void) | null = null;
  let fetchSignal: AbortSignal | undefined = callerSignal;

  if (typeof timeoutMs === 'number' && timeoutMs > 0) {
    controller = new AbortController();
    fetchSignal = controller.signal;
    if (callerSignal?.aborted) {
      controller.abort();
    } else if (callerSignal) {
      onCallerAbort = () => controller?.abort();
      callerSignal.addEventListener('abort', onCallerAbort, { once: true });
    }
    timer = setTimeout(() => {
      timedOut = true;
      controller?.abort();
    }, timeoutMs);
  }

  const cleanup = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (callerSignal && onCallerAbort) {
      callerSignal.removeEventListener('abort', onCallerAbort);
      onCallerAbort = null;
    }
  };

  let res: Response;
  let rawText = '';
  try {
    res = await fetch(path, {
      method: options?.method ?? 'GET',
      credentials: 'include',
      headers,
      ...(options?.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
      signal: fetchSignal,
    });
    rawText = await res.text();
  } catch {
    if (callerSignal?.aborted) {
      throw new GatewayApiError('请求已取消', 499, 'ABORTED');
    }
    if (timedOut) {
      throw new GatewayApiError('请求超时，请检查网络或稍后重试', 504, 'REQUEST_TIMEOUT');
    }
    throw new GatewayApiError('无法连接服务，请检查网络或稍后重试', 503, 'SERVICE_UNREACHABLE');
  } finally {
    cleanup();
  }

  let parsedJson: unknown = null;
  try {
    parsedJson = rawText ? JSON.parse(rawText) : null;
  } catch {
    parsedJson = null;
  }

  if (!res.ok) {
    const errObj =
      parsedJson && typeof parsedJson === 'object'
        ? (parsedJson as {
            error?: string;
            code?: string;
            retryAfterMs?: number;
            state?: string;
          })
        : {};
    // The gateway issues an anonymous caller cookie on first use; retry once with it.
    if (res.status === 428 && errObj.code === 'ANONYMOUS_SESSION_REQUIRED' && !retried) {
      return requestGateway(path, schema, options, true);
    }
    throw new GatewayApiError(
      errObj.error ?? `服务响应异常 (${res.status})`,
      res.status,
      errObj.code ?? `HTTP_${res.status}`,
      {
        retryAfterMs: typeof errObj.retryAfterMs === 'number' ? errObj.retryAfterMs : undefined,
        state: typeof errObj.state === 'string' ? errObj.state : undefined,
      },
    );
  }

  const validated = schema.safeParse(parsedJson);
  if (!validated.success) {
    throw new GatewayApiError('服务响应格式异常，请稍后重试', 502, 'INVALID_RESPONSE');
  }
  return validated.data;
}

export function abortableDelay(
  ms: number,
  signal?: AbortSignal,
  abortMessage = '请求已取消',
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new GatewayApiError(abortMessage, 499, 'ABORTED'));
      return;
    }
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new GatewayApiError(abortMessage, 499, 'ABORTED'));
    };
    const timer = window.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
