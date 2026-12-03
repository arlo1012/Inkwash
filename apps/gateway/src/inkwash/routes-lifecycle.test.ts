import { describe, expect, it, vi } from 'vitest';
import { buildGatewayApp } from '../app.js';
import { loadGatewayConfig } from '../config.js';

const text = '这是一段用于检验匿名任务创建取消和所有权的中文正文内容。';
const config = () =>
  loadGatewayConfig({
    NODE_ENV: 'test',
    PUBLIC_BASE_URL: 'https://studio.example.test',
    AUTH_REQUIRED: 'false',
    DEFAULT_BILLING_ENABLED: 'false',
    SESSION_SECRET: '0123456789abcdef0123456789abcdef',
    INKWASH_UPSTREAM_BASE_URL: 'https://upstream.example.test',
    INKWASH_API_KEY: 'secret',
    INKWASH_WARM_TTL_SEC: '0',
  });

const rewriteResponse = () =>
  new Response(
    JSON.stringify({
      rewritten_text: '改写完成的自然中文正文段落内容测试。',
      n_chunks: 1,
      char_similarity: 0.62,
      jev_before: { chars: 22, segment_ai_prob: 0.87 },
      jev_after: { chars: 18, segment_ai_prob: 0.04 },
    }),
  );

describe('anonymous rewrite operation ownership', () => {
  it('creates no work until the anonymous cookie is established, and rejects forged ownership', async () => {
    const inkwashFetch = vi.fn(() => Promise.resolve(rewriteResponse())) as unknown as typeof fetch;
    const app = await buildGatewayApp({ config: config(), inkwashFetch, logger: false });
    const first = await app.inject({
      method: 'POST',
      url: '/api/inkwash/jobs/rewrite',
      payload: { text },
      headers: { 'x-client-op-id': 'operation_123' },
    });
    expect(first.statusCode).toBe(428);
    expect(first.json<{ code: string }>().code).toBe('ANONYMOUS_SESSION_REQUIRED');
    expect(inkwashFetch).not.toHaveBeenCalled();
    const cookie = first.cookies.find((item) => item.name === '__Host-inkwash_actor')!;
    expect(cookie.httpOnly).toBe(true);
    expect(cookie.secure).toBe(true);
    const cookies = { [cookie.name]: cookie.value };
    const created = await app.inject({
      method: 'POST',
      url: '/api/inkwash/jobs/rewrite',
      payload: { text },
      cookies,
      headers: { 'x-client-op-id': 'operation_123' },
    });
    expect(created.statusCode).toBe(202);
    const jobId = created.json<{ jobId: string }>().jobId;
    const repeated = await app.inject({
      method: 'POST',
      url: '/api/inkwash/jobs/rewrite',
      payload: { text },
      cookies,
      headers: { 'x-client-op-id': 'operation_123' },
    });
    expect(repeated.json<{ jobId: string }>().jobId).toBe(jobId);
    expect(inkwashFetch).toHaveBeenCalledTimes(1);
    for (let retry = 0; retry < 8; retry += 1) {
      const retried = await app.inject({
        method: 'POST',
        url: '/api/inkwash/jobs/rewrite',
        payload: { text: `${text}变更` },
        cookies,
        headers: { 'x-client-op-id': 'operation_123' },
      });
      expect(retried.statusCode).toBe(202);
      expect(retried.json<{ jobId: string }>().jobId).toBe(jobId);
    }
    expect(inkwashFetch).toHaveBeenCalledTimes(1);
    const forged = await app.inject({
      method: 'GET',
      url: `/api/inkwash/jobs/${jobId}`,
      cookies: { [cookie.name]: `${cookie.value}forged` },
    });
    expect(forged.statusCode).toBe(404);
    const strangerCaps = await app.inject({ method: 'GET', url: '/api/capabilities' });
    const strangerCookie = strangerCaps.cookies.find(
      (item) => item.name === '__Host-inkwash_actor',
    )!;
    const stranger = await app.inject({
      method: 'DELETE',
      url: `/api/inkwash/jobs/${jobId}`,
      cookies: { [strangerCookie.name]: strangerCookie.value },
    });
    expect(stranger.statusCode).toBe(404);
    await app.close();
  });

  it('accepts cancellation before creation and validates client operation identifiers', async () => {
    const inkwashFetch = vi.fn(() => Promise.resolve(rewriteResponse())) as unknown as typeof fetch;
    const app = await buildGatewayApp({ config: config(), inkwashFetch, logger: false });
    const caps = await app.inject({ method: 'GET', url: '/api/capabilities' });
    const cookie = caps.cookies.find((item) => item.name === '__Host-inkwash_actor')!;
    const cookies = { [cookie.name]: cookie.value };
    const cancelled = await app.inject({
      method: 'DELETE',
      url: '/api/inkwash/jobs/by-op/operation_early',
      cookies,
    });
    expect(cancelled.statusCode).toBe(200);
    const created = await app.inject({
      method: 'POST',
      url: '/api/inkwash/jobs/rewrite',
      payload: { text },
      cookies,
      headers: { 'x-client-op-id': 'operation_early' },
    });
    expect(created.statusCode).toBe(202);
    expect(created.json<{ status: string }>().status).toBe('cancelled');
    expect(inkwashFetch).not.toHaveBeenCalled();
    const invalid = await app.inject({
      method: 'POST',
      url: '/api/inkwash/jobs/rewrite',
      payload: { text },
      cookies,
      headers: { 'x-client-op-id': 'short' },
    });
    expect(invalid.statusCode).toBe(400);
    await app.close();
  });
});
