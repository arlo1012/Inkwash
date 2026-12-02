import { describe, expect, it, vi } from 'vitest';
import type {
  AccountOverview,
  AdminModelConfig,
  AdminOverview,
  AdminSystemConfig,
  CallLogItem,
  CreditsSummary,
  GatewayCapabilities,
  SensitiveWordCheckResult,
  SensitiveWordItem,
  UsageBillingSummary,
} from '@inkwash/core';
import { buildGatewayApp } from './app.js';
import { loadGatewayConfig } from './config.js';
import { MemoryGatewayRepository } from './db/memory-repository.js';
import { buildStoredSystemConfigFromBoot } from './runtime-config.js';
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
    const seenRequests: Array<{ url: string; body: Record<string, unknown>; auth: string | null }> =
      [];
    let shouldFailNext = false;

    const inkwashFetch = vi.fn((input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/health')) {
        return Promise.resolve(
          new Response(JSON.stringify({ status: 'ok', version: '4.4.6-test' }), { status: 200 }),
        );
      }
      const parsedBody =
        typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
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
    expect(caps.models[0]?.id).toBe('default');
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
      payload: { text: '这是一段需要检测AI味的中文小说测试正文内容。', modelId: 'default' },
    });
    expect(scanRes.statusCode).toBe(200);
    expect(scanRes.json<{ billing: UsageBillingSummary }>().billing).toMatchObject({
      modelId: 'default',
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
        modelId: 'default',
      },
    });
    expect(batchRes.statusCode).toBe(200);
    expect(batchRes.json<{ billing: UsageBillingSummary }>().billing).toMatchObject({
      modelId: 'default',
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

    const sysGet = await app.inject({
      method: 'GET',
      url: '/api/admin/system-config',
      headers: { cookie: adminCookie },
    });
    expect(sysGet.statusCode).toBe(200);
    expect(sysGet.json<AdminSystemConfig>().authRequired).toBe(true);

    const sysPut = await app.inject({
      method: 'PUT',
      url: '/api/admin/system-config',
      headers: { cookie: adminCookie, origin: 'https://inkwash.example.com' },
      payload: {
        oauth: {
          github: {
            enabled: true,
            clientId: 'gh-live-id',
            clientSecret: 'gh-top-secret-value',
          },
        },
        limits: {
          rateLimitScanPerMin: 45,
        },
      },
    });
    expect(sysPut.statusCode).toBe(200);
    const updatedSys = sysPut.json<AdminSystemConfig>();
    expect(updatedSys.oauth.github.enabled).toBe(true);
    expect(updatedSys.oauth.github.hasClientSecret).toBe(true);
    expect(updatedSys.limits.rateLimitScanPerMin).toBe(45);
    expect(JSON.stringify(updatedSys)).not.toContain('gh-top-secret-value');

    const capsAfterUpdate = await app.inject({ method: 'GET', url: '/api/capabilities' });
    expect(
      capsAfterUpdate
        .json<GatewayCapabilities>()
        .oauthProviders.some((p) => p.id === 'github' && p.enabled),
    ).toBe(true);

    await app.close();
  });

  it('automatically bypasses login as local dev admin ONLY in NODE_ENV=development with AUTH_REQUIRED=false', async () => {
    const devConfig = loadGatewayConfig({
      NODE_ENV: 'development',
      PUBLIC_BASE_URL: 'http://localhost:18380',
      ALLOWED_ORIGINS: 'http://localhost:18380',
      AUTH_REQUIRED: 'false',
    });
    const devApp = await buildGatewayApp({ config: devConfig, logger: false });
    const devCaps = await devApp.inject({ method: 'GET', url: '/api/capabilities' });
    expect(devCaps.statusCode).toBe(200);
    expect(devCaps.json<GatewayCapabilities>()).toMatchObject({
      authRequired: false,
      isAdmin: true,
      user: { id: 'dev:local', provider: 'dev' },
    });
    const devOverview = await devApp.inject({ method: 'GET', url: '/api/admin/overview' });
    expect(devOverview.statusCode).toBe(200);
    await devApp.close();

    const prodConfig = loadGatewayConfig({
      NODE_ENV: 'production',
      PUBLIC_BASE_URL: 'https://inkwash.example.com',
      ALLOWED_ORIGINS: 'https://inkwash.example.com',
      AUTH_REQUIRED: 'false',
      ALLOW_ANONYMOUS: 'true',
      SESSION_SECRET: '0123456789abcdef0123456789abcdef0123456789abcdef',
    });
    const prodApp = await buildGatewayApp({ config: prodConfig, logger: false });
    const prodAdmin = await prodApp.inject({ method: 'GET', url: '/api/admin/overview' });
    expect(prodAdmin.statusCode).toBe(401);
    await prodApp.close();
  });

  it('activates OAuth providers stored in DB system_config on startup without injected oauthRegistry', async () => {
    const prodSeedConfig = loadGatewayConfig(
      testEnv({
        GOOGLE_CLIENT_ID: 'google-db-client',
        GOOGLE_CLIENT_SECRET: 'google-db-secret',
        GITHUB_CLIENT_ID: 'github-db-client',
        GITHUB_CLIENT_SECRET: 'github-db-secret',
      }),
    );
    const repo = new MemoryGatewayRepository(prodSeedConfig);
    await repo.init();
    await repo.saveStoredSystemConfig(
      buildStoredSystemConfigFromBoot(prodSeedConfig, prodSeedConfig.sessionSecret),
    );

    const minimalBootConfig = loadGatewayConfig({
      NODE_ENV: 'production',
      AUTH_REQUIRED: 'true',
      SESSION_SECRET: prodSeedConfig.sessionSecret,
    });
    const app = await buildGatewayApp({
      config: minimalBootConfig,
      repository: repo,
      logger: false,
    });

    const capsRes = await app.inject({ method: 'GET', url: '/api/capabilities' });
    expect(capsRes.statusCode).toBe(200);
    const caps = capsRes.json<GatewayCapabilities>();
    expect(caps.authRequired).toBe(true);
    expect(caps.oauthProviders.some((p) => p.id === 'google' && p.enabled)).toBe(true);
    expect(caps.oauthProviders.some((p) => p.id === 'github' && p.enabled)).toBe(true);
    expect(caps.oauthProviders.some((p) => p.id === 'linuxdo' && p.enabled)).toBe(false);
    await app.close();
  });

  it('allows local dev mutations and auth bypass against a production-configured repository without mutating stored authRequired', async () => {
    const prodSeedConfig = loadGatewayConfig({
      NODE_ENV: 'production',
      PUBLIC_BASE_URL: 'https://prod.example.com',
      ALLOWED_ORIGINS: 'https://prod.example.com',
      AUTH_REQUIRED: 'true',
      SESSION_SECRET: '0123456789abcdef0123456789abcdef0123456789abcdef',
      ADMIN_USERS: 'owner@example.com',
    });
    const repo = new MemoryGatewayRepository(prodSeedConfig);
    await repo.init();
    await repo.saveStoredSystemConfig(
      buildStoredSystemConfigFromBoot(prodSeedConfig, prodSeedConfig.sessionSecret),
    );

    const devBootConfig = loadGatewayConfig({
      NODE_ENV: 'development',
      AUTH_REQUIRED: 'false',
      PUBLIC_BASE_URL: 'http://localhost:18380',
      ALLOWED_ORIGINS: 'http://localhost:18380',
      SESSION_SECRET: prodSeedConfig.sessionSecret,
    });
    const app = await buildGatewayApp({
      config: devBootConfig,
      repository: repo,
      logger: false,
    });

    const capsRes = await app.inject({ method: 'GET', url: '/api/capabilities' });
    expect(capsRes.statusCode).toBe(200);
    expect(capsRes.json<GatewayCapabilities>()).toMatchObject({
      authRequired: false,
      isAdmin: true,
      user: { id: 'dev:local', provider: 'dev' },
    });

    const settingsRes = await app.inject({
      method: 'PUT',
      url: '/api/admin/settings',
      headers: { origin: 'http://localhost:18380' },
      payload: { dailyCheckinCredits: 65 },
    });
    expect(settingsRes.statusCode).toBe(200);
    expect(settingsRes.json()).toMatchObject({ dailyCheckinCredits: 65 });

    const sysConfigRes = await app.inject({
      method: 'GET',
      url: '/api/admin/system-config',
      headers: { origin: 'http://localhost:18380' },
    });
    expect(sysConfigRes.statusCode).toBe(200);
    expect(sysConfigRes.json<AdminSystemConfig>()).toMatchObject({
      authRequired: true,
      localDevBypassActive: true,
    });

    await app.close();
  });

  it('scopes /api/account/overview and filtered /api/account/logs strictly to the signed-in user', async () => {
    const inkwashFetch = vi.fn((input: string | URL) => {
      if (String(input).endsWith('/v1/jev/scan')) {
        return Promise.resolve(
          new Response(JSON.stringify({ chars: 18, segment_ai_prob: 0.12 }), { status: 200 }),
        );
      }
      return Promise.resolve(new Response('not found', { status: 404 }));
    }) as unknown as typeof fetch;

    const config = loadGatewayConfig(testEnv({ DEFAULT_SIGNUP_CREDITS: '300' }));
    const app = await buildGatewayApp({ config, inkwashFetch, logger: false });

    const userACookie = makeSessionCookie(
      { id: 'google:user-a', provider: 'google', name: 'User A', email: 'a@example.com' },
      config.sessionSecret,
    );
    const userBCookie = makeSessionCookie(
      { id: 'google:user-b', provider: 'google', name: 'User B', email: 'b@example.com' },
      config.sessionSecret,
    );

    const scanA = await app.inject({
      method: 'POST',
      url: '/api/inkwash/scan',
      headers: { cookie: userACookie, origin: 'https://inkwash.example.com' },
      payload: { text: '用户甲发起一次扫描调用用于统计校验。' },
    });
    expect(scanA.statusCode).toBe(200);

    const ovA = await app.inject({
      method: 'GET',
      url: '/api/account/overview',
      headers: { cookie: userACookie },
    });
    expect(ovA.statusCode).toBe(200);
    expect(ovA.json<AccountOverview>().totalCalls).toBe(1);
    expect(ovA.json<AccountOverview>().byOperation[0]?.operation).toBe('scan');

    const ovB = await app.inject({
      method: 'GET',
      url: '/api/account/overview',
      headers: { cookie: userBCookie },
    });
    expect(ovB.statusCode).toBe(200);
    expect(ovB.json<AccountOverview>().totalCalls).toBe(0);
    expect(ovB.json<AccountOverview>().credits.balance).toBe(300);

    const logsBFiltered = await app.inject({
      method: 'GET',
      url: '/api/account/logs?operation=scan&status=ok',
      headers: { cookie: userBCookie },
    });
    expect(logsBFiltered.statusCode).toBe(200);
    expect(logsBFiltered.json<{ total: number }>().total).toBe(0);

    const logsAFiltered = await app.inject({
      method: 'GET',
      url: '/api/account/logs?operation=scan&status=ok',
      headers: { cookie: userACookie },
    });
    expect(logsAFiltered.statusCode).toBe(200);
    expect(logsAFiltered.json<{ total: number }>().total).toBe(1);

    await app.close();
  });

  it('manages sensitive words in memory cache, blocks matching scans with zero credit charge, and allows disable/warn bypass', async () => {
    const inkwashFetch = vi.fn((input: string | URL) => {
      if (String(input).endsWith('/v1/jev/scan')) {
        return Promise.resolve(
          new Response(JSON.stringify({ chars: 20, segment_ai_prob: 0.05 }), { status: 200 }),
        );
      }
      return Promise.resolve(new Response('not found', { status: 404 }));
    }) as unknown as typeof fetch;

    const config = loadGatewayConfig(testEnv({ DEFAULT_SIGNUP_CREDITS: '100' }));
    const app = await buildGatewayApp({ config, inkwashFetch, logger: false });

    const normalCookie = makeSessionCookie(
      { id: 'google:u9', provider: 'google', name: 'Normal', email: 'u9@example.com' },
      config.sessionSecret,
    );
    const adminCookie = makeSessionCookie(
      { id: 'google:admin1', provider: 'google', name: 'Admin', email: 'admin@example.com' },
      config.sessionSecret,
    );

    const forbidden = await app.inject({
      method: 'GET',
      url: '/api/admin/sensitive-words',
      headers: { cookie: normalCookie },
    });
    expect(forbidden.statusCode).toBe(403);

    const createdRes = await app.inject({
      method: 'POST',
      url: '/api/admin/sensitive-words',
      headers: { cookie: adminCookie, origin: 'https://inkwash.example.com' },
      payload: { word: '红线违禁词', category: 'custom', severity: 'block', enabled: true },
    });
    expect(createdRes.statusCode).toBe(200);
    const createdWord = createdRes.json<SensitiveWordItem>();

    const importRes = await app.inject({
      method: 'POST',
      url: '/api/admin/sensitive-words/import',
      headers: { cookie: adminCookie, origin: 'https://inkwash.example.com' },
      payload: {
        words: ['红线违禁词', '批量词汇甲', '批量词汇乙'],
        category: 'general',
        severity: 'block',
        source: 'unit-test',
      },
    });
    expect(importRes.statusCode).toBe(200);
    expect(
      importRes.json<{ inserted: number; cache: { cachedWordCount: number } }>(),
    ).toMatchObject({
      inserted: 2,
      cache: { cachedWordCount: 3 },
    });

    const testHit = await app.inject({
      method: 'POST',
      url: '/api/inkwash/sensitive-check',
      headers: { cookie: normalCookie, origin: 'https://inkwash.example.com' },
      payload: { text: '这里出现了红线 违禁词用来验证缓存命中。' },
    });
    expect(testHit.statusCode).toBe(200);
    expect(testHit.json<SensitiveWordCheckResult>()).toMatchObject({
      blocked: true,
      hasMatches: true,
      cacheWordCount: 3,
    });

    const blockedScan = await app.inject({
      method: 'POST',
      url: '/api/inkwash/scan',
      headers: { cookie: normalCookie, origin: 'https://inkwash.example.com' },
      payload: { text: '正文里面包含了红线违禁词应该在路由前被拦截。' },
    });
    expect(blockedScan.statusCode).toBe(422);
    expect(blockedScan.json<{ code: string }>().code).toBe('SENSITIVE_WORD_BLOCKED');
    expect(inkwashFetch).not.toHaveBeenCalled();

    const summaryAfterBlock = await app.inject({
      method: 'GET',
      url: '/api/account/summary',
      headers: { cookie: normalCookie },
    });
    expect(summaryAfterBlock.json<CreditsSummary>().balance).toBe(100);

    // Disable matched word and verify scan passes now
    const disableWord = await app.inject({
      method: 'PATCH',
      url: `/api/admin/sensitive-words/${createdWord.id}`,
      headers: { cookie: adminCookie, origin: 'https://inkwash.example.com' },
      payload: { enabled: false },
    });
    expect(disableWord.statusCode).toBe(200);

    const passedScan = await app.inject({
      method: 'POST',
      url: '/api/inkwash/scan',
      headers: { cookie: normalCookie, origin: 'https://inkwash.example.com' },
      payload: { text: '正文里面包含了红线违禁词但规则停用后应可正常扫描。' },
    });
    expect(passedScan.statusCode).toBe(200);
    expect(inkwashFetch).toHaveBeenCalledTimes(1);

    await app.close();
  });

  it('persists Turnstile config in DB, protects login and check-in when enabled, and bypasses in local dev', async () => {
    const turnstileFetch = vi.fn((_input: string | URL, init?: RequestInit) => {
      const body = new URLSearchParams(typeof init?.body === 'string' ? init.body : '');
      const token = body.get('response');
      if (token === 'ok-login') {
        return Promise.resolve(
          new Response(
            JSON.stringify({ success: true, hostname: 'inkwash.example.com', action: 'login' }),
            { status: 200 },
          ),
        );
      }
      if (token === 'ok-checkin') {
        return Promise.resolve(
          new Response(
            JSON.stringify({ success: true, hostname: 'inkwash.example.com', action: 'checkin' }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({ success: false, 'error-codes': ['invalid-input-response'] }),
          { status: 200 },
        ),
      );
    }) as unknown as typeof fetch;

    const prodConfig = loadGatewayConfig(
      testEnv({
        GOOGLE_CLIENT_ID: 'google-ts-id',
        GOOGLE_CLIENT_SECRET: 'google-ts-secret',
      }),
    );
    const repo = new MemoryGatewayRepository(prodConfig);
    await repo.init();

    const app = await buildGatewayApp({
      config: prodConfig,
      repository: repo,
      turnstileFetch,
      logger: false,
    });

    const adminCookie = makeSessionCookie(
      { id: 'google:admin1', provider: 'google', name: 'Site Admin', email: 'admin@example.com' },
      prodConfig.sessionSecret,
    );
    const userCookie = makeSessionCookie(
      { id: 'google:u20', provider: 'google', name: 'User 20', email: 'u20@example.com' },
      prodConfig.sessionSecret,
    );

    const sysUpdate = await app.inject({
      method: 'PUT',
      url: '/api/admin/system-config',
      headers: { cookie: adminCookie, origin: 'https://inkwash.example.com' },
      payload: {
        turnstile: {
          enabled: true,
          siteKey: '0x4AAAAAAB_TEST_SITEKEY',
          secretKey: '0x4AAAAAAB_SUPER_SECRET',
          protectLogin: true,
          protectCheckin: true,
        },
      },
    });
    expect(sysUpdate.statusCode).toBe(200);
    expect(sysUpdate.json<AdminSystemConfig>().turnstile).toEqual({
      enabled: true,
      siteKey: '0x4AAAAAAB_TEST_SITEKEY',
      hasSecretKey: true,
      protectLogin: true,
      protectCheckin: true,
    });
    expect(JSON.stringify(sysUpdate.json())).not.toContain('0x4AAAAAAB_SUPER_SECRET');

    const caps = (
      await app.inject({ method: 'GET', url: '/api/capabilities' })
    ).json<GatewayCapabilities>();
    expect(caps.turnstile).toEqual({
      enabled: true,
      siteKey: '0x4AAAAAAB_TEST_SITEKEY',
      protectLogin: true,
      protectCheckin: true,
    });

    // Passcode login rejects missing token, accepts ok-login
    const passMissing = await app.inject({
      method: 'POST',
      url: '/api/auth/passcode',
      headers: { origin: 'https://inkwash.example.com' },
      payload: { passcode: 'owner-secret' },
    });
    expect(passMissing.statusCode).toBe(400);
    expect(passMissing.json<{ code: string }>().code).toBe('TURNSTILE_REQUIRED');

    const passOk = await app.inject({
      method: 'POST',
      url: '/api/auth/passcode',
      headers: { origin: 'https://inkwash.example.com' },
      payload: { passcode: 'owner-secret', turnstileToken: 'ok-login' },
    });
    expect(passOk.statusCode).toBe(200);

    // OAuth login rejects without pre-verified single-use cookie
    const oauthNoCookie = await app.inject({
      method: 'GET',
      url: '/api/auth/login/google',
    });
    expect(oauthNoCookie.statusCode).toBe(302);
    expect(oauthNoCookie.headers.location).toContain('authError=turnstile_failed');

    // Pre-verify grants single-use cookie
    const preVerify = await app.inject({
      method: 'POST',
      url: '/api/auth/turnstile/verify',
      headers: { origin: 'https://inkwash.example.com' },
      payload: { token: 'ok-login' },
    });
    expect(preVerify.statusCode).toBe(200);
    const setCookies = preVerify.headers['set-cookie'];
    const passCookie = Array.isArray(setCookies)
      ? setCookies[0]!.split(';', 1)[0]!
      : String(setCookies).split(';', 1)[0]!;

    const oauthWithCookie = await app.inject({
      method: 'GET',
      url: '/api/auth/login/google',
      headers: { cookie: passCookie },
    });
    expect(oauthWithCookie.statusCode).toBe(302);
    expect(oauthWithCookie.headers.location).toContain('accounts.google.com');

    // Replay of same single-use cookie is blocked
    const oauthReplay = await app.inject({
      method: 'GET',
      url: '/api/auth/login/google',
      headers: { cookie: passCookie },
    });
    expect(oauthReplay.statusCode).toBe(302);
    expect(oauthReplay.headers.location).toContain('authError=turnstile_failed');

    // Check-in rejects missing/wrong token, succeeds on ok-checkin
    const checkinMissing = await app.inject({
      method: 'POST',
      url: '/api/account/checkin',
      headers: { cookie: userCookie, origin: 'https://inkwash.example.com' },
      payload: {},
    });
    expect(checkinMissing.statusCode).toBe(400);

    const checkinOk = await app.inject({
      method: 'POST',
      url: '/api/account/checkin',
      headers: { cookie: userCookie, origin: 'https://inkwash.example.com' },
      payload: { turnstileToken: 'ok-checkin' },
    });
    expect(checkinOk.statusCode).toBe(200);
    expect(checkinOk.json<{ ok: boolean; creditsAwarded: number }>().creditsAwarded).toBe(50);

    await app.close();

    // Local dev automatically disables Turnstile enforcement without touching stored DB config
    const devConfig = loadGatewayConfig({
      NODE_ENV: 'development',
      AUTH_REQUIRED: 'false',
      PUBLIC_BASE_URL: 'http://localhost:18390',
      ALLOWED_ORIGINS: 'http://localhost:18390',
      SESSION_SECRET: prodConfig.sessionSecret,
    });
    const devApp = await buildGatewayApp({ config: devConfig, repository: repo, logger: false });
    const devCaps = (
      await devApp.inject({ method: 'GET', url: '/api/capabilities' })
    ).json<GatewayCapabilities>();
    expect(devCaps.turnstile.enabled).toBe(false);
    const devCheckin = await devApp.inject({
      method: 'POST',
      url: '/api/account/checkin',
      headers: { origin: 'http://localhost:18390' },
      payload: {},
    });
    expect(devCheckin.statusCode).toBe(200);
    await devApp.close();
  });
});
