import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  AdminModelConfig,
  AdminModelHealthTestResult,
  CallLogItem,
  CreditsSummary,
  GatewayHealthResponse,
  UserApiKeyCreatedResponse,
  UserApiKeyItem,
} from '@inkwash/core';
import { buildGatewayApp } from './app.js';
import { loadGatewayConfig } from './config.js';
import { MemoryGatewayRepository } from './db/memory-repository.js';
import { createSessionToken, sessionCookieName } from './security/session.js';

const TEST_SECRET = '0123456789abcdef0123456789abcdef0123456789abcdef';

function makeEnv(overrides: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'test',
    PUBLIC_BASE_URL: 'https://inkwash.example.com',
    ALLOWED_ORIGINS: 'https://inkwash.example.com',
    AUTH_REQUIRED: 'true',
    SESSION_SECRET: TEST_SECRET,
    ADMIN_USERS: 'admin@example.com',
    INKWASH_UPSTREAM_BASE_URL: 'https://engine.example.test',
    INKWASH_API_KEY: 'upstream-master-key',
    INKWASH_WARM_TTL_SEC: '300',
    INKWASH_HEALTH_COOLDOWN_SEC: '20',
    DEFAULT_SIGNUP_CREDITS: '500',
    ...overrides,
  };
}

function makeCookie(user: {
  id: string;
  provider: string;
  name: string;
  email?: string;
  username?: string;
}): string {
  return `${sessionCookieName(true)}=${createSessionToken(user, TEST_SECRET, 3600)}`;
}

describe('Anti-lockout guardrail, global per-model health lock, dynamic models, API keys & /v1/* facade', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('prevents disabling the last OAuth provider with an active admin (400 LAST_ADMIN_LOCKOUT)', async () => {
    const config = loadGatewayConfig(
      makeEnv({
        GOOGLE_CLIENT_ID: 'g-id',
        GOOGLE_CLIENT_SECRET: 'g-secret',
        LINUXDO_CLIENT_ID: 'l-id',
        LINUXDO_CLIENT_SECRET: 'l-secret',
      }),
    );
    const repo = new MemoryGatewayRepository(config);
    await repo.init();
    // Seed a Google admin and a non-admin Linux.do user
    await repo.ensureUser(
      { id: 'google:1', provider: 'google', name: 'Owner', email: 'admin@example.com' },
      true,
    );
    await repo.updateUser('google:1', { role: 'admin' });
    await repo.ensureUser(
      { id: 'linuxdo:99', provider: 'linuxdo', name: 'OwnerLD', username: 'owner_ld' },
      false,
    );

    const app = await buildGatewayApp({ config, repository: repo, logger: false });
    const adminCookie = makeCookie({
      id: 'google:1',
      provider: 'google',
      name: 'Owner',
      email: 'admin@example.com',
    });

    try {
      // Attempting to disable Google while passcode is off and Linux.do has no admin must fail with LAST_ADMIN_LOCKOUT
      const blocked = await app.inject({
        method: 'PUT',
        url: '/api/admin/system-config',
        headers: { cookie: adminCookie, origin: 'https://inkwash.example.com' },
        payload: {
          oauth: {
            google: { enabled: false },
            linuxdo: { enabled: true },
          },
        },
      });
      expect(blocked.statusCode).toBe(400);
      expect(blocked.json<{ code: string }>().code).toBe('LAST_ADMIN_LOCKOUT');

      // Once linuxdo:99 is promoted to admin, disabling Google succeeds
      await repo.updateUser('linuxdo:99', { role: 'admin' });
      const allowed = await app.inject({
        method: 'PUT',
        url: '/api/admin/system-config',
        headers: { cookie: adminCookie, origin: 'https://inkwash.example.com' },
        payload: {
          oauth: {
            google: { enabled: false },
            linuxdo: { enabled: true },
          },
        },
      });
      expect(allowed.statusCode).toBe(200);
      expect(allowed.json<{ oauth: { google: { enabled: boolean } } }>().oauth.google.enabled).toBe(
        false,
      );
    } finally {
      await app.close();
    }
  });

  it('enforces single-flight global health lock on cold models, prevents actorId leaks, caches 5-min warm window, and enters failure cooldown', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const tStart = Date.parse('2026-12-03T12:00:00Z');
    vi.setSystemTime(tStart);

    let healthCalls = 0;
    let scanCalls = 0;
    let failNextHealth = false;
    let resolveHealth!: (res: Response) => void;

    const inkwashFetch = vi.fn((input: string | URL) => {
      const url = String(input);
      if (url.endsWith('/health')) {
        healthCalls += 1;
        if (failNextHealth) {
          return Promise.resolve(new Response('cold start failed', { status: 500 }));
        }
        return new Promise<Response>((resolve) => {
          resolveHealth = resolve;
        });
      }
      if (url.endsWith('/v1/jev/scan')) {
        scanCalls += 1;
        return Promise.resolve(
          new Response(
            JSON.stringify({
              chars: 20,
              segment_ai_prob: 0.11,
              usage: { prompt_tokens: 500, completion_tokens: 0 },
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(new Response('not found', { status: 404 }));
    }) as unknown as typeof fetch;

    const config = loadGatewayConfig(makeEnv());
    const app = await buildGatewayApp({ config, inkwashFetch, logger: false });
    const userCookie = makeCookie({
      id: 'linuxdo:u1',
      provider: 'linuxdo',
      name: 'Writer',
    });
    const userHeaders = { cookie: userCookie, origin: 'https://inkwash.example.com' };

    try {
      // Seed user with 500 credits
      await app.inject({ method: 'GET', url: '/api/account/summary', headers: userHeaders });

      // 1. Multiple concurrent inference requests on a cold model MUST all return 503 ENGINE_WARMING,
      // trigger ONLY ONE upstream /health probe, and deduct ZERO credits!
      const [s1, s2, surg, rw] = await Promise.all([
        app.inject({
          method: 'POST',
          url: '/api/inkwash/scan',
          headers: userHeaders,
          payload: { text: '冷启动期间第一条并发检测请求测试正文内容。' },
        }),
        app.inject({
          method: 'POST',
          url: '/api/inkwash/scan',
          headers: userHeaders,
          payload: { text: '冷启动期间第二条并发检测请求测试正文内容。' },
        }),
        app.inject({
          method: 'POST',
          url: '/api/inkwash/surgical',
          headers: userHeaders,
          payload: { text: '冷启动期间并发局部精修请求测试正文内容。' },
        }),
        app.inject({
          method: 'POST',
          url: '/api/inkwash/jobs/rewrite',
          headers: userHeaders,
          payload: { text: '冷启动期间并发整章改写请求测试正文内容。' },
        }),
      ]);

      for (const res of [s1, s2, surg, rw]) {
        expect(res.statusCode).toBe(503);
        expect(res.json<{ code: string; state: string; retryAfterMs: number }>()).toMatchObject({
          code: 'ENGINE_WARMING',
          state: 'warming',
          retryAfterMs: 3000,
        });
      }
      expect(healthCalls).toBe(1);
      expect(scanCalls).toBe(0);

      // Zero credits deducted while warming
      const balanceWhileWarming = (
        await app.inject({ method: 'GET', url: '/api/account/summary', headers: userHeaders })
      ).json<CreditsSummary>().balance;
      expect(balanceWhileWarming).toBe(500);

      // 2. Async health poll shares the same single-flight probe (still 1 upstream call)
      const asyncHealth = await app.inject({
        method: 'GET',
        url: '/api/inkwash/health?async=true',
        headers: userHeaders,
      });
      expect(asyncHealth.statusCode).toBe(200);
      expect(asyncHealth.json<GatewayHealthResponse>()).toMatchObject({
        ok: true,
        status: 'initializing',
        state: 'warming',
      });
      expect(healthCalls).toBe(1);

      // 3. Complete the single upstream /health probe -> state becomes warm
      resolveHealth(
        new Response(JSON.stringify({ status: 'ok', version: '2.1.0' }), { status: 200 }),
      );
      await new Promise((r) => setTimeout(r, 15));

      // Subsequent health check hits warm cache (0 new upstream /health calls!)
      const cachedHealth = await app.inject({
        method: 'GET',
        url: '/api/inkwash/health',
        headers: userHeaders,
      });
      expect(cachedHealth.statusCode).toBe(200);
      expect(cachedHealth.json<GatewayHealthResponse>()).toMatchObject({
        ok: true,
        status: 'ready',
        state: 'warm',
        cached: true,
      });
      expect(healthCalls).toBe(1);

      // Triggering user can IMMEDIATELY run scan (no actorId slot leak from background health probe!)
      const okScan = await app.inject({
        method: 'POST',
        url: '/api/inkwash/scan',
        headers: userHeaders,
        payload: { text: '预热完成后发起检测请求应当立刻放行并返回结果。' },
      });
      expect(okScan.statusCode).toBe(200);
      expect(scanCalls).toBe(1);

      // 4. Advance past 5-minute warmTtlSec (300s) -> returns to cold; failed probe enters 20s cooldown_error
      vi.setSystemTime(tStart + 301_000);
      failNextHealth = true;

      const coldAgain = await app.inject({
        method: 'POST',
        url: '/api/inkwash/scan',
        headers: userHeaders,
        payload: { text: '超过五分钟空闲窗口后的检测请求应当重新触发唤醒。' },
      });
      expect(coldAgain.statusCode).toBe(503);
      expect(coldAgain.json<{ code: string }>().code).toBe('ENGINE_WARMING');
      await new Promise((r) => setTimeout(r, 15));
      expect(healthCalls).toBe(2);

      // During 20s cooldown_error, BOTH /health and /scan return 503 ENGINE_COOLDOWN with ZERO upstream calls!
      const cooldownHealth = await app.inject({
        method: 'GET',
        url: '/api/inkwash/health',
        headers: userHeaders,
      });
      expect(cooldownHealth.statusCode).toBe(503);
      expect(cooldownHealth.json<{ code: string; state: string }>().code).toBe('ENGINE_COOLDOWN');

      const cooldownScan = await app.inject({
        method: 'POST',
        url: '/api/inkwash/scan',
        headers: userHeaders,
        payload: { text: '退避冷却期间不应向故障上游发送重复请求。' },
      });
      expect(cooldownScan.statusCode).toBe(503);
      expect(cooldownScan.json<{ code: string; state: string }>().code).toBe('ENGINE_COOLDOWN');
      expect(healthCalls).toBe(2);
      expect(scanCalls).toBe(1);
    } finally {
      await app.close();
    }
  });

  it('supports dynamic multi-platform model fields (custom healthPath/authHeader/authScheme/warmTtlSec) and admin health-test', async () => {
    const seen: Array<{ url: string; headers: Record<string, string> }> = [];
    const inkwashFetch = vi.fn((input: string | URL, init?: RequestInit) => {
      const url = String(input);
      seen.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
      if (url.endsWith('/readyz')) {
        return Promise.resolve(
          new Response(JSON.stringify({ status: 'ok', version: 'custom-node-1' }), { status: 200 }),
        );
      }
      if (url.endsWith('/v1/jev/scan')) {
        return Promise.resolve(
          new Response(JSON.stringify({ chars: 20, segment_ai_prob: 0.08 }), { status: 200 }),
        );
      }
      return Promise.resolve(new Response('not found', { status: 404 }));
    }) as unknown as typeof fetch;

    const config = loadGatewayConfig(makeEnv());
    const app = await buildGatewayApp({ config, inkwashFetch, logger: false });
    const adminHeaders = {
      cookie: makeCookie({
        id: 'google:admin1',
        provider: 'google',
        name: 'Admin',
        email: 'admin@example.com',
      }),
      origin: 'https://inkwash.example.com',
    };

    try {
      const createdRes = await app.inject({
        method: 'POST',
        url: '/api/admin/models',
        headers: adminHeaders,
        payload: {
          id: 'gpu-west',
          name: 'Dedicated GPU West',
          upstreamBaseUrl: 'https://gpu-west.example.org',
          authMode: 'inline',
          inlineApiKey: 'raw-platform-key-xyz',
          warmTtlSec: 300,
          healthCooldownSec: 15,
          healthPath: '/readyz',
          authHeader: 'X-API-Key',
          authScheme: '',
          notes: 'US Dedicated GPU Node',
        },
      });
      expect(createdRes.statusCode).toBe(200);
      const created = createdRes.json<AdminModelConfig>();
      expect(created).toMatchObject({
        id: 'gpu-west',
        warmTtlSec: 300,
        healthCooldownSec: 15,
        healthPath: '/readyz',
        authHeader: 'X-API-Key',
        authScheme: '',
        notes: 'US Dedicated GPU Node',
      });
      expect(created.healthLockState?.state).toBe('cold');

      // Run explicit admin health-test
      const testRes = await app.inject({
        method: 'POST',
        url: '/api/admin/models/gpu-west/health-test',
        headers: adminHeaders,
      });
      expect(testRes.statusCode).toBe(200);
      const testBody = testRes.json<AdminModelHealthTestResult>();
      expect(testBody.ok).toBe(true);
      expect(testBody.status).toBe('ready');
      expect(testBody.healthLockState.state).toBe('warm');
      expect(seen[0]?.url).toBe('https://gpu-west.example.org/readyz');

      // List models includes live warm healthLockState
      const listRes = await app.inject({
        method: 'GET',
        url: '/api/admin/models',
        headers: adminHeaders,
      });
      const listed = listRes
        .json<{ items: AdminModelConfig[] }>()
        .items.find((m) => m.id === 'gpu-west');
      expect(listed?.healthLockState?.state).toBe('warm');

      // Inference request uses custom X-API-Key header with empty scheme (no 'Bearer ')
      const scanRes = await app.inject({
        method: 'POST',
        url: '/api/inkwash/scan',
        headers: adminHeaders,
        payload: {
          text: '这是一段验证自定义鉴权头和多平台节点调度的中文正文。',
          modelId: 'gpu-west',
        },
      });
      expect(scanRes.statusCode).toBe(200);
      expect(seen[1]?.headers['X-API-Key']).toBe('raw-platform-key-xyz');
      expect(seen[1]?.headers.Authorization).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  it('issues & revokes personal API keys (max 5), enforces scope isolation, and serves /v1/* facade with billing', async () => {
    const inkwashFetch = vi.fn((input: string | URL) => {
      const url = String(input);
      if (url.endsWith('/health')) {
        return Promise.resolve(
          new Response(JSON.stringify({ status: 'ok', version: '2.2.0' }), { status: 200 }),
        );
      }
      if (url.endsWith('/v1/jev/scan')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              chars: 22,
              segment_ai_prob: 0.14,
              usage: { prompt_tokens: 1000, completion_tokens: 0 },
            }),
            { status: 200 },
          ),
        );
      }
      if (url.endsWith('/v1/rewrite')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              rewritten_text: '通过托管密钥代理改写完成的自然中文正文段落。',
              n_chunks: 1,
              usage: { prompt_tokens: 1000, completion_tokens: 500 },
            }),
            { status: 200 },
          ),
        );
      }
      if (url.endsWith('/v1/rewrite/surgical')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              rewritten_text: '通过托管密钥局部精修后的自然中文句子。',
            }),
            { status: 200 },
          ),
        );
      }
      if (url.endsWith('/v1/rewrite/surgical-batch')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              results: [{ index: 0, rewritten_text: '通过托管密钥批量精修后的自然中文句子。' }],
              count: 1,
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(new Response('not found', { status: 404 }));
    }) as unknown as typeof fetch;

    const config = loadGatewayConfig(makeEnv({ DEFAULT_SIGNUP_CREDITS: '500' }));
    const app = await buildGatewayApp({ config, inkwashFetch, logger: false });
    const userHeaders = {
      cookie: makeCookie({ id: 'linuxdo:u2', provider: 'linuxdo', name: 'SelfHostUser' }),
      origin: 'https://inkwash.example.com',
    };
    const adminHeaders = {
      cookie: makeCookie({
        id: 'google:admin1',
        provider: 'google',
        name: 'Admin',
        email: 'admin@example.com',
      }),
      origin: 'https://inkwash.example.com',
    };

    try {
      // Create 5 keys (limit = 5); 6th rejected with 409 API_KEY_LIMIT_EXCEEDED
      const createdKeys: UserApiKeyCreatedResponse[] = [];
      for (let i = 1; i <= 5; i += 1) {
        const res = await app.inject({
          method: 'POST',
          url: '/api/account/api-keys',
          headers: userHeaders,
          payload: { name: `Local Clone #${i}`, expiresInDays: 30 },
        });
        expect(res.statusCode).toBe(200);
        const body = res.json<UserApiKeyCreatedResponse>();
        expect(body.plainKey.startsWith('iw_live_')).toBe(true);
        expect(body.item.keyPrefix).toBe(body.plainKey.slice(0, 16));
        createdKeys.push(body);
      }

      const sixth = await app.inject({
        method: 'POST',
        url: '/api/account/api-keys',
        headers: userHeaders,
        payload: { name: 'Overflow Key' },
      });
      expect(sixth.statusCode).toBe(409);
      expect(sixth.json<{ code: string }>().code).toBe('API_KEY_LIMIT_EXCEEDED');

      const apiKey = createdKeys[0]!.plainKey;
      const keyId = createdKeys[0]!.item.id;
      const bearerHeaders = { authorization: `Bearer ${apiKey}` };

      // Scope isolation: Bearer key is allowed on /api/account/credits, /v1/*, /api/inkwash/*
      // and BLOCKED on /api/account/api-keys and /api/admin/*
      const creditsRes = await app.inject({
        method: 'GET',
        url: '/api/account/credits',
        headers: bearerHeaders,
      });
      expect(creditsRes.statusCode).toBe(200);
      expect(creditsRes.json<CreditsSummary>().balance).toBe(500);

      const deniedKeyMgmt = await app.inject({
        method: 'GET',
        url: '/api/account/api-keys',
        headers: bearerHeaders,
      });
      expect(deniedKeyMgmt.statusCode).toBe(403);
      expect(deniedKeyMgmt.json<{ code: string }>().code).toBe('API_KEY_SCOPE_DENIED');

      const deniedAdmin = await app.inject({
        method: 'GET',
        url: '/api/admin/overview',
        headers: bearerHeaders,
      });
      expect(deniedAdmin.statusCode).toBe(403);
      expect(deniedAdmin.json<{ code: string }>().code).toBe('API_KEY_SCOPE_DENIED');

      // /v1/* facade respects cold-start health lock, then serves exact upstream JSON & bills credits
      const coldV1Scan = await app.inject({
        method: 'POST',
        url: '/v1/jev/scan',
        headers: bearerHeaders,
        payload: { text: '这是一段自托管客户端通过密钥发起的首次冷启动检测。' },
      });
      expect(coldV1Scan.statusCode).toBe(503);
      expect(coldV1Scan.json<{ code: string }>().code).toBe('ENGINE_WARMING');

      // Wait for warmup via GET /v1/health
      const v1Health = await app.inject({
        method: 'GET',
        url: '/v1/health',
        headers: bearerHeaders,
      });
      expect(v1Health.statusCode).toBe(200);
      expect(v1Health.json<{ status: string; ok: boolean }>().status).toBe('ok');

      // Now /v1/jev/scan, /v1/rewrite, /v1/rewrite/surgical, /v1/rewrite/surgical-batch all succeed
      const v1Scan = await app.inject({
        method: 'POST',
        url: '/v1/jev/scan',
        headers: { ...bearerHeaders, 'x-inkwash-model': 'default' },
        payload: { text: '这是一段自托管客户端通过密钥发起的全文检测正文。' },
      });
      expect(v1Scan.statusCode).toBe(200);
      expect(
        v1Scan.json<{ segment_ai_prob: number; usage: { prompt_tokens: number } }>(),
      ).toMatchObject({
        segment_ai_prob: 0.14,
        usage: { prompt_tokens: 1000 },
      });

      const v1Rewrite = await app.inject({
        method: 'POST',
        url: '/v1/rewrite',
        headers: bearerHeaders,
        payload: { text: '这是一段自托管客户端通过密钥发起的同步整章改写正文。' },
      });
      expect(v1Rewrite.statusCode).toBe(200);
      expect(v1Rewrite.json<{ rewritten_text: string }>().rewritten_text).toContain('自然中文正文');

      const v1Surg = await app.inject({
        method: 'POST',
        url: '/v1/rewrite/surgical',
        headers: bearerHeaders,
        payload: { text: '这是一段自托管客户端通过密钥发起的局部精修正文。' },
      });
      expect(v1Surg.statusCode).toBe(200);
      expect(v1Surg.json<{ rewritten_text: string }>().rewritten_text).toContain('局部精修');

      const v1Batch = await app.inject({
        method: 'POST',
        url: '/v1/rewrite/surgical-batch',
        headers: bearerHeaders,
        payload: { items: [{ text: '这是一段自托管客户端通过密钥发起的批量精修正文。' }] },
      });
      expect(v1Batch.statusCode).toBe(200);
      expect(v1Batch.json<{ count: number }>().count).toBe(1);

      // Verify credits deducted & call_logs recorded under owning user
      const afterCredits = (
        await app.inject({ method: 'GET', url: '/api/account/credits', headers: bearerHeaders })
      ).json<CreditsSummary>();
      expect(afterCredits.balance).toBeLessThan(500);
      expect(afterCredits.totalSpent).toBeGreaterThan(0);

      const userLogs = (
        await app.inject({ method: 'GET', url: '/api/account/logs', headers: userHeaders })
      ).json<{ items: CallLogItem[]; total: number }>();
      expect(userLogs.total).toBe(4);

      // Admin can list & revoke user's API key; revoked key immediately fails with 401 INVALID_API_KEY
      const adminKeys = (
        await app.inject({
          method: 'GET',
          url: '/api/admin/api-keys?status=active',
          headers: adminHeaders,
        })
      ).json<{ items: UserApiKeyItem[]; total: number }>();
      expect(adminKeys.total).toBe(5);
      expect(adminKeys.items.find((k) => k.id === keyId)?.lastUsedAt).not.toBeNull();

      const revokeRes = await app.inject({
        method: 'DELETE',
        url: `/api/admin/api-keys/${keyId}`,
        headers: adminHeaders,
      });
      expect(revokeRes.statusCode).toBe(200);

      const afterRevoke = await app.inject({
        method: 'GET',
        url: '/api/account/credits',
        headers: bearerHeaders,
      });
      expect(afterRevoke.statusCode).toBe(401);
      expect(afterRevoke.json<{ code: string }>().code).toBe('INVALID_API_KEY');
    } finally {
      await app.close();
    }
  });
});
