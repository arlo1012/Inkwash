import { describe, expect, it, vi } from 'vitest';
import type {
  AdminModelConfig,
  AdminOverview,
  CallLogItem,
  CreditsSummary,
  GatewayCapabilities,
  UsageBillingSummary,
} from '@inkwash/core';
import { buildGatewayApp } from './app.js';
import { loadGatewayConfig } from './config.js';
import { createSessionToken, sessionCookieName } from './security/session.js';

function testEnv(overrides: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'test',
    PUBLIC_BASE_URL: 'https://inkwash.example.com',
    ALLOWED_ORIGINS: 'https://inkwash.example.com',
    AUTH_REQUIRED: 'true',
    SESSION_SECRET: '0123456789abcdef0123456789abcdef0123456789abcdef',
    AUTH_PASSCODE: 'owner-secret',
    ADMIN_USERS: 'admin@example.com',
    INKWASH_UPSTREAM_BASE_URL: 'https://engine.example.test',
    INKWASH_API_KEY: 'default-upstream-key',
    DEFAULT_SIGNUP_CREDITS: '500',
    DEFAULT_CHECKIN_CREDITS: '50',
    ...overrides,
  };
}

function makeSessionCookie(
  user: { id: string; provider: string; name: string; email?: string; username?: string },
  secret: string,
): string {
  const token = createSessionToken(user, secret, 3600);
  return `${sessionCookieName(true)}=${token}`;
}

describe('Billing, Check-in, Multi-Model Routing, Call Logs, and Admin Console APIs', () => {
  it('grants signup credits on first login, supports idempotent daily check-in, and charges by tokens (or 0 on failure)', async () => {
    const seenRequests: Array<{ url: string; body: Record<string, unknown>; auth: string | null }> = [];
    let shouldFailNext = false;

    const inkwashFetch = vi.fn((input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/health')) {
        return Promise.resolve(
          new Response(JSON.stringify({ status: 'ok', version: '4.4.6-test' }), { status: 200 }),
        );
      }
      const parsedBody =
        typeof init?.body === 'string'
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : {};
      const auth = (init?.headers as Record<string, string> | undefined)?.Authorization ?? null;
      seenRequests.push({ url, body: parsedBody, auth });
      if (shouldFailNext) {
        return Promise.resolve(new Response('upstream error', { status: 500 }));
      }
      if (url.endsWith('/v1/jev/scan')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              chars: 20,
              segment_ai_prob: 0.12,
              usage: { prompt_tokens: 1000, completion_tokens: 0 },
            }),
            { status: 200 },
          ),
        );
      }
      if (url.endsWith('/v1/rewrite/surgical-batch')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              results: [{ index: 0, rewritten_text: '改写后的自然中文段落输出内容。' }],
              count: 1,
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(new Response('not found', { status: 404 }));
    }) as unknown as typeof fetch;

    const config = loadGatewayConfig(testEnv());
    const app = await buildGatewayApp({ config, inkwashFetch, logger: false });

    const userCookie = makeSessionCookie(
      { id: 'google:u1', provider: 'google', name: 'Writer One', email: 'writer@example.com' },
      config.sessionSecret,
    );

    const capsRes = await app.inject({
      method: 'GET',
      url: '/api/capabilities',
      headers: { cookie: userCookie },
    });
    expect(capsRes.statusCode).toBe(200);
    const caps = capsRes.json<GatewayCapabilities>();
    expect(caps.isAdmin).toBe(false);
    expect(caps.engineConfigured).toBe(true);
    expect(caps.credits?.balance).toBe(500);
    expect(caps.models).toHaveLength(1);
    expect(caps.models[0]?.id).toBe('v1');
    expect(JSON.stringify(caps)).not.toContain('engine.example.test');
    expect(JSON.stringify(caps)).not.toContain('default-upstream-key');

    const c1 = await app.inject({
      method: 'POST',
      url: '/api/account/checkin',
      headers: { cookie: userCookie, origin: 'https://inkwash.example.com' },
    });
    expect(c1.statusCode).toBe(200);
    expect(c1.json()).toMatchObject({
      ok: true,
      alreadyCheckedIn: false,
      creditsAwarded: 50,
      streakDays: 1,
      balance: 550,
    });

    const c2 = await app.inject({
      method: 'POST',
      url: '/api/account/checkin',
      headers: { cookie: userCookie, origin: 'https://inkwash.example.com' },
    });
    expect(c2.statusCode).toBe(200);
    expect(c2.json()).toMatchObject({
      ok: true,
      alreadyCheckedIn: true,
      creditsAwarded: 0,
      balance: 550,
    });

    const scanRes = await app.inject({
      method: 'POST',
      url: '/api/inkwash/scan',
      headers: { cookie: userCookie, origin: 'https://inkwash.example.com' },
      payload: { text: '这是一段需要检测AI味的中文小说测试正文内容。', modelId: 'v1' },
    });
    expect(scanRes.statusCode).toBe(200);
    expect(scanRes.json<{ billing: UsageBillingSummary }>().billing).toMatchObject({
      modelId: 'v1',
      inputTokens: 1000,
      outputTokens: 0,
      tokenSource: 'upstream',
      creditsCharged: 1,
      balanceAfter: 549,
    });
    expect(seenRequests[0]!.body).not.toHaveProperty('modelId');

    const batchRes = await app.inject({
      method: 'POST',
      url: '/api/inkwash/surgical-batch',
      headers: { cookie: userCookie, origin: 'https://inkwash.example.com' },
      payload: {
        items: [{ text: '需要局部精修的段落正文内容至少十个字以上。' }],
        modelId: 'v1',
      },
    });
    expect(batchRes.statusCode).toBe(200);
    expect(batchRes.json<{ billing: UsageBillingSummary }>().billing).toMatchObject({
      modelId: 'v1',
      tokenSource: 'estimated',
      creditsCharged: 1,
      balanceAfter: 548,
    });

    shouldFailNext = true;
    const failRes = await app.inject({
      method: 'POST',
      url: '/api/inkwash/scan',
      headers: { cookie: userCookie, origin: 'https://inkwash.example.com' },
      payload: { text: '这是一段遭遇上游报错的正文，不应扣除任何积分。' },
    });
    expect(failRes.statusCode).toBe(502);

    const summaryAfter = await app.inject({
      method: 'GET',
      url: '/api/account/summary',
      headers: { cookie: userCookie },
    });
    expect(summaryAfter.json<CreditsSummary>().balance).toBe(548);

    const logsRes = await app.inject({
      method: 'GET',
      url: '/api/account/logs',
      headers: { cookie: userCookie },
    });
    expect(logsRes.statusCode).toBe(200);
    const logs = logsRes.json<{ items: CallLogItem[]; total: number }>();
    expect(logs.total).toBe(3);
    expect(logs.items[0]).toMatchObject({ status: 'error', creditsCharged: 0 });
    expect(JSON.stringify(logs)).not.toContain('不应扣除任何积分');

    await app.close();
  });

  it('enforces admin RBAC, supports dynamic multi-model routing, user disable (403), and insufficient credits (402)', async () => {
    const routedUrls: Array<{ url: string; auth: string | null }> = [];
    const inkwashFetch = vi.fn((input: string | URL, init?: RequestInit) => {
      const url = String(input);
      const auth = (init?.headers as Record<string, string> | undefined)?.Authorization ?? null;
      routedUrls.push({ url, auth });
      if (url.endsWith('/health')) {
        return Promise.resolve(
          new Response(JSON.stringify({ status: 'ok', version: 'custom-v2' }), { status: 200 }),
        );
      }
      if (url.endsWith('/v1/jev/scan')) {
        return Promise.resolve(
          new Response(JSON.stringify({ chars: 20, segment_ai_prob: 0.09 }), { status: 200 }),
        );
      }
      return Promise.resolve(new Response('not found', { status: 404 }));
    }) as unknown as typeof fetch;

    const config = loadGatewayConfig(testEnv({ DEFAULT_SIGNUP_CREDITS: '5' }));
    const app = await buildGatewayApp({ config, inkwashFetch, logger: false });

    const normalCookie = makeSessionCookie(
      { id: 'google:u2', provider: 'google', name: 'Normal User', email: 'normal@example.com' },
      config.sessionSecret,
    );
    const adminCookie = makeSessionCookie(
      { id: 'google:admin1', provider: 'google', name: 'Site Admin', email: 'admin@example.com' },
      config.sessionSecret,
    );

    const deniedAdmin = await app.inject({
      method: 'GET',
      url: '/api/admin/overview',
      headers: { cookie: normalCookie },
    });
    expect(deniedAdmin.statusCode).toBe(403);

    const createModelRes = await app.inject({
      method: 'POST',
      url: '/api/admin/models',
      headers: { cookie: adminCookie, origin: 'https://inkwash.example.com' },
      payload: {
        id: 'custom-pro',
        name: '自定义高速节点',
        description: '专属调度地址',
        upstreamBaseUrl: 'https://custom-node.example.test',
        authMode: 'inline',
        inlineApiKey: 'inline-secret-token',
        enabled: true,
        isDefault: false,
        scanCreditsPer1kTokens: 100,
        inputCreditsPer1kTokens: 100,
        outputCreditsPer1kTokens: 100,
        minChargeCredits: 10,
      },
    });
    expect(createModelRes.statusCode).toBe(200);
    expect(createModelRes.json<AdminModelConfig>().hasInlineApiKey).toBe(true);
    expect(JSON.stringify(createModelRes.json())).not.toContain('inline-secret-token');

    const testModelRes = await app.inject({
      method: 'POST',
      url: '/api/admin/models/custom-pro/test',
      headers: { cookie: adminCookie, origin: 'https://inkwash.example.com' },
    });
    expect(testModelRes.statusCode).toBe(200);
    expect(routedUrls[0]).toEqual({
      url: 'https://custom-node.example.test/health',
      auth: null,
    });

    const insufficientRes = await app.inject({
      method: 'POST',
      url: '/api/inkwash/scan',
      headers: { cookie: normalCookie, origin: 'https://inkwash.example.com' },
      payload: { text: '这是一段触发积分不足校验的测试正文。', modelId: 'custom-pro' },
    });
    expect(insufficientRes.statusCode).toBe(402);
    expect(insufficientRes.json<{ code: string }>().code).toBe('INSUFFICIENT_CREDITS');

    const adjustRes = await app.inject({
      method: 'POST',
      url: '/api/admin/users/google:u2/credits',
      headers: { cookie: adminCookie, origin: 'https://inkwash.example.com' },
      payload: { delta: 20, note: '活动赠送' },
    });
    expect(adjustRes.statusCode).toBe(200);
    expect(adjustRes.json<{ balanceAfter: number }>().balanceAfter).toBe(25);

    const okScanRes = await app.inject({
      method: 'POST',
      url: '/api/inkwash/scan',
      headers: { cookie: normalCookie, origin: 'https://inkwash.example.com' },
      payload: { text: '充值后这段正文可以顺利路由到自定义模型。', modelId: 'custom-pro' },
    });
    expect(okScanRes.statusCode).toBe(200);
    expect(okScanRes.json<{ billing: UsageBillingSummary }>().billing.creditsCharged).toBe(10);
    expect(okScanRes.json<{ billing: UsageBillingSummary }>().billing.balanceAfter).toBe(15);
    expect(
      routedUrls.some(
        (r) =>
          r.url === 'https://custom-node.example.test/v1/jev/scan' &&
          r.auth === 'Bearer inline-secret-token',
      ),
    ).toBe(true);

    const disableRes = await app.inject({
      method: 'PATCH',
      url: '/api/admin/users/google:u2',
      headers: { cookie: adminCookie, origin: 'https://inkwash.example.com' },
      payload: { status: 'disabled' },
    });
    expect(disableRes.statusCode).toBe(200);

    const blockedScan = await app.inject({
      method: 'POST',
      url: '/api/inkwash/scan',
      headers: { cookie: normalCookie, origin: 'https://inkwash.example.com' },
      payload: { text: '被禁用账号尝试再次请求扫描接口。' },
    });
    expect(blockedScan.statusCode).toBe(403);
    expect(blockedScan.json<{ code: string }>().code).toBe('ACCOUNT_DISABLED');

    const settingsRes = await app.inject({
      method: 'PUT',
      url: '/api/admin/settings',
      headers: { cookie: adminCookie, origin: 'https://inkwash.example.com' },
      payload: { billingEnabled: false, dailyCheckinCredits: 80 },
    });
    expect(settingsRes.statusCode).toBe(200);
    expect(settingsRes.json()).toMatchObject({ billingEnabled: false, dailyCheckinCredits: 80 });

    const overviewRes = await app.inject({
      method: 'GET',
      url: '/api/admin/overview',
      headers: { cookie: adminCookie },
    });
    expect(overviewRes.statusCode).toBe(200);
    expect(overviewRes.json<AdminOverview>().totalCalls).toBe(1);
    expect(overviewRes.json<AdminOverview>().totalCreditsSpent).toBe(10);

    await app.close();
  });
});
