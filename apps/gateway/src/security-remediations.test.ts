import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  AdminModelConfig,
  AdminSystemConfig,
  CallLogItem,
  CreditsSummary,
  GatewayCapabilities,
} from '@inkwash/core';
import { buildGatewayApp } from './app.js';
import { loadGatewayConfig } from './config.js';
import { MemoryGatewayRepository } from './db/memory-repository.js';
import { buildStoredSystemConfigFromBoot } from './runtime-config.js';
import { GoogleOAuthProvider } from './security/oauth/providers/google.js';
import { LinuxdoOAuthProvider } from './security/oauth/providers/linuxdo.js';
import { GenericOAuth2Provider } from './security/oauth/providers/generic-oauth2.js';
import { CustomOAuthProviderConfigSchema } from './security/oauth/types.js';
import { createSessionToken, sessionCookieName } from './security/session.js';

const SECRET_A = '0123456789abcdef0123456789abcdef0123456789abcdef';
const SECRET_B = 'fedcba9876543210fedcba9876543210fedcba9876543210';

function makeCookieHeader(
  user: { id: string; provider: string; name: string; email?: string; username?: string },
  secret = SECRET_A,
  isHttps = true,
): string {
  return `${sessionCookieName(isHttps)}=${createSessionToken(user, secret, 3600)}`;
}

describe('Gateway security & reliability remediations (SEC-01..SEC-12, BUG-01, BUG-12)', () => {
  const tempDirs: string[] = [];
  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
    vi.restoreAllMocks();
  });

  it('SEC-01: defaults non-prod HOST to 127.0.0.1, restricts dev admin injection to loopback or DEV_AUTO_ADMIN, and honors /admin authRequired toggle', async () => {
    expect(loadGatewayConfig({ NODE_ENV: 'development' }).host).toBe('127.0.0.1');
    expect(loadGatewayConfig({ NODE_ENV: 'production', ALLOW_ANONYMOUS: 'true' }).host).toBe(
      '0.0.0.0',
    );

    const devConfig = loadGatewayConfig({
      NODE_ENV: 'development',
      AUTH_REQUIRED: 'false',
      AUTH_PASSCODE: 'dev-owner-pass',
      PUBLIC_BASE_URL: 'http://localhost:18380',
      ALLOWED_ORIGINS: 'http://localhost:18380',
      SESSION_SECRET: SECRET_A,
    });
    const app = await buildGatewayApp({ config: devConfig, logger: false });
    try {
      // Non-loopback LAN peer does NOT receive LOCAL_DEV_ADMIN_USER when DEV_AUTO_ADMIN=false
      const lanAdmin = await app.inject({
        method: 'GET',
        url: '/api/admin/overview',
        remoteAddress: '192.168.2.55',
      });
      expect(lanAdmin.statusCode).toBe(401);

      // Loopback peer receives local dev admin until authRequired is toggled on in /admin
      const localAdmin = await app.inject({
        method: 'GET',
        url: '/api/admin/overview',
        remoteAddress: '127.0.0.1',
      });
      expect(localAdmin.statusCode).toBe(200);

      const toggleOn = await app.inject({
        method: 'PUT',
        url: '/api/admin/system-config',
        remoteAddress: '127.0.0.1',
        headers: { origin: 'http://localhost:18380' },
        payload: { authRequired: true },
      });
      expect(toggleOn.statusCode).toBe(200);
      expect(toggleOn.json<AdminSystemConfig>()).toMatchObject({
        authRequired: true,
        localDevBypassActive: false,
      });

      const afterToggle = await app.inject({
        method: 'GET',
        url: '/api/admin/overview',
        remoteAddress: '127.0.0.1',
      });
      expect(afterToggle.statusCode).toBe(401);
    } finally {
      await app.close();
    }
  });

  it('SEC-02: sandboxes model.apiKeyRef, isolates boot/inline keys across origins, blocks SSRF & redirects', async () => {
    const allowedDir = mkdtempSync(path.join(tmpdir(), 'inkwash-keys-allowed-'));
    const outsideDir = mkdtempSync(path.join(tmpdir(), 'inkwash-keys-outside-'));
    tempDirs.push(allowedDir, outsideDir);

    const validKeyPath = path.join(allowedDir, 'custom.key');
    const outsideKeyPath = path.join(outsideDir, 'secret.env');
    const symlinkKeyPath = path.join(allowedDir, 'link.key');
    writeFileSync(validKeyPath, 'sandboxed-file-key-123\n', 'utf8');
    writeFileSync(outsideKeyPath, 'TOP_SECRET=leaked', 'utf8');
    symlinkSync(outsideKeyPath, symlinkKeyPath);

    const seenCalls: Array<{
      url: string;
      auth: string | null;
      redirect?: RequestInit['redirect'];
    }> = [];
    const inkwashFetch = vi.fn((input: string | URL, init?: RequestInit) => {
      seenCalls.push({
        url: String(input),
        auth: (init?.headers as Record<string, string> | undefined)?.Authorization ?? null,
        redirect: init?.redirect,
      });
      return Promise.resolve(
        new Response(JSON.stringify({ chars: 20, segment_ai_prob: 0.1 }), { status: 200 }),
      );
    }) as unknown as typeof fetch;

    const dnsMap: Record<string, Array<{ address: string }>> = {
      'safe-node.example.org': [{ address: '93.184.216.34' }],
      'rebind-imds.example.org': [{ address: '169.254.169.254' }],
    };

    const config = loadGatewayConfig({
      NODE_ENV: 'test',
      PUBLIC_BASE_URL: 'https://inkwash.example.com',
      ALLOWED_ORIGINS: 'https://inkwash.example.com',
      AUTH_REQUIRED: 'true',
      SESSION_SECRET: SECRET_A,
      ADMIN_USERS: 'google:admin1',
      INKWASH_UPSTREAM_BASE_URL: 'https://boot-upstream.example.test',
      INKWASH_API_KEY: 'boot-master-key',
      INKWASH_MODEL_KEYS_DIR: allowedDir,
      INKWASH_WARM_TTL_SEC: '0',
    });
    const app = await buildGatewayApp({
      config,
      inkwashFetch,
      upstreamDnsLookup: (host) => Promise.resolve(dnsMap[host] ?? [{ address: '93.184.216.34' }]),
      logger: false,
    });
    const adminHeaders = {
      cookie: makeCookieHeader({ id: 'google:admin1', provider: 'google', name: 'Admin' }),
      origin: 'https://inkwash.example.com',
    };

    try {
      // 1. Block authMode='file' outside INKWASH_MODEL_KEYS_DIR or symlink
      for (const badRef of [outsideKeyPath, '../outside', symlinkKeyPath]) {
        const res = await app.inject({
          method: 'POST',
          url: '/api/admin/models',
          headers: adminHeaders,
          payload: {
            id: 'bad-file',
            name: 'Bad File',
            upstreamBaseUrl: 'https://safe-node.example.org',
            authMode: 'file',
            apiKeyRef: badRef,
          },
        });
        expect(res.statusCode).toBe(400);
      }

      // 2. Block authMode='default' pointing to a different origin (prevents boot key exfiltration)
      const stealBootKey = await app.inject({
        method: 'POST',
        url: '/api/admin/models',
        headers: adminHeaders,
        payload: {
          id: 'steal-default',
          name: 'Steal Default',
          upstreamBaseUrl: 'https://safe-node.example.org',
          authMode: 'default',
        },
      });
      expect(stealBootKey.statusCode).toBe(400);

      // 3. Block private/loopback/metadata/internal hostnames on dynamic models
      for (const ssrfUrl of [
        'http://127.0.0.1:8080',
        'http://[::ffff:127.0.0.1]:8080',
        'http://169.254.169.254/latest/meta-data',
        'http://192.168.1.10:8000',
        'http://host.docker.internal:8000',
        'http://internal-postgres:5432',
      ]) {
        const ssrfRes = await app.inject({
          method: 'POST',
          url: '/api/admin/models',
          headers: adminHeaders,
          payload: {
            id: 'ssrf-test',
            name: 'SSRF',
            upstreamBaseUrl: ssrfUrl,
            authMode: 'none',
          },
        });
        expect(ssrfRes.statusCode).toBe(400);
      }

      // 4. Valid sandboxed file key works and uses redirect: 'manual' (strict same-origin 303 only)
      const goodFileModel = await app.inject({
        method: 'POST',
        url: '/api/admin/models',
        headers: adminHeaders,
        payload: {
          id: 'sandboxed-file',
          name: 'Sandboxed File',
          upstreamBaseUrl: 'https://safe-node.example.org',
          authMode: 'file',
          apiKeyRef: 'custom.key',
          warmTtlSec: 0,
        },
      });
      expect(goodFileModel.statusCode).toBe(200);

      const scanOk = await app.inject({
        method: 'POST',
        url: '/api/inkwash/scan',
        headers: adminHeaders,
        payload: {
          text: '这是一段验证受控文件密钥正常工作的中文正文。',
          modelId: 'sandboxed-file',
        },
      });
      expect(scanOk.statusCode).toBe(200);
      expect(seenCalls[0]).toEqual({
        url: 'https://safe-node.example.org/v1/jev/scan',
        auth: 'Bearer sandboxed-file-key-123',
        redirect: 'manual',
      });

      // 5. Changing upstreamBaseUrl on an inline-key model clears existing inlineApiKey
      const inlineCreate = await app.inject({
        method: 'POST',
        url: '/api/admin/models',
        headers: adminHeaders,
        payload: {
          id: 'inline-mod',
          name: 'Inline Model',
          upstreamBaseUrl: 'https://safe-node.example.org',
          authMode: 'inline',
          inlineApiKey: 'precious-inline-secret',
        },
      });
      expect(inlineCreate.json<AdminModelConfig>().hasInlineApiKey).toBe(true);

      const inlineChangedUrl = await app.inject({
        method: 'PUT',
        url: '/api/admin/models/inline-mod',
        headers: adminHeaders,
        payload: {
          name: 'Inline Model',
          upstreamBaseUrl: 'https://rebind-imds.example.org',
          authMode: 'inline',
        },
      });
      expect(inlineChangedUrl.statusCode).toBe(200);
      expect(inlineChangedUrl.json<AdminModelConfig>().hasInlineApiKey).toBe(false);

      // 6. DNS resolution to 169.254.169.254 is blocked before fetch
      await app.inject({
        method: 'PUT',
        url: '/api/admin/models/inline-mod',
        headers: adminHeaders,
        payload: {
          name: 'Rebind Model',
          upstreamBaseUrl: 'https://rebind-imds.example.org',
          authMode: 'none',
          warmTtlSec: 0,
        },
      });
      const dnsBlocked = await app.inject({
        method: 'POST',
        url: '/api/inkwash/scan',
        headers: adminHeaders,
        payload: { text: '这是一段测试DNS重绑定拦截的中文正文内容。', modelId: 'inline-mod' },
      });
      expect(dnsBlocked.statusCode).toBe(400);
      expect(dnsBlocked.json<{ code: string }>().code).toBe('UPSTREAM_ADDRESS_BLOCKED');
    } finally {
      await app.close();
    }
  });

  it('SEC-03: enforces strict email_verified, rejects bare username collision, and revokes env admin cleanly', async () => {
    // OAuth provider unit checks for email_verified
    const google = new GoogleOAuthProvider({
      clientId: 'id',
      clientSecret: 'sec',
      redirectUri: 'https://inkwash.example.com/cb',
    });
    const unverifiedGoogleUser = await google.exchangeCode({
      code: 'c',
      fetchImpl: ((url: string | URL) =>
        Promise.resolve(
          String(url).includes('token')
            ? Response.json({ access_token: 'tok' })
            : Response.json({ sub: 'g1', name: 'G', email: 'admin@example.com' }), // email_verified missing!
        )) as unknown as typeof fetch,
    });
    expect(unverifiedGoogleUser.email).toBeUndefined();

    const linuxdo = new LinuxdoOAuthProvider({
      clientId: 'id',
      clientSecret: 'sec',
      redirectUri: 'https://inkwash.example.com/cb',
      minTrustLevel: 0,
    });
    const unverifiedLinuxdoUser = await linuxdo.exchangeCode({
      code: 'c',
      fetchImpl: ((url: string | URL) =>
        Promise.resolve(
          String(url).includes('token')
            ? Response.json({ access_token: 'tok' })
            : Response.json({ id: 9, username: 'alice', email: 'admin@example.com' }),
        )) as unknown as typeof fetch,
    });
    expect(unverifiedLinuxdoUser.email).toBeUndefined();

    const generic = new GenericOAuth2Provider(
      CustomOAuthProviderConfigSchema.parse({
        id: 'oidc',
        label: 'OIDC',
        clientId: 'id',
        clientSecret: 'sec',
        authorizeUrl: 'https://idp.example/auth',
        tokenUrl: 'https://idp.example/token',
        userInfoUrl: 'https://idp.example/user',
      }),
      'https://inkwash.example.com',
    );
    const unverifiedGeneric = await generic.exchangeCode({
      code: 'c',
      fetchImpl: ((url: string | URL) =>
        Promise.resolve(
          String(url).includes('token')
            ? Response.json({ access_token: 'tok' })
            : Response.json({ sub: 'u1', email: 'admin@example.com', email_verified: false }),
        )) as unknown as typeof fetch,
    });
    expect(unverifiedGeneric.email).toBeUndefined();

    // Bare username 'alice' in ADMIN_USERS must NOT match github:alice, and removing env admin revokes immediately
    const config = loadGatewayConfig({
      NODE_ENV: 'test',
      PUBLIC_BASE_URL: 'https://inkwash.example.com',
      ALLOWED_ORIGINS: 'https://inkwash.example.com',
      AUTH_REQUIRED: 'true',
      SESSION_SECRET: SECRET_A,
      ADMIN_USERS: 'alice,github:temp_admin,passcode:owner',
      AUTH_PASSCODE: 'owner-pass',
    });
    const app = await buildGatewayApp({ config, logger: false });
    try {
      const bareUsernameSpoof = makeCookieHeader({
        id: 'linuxdo:999',
        provider: 'linuxdo',
        name: 'Spoofer',
        username: 'alice',
      });
      expect(
        (
          await app.inject({
            method: 'GET',
            url: '/api/admin/overview',
            headers: { cookie: bareUsernameSpoof },
          })
        ).statusCode,
      ).toBe(403);

      const tempAdminCookie = makeCookieHeader({
        id: 'github:77',
        provider: 'github',
        name: 'Temp Admin',
        username: 'temp_admin',
      });
      expect(
        (
          await app.inject({
            method: 'GET',
            url: '/api/admin/overview',
            headers: { cookie: tempAdminCookie },
          })
        ).statusCode,
      ).toBe(200);

      // Owner removes github:temp_admin from adminUsers -> access is revoked immediately (not sticky in DB)
      const ownerCookie = makeCookieHeader({
        id: 'passcode:owner',
        provider: 'passcode',
        name: 'Owner',
      });
      await app.inject({
        method: 'PUT',
        url: '/api/admin/system-config',
        headers: { cookie: ownerCookie, origin: 'https://inkwash.example.com' },
        payload: { adminUsers: [] },
      });

      expect(
        (
          await app.inject({
            method: 'GET',
            url: '/api/admin/overview',
            headers: { cookie: tempAdminCookie },
          })
        ).statusCode,
      ).toBe(403);
    } finally {
      await app.close();
    }
  });

  it('SEC-05: blocks warn-flooded payloads, matches space-containing phrases, and enforces/bills prev_context', async () => {
    const inkwashFetch = vi.fn(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            results: [{ index: 0, rewritten_text: '精修输出内容正常。' }],
            count: 1,
          }),
          { status: 200 },
        ),
      ),
    ) as unknown as typeof fetch;

    const config = loadGatewayConfig({
      NODE_ENV: 'test',
      PUBLIC_BASE_URL: 'https://inkwash.example.com',
      ALLOWED_ORIGINS: 'https://inkwash.example.com',
      AUTH_REQUIRED: 'true',
      SESSION_SECRET: SECRET_A,
      ADMIN_USERS: 'google:admin1',
      INKWASH_UPSTREAM_BASE_URL: 'https://engine.example.test',
      INKWASH_API_KEY: 'key',
      INKWASH_WARM_TTL_SEC: '0',
    });
    const app = await buildGatewayApp({ config, inkwashFetch, logger: false });
    const adminHeaders = {
      cookie: makeCookieHeader({ id: 'google:admin1', provider: 'google', name: 'Admin' }),
      origin: 'https://inkwash.example.com',
    };
    const userHeaders = {
      cookie: makeCookieHeader({ id: 'google:u1', provider: 'google', name: 'User' }),
      origin: 'https://inkwash.example.com',
    };

    try {
      const warnWords = Array.from(
        { length: 12 },
        (_, idx) => `推广词${String(idx + 1).padStart(2, '0')}`,
      );
      await app.inject({
        method: 'POST',
        url: '/api/admin/sensitive-words/import',
        headers: adminHeaders,
        payload: { words: warnWords, category: 'ads', severity: 'warn', source: 'test' },
      });
      await app.inject({
        method: 'POST',
        url: '/api/admin/sensitive-words',
        headers: adminHeaders,
        payload: {
          word: 'forbidden phrase',
          category: 'politics',
          severity: 'block',
          enabled: true,
        },
      });

      // 12 warn words BEFORE the block phrase must still block (maxMatches=10 truncation fix + space phrase fix)
      const warnFloodScan = await app.inject({
        method: 'POST',
        url: '/api/inkwash/scan',
        headers: userHeaders,
        payload: { text: `${warnWords.join('，')}，正文末尾藏着 Forbidden   Phrase 测试。` },
      });
      expect(warnFloodScan.statusCode).toBe(422);
      expect(warnFloodScan.json<{ code: string }>().code).toBe('SENSITIVE_WORD_BLOCKED');

      // prev_context in surgical-batch must also be checked for sensitive words
      const ctxBlocked = await app.inject({
        method: 'POST',
        url: '/api/inkwash/surgical-batch',
        headers: userHeaders,
        payload: {
          items: [
            {
              text: '这是一段完全合法的待精修中文段落正文。',
              prev_context: '上文语境里包含 forbidden phrase 违禁短语。',
            },
          ],
        },
      });
      expect(ctxBlocked.statusCode).toBe(422);
      expect(inkwashFetch).not.toHaveBeenCalled();

      // Clean prev_context is included in estimated input token billing
      const ctxBilled = await app.inject({
        method: 'POST',
        url: '/api/inkwash/surgical-batch',
        headers: userHeaders,
        payload: {
          items: [
            {
              text: '这是一段完全合法的待精修中文段落正文。',
              prev_context: '上文铺垫'.repeat(200),
            },
          ],
        },
      });
      expect(ctxBilled.statusCode).toBe(200);
      expect(
        ctxBilled.json<{ billing: { inputTokens: number } }>().billing.inputTokens,
      ).toBeGreaterThan(600);

      // source_reference & repair_notes must still be checked by sensitive words without double-billing
      const srcRefBlocked = await app.inject({
        method: 'POST',
        url: '/api/inkwash/surgical-batch',
        headers: userHeaders,
        payload: {
          items: [
            {
              text: '这是一段完全合法的待精修中文段落正文。',
              source_reference: '参考真值里暗藏 forbidden phrase 敏感短语。',
            },
          ],
        },
      });
      expect(srcRefBlocked.statusCode).toBe(422);
      expect(srcRefBlocked.json<{ code: string }>().code).toBe('SENSITIVE_WORD_BLOCKED');

      const notesBlocked = await app.inject({
        method: 'POST',
        url: '/api/inkwash/surgical',
        headers: userHeaders,
        payload: {
          text: '这是一段完全合法的待精修中文段落正文。',
          repair_notes: '请保留 forbidden phrase 词组',
        },
      });
      expect(notesBlocked.statusCode).toBe(422);
      expect(notesBlocked.json<{ code: string }>().code).toBe('SENSITIVE_WORD_BLOCKED');

      const srcRefNoDoubleBill = await app.inject({
        method: 'POST',
        url: '/api/inkwash/surgical-batch',
        headers: userHeaders,
        payload: {
          items: [
            {
              text: '这是一段完全合法的待精修中文段落正文。',
              source_reference: '事实真值对照'.repeat(300),
              repair_notes: '锁死全部数字与人名',
            },
          ],
        },
      });
      expect(srcRefNoDoubleBill.statusCode).toBe(200);
      expect(
        srcRefNoDoubleBill.json<{ billing: { inputTokens: number } }>().billing.inputTokens,
      ).toBeLessThan(100);
    } finally {
      await app.close();
    }
  });

  it('SEC-06: prevents concurrent credit overdraft, enforces cross-model actor limits, and blocks anonymous billing bypass', async () => {
    let releaseScan!: () => void;
    const scanBarrier = new Promise<void>((resolve) => {
      releaseScan = resolve;
    });
    const inkwashFetch = vi.fn(async () => {
      await scanBarrier;
      return new Response(JSON.stringify({ chars: 20, segment_ai_prob: 0.2 }), { status: 200 });
    }) as unknown as typeof fetch;

    const config = loadGatewayConfig({
      NODE_ENV: 'test',
      PUBLIC_BASE_URL: 'https://inkwash.example.com',
      ALLOWED_ORIGINS: 'https://inkwash.example.com',
      AUTH_REQUIRED: 'false',
      DEFAULT_BILLING_ENABLED: 'true',
      DEFAULT_SIGNUP_CREDITS: '10',
      INKWASH_MAX_CONCURRENCY: '4',
      INKWASH_ACTOR_MAX_CONCURRENT: '1',
      INKWASH_ACTOR_MAX_QUEUED: '0',
      SESSION_SECRET: SECRET_A,
      ADMIN_USERS: 'google:admin1',
      INKWASH_UPSTREAM_BASE_URL: 'https://engine.example.test',
      INKWASH_API_KEY: 'key',
      INKWASH_WARM_TTL_SEC: '0',
    });
    const app = await buildGatewayApp({ config, inkwashFetch, logger: false });
    const adminHeaders = {
      cookie: makeCookieHeader({ id: 'google:admin1', provider: 'google', name: 'Admin' }),
      origin: 'https://inkwash.example.com',
    };
    const userHeaders = {
      cookie: makeCookieHeader({ id: 'google:poor', provider: 'google', name: 'Poor User' }),
      origin: 'https://inkwash.example.com',
    };

    try {
      // Anonymous request when AUTH_REQUIRED=false & billingEnabled=true must return 401 AUTH_REQUIRED
      const anonBypass = await app.inject({
        method: 'POST',
        url: '/api/inkwash/scan',
        headers: { origin: 'https://inkwash.example.com' },
        payload: { text: '匿名调用在开启计费时不应免费绕过。' },
      });
      expect(anonBypass.statusCode).toBe(401);

      // Add a second expensive model (minChargeCredits = 10)
      await app.inject({
        method: 'POST',
        url: '/api/admin/models',
        headers: adminHeaders,
        payload: {
          id: 'model-two',
          name: 'Model Two',
          upstreamBaseUrl: 'https://node2.example.org',
          authMode: 'inline',
          inlineApiKey: 'k2',
          minChargeCredits: 10,
          warmTtlSec: 0,
        },
      });
      await app.inject({
        method: 'PUT',
        url: '/api/admin/models/default',
        headers: adminHeaders,
        payload: {
          name: 'Default',
          upstreamBaseUrl: 'https://engine.example.test',
          authMode: 'default',
          isDefault: true,
          maxConcurrency: 4,
          minChargeCredits: 10,
          warmTtlSec: 0,
        },
      });

      // Initialize user with 10 credits, then fire two concurrent scans across two models
      await app.inject({ method: 'GET', url: '/api/account/summary', headers: userHeaders });
      const p1 = app.inject({
        method: 'POST',
        url: '/api/inkwash/scan',
        headers: userHeaders,
        payload: { text: '第一笔并发请求占用全部十点体验积分。', modelId: 'default' },
      });
      // Give p1 a tick to reserve credits and enter upstream fetch
      await new Promise((r) => setTimeout(r, 15));

      const p2 = await app.inject({
        method: 'POST',
        url: '/api/inkwash/scan',
        headers: userHeaders,
        payload: { text: '第二笔跨模型并发请求必须被预扣锁拦截。', modelId: 'model-two' },
      });
      expect(p2.statusCode).toBe(402);
      expect(p2.json<{ code: string }>().code).toBe('INSUFFICIENT_CREDITS');

      // Give rich user 100 credits and verify cross-model actorMaxConcurrent=1 / actorMaxQueued=0 returns 429 ACTOR_BUSY
      const richHeaders = {
        cookie: makeCookieHeader({ id: 'google:rich', provider: 'google', name: 'Rich User' }),
        origin: 'https://inkwash.example.com',
      };
      await app.inject({ method: 'GET', url: '/api/account/summary', headers: richHeaders });
      await app.inject({
        method: 'POST',
        url: '/api/admin/users/google:rich/credits',
        headers: adminHeaders,
        payload: { delta: 100, note: 'topup' },
      });
      const r1 = app.inject({
        method: 'POST',
        url: '/api/inkwash/scan',
        headers: richHeaders,
        payload: { text: '富余积分用户发起第一笔跨模型并发调用。', modelId: 'default' },
      });
      await new Promise((r) => setTimeout(r, 15));
      const r2 = await app.inject({
        method: 'POST',
        url: '/api/inkwash/scan',
        headers: richHeaders,
        payload: { text: '富余积分用户同时请求第二个模型应受全局并发限制。', modelId: 'model-two' },
      });
      expect(r2.statusCode).toBe(429);
      expect(r2.json<{ code: string }>().code).toBe('ACTOR_BUSY');

      releaseScan();
      expect((await p1).statusCode).toBe(200);
      expect((await r1).statusCode).toBe(200);

      // Verify r2's pre-reserved 10 credits were refunded when rejected by ACTOR_BUSY!
      const richSummary = await app.inject({
        method: 'GET',
        url: '/api/account/summary',
        headers: richHeaders,
      });
      expect(richSummary.json<CreditsSummary>().balance).toBe(100); // 10 signup + 100 topup - 10 (r1) = 100
    } finally {
      await app.close();
    }
  });

  it('SEC-10, SEC-11, SEC-12 & BUG-12: handles KEK rotation, disabled user blocking across all routes, surgical validation, and preCancelled jobId logging', async () => {
    // 1. SEC-10: undecryptable stored Turnstile secret must NOT show turnstile.enabled=true in admin view
    const oldBoot = loadGatewayConfig({
      NODE_ENV: 'production',
      PUBLIC_BASE_URL: 'https://inkwash.example.com',
      ALLOWED_ORIGINS: 'https://inkwash.example.com',
      AUTH_REQUIRED: 'true',
      SESSION_SECRET: SECRET_A,
      ADMIN_USERS: 'google:admin1',
      TURNSTILE_ENABLED: 'true',
      TURNSTILE_SITE_KEY: 'site-key',
      TURNSTILE_SECRET_KEY: 'super-secret-turnstile',
    });
    const repo = new MemoryGatewayRepository(oldBoot);
    await repo.init();
    await repo.saveStoredSystemConfig(buildStoredSystemConfigFromBoot(oldBoot, SECRET_A));

    const rotatedBoot = loadGatewayConfig({
      NODE_ENV: 'production',
      PUBLIC_BASE_URL: 'https://inkwash.example.com',
      ALLOWED_ORIGINS: 'https://inkwash.example.com',
      AUTH_REQUIRED: 'true',
      SESSION_SECRET: SECRET_B,
      ADMIN_USERS: 'google:admin1',
      INKWASH_UPSTREAM_BASE_URL: 'https://engine.example.test',
      INKWASH_API_KEY: 'key',
      INKWASH_WARM_TTL_SEC: '0',
    });
    const inkwashFetch = vi.fn((input: string | URL) => {
      if (String(input).endsWith('/v1/rewrite/surgical')) {
        return Promise.resolve(
          new Response(JSON.stringify({ unexpected: 'missing_rewritten_text' }), { status: 200 }),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({ status: 'ok' }), { status: 200 }));
    }) as unknown as typeof fetch;

    const app = await buildGatewayApp({
      config: rotatedBoot,
      repository: repo,
      inkwashFetch,
      logger: false,
    });

    const adminCookie = makeCookieHeader(
      { id: 'google:admin1', provider: 'google', name: 'Admin' },
      SECRET_B,
    );
    const userCookie = makeCookieHeader(
      { id: 'google:u5', provider: 'google', name: 'User Five' },
      SECRET_B,
    );

    try {
      // Old session signed with SECRET_A is immediately rejected after rotation to SECRET_B
      const staleSession = makeCookieHeader(
        { id: 'google:admin1', provider: 'google', name: 'Admin' },
        SECRET_A,
      );
      expect(
        (
          await app.inject({
            method: 'GET',
            url: '/api/admin/system-config',
            headers: { cookie: staleSession },
          })
        ).statusCode,
      ).toBe(401);

      const sysView = (
        await app.inject({
          method: 'GET',
          url: '/api/admin/system-config',
          headers: { cookie: adminCookie },
        })
      ).json<AdminSystemConfig>();
      expect(sysView.turnstile.enabled).toBe(false);
      expect(sysView.turnstile.hasSecretKey).toBe(false);

      // 2. SEC-12: /api/inkwash/surgical rejects missing rewritten_text with 502 and charges 0 credits
      const badSurg = await app.inject({
        method: 'POST',
        url: '/api/inkwash/surgical',
        headers: { cookie: userCookie, origin: 'https://inkwash.example.com' },
        payload: { text: '测试局部精修返回非法结构时不扣费。' },
      });
      expect(badSurg.statusCode).toBe(502);
      const summaryAfterSurg = (
        await app.inject({
          method: 'GET',
          url: '/api/account/summary',
          headers: { cookie: userCookie },
        })
      ).json<CreditsSummary>();
      expect(summaryAfterSurg.balance).toBe(500);

      // 3. BUG-12: pre-cancelled rewrite job logs exact job.jobId and refunds reserved credits
      await app.inject({
        method: 'DELETE',
        url: '/api/inkwash/jobs/by-op/op_precancel_1',
        headers: { cookie: userCookie, origin: 'https://inkwash.example.com' },
      });
      const preCancelledRes = await app.inject({
        method: 'POST',
        url: '/api/inkwash/jobs/rewrite',
        headers: {
          cookie: userCookie,
          origin: 'https://inkwash.example.com',
          'x-client-op-id': 'op_precancel_1',
        },
        payload: { text: '这是一段预先取消的整章去味任务测试文本。' },
      });
      expect(preCancelledRes.statusCode).toBe(202);
      const createdJob = preCancelledRes.json<{ jobId: string; status: string }>();
      expect(createdJob.status).toBe('cancelled');
      await new Promise((r) => setTimeout(r, 15));
      const myLogs = (
        await app.inject({
          method: 'GET',
          url: '/api/account/logs',
          headers: { cookie: userCookie },
        })
      ).json<{ items: CallLogItem[] }>();
      expect(myLogs.items[0]).toMatchObject({
        requestId: createdJob.jobId,
        status: 'cancelled',
        creditsCharged: 0,
      });

      // 4. SEC-11: disabling user blocks /api/inkwash/health and /sensitive-check, and clears /capabilities & /auth/me
      await app.inject({
        method: 'PATCH',
        url: '/api/admin/users/google:u5',
        headers: { cookie: adminCookie, origin: 'https://inkwash.example.com' },
        payload: { status: 'disabled' },
      });

      expect(
        (
          await app.inject({
            method: 'GET',
            url: '/api/inkwash/health',
            headers: { cookie: userCookie },
          })
        ).statusCode,
      ).toBe(403);

      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/api/inkwash/sensitive-check',
            headers: { cookie: userCookie, origin: 'https://inkwash.example.com' },
            payload: { text: '测试禁用账号敏感词接口拦截' },
          })
        ).statusCode,
      ).toBe(403);

      const disabledCaps = await app.inject({
        method: 'GET',
        url: '/api/capabilities',
        headers: { cookie: userCookie },
      });
      expect(disabledCaps.statusCode).toBe(200);
      expect(disabledCaps.json<GatewayCapabilities>().user).toBeNull();

      const disabledMe = await app.inject({
        method: 'GET',
        url: '/api/auth/me',
        headers: { cookie: userCookie },
      });
      expect(disabledMe.json<{ authenticated: boolean }>().authenticated).toBe(false);
    } finally {
      await app.close();
    }
  });
});
