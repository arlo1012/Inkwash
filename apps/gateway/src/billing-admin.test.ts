import { describe, expect, it, vi } from 'vitest';
import type {
  AccountOverview,
  AdminModelConfig,
  AdminOverview,
  AdminSystemConfig,
  CallLogItem,
  CreditLedgerItem,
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
    INKWASH_WARM_TTL_SEC: '0',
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
          new Response(JSON.stringify({ status: 'ok', version: '1.0.0-test' }), { status: 200 }),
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

  it('toggles allowRegistration dynamically, blocks new OAuth & /api/auth/register signups, and allows existing users', async () => {
    let activeOAuthUser = {
      id: 101,
      username: 'existing_writer',
      name: 'Existing Writer',
      active: true,
      silenced: false,
      trust_level: 2,
    };
    const oauthFetch = vi.fn((input: string | URL) => {
      const url = String(input);
      if (url.includes('/oauth2/token')) {
        return Promise.resolve(
          new Response(JSON.stringify({ access_token: 'ld-access-tok' }), { status: 200 }),
        );
      }
      if (url.includes('/api/user')) {
        return Promise.resolve(new Response(JSON.stringify(activeOAuthUser), { status: 200 }));
      }
      return Promise.resolve(new Response('not found', { status: 404 }));
    }) as unknown as typeof fetch;

    const config = loadGatewayConfig(
      testEnv({
        LINUXDO_CLIENT_ID: 'ld-cid',
        LINUXDO_CLIENT_SECRET: 'ld-csec',
      }),
    );
    expect(config.allowRegistration).toBe(true);
    const repo = new MemoryGatewayRepository(config);
    await repo.init();
    const app = await buildGatewayApp({ config, repository: repo, oauthFetch, logger: false });

    const adminCookie = makeSessionCookie(
      { id: 'google:admin1', provider: 'google', name: 'Site Admin', email: 'admin@example.com' },
      config.sessionSecret,
    );

    const completeOAuth = async (intent?: 'login' | 'register') => {
      const loginUrl = intent
        ? `/api/auth/login/linuxdo?returnTo=/&intent=${intent}`
        : '/api/auth/login/linuxdo?returnTo=/';
      const loginRes = await app.inject({ method: 'GET', url: loginUrl });
      if (String(loginRes.headers.location).includes('authError=')) {
        return { loginRes, cbRes: null };
      }
      const state = new URL(String(loginRes.headers.location)).searchParams.get('state')!;
      const stateCookie = loginRes.cookies.find((c) =>
        c.name.startsWith('__Host-inkwash_oauth_state_'),
      )!;
      const cbRes = await app.inject({
        method: 'GET',
        url: `/api/auth/callback/linuxdo?code=code-${activeOAuthUser.id}&state=${encodeURIComponent(state)}`,
        cookies: { [stateCookie.name]: stateCookie.value },
      });
      return { loginRes, cbRes };
    };

    try {
      // 1. Default open: capabilities & /api/auth/me expose allowRegistration=true
      const capsOpen = (
        await app.inject({ method: 'GET', url: '/api/capabilities' })
      ).json<GatewayCapabilities>();
      expect(capsOpen.allowRegistration).toBe(true);
      const meOpen = (await app.inject({ method: 'GET', url: '/api/auth/me' })).json<{
        allowRegistration: boolean;
      }>();
      expect(meOpen.allowRegistration).toBe(true);

      // Existing user signs up while registration is open
      const firstSignup = await completeOAuth('register');
      expect(firstSignup.cbRes?.statusCode).toBe(302);
      expect(firstSignup.cbRes?.headers.location).toBe('https://inkwash.example.com/');
      expect(firstSignup.cbRes?.cookies.some((c) => c.name === '__Host-inkwash_session')).toBe(
        true,
      );

      // /api/auth/register when open returns 400 OAUTH_REGISTRATION_ONLY
      const regOpen = await app.inject({
        method: 'POST',
        url: '/api/auth/register',
        headers: { origin: 'https://inkwash.example.com' },
        payload: {},
      });
      expect(regOpen.statusCode).toBe(400);
      expect(regOpen.json<{ code: string }>().code).toBe('OAUTH_REGISTRATION_ONLY');

      // 2. Admin disables allowRegistration at runtime
      const disableReg = await app.inject({
        method: 'PUT',
        url: '/api/admin/system-config',
        headers: { cookie: adminCookie, origin: 'https://inkwash.example.com' },
        payload: { allowRegistration: false },
      });
      expect(disableReg.statusCode).toBe(200);
      expect(disableReg.json<AdminSystemConfig>().allowRegistration).toBe(false);

      const capsClosed = (
        await app.inject({ method: 'GET', url: '/api/capabilities' })
      ).json<GatewayCapabilities>();
      expect(capsClosed.allowRegistration).toBe(false);
      const meClosed = (await app.inject({ method: 'GET', url: '/api/auth/me' })).json<{
        allowRegistration: boolean;
      }>();
      expect(meClosed.allowRegistration).toBe(false);

      // POST /api/auth/register returns 403 REGISTRATION_DISABLED
      const regBlocked = await app.inject({
        method: 'POST',
        url: '/api/auth/register',
        headers: { origin: 'https://inkwash.example.com' },
        payload: {},
      });
      expect(regBlocked.statusCode).toBe(403);
      expect(regBlocked.json<{ code: string; error: string }>()).toEqual({
        code: 'REGISTRATION_DISABLED',
        error: '当前已关闭新用户注册',
      });

      // OAuth login with intent=register is immediately rejected
      const intentBlocked = await completeOAuth('register');
      expect(intentBlocked.loginRes.statusCode).toBe(302);
      expect(intentBlocked.loginRes.headers.location).toBe(
        'https://inkwash.example.com/?authError=registration_disabled',
      );

      // Brand-new OAuth user via normal login is blocked at callback without creating user
      activeOAuthUser = {
        id: 202,
        username: 'brand_new_user',
        name: 'Newcomer',
        active: true,
        silenced: false,
        trust_level: 2,
      };
      const newBlocked = await completeOAuth();
      expect(newBlocked.cbRes?.statusCode).toBe(302);
      expect(newBlocked.cbRes?.headers.location).toBe(
        'https://inkwash.example.com/?authError=registration_disabled',
      );
      expect(newBlocked.cbRes?.cookies.some((c) => c.name === '__Host-inkwash_session')).toBe(
        false,
      );
      expect(await repo.getUserById('linuxdo:202')).toBeNull();

      // Existing OAuth user can STILL log in cleanly
      activeOAuthUser = {
        id: 101,
        username: 'existing_writer',
        name: 'Existing Writer',
        active: true,
        silenced: false,
        trust_level: 2,
      };
      const existingOk = await completeOAuth();
      expect(existingOk.cbRes?.statusCode).toBe(302);
      expect(existingOk.cbRes?.headers.location).toBe('https://inkwash.example.com/');
      expect(existingOk.cbRes?.cookies.some((c) => c.name === '__Host-inkwash_session')).toBe(true);
    } finally {
      await app.close();
    }
  });

  it('enriches usage_charge ledger rows with callLog summary and supports ?kind= filtering', async () => {
    const inkwashFetch = vi.fn((input: string | URL) => {
      if (String(input).endsWith('/v1/jev/scan')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              chars: 20,
              segment_ai_prob: 0.15,
              usage: { prompt_tokens: 1200, completion_tokens: 0 },
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(new Response('not found', { status: 404 }));
    }) as unknown as typeof fetch;

    const config = loadGatewayConfig(testEnv({ DEFAULT_SIGNUP_CREDITS: '200' }));
    const app = await buildGatewayApp({ config, inkwashFetch, logger: false });
    const userCookie = makeSessionCookie(
      { id: 'google:ledger-user', provider: 'google', name: 'Ledger User' },
      config.sessionSecret,
    );

    try {
      await app.inject({
        method: 'POST',
        url: '/api/account/checkin',
        headers: { cookie: userCookie, origin: 'https://inkwash.example.com' },
      });
      const scanRes = await app.inject({
        method: 'POST',
        url: '/api/inkwash/scan',
        headers: { cookie: userCookie, origin: 'https://inkwash.example.com' },
        payload: { text: '这是一段用来验证积分流水与引擎调用关联信息的中文正文。' },
      });
      expect(scanRes.statusCode).toBe(200);

      const allLedger = (
        await app.inject({
          method: 'GET',
          url: '/api/account/ledger',
          headers: { cookie: userCookie },
        })
      ).json<{ items: CreditLedgerItem[]; total: number }>();
      expect(allLedger.total).toBe(3);

      const usageRow = allLedger.items.find((i) => i.kind === 'usage_charge');
      expect(usageRow?.callLog).toMatchObject({
        operation: 'scan',
        modelId: 'default',
        status: 'ok',
        totalTokens: 1200,
      });

      const checkinRow = allLedger.items.find((i) => i.kind === 'daily_checkin');
      expect(checkinRow?.callLog).toBeNull();

      const filtered = (
        await app.inject({
          method: 'GET',
          url: '/api/account/ledger?kind=usage_charge',
          headers: { cookie: userCookie },
        })
      ).json<{ items: CreditLedgerItem[]; total: number }>();
      expect(filtered.total).toBe(1);
      expect(filtered.items[0]?.kind).toBe('usage_charge');

      const invalidKind = await app.inject({
        method: 'GET',
        url: '/api/account/ledger?kind=invalid_kind',
        headers: { cookie: userCookie },
      });
      expect(invalidKind.statusCode).toBe(400);
    } finally {
      await app.close();
    }
  });

  it('toggles showLandingPage at runtime and strictly enforces 401 AUTH_REQUIRED across all detect/rewrite routes when authRequired=true', async () => {
    const inkwashFetch = vi.fn(() =>
      Promise.resolve(new Response(JSON.stringify({ status: 'ok' }), { status: 200 })),
    ) as unknown as typeof fetch;

    expect(loadGatewayConfig(testEnv()).showLandingPage).toBe(true);
    expect(loadGatewayConfig(testEnv({ SHOW_LANDING_PAGE: 'false' })).showLandingPage).toBe(false);

    const config = loadGatewayConfig(
      testEnv({
        NODE_ENV: 'production',
        AUTH_REQUIRED: 'true',
        SHOW_LANDING_PAGE: 'true',
      }),
    );
    const repo = new MemoryGatewayRepository(config);
    await repo.init();
    const app = await buildGatewayApp({ config, repository: repo, inkwashFetch, logger: false });
    const adminCookie = makeSessionCookie(
      { id: 'google:admin1', provider: 'google', name: 'Site Admin', email: 'admin@example.com' },
      config.sessionSecret,
    );

    try {
      const capsBefore = (
        await app.inject({ method: 'GET', url: '/api/capabilities' })
      ).json<GatewayCapabilities>();
      expect(capsBefore.showLandingPage).toBe(true);
      expect(capsBefore.authRequired).toBe(true);
      const meBefore = (await app.inject({ method: 'GET', url: '/api/auth/me' })).json<{
        showLandingPage: boolean;
      }>();
      expect(meBefore.showLandingPage).toBe(true);

      // Toggle showLandingPage -> false at runtime via Admin API
      const putRes = await app.inject({
        method: 'PUT',
        url: '/api/admin/system-config',
        headers: { cookie: adminCookie, origin: 'https://inkwash.example.com' },
        payload: { showLandingPage: false },
      });
      expect(putRes.statusCode).toBe(200);
      expect(putRes.json<AdminSystemConfig>().showLandingPage).toBe(false);

      const capsAfter = (
        await app.inject({ method: 'GET', url: '/api/capabilities' })
      ).json<GatewayCapabilities>();
      expect(capsAfter.showLandingPage).toBe(false);
      expect(capsAfter.authRequired).toBe(true);
      const meAfter = (await app.inject({ method: 'GET', url: '/api/auth/me' })).json<{
        showLandingPage: boolean;
      }>();
      expect(meAfter.showLandingPage).toBe(false);

      // Even with showLandingPage=false (direct workspace entry), EVERY detect/rewrite/job route must reject unauthenticated callers with 401
      const originHeaders = { origin: 'https://inkwash.example.com' };
      const unauthChecks: Array<{
        method: 'GET' | 'POST' | 'DELETE';
        url: string;
        headers?: Record<string, string>;
        payload?: Record<string, unknown>;
      }> = [
        { method: 'GET', url: '/api/inkwash/health' },
        {
          method: 'POST',
          url: '/api/inkwash/sensitive-check',
          headers: originHeaders,
          payload: { text: '这是一段未登录尝试检测敏感词的中文正文。' },
        },
        {
          method: 'POST',
          url: '/api/inkwash/scan',
          headers: originHeaders,
          payload: { text: '这是一段未登录尝试检测AI味的中文正文内容。' },
        },
        {
          method: 'POST',
          url: '/api/inkwash/jobs/rewrite',
          headers: originHeaders,
          payload: { text: '这是一段未登录尝试整章改写的中文正文内容。' },
        },
        { method: 'GET', url: '/api/inkwash/jobs/job-123' },
        { method: 'DELETE', url: '/api/inkwash/jobs/job-123', headers: originHeaders },
        { method: 'DELETE', url: '/api/inkwash/jobs/by-op/op_12345678', headers: originHeaders },
        {
          method: 'POST',
          url: '/api/inkwash/surgical',
          headers: originHeaders,
          payload: { text: '这是一段未登录尝试局部精修的中文正文内容。' },
        },
        {
          method: 'POST',
          url: '/api/inkwash/surgical-batch',
          headers: originHeaders,
          payload: { items: [{ text: '这是一段未登录尝试批量精修的中文正文内容。' }] },
        },
      ];

      for (const reqOpts of unauthChecks) {
        const res = await app.inject(reqOpts);
        expect(res.statusCode, `${reqOpts.method} ${reqOpts.url}`).toBe(401);
        expect(res.json<{ code: string }>().code).toBe('AUTH_REQUIRED');
      }
      expect(inkwashFetch).not.toHaveBeenCalled();

      // Persistence check: stored system_config retains showLandingPage=false across restart
      const stored = await repo.getStoredSystemConfig();
      expect(stored?.showLandingPage).toBe(false);
    } finally {
      await app.close();
    }
  });

  it('refunds reserved credits on graceful gateway close() and reclaims expired reservations idempotently', async () => {
    const config = loadGatewayConfig(
      testEnv({ BILLING_ENABLED: 'true', SIGNUP_BONUS_CREDITS: '50' }),
    );
    const repo = new MemoryGatewayRepository(config);
    await repo.init();

    // Never-resolving rewrite upstream so job stays in-flight when app.close() runs
    const inkwashFetch = vi.fn((input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith('/health')) {
        return Promise.resolve(new Response(JSON.stringify({ status: 'ok' }), { status: 200 }));
      }
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'));
        });
      });
    }) as unknown as typeof fetch;

    const app = await buildGatewayApp({ config, repository: repo, inkwashFetch, logger: false });
    const user = {
      id: 'google:refund_user',
      provider: 'google',
      name: 'Refund User',
      email: 'refund@example.com',
    };
    const cookie = makeSessionCookie(user, config.sessionSecret);
    await repo.ensureUser(user, false);
    const initialBalance = (await repo.getUserById(user.id))!.creditBalance;
    expect(initialBalance).toBeGreaterThanOrEqual(50);

    // Warm health lock first so /api/inkwash/jobs/rewrite passes health guard
    const healthRes = await app.inject({
      method: 'GET',
      url: '/api/inkwash/health',
      headers: { cookie },
    });
    expect(healthRes.statusCode).toBe(200);
    const setCookies = healthRes.cookies;
    const actorCookie = setCookies.map((c) => `${c.name}=${c.value}`).join('; ');
    const fullCookie = actorCookie ? `${cookie}; ${actorCookie}` : cookie;

    const startRes = await app.inject({
      method: 'POST',
      url: '/api/inkwash/jobs/rewrite',
      headers: { cookie: fullCookie, origin: 'https://inkwash.example.com' },
      payload: { text: '这是一段足够长度的正文用于验证网关停机时预占积分自动退回。'.repeat(10) },
    });
    expect(startRes.statusCode).toBe(202);
    const duringBalance = (await repo.getUserById(user.id))!.creditBalance;
    expect(duringBalance).toBeLessThan(initialBalance);

    // Graceful shutdown must cancel the in-flight job and refund pre-reserved credits before closing repo
    await app.close();
    const afterCloseUser = (await repo.getUserById(user.id))!;
    expect(afterCloseUser.creditBalance).toBe(initialBalance);
    expect(afterCloseUser.totalCreditsSpent).toBe(0);

    // Crash recovery: orphaned expired reservation is reclaimed once, and late settlement is idempotent
    const reserved = await repo.reserveCredits(user.id, 12, 'res_crash_1', '模拟宕机预占', 100);
    expect(reserved.balanceAfter).toBe(initialBalance - 12);
    const reclaimed = await repo.reclaimExpiredReservations(new Date(Date.now() + 5_000));
    expect(reclaimed).toEqual({ reclaimedCount: 1, refundedCredits: 12 });
    expect((await repo.getUserById(user.id))!.creditBalance).toBe(initialBalance);

    const refundLedger = await repo.listLedger(user.id, 10, 0, 'refund');
    expect(refundLedger.total).toBe(1);
    expect(refundLedger.items[0]).toMatchObject({
      delta: 12,
      kind: 'refund',
      refType: 'reservation_expired',
      refId: 'res_crash_1',
    });

    // Late settlement against already-reclaimed reservation MUST NOT double-refund or charge
    const lateSettled = await repo.settleReservedCall(
      {
        requestId: 'req_late_1',
        userId: user.id,
        modelId: 'default',
        modelName: '默认模型',
        operation: 'rewrite',
        status: 'cancelled',
        httpStatus: 503,
        errorCode: 'SERVER_SHUTDOWN',
        inputChars: 100,
        outputChars: 0,
        inputTokens: 50,
        outputTokens: 0,
        totalTokens: 50,
        tokenSource: 'estimated',
        creditsCharged: 0,
        queueWaitMs: 0,
        elapsedMs: 1000,
        upstreamVersion: null,
        clientIp: null,
      },
      {
        userId: user.id,
        reservedCredits: 12,
        desiredCredits: 0,
        note: '重复退回尝试',
        reservationId: 'res_crash_1',
      },
    );
    expect(lateSettled.creditsCharged).toBe(0);
    expect((await repo.getUserById(user.id))!.creditBalance).toBe(initialBalance);
  });
});
