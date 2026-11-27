import { afterEach, describe, expect, it, vi } from 'vitest';
import { GatewaySurgicalBatchRequestSchema, GatewaySurgicalRequestSchema } from '@deai-studio/core';
import { loadGatewayConfig } from '../config.js';
import { SerialTaskQueue } from './task-queue.js';
import { DeaiUpstreamClient, type UpstreamLogger } from './upstream.js';

function upstreamConfig() {
  return loadGatewayConfig({
    NODE_ENV: 'test',
    DEAI_UPSTREAM_BASE_URL: 'https://upstream.example.test',
    DEAI_API_KEY: 'test-key',
    DEAI_SCAN_TIMEOUT_MS: '15000',
    DEAI_SURGICAL_TIMEOUT_MS: '75000',
  }).deai;
}

afterEach(() => vi.restoreAllMocks());

describe('upstream task boundaries', () => {
  it('redacts exact short-key values while preserving protocol fields and other text', async () => {
    const upstream = new DeaiUpstreamClient(
      { ...upstreamConfig(), apiKey: 'sk' },
      new SerialTaskQueue(8),
      () =>
        Promise.resolve(
          new Response(JSON.stringify({ task: 'ask for sketches', echoed_key: 'sk' })),
        ),
    );
    const payload = GatewaySurgicalRequestSchema.parse({
      text: '这是一段用于检验短密钥只在完整值相同时被遮盖的中文正文。',
    });
    expect((await upstream.surgical('short-secret', payload)).data).toEqual({
      task: 'ask for sketches',
      echoed_key: '[REDACTED]',
    });
  });

  it('preserves numeric JSON values that happen to equal a numeric API key', async () => {
    const upstream = new DeaiUpstreamClient(
      { ...upstreamConfig(), apiKey: '1234567' },
      new SerialTaskQueue(8),
      () => Promise.resolve(new Response(JSON.stringify({ score: 1234567, text: '1234567' }))),
    );
    const payload = GatewaySurgicalRequestSchema.parse({
      text: '这是一段用于检验数字密钥不会损坏响应结构的中文正文。',
    });
    expect((await upstream.surgical('numeric-secret', payload)).data).toEqual({
      score: 1234567,
      text: '[REDACTED]',
    });
  });

  it('redacts JSON-escaped API keys in nested response strings and property names', async () => {
    const secret = 'key"with\\escapes';
    const upstream = new DeaiUpstreamClient(
      { ...upstreamConfig(), apiKey: secret },
      new SerialTaskQueue(8),
      () =>
        Promise.resolve(
          new Response(JSON.stringify({ [secret]: [{ text: `echo ${secret}`, score: 0.5 }] })),
        ),
    );
    const payload = GatewaySurgicalRequestSchema.parse({
      text: '这是一段用于检验转义后的密钥不会通过成功响应泄露的正文。',
    });
    expect((await upstream.surgical('escaped-secret', payload)).data).toEqual({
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
    const upstream = new DeaiUpstreamClient(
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
      'De-AI service returned non-OK status',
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
    const upstream = new DeaiUpstreamClient(upstreamConfig(), queue, fetchMock);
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

  it('uses the independent surgical timeout for both individual and batch requests', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    const fetchMock = vi.fn(() =>
      Promise.resolve(new Response(JSON.stringify({ results: [], count: 0 }))),
    );
    const upstream = new DeaiUpstreamClient(upstreamConfig(), new SerialTaskQueue(8), fetchMock);
    const text = '这是一段用于检验精修单独超时配置的中文正文内容。';
    await upstream.surgical('single', GatewaySurgicalRequestSchema.parse({ text }));
    await upstream.surgicalBatch(
      'batch',
      GatewaySurgicalBatchRequestSchema.parse({ items: [{ text }] }),
    );
    expect(timeout.mock.calls.map(([milliseconds]) => milliseconds)).toEqual([75000, 75000]);
  });

  it('classifies failures while reading the response body as transport errors', async () => {
    const response = new Response('body');
    vi.spyOn(response, 'text').mockRejectedValue(new TypeError('connection reset'));
    const upstream = new DeaiUpstreamClient(upstreamConfig(), new SerialTaskQueue(8), () =>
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
});
