import { describe, expect, it, vi } from 'vitest';
import { buildGatewayApp } from '../app.js';
import { loadGatewayConfig } from '../config.js';

function config(apiKey: string) {
  return loadGatewayConfig({
    NODE_ENV: 'test',
    AUTH_REQUIRED: 'false',
    DEFAULT_BILLING_ENABLED: 'false',
    SESSION_SECRET: '0123456789abcdef0123456789abcdef',
    INKWASH_UPSTREAM_BASE_URL: 'https://upstream.example.test',
    INKWASH_API_KEY: apiKey,
    INKWASH_WARM_TTL_SEC: '0',
  });
}

describe('upstream validation through scan routes', () => {
  it.each(['a', 'sk'])(
    'preserves protocol fields and ordinary text with short API key %s',
    async (apiKey) => {
      const response = {
        chars: 30,
        segment_ai_prob: 0.4,
        paragraphs: [{ para_index: 0, ai_prob: 0.4, top_category: 'natural', preview: 'a sketch' }],
      };
      const inkwashFetch = vi.fn(() => Promise.resolve(new Response(JSON.stringify(response))));
      const app = await buildGatewayApp({ config: config(apiKey), inkwashFetch, logger: false });
      try {
        const result = await app.inject({
          method: 'POST',
          url: '/api/inkwash/scan',
          payload: { text: '这是一段用于验证短密钥不会破坏协议字段和普通正文的内容。' },
        });
        expect(result.statusCode).toBe(200);
        expect(result.json<unknown>()).toMatchObject({ data: response });
      } finally {
        await app.close();
      }
    },
  );

  it('validates upstream data using the current core schema source', async () => {
    const inkwashFetch = vi.fn(() =>
      Promise.resolve(new Response(JSON.stringify({ chars: 30, segment_ai_prob: 2 }))),
    );
    const app = await buildGatewayApp({ config: config('test-key'), inkwashFetch, logger: false });
    try {
      const result = await app.inject({
        method: 'POST',
        url: '/api/inkwash/scan',
        payload: { text: '这是一段用于验证网关确实使用最新共享库源码校验结果的正文。' },
      });
      expect(result.statusCode).toBe(502);
      expect(result.json<unknown>()).toMatchObject({ code: 'SERVICE_INVALID_RESPONSE' });
    } finally {
      await app.close();
    }
  });
});
