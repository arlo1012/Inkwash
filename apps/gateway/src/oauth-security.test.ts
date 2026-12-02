import { describe, expect, it, vi } from 'vitest';
import {
  AUTH_ERROR_MESSAGES,
  normalizeAuthErrorCode,
} from '../../../packages/core/src/schemas/auth.js';
import { buildGatewayApp } from './app.js';
import { loadGatewayConfig } from './config.js';
import { OAuthProviderRegistry, type OAuthProviderStrategy } from './security/oauth/index.js';

function createStrategy() {
  return {
    meta: { id: 'company', label: 'Company', buttonLabel: 'Company', icon: 'oidc' },
    supportsPkce: true,
    isEnabled: () => true,
    toDescriptor: () => ({
      id: 'company',
      label: 'Company',
      buttonLabel: 'Company',
      icon: 'oidc',
      enabled: true,
    }),
    buildAuthorizeUrl: ({ state }) => `https://identity.example/authorize?state=${state}`,
    exchangeCode: vi.fn(() =>
      Promise.resolve({
        id: 'company:writer',
        provider: 'company',
        name: 'Writer',
      }),
    ),
  } satisfies OAuthProviderStrategy;
}

function config() {
  return loadGatewayConfig({
    NODE_ENV: 'test',
    PUBLIC_BASE_URL: 'https://studio.example',
    SESSION_SECRET: '0123456789abcdef0123456789abcdef',
  });
}

describe('OAuth login transactions', () => {
  it('completes independent logins in two tabs and consumes each state once', async () => {
    const strategy = createStrategy();
    const app = await buildGatewayApp({
      config: config(),
      oauthRegistry: new OAuthProviderRegistry().register(strategy),
      logger: false,
    });
    try {
      const first = await app.inject({ url: '/api/auth/login/company' });
      const firstCookie = first.cookies[0]!;
      const second = await app.inject({
        url: '/api/auth/login/company',
        cookies: { [firstCookie.name]: firstCookie.value },
      });
      const secondCookie = second.cookies[0]!;
      expect(secondCookie.name).not.toBe(firstCookie.name);
      const cookies = {
        [firstCookie.name]: firstCookie.value,
        [secondCookie.name]: secondCookie.value,
      };
      const firstState = new URL(String(first.headers.location)).searchParams.get('state');
      const secondState = new URL(String(second.headers.location)).searchParams.get('state');
      const firstResult = await app.inject({
        url: `/api/auth/callback/company?state=${firstState}&code=first`,
        cookies,
      });
      expect(firstResult.cookies.some((cookie) => cookie.name === '__Host-inkwash_session')).toBe(
        true,
      );
      expect(firstResult.cookies.some((cookie) => cookie.name === secondCookie.name)).toBe(false);
      const replay = await app.inject({
        url: `/api/auth/callback/company?state=${firstState}&code=first`,
        cookies,
      });
      expect(replay.headers.location).toContain('authError=state_mismatch');
      const secondResult = await app.inject({
        url: `/api/auth/callback/company?state=${secondState}&code=second`,
        cookies,
      });
      expect(secondResult.cookies.some((cookie) => cookie.name === '__Host-inkwash_session')).toBe(
        true,
      );
      expect(strategy.exchangeCode).toHaveBeenCalledTimes(2);
    } finally {
      await app.close();
    }
  });

  it('returns known error codes and logs out only application cookies', async () => {
    const app = await buildGatewayApp({
      config: config(),
      oauthRegistry: new OAuthProviderRegistry().register(createStrategy()),
      logger: false,
    });
    try {
      const login = await app.inject({ url: '/api/auth/login/company' });
      const cookie = login.cookies[0]!;
      const state = new URL(String(login.headers.location)).searchParams.get('state');
      const denied = await app.inject({
        url: `/api/auth/callback/company?state=${state}&error=arbitrary_provider_message`,
        cookies: { [cookie.name]: cookie.value },
      });
      expect(denied.headers.location).toBe('https://studio.example/?authError=oauth_denied');
      const logout = await app.inject({
        method: 'POST',
        url: '/api/auth/logout',
        cookies: { [cookie.name]: cookie.value, unrelated_app: 'kept' },
      });
      expect(logout.headers['clear-site-data']).toBeUndefined();
      expect(logout.cookies.some((entry) => entry.name === 'unrelated_app')).toBe(false);
      expect(logout.cookies.find((entry) => entry.name === '__Host-inkwash_session')?.value).toBe(
        '',
      );
    } finally {
      await app.close();
    }
  });

  it('provides a fixed frontend message for unknown or inherited error keys', () => {
    expect(normalizeAuthErrorCode('arbitrary message')).toBe('oauth_failed');
    expect(normalizeAuthErrorCode('__proto__')).toBe('oauth_failed');
    for (const code of Object.keys(AUTH_ERROR_MESSAGES)) {
      expect(code).toMatch(/^[a-z_]+$/);
    }
  });
});
