import { createHash, randomUUID } from 'node:crypto';
import { lookup as defaultDnsLookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import { TtlCache } from '../state-store.js';
import { performance } from 'node:perf_hooks';
import { z } from 'zod';
import type {
  GatewayHealthResponse,
  GatewayRewriteJobRequest,
  GatewayScanRequest,
  GatewaySurgicalBatchRequest,
  GatewaySurgicalRequest,
  ModelAuthMode,
  RawScanResponse,
} from '@inkwash/core';
import {
  RawRewriteResponseSchema,
  RawScanResponseSchema,
  RawSurgicalBatchResponseSchema,
  redactSecret,
} from '@inkwash/core';
import {
  isBlockedUpstreamIp,
  validateDynamicUpstreamTarget,
  type GatewayConfig,
} from '../config.js';
import type { QueueOptions, SerialTaskQueue } from './task-queue.js';

export const MAX_UPSTREAM_RESPONSE_BYTES = 8 * 1024 * 1024;
const MAX_SAME_ORIGIN_303_HOPS = 8;
/** Node.js undici global fetch enforces a fixed 300s headersTimeout; use native http/https above this threshold. */
const LONG_TIMEOUT_THRESHOLD_MS = 240_000;

function shouldBypassEnvProxy(url: URL): boolean {
  const proxyEnv =
    url.protocol === 'https:'
      ? process.env.HTTPS_PROXY || process.env.https_proxy || ''
      : process.env.HTTP_PROXY || process.env.http_proxy || '';
  if (!proxyEnv.trim()) return true;
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === 'host.docker.internal') {
    return true;
  }
  const noProxy = (process.env.NO_PROXY || process.env.no_proxy || '').trim();
  if (!noProxy) return false;
  for (const rawEntry of noProxy.split(',')) {
    const entry = rawEntry.trim().toLowerCase().replace(/:\d+$/, '');
    if (!entry) continue;
    if (entry === '*') return true;
    const bare = entry.startsWith('.') ? entry.slice(1) : entry;
    if (host === bare || host.endsWith(`.${bare}`)) return true;
  }
  return false;
}

function nodeDirectFetchNoHeadersTimeout(
  urlStr: string,
  init: {
    method: 'GET' | 'POST';
    headers: Record<string, string>;
    body?: string;
    signal: AbortSignal;
  },
): Promise<Response> {
  return new Promise<Response>((resolve, reject) => {
    const parsed = new URL(urlStr);
    const mod = parsed.protocol === 'https:' ? https : http;
    const headers: Record<string, string | number> = { ...init.headers };
    if (init.body !== undefined) {
      headers['Content-Length'] = Buffer.byteLength(init.body, 'utf8');
    }

    const req = mod.request(
      parsed,
      {
        method: init.method,
        headers,
        signal: init.signal,
      },
      (res) => {
        const status = res.statusCode ?? 502;
        const respHeaders = new Headers();
        for (const [k, v] of Object.entries(res.headers)) {
          if (Array.isArray(v)) {
            for (const item of v) respHeaders.append(k, item);
          } else if (v !== undefined) {
            respHeaders.set(k, v);
          }
        }

        if (status < 200 || status >= 300) {
          res.resume();
          resolve(new Response(null, { status, headers: respHeaders }));
          return;
        }

        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (chunk: Buffer | string) => {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          total += buf.byteLength;
          if (total > MAX_UPSTREAM_RESPONSE_BYTES) {
            req.destroy(new ResponseTooLargeError());
            return;
          }
          chunks.push(buf);
        });
        res.on('end', () => {
          resolve(new Response(Buffer.concat(chunks), { status, headers: respHeaders }));
        });
        res.on('error', (err) => {
          reject(init.signal.aborted ? (init.signal.reason ?? err) : err);
        });
      },
    );

    req.setTimeout(0);
    req.on('error', (err) => {
      reject(init.signal.aborted ? (init.signal.reason ?? err) : err);
    });

    if (init.body !== undefined) {
      req.write(init.body);
    }
    req.end();
  });
}

export const RawSurgicalResponseSchema = z.object({
  rewritten_text: z.string(),
  char_similarity: z.number().nullable().optional(),
  jev_before_ai: z.number().nullable().optional(),
  jev_after_ai: z.number().nullable().optional(),
  jev_before_sp: z.number().nullable().optional(),
  jev_after_sp: z.number().nullable().optional(),
  elapsed_sec: z.number().optional(),
});
export type RawSurgicalResponse = z.infer<typeof RawSurgicalResponseSchema>;

export type UpstreamDnsLookup = (hostname: string) => Promise<ReadonlyArray<{ address: string }>>;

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

export function shouldAttachModalProxyAuth(
  hostname: string,
  extraHosts?: ReadonlySet<string>,
): boolean {
  const normalized = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '');
  if (!normalized) return false;
  if (normalized.endsWith('.modal.run') || normalized.endsWith('.modal.direct')) {
    return true;
  }
  if (!extraHosts || extraHosts.size === 0) return false;
  for (const rawEntry of extraHosts) {
    const entry = rawEntry.trim().toLowerCase().replace(/\.+$/, '');
    if (!entry) continue;
    if (entry.startsWith('.')) {
      if (normalized.endsWith(entry) && normalized.length > entry.length) return true;
    } else if (normalized === entry) {
      return true;
    }
  }
  return false;
}

export function redactJson(value: unknown, secret: string | null): unknown {
  if (!secret) return value;
  if (typeof value === 'string') {
    if (secret.length < 4) return value === secret ? '[REDACTED]' : value;
    return redactSecret(value, secret);
  }
  if (Array.isArray(value)) return value.map((item) => redactJson(item, secret));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        secret.length < 4 ? key : redactSecret(key, secret),
        redactJson(item, secret),
      ]),
    );
  }
  return value;
}

function redactJsonMany(
  value: unknown,
  secrets: ReadonlyArray<string | null | undefined>,
): unknown {
  let out = value;
  for (const secret of secrets) {
    if (secret) out = redactJson(out, secret);
  }
  return out;
}

function redactUpstreamText(
  text: string,
  secrets: ReadonlyArray<string | null | undefined>,
): string {
  let out = text;
  for (const secret of secrets) {
    if (!secret) continue;
    const escapedSecret = JSON.stringify(secret).slice(1, -1);
    out = redactSecret(redactSecret(out, secret), escapedSecret);
  }
  return out;
}

class ResponseTooLargeError extends Error {
  constructor() {
    super('Upstream response exceeded maximum allowed byte size');
    this.name = 'ResponseTooLargeError';
  }
}

async function readResponseTextBounded(res: Response, maxBytes: number): Promise<string> {
  const contentLength = Number(res.headers.get('content-length') ?? '');
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await res.body?.cancel().catch(() => undefined);
    throw new ResponseTooLargeError();
  }
  if (!res.body || Object.hasOwn(res, 'text')) {
    const text = await res.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new ResponseTooLargeError();
    }
    return text;
  }
  const reader = (res.body as ReadableStream<Uint8Array>).getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => undefined);
          throw new ResponseTooLargeError();
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString('utf8');
}

export interface UpstreamUsage {
  inputTokens: number;
  outputTokens: number;
}

export function extractUpstreamUsage(raw: unknown): UpstreamUsage | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const usage = (raw as Record<string, unknown>).usage;
  if (!usage || typeof usage !== 'object' || Array.isArray(usage)) return undefined;
  const obj = usage as Record<string, unknown>;
  const inRaw = obj.prompt_tokens ?? obj.input_tokens;
  const outRaw = obj.completion_tokens ?? obj.output_tokens;
  if (
    typeof inRaw === 'number' &&
    Number.isFinite(inRaw) &&
    inRaw >= 0 &&
    typeof outRaw === 'number' &&
    Number.isFinite(outRaw) &&
    outRaw >= 0
  ) {
    return { inputTokens: Math.round(inRaw), outputTokens: Math.round(outRaw) };
  }
  return undefined;
}

export interface UpstreamClientProtocolOptions {
  healthPath?: string;
  authHeader?: string;
  authScheme?: string;
}

interface EndpointSlot {
  url: string;
  inflight: number;
  cooldownUntilMs: number;
}

const DNS_CACHE = new TtlCache<string, ReadonlyArray<{ address: string }>>(256, 60_000);
const ENDPOINT_COOLDOWN_MS = 15_000;

export class InkwashUpstreamClient {
  private inFlightHealth: Promise<GatewayHealthResponse> | null = null;
  private readonly fetchImpl: typeof fetch;
  private readonly hasCustomFetch: boolean;
  private readonly authMode: ModelAuthMode;
  private readonly dnsLookup?: UpstreamDnsLookup;
  private readonly healthPath: string;
  private readonly authHeader: string;
  private readonly authScheme: string;
  private readonly endpoints: EndpointSlot[];
  private readonly scanCache: TtlCache<string, RawScanResponse> | null;

  constructor(
    private readonly config: GatewayConfig['inkwash'],
    private readonly queue: SerialTaskQueue,
    fetchImpl?: typeof fetch,
    private readonly logger?: UpstreamLogger,
    authMode: ModelAuthMode = 'default',
    dnsLookup?: UpstreamDnsLookup,
    protocol?: UpstreamClientProtocolOptions,
  ) {
    this.fetchImpl = fetchImpl ?? fetch;
    this.hasCustomFetch = Boolean(fetchImpl);
    this.authMode = authMode;
    this.dnsLookup = dnsLookup;
    this.healthPath = protocol?.healthPath?.trim() || '/health';
    this.authHeader = protocol?.authHeader?.trim() || 'Authorization';
    this.authScheme = protocol?.authScheme !== undefined ? protocol.authScheme.trim() : 'Bearer';
    // Horizontal multi-node inference pool: supports comma-separated URLs while 100% backward-compatible with single URL.
    const rawUrls = (this.config.upstreamBaseUrl || '')
      .split(',')
      .map((u) => u.trim().replace(/\/+$/, ''))
      .filter(Boolean);
    this.endpoints = rawUrls.map((url) => ({ url, inflight: 0, cooldownUntilMs: 0 }));
    // Enable content-fingerprint scan cache in production (bypassed automatically when mock fetch is injected in unit tests).
    this.scanCache = this.hasCustomFetch ? null : new TtlCache<string, RawScanResponse>(500, 15 * 60_000);
  }

  private pickEndpoint(exclude?: Set<string>): EndpointSlot | null {
    const now = Date.now();
    let best: EndpointSlot | null = null;
    let fallback: EndpointSlot | null = null;
    for (const slot of this.endpoints) {
      if (exclude?.has(slot.url)) continue;
      if (!fallback || slot.inflight < fallback.inflight) fallback = slot;
      if (slot.cooldownUntilMs <= now) {
        if (!best || slot.inflight < best.inflight) best = slot;
      }
    }
    return best ?? fallback;
  }

  get isConfigured(): boolean {
    if (this.authMode === 'none') {
      return Boolean(this.config.upstreamBaseUrl);
    }
    return Boolean(this.config.upstreamBaseUrl && this.config.apiKey);
  }

  private requireApiKey(): string | null {
    if (!this.isConfigured) {
      this.logger?.warn({ code: 'SERVICE_UNCONFIGURED' }, 'Inkwash backend credentials missing');
      throw new UpstreamError('服务暂未就绪，请联系管理员', 503, 'SERVICE_UNAVAILABLE');
    }
    return this.authMode === 'none' ? null : this.config.apiKey!;
  }

  private async verifyUpstreamNetworkSafety(targetUrl = this.config.upstreamBaseUrl): Promise<void> {
    let checked: ReturnType<typeof validateDynamicUpstreamTarget>;
    try {
      checked = validateDynamicUpstreamTarget(targetUrl, this.config);
    } catch (err) {
      throw new UpstreamError(
        err instanceof Error ? err.message : '目标调度地址不受允许',
        400,
        'UPSTREAM_ADDRESS_BLOCKED',
      );
    }

    if (checked.exemptFromPrivateBlock || isIP(checked.hostname)) {
      return;
    }

    if (this.dnsLookup || !this.hasCustomFetch) {
      let records: ReadonlyArray<{ address: string }> | undefined;
      if (!this.dnsLookup) {
        records = DNS_CACHE.get(checked.hostname);
      }
      if (!records) {
        const resolveFn: UpstreamDnsLookup =
          this.dnsLookup ?? ((host) => defaultDnsLookup(host, { all: true, verbatim: true }));
        try {
          records = await resolveFn(checked.hostname);
        } catch {
          throw new UpstreamError('服务暂时不可用，请稍后重试', 502, 'SERVICE_UNAVAILABLE');
        }
        if (!this.dnsLookup && records.length > 0 && !records.some((r) => isBlockedUpstreamIp(r.address))) {
          DNS_CACHE.set(checked.hostname, records);
        }
      }
      if (records.length === 0 || records.some((rec) => isBlockedUpstreamIp(rec.address))) {
        this.logger?.warn(
          { hostname: checked.hostname, code: 'UPSTREAM_DNS_BLOCKED' },
          'Blocked dynamic upstream resolving to private/loopback/metadata IP',
        );
        throw new UpstreamError(
          '禁止将动态模型调度地址解析到回环、内网或云元数据地址',
          400,
          'UPSTREAM_ADDRESS_BLOCKED',
        );
      }
    }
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
    if (!this.endpoints.length) {
      throw new UpstreamError('服务暂未就绪，请联系管理员', 503, 'SERVICE_UNAVAILABLE');
    }
    const tried = new Set<string>();
    let lastError: unknown;
    const maxAttempts = Math.min(2, this.endpoints.length);
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const slot = this.pickEndpoint(tried);
      if (!slot) break;
      tried.add(slot.url);
      slot.inflight += 1;
      try {
        return await this.requestJsonToEndpoint(slot.url, path, options);
      } catch (err) {
        lastError = err;
        const transient =
          err instanceof UpstreamError &&
          (err.status === 502 || err.status === 503 || err.status === 504) &&
          !options.signal?.aborted;
        if (transient && this.endpoints.length > 1) {
          slot.cooldownUntilMs = Date.now() + ENDPOINT_COOLDOWN_MS;
          continue;
        }
        throw err;
      } finally {
        slot.inflight = Math.max(0, slot.inflight - 1);
      }
    }
    throw lastError;
  }

  private async requestJsonToEndpoint(
    endpointBaseUrl: string,
    path: string,
    options: {
      method: 'GET' | 'POST';
      body?: unknown;
      requireAuth: boolean;
      timeoutMs: number;
      signal?: AbortSignal;
    },
  ): Promise<{ data: unknown; elapsedMs: number }> {
    await this.verifyUpstreamNetworkSafety(endpointBaseUrl);

    const baseUrl = new URL(`${endpointBaseUrl}${path}`);
    const apiKey = options.requireAuth ? this.requireApiKey() : null;
    const baseHeaders: Record<string, string> = { Accept: 'application/json' };
    if (apiKey) {
      baseHeaders[this.authHeader] = this.authScheme ? `${this.authScheme} ${apiKey}` : apiKey;
    }
    const attachModalProxyAuth = Boolean(
      this.config.modalProxyKey &&
      this.config.modalProxySecret &&
      shouldAttachModalProxyAuth(baseUrl.hostname, this.config.modalProxyAuthHosts),
    );
    if (attachModalProxyAuth) {
      baseHeaders['Modal-Key'] = this.config.modalProxyKey!;
      baseHeaders['Modal-Secret'] = this.config.modalProxySecret!;
    }
    const activeSecrets: Array<string | null | undefined> = attachModalProxyAuth
      ? [apiKey, this.config.modalProxyKey, this.config.modalProxySecret]
      : [apiKey];

    const timeoutSignal = AbortSignal.timeout(options.timeoutMs);
    const combinedSignal = options.signal
      ? AbortSignal.any([options.signal, timeoutSignal])
      : timeoutSignal;

    const t0 = performance.now();
    let res: Response;
    let rawText = '';
    try {
      let currentUrl = baseUrl.toString();
      let currentMethod: 'GET' | 'POST' = options.method;
      let currentBody = options.body !== undefined ? JSON.stringify(options.body) : undefined;
      let currentHeaders: Record<string, string> =
        currentBody !== undefined
          ? { ...baseHeaders, 'Content-Type': 'application/json' }
          : { ...baseHeaders };

      let hops = 0;
      const useDirectLongHttp =
        this.fetchImpl === globalThis.fetch &&
        options.timeoutMs > LONG_TIMEOUT_THRESHOLD_MS &&
        shouldBypassEnvProxy(baseUrl);
      while (true) {
        res = useDirectLongHttp
          ? await nodeDirectFetchNoHeadersTimeout(currentUrl, {
              method: currentMethod,
              headers: currentHeaders,
              ...(currentBody !== undefined ? { body: currentBody } : {}),
              signal: combinedSignal,
            })
          : await this.fetchImpl(currentUrl, {
              method: currentMethod,
              headers: currentHeaders,
              ...(currentBody !== undefined ? { body: currentBody } : {}),
              redirect: 'manual',
              signal: combinedSignal,
            });

        // Long-running serverless upstreams may emit a same-origin HTTP 303 See Other keepalive
        // redirect while inference continues. Follow strictly same-origin 303 hops while blocking
        // any cross-origin or non-303 redirect to preserve SSRF & credential isolation.
        if (res.status === 303) {
          await res.body?.cancel().catch(() => undefined);
          const location = res.headers.get('location');
          if (!location || hops >= MAX_SAME_ORIGIN_303_HOPS) {
            this.logger?.warn(
              {
                path,
                hops,
                hasLocation: Boolean(location),
                elapsedMs: Math.round(performance.now() - t0),
              },
              'Inkwash upstream 303 redirect limit or missing Location',
            );
            throw new UpstreamError('服务暂时不可用，请稍后重试', 502, 'SERVICE_UNAVAILABLE');
          }
          let nextUrl: URL;
          try {
            nextUrl = new URL(location, currentUrl);
          } catch {
            throw new UpstreamError('上游服务重定向地址无效', 502, 'UPSTREAM_REDIRECT_BLOCKED');
          }
          if (nextUrl.origin !== baseUrl.origin || nextUrl.username || nextUrl.password) {
            this.logger?.warn(
              {
                path,
                expectedOrigin: baseUrl.origin,
                redirectOrigin: nextUrl.origin,
                elapsedMs: Math.round(performance.now() - t0),
              },
              'Blocked cross-origin upstream redirect',
            );
            throw new UpstreamError(
              '上游服务发生跨源重定向，已拦截',
              502,
              'UPSTREAM_REDIRECT_BLOCKED',
            );
          }
          hops += 1;
          currentUrl = nextUrl.toString();
          currentMethod = 'GET';
          currentBody = undefined;
          currentHeaders = { ...baseHeaders };
          continue;
        }

        if (res.status >= 300 && res.status < 400) {
          await res.body?.cancel().catch(() => undefined);
          this.logger?.warn(
            { path, status: res.status, elapsedMs: Math.round(performance.now() - t0) },
            'Blocked unsupported upstream redirect',
          );
          throw new UpstreamError(
            '上游服务返回了不受支持的重定向',
            502,
            'UPSTREAM_REDIRECT_BLOCKED',
          );
        }

        break;
      }

      if (res.ok) rawText = await readResponseTextBounded(res, MAX_UPSTREAM_RESPONSE_BYTES);
      else await res.body?.cancel().catch(() => undefined);
    } catch (err) {
      if (err instanceof UpstreamError) throw err;
      const elapsedMs = Math.round(performance.now() - t0);
      if (err instanceof ResponseTooLargeError) {
        this.logger?.warn(
          { path, elapsedMs, maxBytes: MAX_UPSTREAM_RESPONSE_BYTES },
          'Inkwash upstream response exceeded byte limit',
        );
        throw new UpstreamError(
          '上游服务响应体积超出限制，请稍后重试',
          502,
          'SERVICE_INVALID_RESPONSE',
        );
      }
      if (options.signal?.aborted) {
        throw new UpstreamError('请求已取消', 499, 'REQUEST_CANCELLED');
      }
      if (
        timeoutSignal.aborted ||
        (err instanceof DOMException && (err.name === 'TimeoutError' || err.name === 'AbortError'))
      ) {
        this.logger?.warn(
          { path, elapsedMs, timeoutMs: options.timeoutMs },
          'Inkwash request timeout',
        );
        throw new UpstreamError('服务响应超时，请稍后重试', 504, 'SERVICE_TIMEOUT');
      }
      const rawMsg = err instanceof Error ? err.message : String(err);
      const rawCause =
        err instanceof Error && err.cause !== undefined
          ? err.cause instanceof Error
            ? `${err.cause.name}: ${err.cause.message}`
            : typeof err.cause === 'string' ||
                typeof err.cause === 'number' ||
                typeof err.cause === 'boolean'
              ? String(err.cause)
              : JSON.stringify(err.cause)
          : undefined;
      this.logger?.warn(
        {
          path,
          elapsedMs,
          err: redactUpstreamText(rawMsg, activeSecrets),
          ...(rawCause ? { cause: redactUpstreamText(rawCause, activeSecrets) } : {}),
        },
        'Inkwash network failure',
      );
      throw new UpstreamError('服务暂时不可用，请稍后重试', 502, 'SERVICE_UNAVAILABLE');
    }

    const elapsedMs = Math.round(performance.now() - t0);
    if (!res.ok) {
      this.logger?.warn(
        {
          path,
          status: res.status,
          elapsedMs,
          ...(res.status === 401 ? { modalProxyAuthAttached: attachModalProxyAuth } : {}),
        },
        'Inkwash service returned non-OK status',
      );
      if (res.status === 401 || res.status === 403) {
        throw new UpstreamError('服务暂不可用，请联系管理员', 502, 'SERVICE_UNAVAILABLE');
      }
      if (res.status === 429) {
        throw new UpstreamError('当前请求较多，请稍后再试', 429, 'SERVICE_BUSY');
      }
      if (res.status >= 400 && res.status < 500) {
        throw new UpstreamError('请求参数不符合服务要求，请检查正文内容后重试', 400, 'BAD_REQUEST');
      }
      throw new UpstreamError('服务处理失败，请稍后重试', 502, 'SERVICE_ERROR');
    }

    let data: unknown = null;
    try {
      // Redact decoded strings so escaped keys are matched and numbers keep their type.
      if (rawText) data = redactJsonMany(JSON.parse(rawText), activeSecrets);
    } catch {
      data = null;
    }
    return { data, elapsedMs };
  }

  async probeHealth(healthPath = this.healthPath): Promise<GatewayHealthResponse> {
    this.requireApiKey();
    const resolvedPath = healthPath.trim() || '/health';
    const requireAuth = resolvedPath.startsWith('/v1/') && this.authMode !== 'none';
    const { data } = await this.requestJson(resolvedPath, {
      method: 'GET',
      requireAuth,
      timeoutMs: 300_000,
    });
    const serviceObj =
      data && typeof data === 'object' && !Array.isArray(data)
        ? (data as Record<string, unknown>)
        : null;
    const pickStr = (key: string): string | undefined => {
      const val = serviceObj?.[key];
      return typeof val === 'string' && val.trim() ? val.trim().slice(0, 120) : undefined;
    };
    const pickBool = (key: string): boolean | undefined => {
      const val = serviceObj?.[key];
      return typeof val === 'boolean' ? val : undefined;
    };
    const serviceMeta = {
      ...(pickStr('version') ? { version: pickStr('version') } : {}),
      ...(pickStr('run_name') ? { runName: pickStr('run_name') } : {}),
      ...(pickStr('rewriter') ? { rewriter: pickStr('rewriter') } : {}),
      ...(pickStr('detector') ? { detector: pickStr('detector') } : {}),
      ...(pickBool('dpo_adapter_mounted') !== undefined
        ? { dpoAdapterMounted: pickBool('dpo_adapter_mounted') }
        : {}),
      ...(pickStr('dpo_adapter_name') ? { dpoAdapterName: pickStr('dpo_adapter_name') } : {}),
    };
    const isOk = serviceObj?.status === 'ok' || serviceObj?.ok === true;
    return {
      ok: isOk,
      status: 'ready' as const,
      configured: this.isConfigured,
      ...(Object.keys(serviceMeta).length ? { service: serviceMeta } : {}),
    };
  }

  async health(asyncTrigger: boolean, actorId = 'health'): Promise<GatewayHealthResponse> {
    this.requireApiKey();
    if (!this.inFlightHealth) {
      const pending = this.queue.enqueue(
        `health_${randomUUID()}`,
        async () => this.probeHealth(this.healthPath),
        { actorId },
      );
      this.inFlightHealth = pending;
      const clear = () => {
        if (this.inFlightHealth === pending) this.inFlightHealth = null;
      };
      void pending.then(clear, clear);
    }
    const pending = this.inFlightHealth;
    if (!asyncTrigger) return pending;
    // Immediate admission/budget failures reach the caller. Slow prewarming continues
    // in the bounded queue, and every concurrent caller shares this same task.
    return Promise.race([
      pending,
      new Promise<GatewayHealthResponse>((resolve) => {
        setImmediate(() =>
          resolve({ ok: true, status: 'initializing', configured: this.isConfigured }),
        );
      }),
    ]);
  }

  private async callRpc<T>(
    taskId: string,
    path: string,
    payload: unknown,
    timeoutMs: number,
    schema: { safeParse: (data: unknown) => { success: true; data: T } | { success: false; error: { issues: unknown } } },
    invalidMsg: string,
    logLabel: string,
    signal?: AbortSignal,
    options: Omit<QueueOptions, 'signal'> = {},
  ): Promise<{ data: T; elapsedMs: number; queueWaitMs: number; upstreamUsage?: UpstreamUsage }> {
    this.requireApiKey();
    return this.queue.enqueue(
      taskId,
      async ({ queueWaitMs }) => {
        const { data, elapsedMs } = await this.requestJson(path, {
          method: 'POST',
          body: payload,
          requireAuth: true,
          timeoutMs,
          signal,
        });
        const upstreamUsage = extractUpstreamUsage(data);
        const parsed = schema.safeParse(data);
        if (!parsed.success) {
          this.logger?.warn({ taskId, issues: parsed.error.issues }, logLabel);
          throw new UpstreamError(invalidMsg, 502, 'SERVICE_INVALID_RESPONSE');
        }
        return { data: parsed.data, elapsedMs, queueWaitMs, upstreamUsage };
      },
      { ...options, signal },
    );
  }

  async scan(
    taskId: string,
    payload: GatewayScanRequest,
    signal?: AbortSignal,
    options: Omit<QueueOptions, 'signal'> = {},
  ) {
    if (this.scanCache) {
      const cacheKey = createHash('sha256')
        .update(`${payload.include_paragraphs ? '1' : '0'}:${payload.text}`)
        .digest('hex');
      const cached = this.scanCache.get(cacheKey);
      if (cached) {
        return { data: cached, elapsedMs: 0, queueWaitMs: 0 };
      }
      const res = await this.callRpc(
        taskId,
        '/v1/jev/scan',
        payload,
        this.config.scanTimeoutMs,
        RawScanResponseSchema,
        '检测服务返回数据异常，请稍后重试',
        'Invalid scan response schema',
        signal,
        options,
      );
      this.scanCache.set(cacheKey, res.data);
      return res;
    }
    return this.callRpc(
      taskId,
      '/v1/jev/scan',
      payload,
      this.config.scanTimeoutMs,
      RawScanResponseSchema,
      '检测服务返回数据异常，请稍后重试',
      'Invalid scan response schema',
      signal,
      options,
    );
  }

  async rewrite(
    taskId: string,
    payload: GatewayRewriteJobRequest,
    signal?: AbortSignal,
    options: Omit<QueueOptions, 'signal'> = {},
  ) {
    return this.callRpc(
      taskId,
      '/v1/rewrite',
      payload,
      this.config.rewriteTimeoutMs,
      RawRewriteResponseSchema,
      '服务返回数据异常，请稍后重试',
      'Invalid rewrite response schema',
      signal,
      options,
    );
  }

  async surgical(
    taskId: string,
    payload: GatewaySurgicalRequest,
    signal?: AbortSignal,
    options: Omit<QueueOptions, 'signal'> = {},
  ) {
    return this.callRpc(
      taskId,
      '/v1/rewrite/surgical',
      payload,
      this.config.surgicalTimeoutMs,
      RawSurgicalResponseSchema,
      '精修服务返回数据异常，请稍后重试',
      'Invalid surgical response schema',
      signal,
      options,
    );
  }

  async surgicalBatch(
    taskId: string,
    payload: GatewaySurgicalBatchRequest,
    signal?: AbortSignal,
    options: Omit<QueueOptions, 'signal'> = {},
  ) {
    return this.callRpc(
      taskId,
      '/v1/rewrite/surgical-batch',
      payload,
      this.config.surgicalTimeoutMs,
      RawSurgicalBatchResponseSchema,
      '批量精修返回数据异常，请稍后重试',
      'Invalid surgical-batch response schema',
      signal,
      options,
    );
  }
}
