import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildGatewayApp } from './app.js';
import { loadGatewayConfig } from './config.js';
import { createSessionToken, sessionCookieName } from './security/session.js';

const publicOrigin = 'https://studio.example.test';
const env = {
  NODE_ENV: 'test',
  PUBLIC_BASE_URL: publicOrigin,
  ALLOWED_ORIGINS: publicOrigin,
  SESSION_SECRET: '0123456789abcdef0123456789abcdef',
  GOOGLE_CLIENT_ID: 'test-client',
  GOOGLE_CLIENT_SECRET: 'test-secret',
};

describe('HTTPS reverse proxy security', () => {
  let app: FastifyInstance | undefined;
  afterEach(async () => {
    await app?.close();
  });

  it('uses the configured public HTTPS origin across an HTTP proxy hop', async () => {
    app = await buildGatewayApp({ config: loadGatewayConfig(env), logger: false });
    const health = await app.inject({
      url: '/api/health',
      headers: {
        host: 'studio.example.test',
        origin: publicOrigin,
        'sec-fetch-site': 'same-origin',
      },
    });
    expect(health.statusCode).toBe(200);
    expect(health.headers['access-control-allow-origin']).toBe(publicOrigin);
    expect(health.headers['cache-control']).toBe('no-store');
    expect(health.headers['strict-transport-security']).toContain('max-age=300');
    expect(health.cookies.find((cookie) => cookie.name === '__Host-inkwash_actor')).toMatchObject({
      secure: true,
      httpOnly: true,
      path: '/',
      sameSite: 'Lax',
    });
    const login = await app.inject({
      url: '/api/auth/login/google',
      headers: {
        host: 'untrusted.example',
        'x-forwarded-proto': 'http',
        'x-forwarded-host': 'untrusted.example',
      },
    });
    const authorize = new URL(String(login.headers.location));
    expect(authorize.searchParams.get('redirect_uri')).toBe(
      `${publicOrigin}/api/auth/callback/google`,
    );
    expect(login.headers['cache-control']).toBe('no-store');
    expect(
      login.cookies.some(
        (cookie) => cookie.name.startsWith('__Host-inkwash_oauth_state_') && cookie.secure,
      ),
    ).toBe(true);
  });

  it.each([undefined, 'same-site', 'cross-site'])(
    'rejects untrusted Origin even with Fetch Metadata %s',
    async (site) => {
      app = await buildGatewayApp({ config: loadGatewayConfig(env), logger: false });
      const response = await app.inject({
        method: 'POST',
        url: '/api/auth/logout',
        headers: { origin: 'https://evil.example', ...(site ? { 'sec-fetch-site': site } : {}) },
      });
      expect(response.statusCode).toBe(403);
      expect(response.json()).toMatchObject({ code: 'CORS_DENIED' });
      expect(response.cookies).toEqual([]);
    },
  );

  it('permits trusted preflight and rejects opaque Origin', async () => {
    app = await buildGatewayApp({ config: loadGatewayConfig(env), logger: false });
    const preflight = await app.inject({
      method: 'OPTIONS',
      url: '/api/inkwash/scan',
      headers: { origin: publicOrigin },
    });
    expect(preflight.statusCode).toBe(204);
    expect(preflight.headers['access-control-allow-credentials']).toBe('true');
    expect(
      (await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { origin: 'null' } }))
        .statusCode,
    ).toBe(403);
  });

  it('preserves cross-site OAuth callback navigation and blocks cross-site API fetches without Origin', async () => {
    const inkwashFetch = vi.fn<typeof fetch>();
    app = await buildGatewayApp({
      config: loadGatewayConfig({
        ...env,
        INKWASH_UPSTREAM_BASE_URL: 'https://upstream.example',
        INKWASH_API_KEY: 'test-key',
      }),
      inkwashFetch,
      logger: false,
    });
    const headers = { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' };
    expect(
      (await app.inject({ url: '/api/auth/callback/google?code=test&state=test', headers }))
        .statusCode,
    ).toBe(302);
    expect(
      (await app.inject({ method: 'POST', url: '/api/auth/logout', headers })).statusCode,
    ).toBe(403);
    expect((await app.inject({ url: '/api/inkwash/health?async=true', headers })).statusCode).toBe(
      403,
    );
    expect(
      (
        await app.inject({
          url: '/api/inkwash/health?async=true',
          headers: { 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'no-cors' },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          url: '/api/auth/login/google',
          headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'no-cors' },
        })
      ).statusCode,
    ).toBe(403);
    expect(inkwashFetch).not.toHaveBeenCalled();
  });

  it('uses trusted forwarded clients for rate limits and ignores headers from untrusted peers', async () => {
    app = await buildGatewayApp({
      config: loadGatewayConfig({ ...env, TRUST_PROXY: 'loopback', RATE_LIMIT_AUTH_PER_MIN: '1' }),
      logger: false,
    });
    const request = (remoteAddress: string, ip: string) =>
      app!.inject({
        url: '/api/auth/login/google',
        remoteAddress,
        headers: { 'x-forwarded-for': ip },
      });
    expect((await request('127.0.0.1', '192.168.2.10')).statusCode).toBe(302);
    expect((await request('127.0.0.1', '192.168.2.10')).statusCode).toBe(429);
    expect((await request('127.0.0.1', '192.168.2.11')).statusCode).toBe(302);
    expect((await request('198.51.100.10', '192.168.2.12')).statusCode).toBe(302);
    expect((await request('198.51.100.10', '192.168.2.13')).statusCode).toBe(429);
  });

  it('shares the proxy IP bucket when no forwarded client IP exists', async () => {
    app = await buildGatewayApp({
      config: loadGatewayConfig({ ...env, TRUST_PROXY: 'loopback', RATE_LIMIT_AUTH_PER_MIN: '1' }),
      logger: false,
    });
    expect(
      (await app.inject({ url: '/api/auth/login/google', remoteAddress: '127.0.0.1' })).statusCode,
    ).toBe(302);
    expect(
      (await app.inject({ url: '/api/auth/login/google', remoteAddress: '127.0.0.1' })).statusCode,
    ).toBe(429);
  });

  it('ignores forwarded addresses while proxy trust is disabled', async () => {
    app = await buildGatewayApp({
      config: loadGatewayConfig({ ...env, TRUST_PROXY: 'false', RATE_LIMIT_AUTH_PER_MIN: '1' }),
      logger: false,
    });
    const request = (ip: string) =>
      app!.inject({
        url: '/api/auth/login/google',
        remoteAddress: '127.0.0.1',
        headers: { 'x-forwarded-for': ip },
      });
    expect((await request('192.168.2.10')).statusCode).toBe(302);
    expect((await request('192.168.2.11')).statusCode).toBe(429);
  });

  it('keys authenticated requests by user even when clients share or change IPs', async () => {
    const config = loadGatewayConfig({
      ...env,
      TRUST_PROXY: '127.0.0.1/32',
      RATE_LIMIT_AUTH_PER_MIN: '1',
    });
    app = await buildGatewayApp({ config, logger: false });
    const request = (name: string, ip: string) =>
      app!.inject({
        url: '/api/auth/login/google',
        remoteAddress: '127.0.0.1',
        headers: { 'x-forwarded-for': ip },
        cookies: {
          [sessionCookieName(true)]: createSessionToken(
            { id: `google:${name}`, provider: 'google', name },
            config.sessionSecret,
            600,
          ),
        },
      });
    expect((await request('alice', '192.168.2.10')).statusCode).toBe(302);
    expect((await request('bob', '192.168.2.10')).statusCode).toBe(302);
    expect((await request('alice', '192.168.2.11')).statusCode).toBe(429);
  });

  it('allows disabling HSTS for an IP-literal HTTPS deployment', async () => {
    app = await buildGatewayApp({
      config: loadGatewayConfig({ ...env, HSTS_MAX_AGE_SEC: '0' }),
      logger: false,
    });
    const response = await app.inject({ url: '/api/health' });
    expect(response.headers['strict-transport-security']).toBeUndefined();
    expect(response.cookies.find((cookie) => cookie.name === '__Host-inkwash_actor')?.secure).toBe(
      true,
    );
  });
});
