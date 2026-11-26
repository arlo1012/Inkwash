import { afterEach, describe, expect, it, vi } from 'vitest';
import { GatewaySurgicalBatchRequestSchema, GatewaySurgicalRequestSchema } from '@deai-studio/core';
import { loadGatewayConfig } from '../config.js';
import { SerialTaskQueue } from './task-queue.js';
import { DeaiUpstreamClient } from './upstream.js';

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
