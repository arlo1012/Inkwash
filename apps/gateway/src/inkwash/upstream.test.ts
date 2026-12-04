import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  INKWASH_TARGET_LEVELS,
  GatewayRewriteJobRequestSchema,
  GatewaySurgicalBatchRequestSchema,
  GatewaySurgicalRequestSchema,
} from '@inkwash/core';
import { loadGatewayConfig } from '../config.js';
import { SerialTaskQueue } from './task-queue.js';
import { InkwashUpstreamClient, redactJson, type UpstreamLogger } from './upstream.js';

function upstreamConfig() {
  return loadGatewayConfig({
    NODE_ENV: 'test',
    INKWASH_UPSTREAM_BASE_URL: 'https://upstream.example.test',
    INKWASH_API_KEY: 'test-key',
    INKWASH_SCAN_TIMEOUT_MS: '15000',
    INKWASH_SURGICAL_TIMEOUT_MS: '75000',
  }).inkwash;
}

afterEach(() => vi.restoreAllMocks());

describe('upstream task boundaries', () => {
  it('redacts exact short-key values while preserving protocol fields and other text', async () => {
    const upstream = new InkwashUpstreamClient(
      { ...upstreamConfig(), apiKey: 'sk' },
      new SerialTaskQueue(8),
      () =>
        Promise.resolve(
          new Response(
            JSON.stringify({ rewritten_text: 'sk', elapsed_sec: 1.5, extra: 'ask for sketches' }),
          ),
        ),
    );
    const payload = GatewaySurgicalRequestSchema.parse({
      text: '这是一段用于检验短密钥只在完整值相同时被遮盖的中文正文。',
    });
    expect((await upstream.surgical('short-secret', payload)).data).toEqual({
      rewritten_text: '[REDACTED]',
      elapsed_sec: 1.5,
    });
    expect(redactJson({ task: 'ask for sketches', echoed_key: 'sk' }, 'sk')).toEqual({
      task: 'ask for sketches',
      echoed_key: '[REDACTED]',
    });
  });

  it('preserves numeric JSON values that happen to equal a numeric API key', async () => {
    const upstream = new InkwashUpstreamClient(
      { ...upstreamConfig(), apiKey: '1234567' },
      new SerialTaskQueue(8),
      () =>
        Promise.resolve(
          new Response(JSON.stringify({ elapsed_sec: 1234567, rewritten_text: '1234567' })),
        ),
    );
    const payload = GatewaySurgicalRequestSchema.parse({
      text: '这是一段用于检验数字密钥不会损坏响应结构的中文正文。',
    });
    expect((await upstream.surgical('numeric-secret', payload)).data).toEqual({
      elapsed_sec: 1234567,
      rewritten_text: '[REDACTED]',
    });
  });

  it('redacts JSON-escaped API keys in nested response strings and property names', async () => {
    const secret = 'key"with\\escapes';
    const upstream = new InkwashUpstreamClient(
      { ...upstreamConfig(), apiKey: secret },
      new SerialTaskQueue(8),
      () =>
        Promise.resolve(
          new Response(JSON.stringify({ rewritten_text: `echo ${secret}`, char_similarity: 0.5 })),
        ),
    );
    const payload = GatewaySurgicalRequestSchema.parse({
      text: '这是一段用于检验转义后的密钥不会通过成功响应泄露的正文。',
    });
    expect((await upstream.surgical('escaped-secret', payload)).data).toEqual({
      rewritten_text: 'echo [REDACTED]',
      char_similarity: 0.5,
    });
    expect(redactJson({ [secret]: [{ text: `echo ${secret}`, score: 0.5 }] }, secret)).toEqual({
      '[REDACTED]': [{ text: 'echo [REDACTED]', score: 0.5 }],
    });
  });

  it('releases upstream error bodies without reading manuscript or credentials into logs', async () => {
    const secret = 'key"with\\escapes';
    const warn = vi.fn<UpstreamLogger['warn']>();
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(JSON.stringify({ error: secret, text: 'private manuscript' })),
        );
      },
      cancel,
    });
    const upstream = new InkwashUpstreamClient(
      { ...upstreamConfig(), apiKey: secret },
      new SerialTaskQueue(8),
      () => Promise.resolve(new Response(body, { status: 500 })),
      { warn },
    );
    const payload = GatewaySurgicalRequestSchema.parse({
      text: '这是一段用于检验转义后的密钥不会通过错误日志泄露的正文。',
    });
    await expect(upstream.surgical('escaped-error', payload)).rejects.toMatchObject({
      code: 'SERVICE_ERROR',
    });
    expect(cancel).toHaveBeenCalledOnce();
    const elapsedMs = warn.mock.calls[0]?.[0].elapsedMs;
    expect(elapsedMs).toBeTypeOf('number');
    expect(warn).toHaveBeenCalledWith(
      { path: '/v1/rewrite/surgical', status: 500, elapsedMs },
      'Inkwash service returned non-OK status',
    );
  });

  it('shares one scheduled health prewarm and applies the actual upstream budget', async () => {
    let finish!: (response: Response) => void;
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    );
    const queue = new SerialTaskQueue(8, { globalRequestsPerMinute: 1 });
    const upstream = new InkwashUpstreamClient(upstreamConfig(), queue, fetchMock);
    const results = await Promise.all([
      upstream.health(true, 'alice'),
      upstream.health(true, 'bob'),
    ]);
    expect(results.every((result) => result.status === 'initializing')).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const ready = upstream.health(false, 'charlie');
    finish(new Response(JSON.stringify({ status: 'ok' })));
    expect(await ready).toMatchObject({ ok: true, status: 'ready' });
    await expect(upstream.health(true, 'alice')).rejects.toMatchObject({
      code: 'GLOBAL_BUDGET_EXCEEDED',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('exposes only whitelisted non-sensitive service metadata from /health', async () => {
    const upstream = new InkwashUpstreamClient(upstreamConfig(), new SerialTaskQueue(8), () =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            status: 'ok',
            version: 'test-ver',
            run_name: 'test-run',
            rewriter: 'test-rewriter',
            detector: 'test-detector',
            gpu: 'GPU-0',
            secret_debug: 'should-be-stripped',
          }),
        ),
      ),
    );
    const res = await upstream.health(false, 'alice');
    expect(res).toEqual({
      ok: true,
      status: 'ready',
      configured: true,
      service: {
        version: 'test-ver',
        runName: 'test-run',
        rewriter: 'test-rewriter',
        detector: 'test-detector',
      },
    });
  });

  it('uses the independent surgical timeout for both individual and batch requests', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    const fetchMock = vi.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify({ rewritten_text: 'ok', results: [], count: 0 })),
      ),
    );
    const upstream = new InkwashUpstreamClient(upstreamConfig(), new SerialTaskQueue(8), fetchMock);
    const text = '这是一段用于检验精修单独超时配置的中文正文内容。';
    await upstream.surgical('single', GatewaySurgicalRequestSchema.parse({ text }));
    await upstream.surgicalBatch(
      'batch',
      GatewaySurgicalBatchRequestSchema.parse({ items: [{ text }] }),
    );
    expect(timeout.mock.calls.map(([milliseconds]) => milliseconds)).toEqual([75000, 75000]);
  });

  it('forwards optional source_reference and repair_notes on surgical and surgical-batch without breaking omitted payloads', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const fetchMock = vi.fn((_url: string | URL | Request, init?: RequestInit) => {
      const rawBody = typeof init?.body === 'string' ? init.body : '{}';
      bodies.push(JSON.parse(rawBody) as Record<string, unknown>);
      return Promise.resolve(
        new Response(JSON.stringify({ rewritten_text: '改后段落正文。', results: [], count: 0 })),
      );
    });
    const upstream = new InkwashUpstreamClient(upstreamConfig(), new SerialTaskQueue(8), fetchMock);
    const text = '23:45，赵铭在酒里下了药，陈默推门进来，心里其实不想死。';

    await upstream.surgical(
      'single-ref',
      GatewaySurgicalRequestSchema.parse({
        text,
        source_reference: text,
        repair_notes: '锁定 23:45 与赵铭',
      }),
    );
    await upstream.surgicalBatch(
      'batch-ref',
      GatewaySurgicalBatchRequestSchema.parse({
        items: [{ text, source_reference: text, repair_notes: '保留因果与 503,420.50' }, { text }],
      }),
    );

    expect(bodies[0]?.source_reference).toBe(text);
    expect(bodies[0]?.repair_notes).toBe('锁定 23:45 与赵铭');
    const batchItems = bodies[1]?.items as Array<Record<string, unknown>>;
    expect(batchItems[0]?.source_reference).toBe(text);
    expect(batchItems[0]?.repair_notes).toBe('保留因果与 503,420.50');
    expect('source_reference' in (batchItems[1] ?? {})).toBe(false);
    expect('repair_notes' in (batchItems[1] ?? {})).toBe(false);
  });

  it('classifies failures while reading the response body as transport errors', async () => {
    const response = new Response('body');
    vi.spyOn(response, 'text').mockRejectedValue(new TypeError('connection reset'));
    const upstream = new InkwashUpstreamClient(upstreamConfig(), new SerialTaskQueue(8), () =>
      Promise.resolve(response),
    );
    const payload = GatewaySurgicalRequestSchema.parse({
      text: '这是一段用于检验读取响应中断错误的中文正文。',
    });
    await expect(upstream.surgical('body-error', payload)).rejects.toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
      status: 502,
    });
  });

  it('follows same-origin 303 See Other keepalive redirects with GET and drops request body', async () => {
    const calls: Array<{ url: string; method?: string; hasBody: boolean; hasAuth: boolean }> = [];
    const fetchMock = vi.fn((input: string | URL | Request, init?: RequestInit) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({
        url,
        method: init?.method,
        hasBody: init?.body !== undefined,
        hasAuth: Boolean(headers.Authorization),
      });
      if (calls.length === 1) {
        return Promise.resolve(
          new Response(null, {
            status: 303,
            headers: {
              location: 'https://upstream.example.test/v1/rewrite?_call_id=fc-123',
            },
          }),
        );
      }
      return Promise.resolve(
        Response.json({
          rewritten_text: '这是经过长耗时 303 重定向后成功返回的整章改写正文。',
        }),
      );
    }) as unknown as typeof fetch;

    const upstream = new InkwashUpstreamClient(upstreamConfig(), new SerialTaskQueue(8), fetchMock);
    const res = await upstream.rewrite(
      'job-303',
      GatewayRewriteJobRequestSchema.parse({
        text: '这是一段需要超过 150 秒处理的测试中文小说正文内容。',
      }),
    );
    expect(res.data.rewritten_text).toContain('成功返回');
    expect(calls).toEqual([
      {
        url: 'https://upstream.example.test/v1/rewrite',
        method: 'POST',
        hasBody: true,
        hasAuth: true,
      },
      {
        url: 'https://upstream.example.test/v1/rewrite?_call_id=fc-123',
        method: 'GET',
        hasBody: false,
        hasAuth: true,
      },
    ]);
  });

  it('blocks cross-origin 303 redirects to prevent SSRF and credential leaks', async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve(
        new Response(null, {
          status: 303,
          headers: { location: 'https://evil.example.net/steal' },
        }),
      ),
    ) as unknown as typeof fetch;
    const upstream = new InkwashUpstreamClient(upstreamConfig(), new SerialTaskQueue(8), fetchMock);
    const payload = GatewaySurgicalRequestSchema.parse({
      text: '这是一段用于检验跨源重定向拦截的中文正文。',
    });
    await expect(upstream.surgical('cross-origin-303', payload)).rejects.toMatchObject({
      code: 'UPSTREAM_REDIRECT_BLOCKED',
      status: 502,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('keeps INKWASH_TARGET_LEVELS in 1:1 parity with skills/inkwash/config/defaults.json', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const defaultsPath = resolve(here, '../../../../skills/inkwash/config/defaults.json');
    const skillDefaults = JSON.parse(readFileSync(defaultsPath, 'utf-8')) as {
      inkwash_mode: string;
      target_levels: Record<string, Record<string, unknown>>;
    };
    expect(skillDefaults.inkwash_mode).toBe('engine-auto');
    for (const [level, preset] of Object.entries(INKWASH_TARGET_LEVELS)) {
      const skillPreset = skillDefaults.target_levels[level]!;
      expect(skillPreset).toBeDefined();
      expect(skillPreset.skip_threshold_segment).toBe(preset.thresholds.skipThresholdSegment);
      expect(skillPreset.skip_threshold_window_max).toBe(preset.thresholds.skipThresholdWindowMax);
      expect(skillPreset.target_window_pass_rate).toBe(preset.thresholds.targetWindowPassRate);
      if (preset.thresholds.surgicalThreshold !== undefined) {
        expect(skillPreset.surgical_threshold).toBe(preset.thresholds.surgicalThreshold);
        expect(skillPreset.surgical_max_rounds).toBe(preset.thresholds.surgicalMaxRounds);
        expect(skillPreset.surgical_best_of).toBe(preset.thresholds.surgicalBestOf);
      }
    }
  });

  it('attaches Modal-Key and Modal-Secret only to Modal endpoints (including /health and 303 hops) and redacts them', async () => {
    const seen: Array<{ url: string; headers: Record<string, string> }> = [];
    const fetchMock = vi.fn((input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const headers = (init?.headers ?? {}) as Record<string, string>;
      seen.push({ url, headers });
      if (url.endsWith('/health')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({ status: 'ok', echo: 'ws-modal-secret-999', version: '2.3.3' }),
            { status: 200 },
          ),
        );
      }
      if (url.endsWith('/v1/jev/scan')) {
        return Promise.resolve(
          new Response(null, { status: 303, headers: { location: '/v1/jev/scan-result' } }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ chars: 12, segment_ai_prob: 0.12 }), { status: 200 }),
      );
    }) as unknown as typeof fetch;

    const modalClient = new InkwashUpstreamClient(
      {
        upstreamBaseUrl: 'https://demo--inkwash-v2-service-web.us-east.modal.run',
        defaultModelId: 'default',
        defaultModelName: '默认',
        seedModels: [],
        apiKey: 'app-bearer-key',
        modalProxyKey: 'wk-modal-key-123',
        modalProxySecret: 'ws-modal-secret-999',
        modalProxyAuthHosts: new Set(),
        modelKeysDir: '/tmp',
        allowedUpstreamHosts: new Set(),
        scanTimeoutMs: 10000,
        rewriteTimeoutMs: 10000,
        surgicalTimeoutMs: 10000,
        maxQueueDepth: 4,
        globalMaxConcurrent: 2,
        actorMaxConcurrent: 2,
        actorMaxQueued: 2,
        globalRequestsPerMinute: 60,
        warmTtlSec: 300,
        healthCooldownSec: 20,
      },
      new SerialTaskQueue(4),
      fetchMock,
    );

    const health = await modalClient.probeHealth('/health');
    expect(health.ok).toBe(true);
    await modalClient.scan('t1', {
      text: '这是一段用来测试 Modal 边缘代理鉴权的中文正文。',
      include_windows: true,
      include_paragraphs: false,
      window_chars: 265,
      top_k_paragraphs: 5,
      temp: 0.9,
    });

    expect(seen).toHaveLength(3);
    // GET /health MUST carry Modal-Key and Modal-Secret even without Bearer auth
    expect(seen[0]?.headers['Modal-Key']).toBe('wk-modal-key-123');
    expect(seen[0]?.headers['Modal-Secret']).toBe('ws-modal-secret-999');
    expect(seen[0]?.headers.Authorization).toBeUndefined();
    // POST /v1/jev/scan and same-origin 303 follow-up both carry Modal-Key + Modal-Secret + Bearer
    expect(seen[1]?.headers['Modal-Key']).toBe('wk-modal-key-123');
    expect(seen[1]?.headers.Authorization).toBe('Bearer app-bearer-key');
    expect(seen[2]?.headers['Modal-Key']).toBe('wk-modal-key-123');
    expect(seen[2]?.headers['Modal-Secret']).toBe('ws-modal-secret-999');

    // Non-Modal host MUST NOT receive Modal-Key or Modal-Secret
    const otherSeen: Array<Record<string, string>> = [];
    const otherFetch = vi.fn((_input: string | URL | Request, init?: RequestInit) => {
      otherSeen.push((init?.headers ?? {}) as Record<string, string>);
      return Promise.resolve(new Response(JSON.stringify({ status: 'ok' }), { status: 200 }));
    }) as unknown as typeof fetch;
    const nonModalClient = new InkwashUpstreamClient(
      {
        upstreamBaseUrl: 'https://selfhosted-vllm.example.com',
        defaultModelId: 'default',
        defaultModelName: '默认',
        seedModels: [],
        apiKey: 'app-bearer-key',
        modalProxyKey: 'wk-modal-key-123',
        modalProxySecret: 'ws-modal-secret-999',
        modalProxyAuthHosts: new Set(),
        modelKeysDir: '/tmp',
        allowedUpstreamHosts: new Set(),
        scanTimeoutMs: 10000,
        rewriteTimeoutMs: 10000,
        surgicalTimeoutMs: 10000,
        maxQueueDepth: 4,
        globalMaxConcurrent: 2,
        actorMaxConcurrent: 2,
        actorMaxQueued: 2,
        globalRequestsPerMinute: 60,
        warmTtlSec: 300,
        healthCooldownSec: 20,
      },
      new SerialTaskQueue(4),
      otherFetch,
    );
    await nonModalClient.probeHealth('/health');
    expect(otherSeen[0]?.['Modal-Key']).toBeUndefined();
    expect(otherSeen[0]?.['Modal-Secret']).toBeUndefined();
  });
});
