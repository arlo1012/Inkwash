import { closeSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';
import type {
  RawRewriteResponse,
  RawScanResponse,
  RawSurgicalBatchResponse,
} from '@inkwash/core';
import {
  DEFAULT_LOCK_FILE,
  expandHome,
  normalizeOrigin,
  redactSecret,
  validateTransportUrl,
  type CliConfig,
  type FidelityMode,
  type Lora2GateMode,
} from './config.js';

function asText(v: unknown, fallback = ''): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return fallback;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

function isLockStale(lockPath: string): boolean {
  try {
    const raw = readFileSync(lockPath, 'utf-8').trim();
    if (!raw) {
      // Empty file (e.g. legacy flock file): treat as stale if older than 2s
      const ageMs = Date.now() - statSync(lockPath).mtimeMs;
      return ageMs > 2000;
    }
    const pid = Number.parseInt(raw, 10);
    if (!Number.isInteger(pid) || pid <= 0) return true;
    try {
      process.kill(pid, 0);
      return false;
    } catch (err) {
      return (err as NodeJS.ErrnoException)?.code === 'ESRCH';
    }
  } catch {
    return false;
  }
}

async function withAdvisoryLock<T>(lockPath: string | null, fn: () => Promise<T>): Promise<T> {
  if (!lockPath) return fn();
  mkdirSync(dirname(lockPath), { recursive: true });
  let fd: number | null = null;
  const deadline = Date.now() + 60_000;
  while (fd === null) {
    try {
      fd = openSync(lockPath, 'wx');
      writeSync(fd, `${process.pid}\n`);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code !== 'EEXIST') break;
      if (isLockStale(lockPath) || Date.now() > deadline) {
        try {
          unlinkSync(lockPath);
        } catch {
          // ignore race
        }
        continue;
      }
      await sleep(50);
    }
  }
  try {
    return await fn();
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // ignore
      }
      try {
        unlinkSync(lockPath);
      } catch {
        // ignore
      }
    }
  }
}

export interface HealthResponse {
  ok: boolean;
  status: string;
  state?: string;
  retryAfterMs?: number;
  warmExpiresAt?: number;
  cached?: boolean;
  service?: Record<string, unknown>;
}

export class InkwashTransport {
  readonly cfg: CliConfig;
  readonly secretKey: string;
  readonly transport: 'direct' | 'gateway';
  readonly allowInsecureHttp: boolean;
  readonly baseUrl: string;
  readonly isModalHost: boolean;
  readonly modalProxyKey: string;
  readonly modalProxySecret: string;
  readonly lockPath: string | null;
  private cookies = new Map<string, string>();

  constructor(cfg: CliConfig, secretKey: string) {
    this.cfg = cfg;
    this.secretKey = (secretKey || '').trim();
    const rawTransport = String(cfg.transport || 'direct').trim().toLowerCase();
    if (rawTransport !== 'direct' && rawTransport !== 'gateway') {
      throw new Error(`不支持的 transport 类型: ${rawTransport}（仅支持 direct / gateway）`);
    }
    this.transport = rawTransport;
    const rawBaseUrl = String(cfg.base_url || '').trim().replace(/\/+$/, '');
    if (!rawBaseUrl) {
      throw new Error(
        '未配置 Inkwash 服务端点 base_url。请在 ~/.config/inkwash/config.json 或环境变量 INKWASH_BASE_URL 中设置。',
      );
    }
    this.allowInsecureHttp = Boolean(cfg.allow_insecure_http);
    this.baseUrl = validateTransportUrl(rawBaseUrl, this.allowInsecureHttp);
    const hostLower = new URL(this.baseUrl).hostname.toLowerCase().replace(/\.$/, '');
    this.isModalHost = hostLower.endsWith('.modal.run') || hostLower.endsWith('.modal.direct');
    this.modalProxyKey = String(cfg.modal_proxy_key || '').trim();
    this.modalProxySecret = String(cfg.modal_proxy_secret || '').trim();
    // Do not serialize independent books/chapters behind a global file lock unless explicitly opted in.
    const explicitLock = String(cfg.lock_file || '').trim();
    this.lockPath =
      this.transport === 'direct' && explicitLock && explicitLock !== DEFAULT_LOCK_FILE
        ? expandHome(explicitLock)
        : null;
  }

  private captureCookies(headers: Headers): void {
    const getSetCookie = (headers as unknown as { getSetCookie?: () => string[] }).getSetCookie;
    const rawList = typeof getSetCookie === 'function'
      ? getSetCookie.call(headers)
      : headers.get('set-cookie')
        ? [headers.get('set-cookie')!]
        : [];
    for (const raw of rawList) {
      const pair = raw.split(';', 1)[0]?.trim();
      if (!pair) continue;
      const eq = pair.indexOf('=');
      if (eq > 0) {
        this.cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
      }
    }
  }

  private buildCookieHeader(): string | null {
    if (this.cookies.size === 0) return null;
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  async requestJson(
    method: string,
    path: string,
    options?: {
      body?: Record<string, unknown>;
      timeoutSec?: number;
      requireAuth?: boolean;
      extraHeaders?: Record<string, string>;
      useLock?: boolean;
      allow404?: boolean;
    },
  ): Promise<{ status: number; data: Record<string, unknown> }> {
    const timeoutSec = options?.timeoutSec ?? 210;
    const requireAuth = options?.requireAuth ?? true;
    const allow404 = options?.allow404 ?? false;

    const initialUrl = `${this.baseUrl}${path}`;
    const baseHeaders: Record<string, string> = {
      Accept: 'application/json',
      'User-Agent': 'inkwash-cli/2.0',
    };
    let payloadStr: string | undefined;
    if (options?.body !== undefined) {
      payloadStr = JSON.stringify(options.body);
      baseHeaders['Content-Type'] = 'application/json';
    }
    if (this.secretKey) {
      baseHeaders.Authorization = `Bearer ${this.secretKey}`;
    } else if (this.transport === 'direct' && requireAuth) {
      throw new Error(
        'direct 模式下未检测到 API Key；请在 config.json 配置 api_key_file 或设置 INKWASH_API_KEY。',
      );
    }
    if (
      this.transport === 'direct' &&
      this.isModalHost &&
      this.modalProxyKey &&
      this.modalProxySecret
    ) {
      baseHeaders['Modal-Key'] = this.modalProxyKey;
      baseHeaders['Modal-Secret'] = this.modalProxySecret;
    }
    const modelId = String(this.cfg.model_id || '').trim();
    if (modelId) baseHeaders['X-Inkwash-Model'] = modelId;
    const cookieHdr = this.buildCookieHeader();
    if (cookieHdr) baseHeaders.Cookie = cookieHdr;
    if (options?.extraHeaders) {
      Object.assign(baseHeaders, options.extraHeaders);
    }

    return withAdvisoryLock(options?.useLock ? this.lockPath : null, async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), Math.max(1000, timeoutSec * 1000));
      try {
        let curUrl = initialUrl;
        let curMethod = method;
        let curBody = payloadStr;
        let curHeaders = { ...baseHeaders };
        let resp: Response | null = null;

        for (let hop = 0; hop < 5; hop += 1) {
          resp = await fetch(curUrl, {
            method: curMethod,
            headers: curHeaders,
            body: curMethod === 'GET' || curMethod === 'HEAD' ? undefined : curBody,
            redirect: 'manual',
            signal: controller.signal,
          });
          this.captureCookies(resp.headers);
          if (resp.status >= 300 && resp.status < 400 && resp.headers.get('location')) {
            const loc = resp.headers.get('location')!;
            const resolved = new URL(loc, curUrl).toString();
            validateTransportUrl(resolved, this.allowInsecureHttp);
            if (normalizeOrigin(resolved) !== normalizeOrigin(curUrl)) {
              const nextHeaders: Record<string, string> = {};
              for (const [hk, hv] of Object.entries(curHeaders)) {
                if (!['authorization', 'cookie', 'modal-key', 'modal-secret'].includes(hk.toLowerCase())) {
                  nextHeaders[hk] = hv;
                }
              }
              curHeaders = nextHeaders;
            }
            if (resp.status === 301 || resp.status === 302 || resp.status === 303) {
              curMethod = 'GET';
              curBody = undefined;
              delete curHeaders['Content-Type'];
            }
            curUrl = resolved;
            continue;
          }
          break;
        }

        if (!resp) throw new Error(`无法连接 Inkwash 服务 (${path})`);
        const rawText = await resp.text();
        let parsed: Record<string, unknown> = {};
        if (rawText.trim()) {
          try {
            const maybe = JSON.parse(rawText) as unknown;
            parsed =
              maybe && typeof maybe === 'object' && !Array.isArray(maybe)
                ? (maybe as Record<string, unknown>)
                : { raw: maybe };
          } catch {
            parsed = {};
          }
        }

        if (resp.ok) return { status: resp.status, data: parsed };

        const safeBody = redactSecret(
          redactSecret(rawText.slice(0, 800), this.secretKey),
          this.modalProxySecret,
        );
        if (resp.status === 404 && allow404) {
          return { status: 404, data: Object.keys(parsed).length ? parsed : { error: safeBody } };
        }
        if (resp.status === 428 && this.transport === 'gateway') {
          return { status: 428, data: { error: safeBody, code: 'ANONYMOUS_SESSION_REQUIRED' } };
        }
        if (resp.status === 503) {
          const errCode = asText(parsed.code);
          if (errCode === 'ENGINE_WARMING' || parsed.state === 'warming') {
            let retryMs = typeof parsed.retryAfterMs === 'number' ? parsed.retryAfterMs : NaN;
            if (!Number.isFinite(retryMs)) {
              const raHdr = resp.headers.get('retry-after');
              retryMs = raHdr && /^\d+$/.test(raHdr) ? Number.parseInt(raHdr, 10) * 1000 : 3000;
            }
            return {
              status: 503,
              data: {
                code: 'ENGINE_WARMING',
                state: 'warming',
                retryAfterMs: Math.floor(retryMs),
                error: redactSecret(asText(parsed.error, safeBody), this.secretKey),
              },
            };
          }
          if (errCode === 'ENGINE_COOLDOWN' || parsed.state === 'cooldown_error') {
            const retryMs = parsed.retryAfterMs;
            const retryHint =
              typeof retryMs === 'number'
                ? `（约 ${Math.max(1, Math.round(retryMs / 1000))}s 后可重试）`
                : '';
            const msg = redactSecret(
              asText(parsed.error, '引擎健康检测失败，冷却退避中'),
              this.secretKey,
            );
            throw new Error(`引擎冷却退避中${retryHint}: ${msg}`);
          }
        }
        throw new Error(`HTTP ${resp.status} 调用 ${path} 失败: ${safeBody}`);
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          throw new Error(`调用 ${path} 超时 (${timeoutSec}s)`);
        }
        if (err instanceof TypeError) {
          throw new Error(
            `无法连接 Inkwash 服务 (${path}): ${redactSecret(err.message, this.secretKey)}`,
          );
        }
        throw err;
      } finally {
        clearTimeout(timer);
      }
    });
  }

  private async probeHealth(asyncProbe = false): Promise<HealthResponse> {
    const timeoutSec = this.cfg.timeouts_sec?.health ?? 210;
    const qs = asyncProbe ? '?async=true' : '';
    if (this.transport === 'gateway') {
      const { data } = await this.requestJson('GET', `/api/inkwash/health${qs}`, {
        timeoutSec,
        requireAuth: false,
      });
      return data as unknown as HealthResponse;
    }
    let { status, data } = await this.requestJson('GET', `/health${qs}`, {
      timeoutSec,
      requireAuth: false,
      allow404: true,
    });
    if (status === 404) {
      ({ status, data } = await this.requestJson('GET', `/v1/health${qs}`, {
        timeoutSec,
        requireAuth: true,
      }));
    }
    if (status === 503 && data.code === 'ENGINE_WARMING') {
      return {
        ok: true,
        status: 'initializing',
        state: 'warming',
        retryAfterMs: typeof data.retryAfterMs === 'number' ? data.retryAfterMs : 3000,
      };
    }
    const rawStatus = asText(data.status, 'unknown');
    const isReady = rawStatus === 'ok' || rawStatus === 'ready' || data.state === 'warm';
    const service =
      data.service && typeof data.service === 'object'
        ? (data.service as Record<string, unknown>)
        : Object.fromEntries(
            ['version', 'run_name', 'rewriter', 'detector', 'gpu', 'boot_sec']
              .filter((k) => data[k] !== undefined && data[k] !== null)
              .map((k) => [k, data[k]]),
          );
    return {
      ok: Boolean(data.ok) || isReady,
      status: isReady ? 'ready' : rawStatus,
      service,
      ...(typeof data.state === 'string' ? { state: data.state } : {}),
      ...(typeof data.retryAfterMs === 'number' ? { retryAfterMs: data.retryAfterMs } : {}),
      ...(typeof data.warmExpiresAt === 'number' ? { warmExpiresAt: data.warmExpiresAt } : {}),
      ...(typeof data.cached === 'boolean' ? { cached: data.cached } : {}),
    };
  }

  private async waitForEngineReady(maxWaitSec: number, initialRetryAfterMs = 3000): Promise<void> {
    const deadline = Date.now() + Math.max(1, maxWaitSec) * 1000;
    let waitMs = Math.max(20, Math.min(initialRetryAfterMs || 3000, 10000));
    process.stderr.write(
      `[inkwash] 引擎冷却唤醒中，等待健康检测就绪（最长等待 ${Math.floor(maxWaitSec)}s）...\n`,
    );
    while (true) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error('等待引擎冷却唤醒超时，请稍后重试或运行 health 检查节点状态。');
      }
      await sleep(Math.min(waitMs, remaining));
      const probe = await this.probeHealth(true);
      if (probe.state === 'warm' || probe.status === 'ready' || probe.status === 'ok') {
        return;
      }
      if (typeof probe.retryAfterMs === 'number' && probe.retryAfterMs > 0) {
        waitMs = Math.max(20, Math.min(probe.retryAfterMs, 10000));
      }
    }
  }

  private async requestWithWarmupRetry(
    method: string,
    path: string,
    options?: {
      body?: Record<string, unknown>;
      timeoutSec?: number;
      requireAuth?: boolean;
      useLock?: boolean;
      maxWarmupRetries?: number;
    },
  ): Promise<{ status: number; data: Record<string, unknown> }> {
    const maxRetries = options?.maxWarmupRetries ?? 2;
    const maxWaitSec = this.cfg.timeouts_sec?.health ?? 210;
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      const res = await this.requestJson(method, path, options);
      if (res.status === 503 && res.data.code === 'ENGINE_WARMING') {
        if (attempt >= maxRetries) {
          throw new Error(
            `引擎仍在唤醒中，已达最大重试次数: ${asText(res.data.error, 'ENGINE_WARMING')}`,
          );
        }
        const retryMs = typeof res.data.retryAfterMs === 'number' ? res.data.retryAfterMs : 3000;
        await this.waitForEngineReady(maxWaitSec, retryMs);
        continue;
      }
      return res;
    }
    throw new Error(`调用 ${path} 失败：超过最大唤醒重试次数`);
  }

  async health(): Promise<HealthResponse> {
    return this.probeHealth(false);
  }

  async scan(text: string): Promise<RawScanResponse> {
    const timeoutSec = this.cfg.timeouts_sec?.scan ?? 210;
    const sp = this.cfg.scan_params;
    const payload = {
      text,
      include_windows: sp?.include_windows ?? true,
      include_paragraphs: sp?.include_paragraphs ?? true,
      window_chars: sp?.window_chars ?? 265,
      top_k_paragraphs: sp?.top_k_paragraphs ?? 12,
      temp: sp?.temp ?? 0.9,
    };
    if (this.transport === 'gateway') {
      const { data } = await this.requestWithWarmupRetry('POST', '/api/inkwash/scan', {
        body: payload,
        timeoutSec,
        requireAuth: false,
      });
      return (data.data ?? data) as unknown as RawScanResponse;
    }
    const { data } = await this.requestWithWarmupRetry('POST', '/v1/jev/scan', {
      body: payload,
      timeoutSec,
      useLock: true,
    });
    return data as unknown as RawScanResponse;
  }

  async surgicalBatch(
    items: Array<Record<string, unknown>>,
    aggressive = true,
  ): Promise<RawSurgicalBatchResponse> {
    const timeoutSec = this.cfg.timeouts_sec?.surgical ?? 240;
    const levelCfg = this.cfg.target_levels?.[this.cfg.target_level ?? 'balanced'];
    const rwCfg = this.cfg.rewrite_params;
    const payload = {
      items,
      temperature: levelCfg?.surgical_temperature ?? 0.78,
      top_p: rwCfg?.top_p ?? 0.92,
      min_p: rwCfg?.min_p ?? 0.01,
      repetition_penalty: rwCfg?.repetition_penalty ?? 1.04,
      best_of: levelCfg?.surgical_best_of ?? 4,
      aggressive,
      return_jev_scores: true,
    };
    if (this.transport === 'gateway') {
      const { data } = await this.requestWithWarmupRetry('POST', '/api/inkwash/surgical-batch', {
        body: payload,
        timeoutSec,
        requireAuth: false,
      });
      return (data.data ?? data) as unknown as RawSurgicalBatchResponse;
    }
    const { data } = await this.requestWithWarmupRetry('POST', '/v1/rewrite/surgical-batch', {
      body: payload,
      timeoutSec,
      useLock: true,
    });
    return data as unknown as RawSurgicalBatchResponse;
  }

  async rewrite(
    text: string,
    options?: {
      prevContext?: string;
      lockedFacts?: string[];
      fidelityMode?: FidelityMode;
      lora2GateMode?: Lora2GateMode;
      registerHint?: string;
      advisoryNotes?: string;
      surgicalMaxRounds?: number;
    },
  ): Promise<RawRewriteResponse> {
    const timeoutSec = this.cfg.timeouts_sec?.rewrite ?? 480;
    const levelCfg = this.cfg.target_levels?.[this.cfg.target_level ?? 'balanced'];
    const rwCfg = this.cfg.rewrite_params;
    const payload: Record<string, unknown> = {
      text,
      prev_context: options?.prevContext ?? '',
      chunk_chars: rwCfg?.chunk_chars ?? 650,
      temperature: levelCfg?.temperature ?? 0.78,
      top_p: rwCfg?.top_p ?? 0.92,
      min_p: rwCfg?.min_p ?? 0.01,
      repetition_penalty: rwCfg?.repetition_penalty ?? 1.04,
      pass1_best_of: rwCfg?.pass1_best_of ?? 3,
      pass2_mode: rwCfg?.pass2_mode ?? 'sliding',
      surgical_second_pass: rwCfg?.surgical_second_pass ?? true,
      surgical_sliding_window: rwCfg?.surgical_sliding_window ?? true,
      surgical_threshold: levelCfg?.surgical_threshold ?? 0.35,
      surgical_temperature: levelCfg?.surgical_temperature ?? 0.78,
      surgical_max_rounds: options?.surgicalMaxRounds ?? levelCfg?.surgical_max_rounds ?? 4,
      surgical_best_of: levelCfg?.surgical_best_of ?? 4,
      surgical_max_blocks: rwCfg?.surgical_max_blocks ?? 16,
      max_elapsed_sec: rwCfg?.max_elapsed_sec ?? 300,
      coalesce_micro_paragraphs: rwCfg?.coalesce_micro_paragraphs ?? false,
      return_jev_scores: true,
      preserve_frontmatter: false,
    };
    const effFidelity = options?.fidelityMode ?? rwCfg?.fidelity_mode;
    if (effFidelity === 'preserve' || effFidelity === 'reconstruct') {
      payload.fidelity_mode = effFidelity;
    }
    const effLora2 = options?.lora2GateMode ?? rwCfg?.lora2_gate_mode;
    if (effLora2 === 'audit_only' || effLora2 === 'soft' || effLora2 === 'hard') {
      payload.lora2_gate_mode = effLora2;
    }
    const cleanRegisterHint = options?.registerHint?.trim();
    if (cleanRegisterHint) {
      payload.register_hint = cleanRegisterHint;
    }
    const cleanAdvisoryNotes = options?.advisoryNotes?.trim().slice(0, 1200);
    if (cleanAdvisoryNotes) {
      payload.advisory_notes = cleanAdvisoryNotes;
    }
    if (options?.lockedFacts?.length) {
      const clean = [
        ...new Set(
          options.lockedFacts.map((s) => s.trim()).filter((s) => s.length >= 2 && s.length <= 16),
        ),
      ].slice(0, 32);
      if (clean.length) payload.locked_facts = clean;
    }

    if (this.transport === 'gateway') {
      const first = await this.requestWithWarmupRetry(
        'POST',
        '/api/inkwash/jobs/rewrite',
        { body: payload, timeoutSec: 30, requireAuth: false },
      );
      let job = first.data;
      if (first.status === 428) {
        ({ data: job } = await this.requestWithWarmupRetry('POST', '/api/inkwash/jobs/rewrite', {
          body: payload,
          timeoutSec: 30,
          requireAuth: false,
        }));
      }
      const jobId = typeof job.jobId === 'string' ? job.jobId.trim() : '';
      if (!jobId) {
        throw new Error(`Gateway 未返回有效 jobId: ${JSON.stringify(job)}`);
      }
      const safeJobId = encodeURIComponent(jobId);
      const deadline = Date.now() + timeoutSec * 1000;
      let pollDelayMs = 400;
      while (Date.now() < deadline) {
        const { data: polled } = await this.requestJson('GET', `/api/inkwash/jobs/${safeJobId}`, {
          timeoutSec: 30,
          requireAuth: false,
        });
        if (polled.status === 'completed' && polled.result && typeof polled.result === 'object') {
          return polled.result as unknown as RawRewriteResponse;
        }
        if (polled.status === 'failed' || polled.status === 'cancelled') {
          throw new Error(`Gateway 改写任务失败: ${asText(polled.error)}`);
        }
        await sleep(pollDelayMs);
        pollDelayMs = Math.min(1500, Math.round(pollDelayMs * 1.35));
      }
      throw new Error('Gateway 整章改写轮询超时');
    }

    const { data } = await this.requestWithWarmupRetry('POST', '/v1/rewrite', {
      body: payload,
      timeoutSec,
      useLock: true,
    });
    return data as unknown as RawRewriteResponse;
  }
}
