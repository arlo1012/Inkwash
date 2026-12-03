import { describe, expect, it, vi } from 'vitest';
import { loadGatewayConfig } from './config.js';
import { buildGatewayApp } from './app.js';

function baseTestEnv(overrides: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'test',
    PUBLIC_BASE_URL: 'https://studio.example.com',
    ALLOWED_ORIGINS: 'https://studio.example.com',
    AUTH_REQUIRED: 'false',
    SESSION_SECRET: '0123456789abcdef0123456789abcdef0123456789abcdef',
    GOOGLE_CLIENT_ID: 'google-cid',
    GOOGLE_CLIENT_SECRET: 'google-csec',
    LINUXDO_CLIENT_ID: 'ld-cid',
    LINUXDO_CLIENT_SECRET: 'ld-csec',
    LINUXDO_MIN_TRUST_LEVEL: '1',
    INKWASH_UPSTREAM_BASE_URL: 'https://upstream.example.test',
    INKWASH_API_KEY: 'super-secret-upstream-key-999',
    INKWASH_WARM_TTL_SEC: '0',
    ...overrides,
  };
}

describe('Enterprise Gateway security, pluggable OAuth2 registry, and Inkwash relay', () => {
  it('sets mandatory web security headers and enforces Fetch Metadata + dynamic CORS', async () => {
    const config = loadGatewayConfig(baseTestEnv());
    const app = await buildGatewayApp({ config, logger: false });

    const health = await app.inject({
      method: 'GET',
      url: '/api/health',
      headers: { origin: 'https://studio.example.com' },
    });
    expect(health.statusCode).toBe(200);
    expect(health.headers['x-content-type-options']).toBe('nosniff');
    expect(health.headers['x-frame-options']).toBe('DENY');
    expect(health.headers['cross-origin-opener-policy']).toBe('same-origin-allow-popups');
    expect(health.headers['cross-origin-resource-policy']).toBe('same-origin');
    expect(health.headers['access-control-allow-origin']).toBe('https://studio.example.com');
    expect(health.headers['strict-transport-security']).toContain('max-age=');

    const blocked = await app.inject({
      method: 'POST',
      url: '/api/inkwash/scan',
      headers: {
        origin: 'https://evil.example',
        'sec-fetch-site': 'cross-site',
        'sec-fetch-mode': 'cors',
      },
      payload: { text: '这是一段至少十个字的中文测试正文内容' },
    });
    expect(blocked.statusCode).toBe(403);
    await app.close();
  });

  it('supports built-in Linux.do OAuth flow + trust_level check via OAuthProviderRegistry', async () => {
    const mockOAuthFetch = vi.fn((input: string | URL) => {
      const url = String(input);
      if (url.includes('/oauth2/token')) {
        return Promise.resolve(
          new Response(JSON.stringify({ access_token: 'ld-access-tok' }), { status: 200 }),
        );
      }
      if (url.includes('/api/user')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              id: 42,
              username: 'writer_alice',
              name: 'Alice',
              active: true,
              silenced: false,
              trust_level: 2,
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(new Response('not found', { status: 404 }));
    }) as unknown as typeof fetch;

    const config = loadGatewayConfig(baseTestEnv({ AUTH_REQUIRED: 'true' }));
    const app = await buildGatewayApp({ config, oauthFetch: mockOAuthFetch, logger: false });

    const unauth = await app.inject({
      method: 'POST',
      url: '/api/inkwash/scan',
      payload: { text: '这是一段用于检验登录门槛的中文文章内容。' },
    });
    expect(unauth.statusCode).toBe(401);

    const loginRes = await app.inject({
      method: 'GET',
      url: '/api/auth/login/linuxdo?returnTo=/',
    });
    expect(loginRes.statusCode).toBe(302);
    const redirectLocation = new URL(String(loginRes.headers.location));
    expect(redirectLocation.origin).toBe('https://connect.linux.do');
    const stateParam = redirectLocation.searchParams.get('state')!;
    const stateCookie = loginRes.cookies.find((c) =>
      c.name.startsWith('__Host-inkwash_oauth_state_'),
    );
    expect(stateCookie?.httpOnly).toBe(true);
    expect(stateCookie?.secure).toBe(true);

    const cbRes = await app.inject({
      method: 'GET',
      url: `/api/auth/callback/linuxdo?code=abc123&state=${encodeURIComponent(stateParam)}`,
      cookies: { [stateCookie!.name]: stateCookie!.value },
    });
    expect(cbRes.statusCode).toBe(302);
    const sessionCookie = cbRes.cookies.find((c) => c.name === '__Host-inkwash_session');
    expect(sessionCookie?.httpOnly).toBe(true);
    expect(sessionCookie?.secure).toBe(true);

    const meRes = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      cookies: { [sessionCookie!.name]: sessionCookie!.value },
    });
    expect(meRes.statusCode).toBe(200);
    const meBody = meRes.json<{
      authenticated: boolean;
      user: { provider: string; trustLevel: number };
    }>();
    expect(meBody.authenticated).toBe(true);
    expect(meBody.user.provider).toBe('linuxdo');
    expect(meBody.user.trustLevel).toBe(2);

    const logoutRes = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      cookies: { [sessionCookie!.name]: sessionCookie!.value },
    });
    expect(logoutRes.statusCode).toBe(200);
    expect(logoutRes.headers['clear-site-data']).toBeUndefined();
    expect(
      logoutRes.cookies.find((cookie) => cookie.name === '__Host-inkwash_session')?.value,
    ).toBe('');
    await app.close();
  });

  it('supports arbitrary config-driven OAuth2/OIDC providers via OAUTH_PROVIDERS_JSON without code changes', async () => {
    const customProvidersJson = JSON.stringify([
      {
        id: 'corp-oidc',
        label: '企业单点登录',
        icon: 'oidc',
        clientId: 'corp-cid',
        clientSecret: 'corp-secret',
        authorizeUrl: 'https://sso.corp.example/authorize',
        tokenUrl: 'https://sso.corp.example/token',
        userInfoUrl: 'https://sso.corp.example/userinfo',
        pkce: true,
        claimMap: {
          id: 'sub',
          name: 'profile.display_name',
          email: 'email',
        },
      },
    ]);

    const mockOAuthFetch = vi.fn((input: string | URL) => {
      const url = String(input);
      if (url.endsWith('/token')) {
        return Promise.resolve(
          new Response(JSON.stringify({ access_token: 'corp-tok' }), { status: 200 }),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            sub: 'u-777',
            email: 'dev@corp.example',
            profile: { display_name: 'Corp Writer' },
          }),
          { status: 200 },
        ),
      );
    }) as unknown as typeof fetch;

    const config = loadGatewayConfig(baseTestEnv({ OAUTH_PROVIDERS_JSON: customProvidersJson }));
    const app = await buildGatewayApp({ config, oauthFetch: mockOAuthFetch, logger: false });

    const capsRes = await app.inject({ method: 'GET', url: '/api/capabilities' });
    const caps = capsRes.json<{ oauthProviders: Array<{ id: string; enabled: boolean }> }>();
    expect(caps.oauthProviders.some((p) => p.id === 'corp-oidc' && p.enabled)).toBe(true);

    const loginRes = await app.inject({ method: 'GET', url: '/api/auth/login/corp-oidc' });
    expect(loginRes.statusCode).toBe(302);
    const authorizeUrl = new URL(String(loginRes.headers.location));
    expect(authorizeUrl.origin).toBe('https://sso.corp.example');
    expect(authorizeUrl.searchParams.get('code_challenge_method')).toBe('S256');
    const state = authorizeUrl.searchParams.get('state')!;
    const stateCookie = loginRes.cookies.find((c) =>
      c.name.startsWith('__Host-inkwash_oauth_state_'),
    )!;

    const cbRes = await app.inject({
      method: 'GET',
      url: `/api/auth/callback/corp-oidc?code=xyz&state=${encodeURIComponent(state)}`,
      cookies: { [stateCookie.name]: stateCookie.value },
    });
    expect(cbRes.statusCode).toBe(302);
    const sessionCookie = cbRes.cookies.find((c) => c.name === '__Host-inkwash_session')!;

    const meRes = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      cookies: { [sessionCookie.name]: sessionCookie.value },
    });
    const me = meRes.json<{ user: { id: string; provider: string; name: string } }>();
    expect(me.user.id).toBe('corp-oidc:u-777');
    expect(me.user.provider).toBe('corp-oidc');
    expect(me.user.name).toBe('Corp Writer');
    await app.close();
  });

  it('rejects Linux.do users below LINUXDO_MIN_TRUST_LEVEL', async () => {
    const mockOAuthFetch = vi.fn((input: string | URL) => {
      const url = String(input);
      if (url.includes('/oauth2/token')) {
        return Promise.resolve(
          new Response(JSON.stringify({ access_token: 'ld-access-tok' }), { status: 200 }),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            id: 99,
            username: 'newbie',
            active: true,
            silenced: false,
            trust_level: 0,
          }),
          { status: 200 },
        ),
      );
    }) as unknown as typeof fetch;

    const config = loadGatewayConfig(baseTestEnv({ LINUXDO_MIN_TRUST_LEVEL: '2' }));
    const app = await buildGatewayApp({ config, oauthFetch: mockOAuthFetch, logger: false });

    const loginRes = await app.inject({ method: 'GET', url: '/api/auth/login/linuxdo' });
    const state = new URL(String(loginRes.headers.location)).searchParams.get('state')!;
    const stateCookie = loginRes.cookies.find((c) =>
      c.name.startsWith('__Host-inkwash_oauth_state_'),
    )!;

    const cbRes = await app.inject({
      method: 'GET',
      url: `/api/auth/callback/linuxdo?code=lowtl&state=${encodeURIComponent(state)}`,
      cookies: { [stateCookie.name]: stateCookie.value },
    });
    expect(cbRes.statusCode).toBe(302);
    expect(String(cbRes.headers.location)).toContain('authError=');
    expect(cbRes.cookies.find((c) => c.name === '__Host-inkwash_session')).toBeUndefined();
    await app.close();
  });

  it('proxies Inkwash scan & async rewrite jobs without leaking secrets or internal infra details', async () => {
    const inkwashFetch = vi.fn((input: string | URL, init?: RequestInit) => {
      const url = String(input);
      const auth = (init?.headers as Record<string, string>)?.Authorization;
      expect(auth).toBe('Bearer super-secret-upstream-key-999');

      if (url.endsWith('/v1/jev/scan')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              chars: 22,
              segment_ai_prob: 0.87,
              window_265: {
                count: 1,
                avg_ai_prob: 0.87,
                max_ai_prob: 0.87,
                pass_rate_lt05: 0,
                windows: [],
              },
            }),
            { status: 200 },
          ),
        );
      }
      if (url.endsWith('/v1/rewrite')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              rewritten_text: '改写完成的自然中文正文段落内容测试。',
              n_chunks: 1,
              char_similarity: 0.62,
              jev_before: { chars: 22, segment_ai_prob: 0.87 },
              jev_after: { chars: 18, segment_ai_prob: 0.04 },
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(
        new Response('internal gpu-node engine-v1 super-secret-upstream-key-999 stacktrace', {
          status: 500,
        }),
      );
    }) as unknown as typeof fetch;

    const config = loadGatewayConfig(
      baseTestEnv({ AUTH_REQUIRED: 'false', DEFAULT_BILLING_ENABLED: 'false' }),
    );
    const app = await buildGatewayApp({ config, inkwashFetch, logger: false });

    const scanRes = await app.inject({
      method: 'POST',
      url: '/api/inkwash/scan',
      payload: { text: '这是一段长度足够用于测试扫描的中文正文内容。' },
    });
    expect(scanRes.statusCode).toBe(200);
    expect(scanRes.json<{ data: { segment_ai_prob: number } }>().data.segment_ai_prob).toBe(0.87);

    const actorCookie = scanRes.cookies.find((cookie) => cookie.name === '__Host-inkwash_actor')!;
    const actorCookies = { [actorCookie.name]: actorCookie.value };
    const jobStart = await app.inject({
      method: 'POST',
      url: '/api/inkwash/jobs/rewrite',
      cookies: actorCookies,
      payload: { text: '这是一段长度足够用于测试整章去味的中文正文内容。' },
    });
    expect(jobStart.statusCode).toBe(202);
    const { jobId } = jobStart.json<{ jobId: string }>();

    await new Promise((r) => setTimeout(r, 30));
    const jobPoll = await app.inject({
      method: 'GET',
      url: `/api/inkwash/jobs/${jobId}`,
      cookies: actorCookies,
    });
    expect(jobPoll.statusCode).toBe(200);
    expect(jobPoll.json<{ status: string }>().status).toBe('completed');

    // Upstream errors must never leak secrets, hardware, or internal model versions to clients
    const badRes = await app.inject({
      method: 'POST',
      url: '/api/inkwash/surgical',
      payload: { text: '这是一段触发服务报错用于验证脱敏的中文文本。' },
    });
    expect(badRes.statusCode).toBe(502);
    expect(badRes.body).not.toContain('super-secret-upstream-key-999');
    expect(badRes.body).not.toContain('gpu-node');
    expect(badRes.body).not.toContain('engine-v1');
    expect(badRes.body).not.toContain('stacktrace');

    await app.close();
  });

  it('supports minimalist owner passcode login and enforces allowlist on OAuth callback', async () => {
    const disabledConfig = loadGatewayConfig(baseTestEnv({ AUTH_REQUIRED: 'true' }));
    const disabledApp = await buildGatewayApp({ config: disabledConfig, logger: false });
    const disabledCaps = await disabledApp.inject({ method: 'GET', url: '/api/capabilities' });
    expect(disabledCaps.json<{ passcodeEnabled: boolean }>().passcodeEnabled).toBe(false);
    const disabledRes = await disabledApp.inject({
      method: 'POST',
      url: '/api/auth/passcode',
      payload: { passcode: 'anything' },
    });
    expect(disabledRes.statusCode).toBe(404);
    await disabledApp.close();

    const inkwashFetch = vi.fn(() =>
      Promise.resolve(new Response(JSON.stringify({ ok: true, status: 'ready' }), { status: 200 })),
    ) as unknown as typeof fetch;

    const mockOAuthFetch = vi.fn((input: string | URL) => {
      const url = String(input);
      if (url.includes('/oauth2/token')) {
        return Promise.resolve(
          new Response(JSON.stringify({ access_token: 'ld-access-tok' }), { status: 200 }),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            id: 42,
            username: 'writer_alice',
            name: 'Alice',
            active: true,
            silenced: false,
            trust_level: 2,
          }),
          { status: 200 },
        ),
      );
    }) as unknown as typeof fetch;

    const config = loadGatewayConfig(
      baseTestEnv({
        AUTH_REQUIRED: 'true',
        AUTH_PASSCODE: 'owner-secret-token-42',
        AUTH_PASSCODE_NAME: '站长',
        AUTH_ALLOWED_USERS: 'linuxdo:allowed_only,someone@example.com',
      }),
    );
    const app = await buildGatewayApp({
      config,
      inkwashFetch,
      oauthFetch: mockOAuthFetch,
      logger: false,
    });

    const caps = (await app.inject({ method: 'GET', url: '/api/capabilities' })).json<{
      passcodeEnabled: boolean;
      oauthProviders: Array<{ id: string }>;
    }>();
    expect(caps.passcodeEnabled).toBe(true);
    expect(caps.oauthProviders.map((p) => p.id)).toEqual(['google', 'linuxdo', 'github']);

    const badPasscode = await app.inject({
      method: 'POST',
      url: '/api/auth/passcode',
      payload: { passcode: 'wrong-passcode' },
    });
    expect(badPasscode.statusCode).toBe(401);

    const okPasscode = await app.inject({
      method: 'POST',
      url: '/api/auth/passcode',
      payload: { passcode: 'owner-secret-token-42' },
    });
    expect(okPasscode.statusCode).toBe(200);
    expect(
      okPasscode.json<{ user: { id: string; provider: string; name: string } }>().user,
    ).toEqual({
      id: 'passcode:owner',
      provider: 'passcode',
      name: '站长',
    });

    const sessionCookie = okPasscode.cookies.find((c) => c.name === '__Host-inkwash_session')!;
    expect(sessionCookie?.httpOnly).toBe(true);
    expect(sessionCookie?.secure).toBe(true);

    const authedHealth = await app.inject({
      method: 'GET',
      url: '/api/inkwash/health',
      cookies: { [sessionCookie.name]: sessionCookie.value },
    });
    expect(authedHealth.statusCode).toBe(200);

    // OAuth account not listed in AUTH_ALLOWED_USERS must be rejected cleanly
    const loginRes = await app.inject({
      method: 'GET',
      url: '/api/auth/login/linuxdo?returnTo=/',
    });
    const state = new URL(String(loginRes.headers.location)).searchParams.get('state')!;
    const stateCookie = loginRes.cookies.find((c) =>
      c.name.startsWith('__Host-inkwash_oauth_state_'),
    )!;
    const rejectedCb = await app.inject({
      method: 'GET',
      url: `/api/auth/callback/linuxdo?code=abc123&state=${encodeURIComponent(state)}`,
      cookies: { [stateCookie.name]: stateCookie.value },
    });
    expect(rejectedCb.statusCode).toBe(302);
    expect(rejectedCb.headers.location).toBe(
      'https://studio.example.com/?authError=user_not_allowed',
    );
    expect(rejectedCb.cookies.find((c) => c.name === '__Host-inkwash_session')).toBeUndefined();

    await app.close();
  });
});
