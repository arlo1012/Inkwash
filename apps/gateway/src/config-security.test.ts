import { describe, expect, it } from 'vitest';
import { loadGatewayConfig } from './config.js';
import { CustomOAuthProviderConfigSchema } from './security/oauth/types.js';

const sessionSecret = '0123456789abcdef0123456789abcdef';
const customProvider = {
  id: 'company',
  label: 'Company',
  clientId: 'client',
  clientSecret: 'secret',
  authorizeUrl: 'https://identity.example/authorize',
  tokenUrl: 'https://identity.example/token',
  userInfoUrl: 'https://identity.example/userinfo',
};

describe('Gateway security configuration', () => {
  it('rejects opaque origins and public URL components that break callback construction', () => {
    for (const value of ['file:///tmp/studio', 'data:text/plain,test', 'ftp://studio.example']) {
      expect(() => loadGatewayConfig({ PUBLIC_BASE_URL: value })).toThrow('PUBLIC_BASE_URL');
      expect(() => loadGatewayConfig({ ALLOWED_ORIGINS: value })).toThrow('ALLOWED_ORIGINS');
    }
    for (const value of [
      'https://user:password@studio.example',
      'https://studio.example/?query=yes',
      'https://studio.example/#fragment',
    ]) {
      expect(() => loadGatewayConfig({ PUBLIC_BASE_URL: value })).toThrow('PUBLIC_BASE_URL');
    }
    expect(
      loadGatewayConfig({ PUBLIC_BASE_URL: 'https://STUDIO.example:443/' }).publicBaseUrl,
    ).toBe('https://studio.example');
    const prefixed = loadGatewayConfig({ PUBLIC_BASE_URL: 'https://studio.example/app/' });
    expect(prefixed.oauth.linuxdo.redirectUri).toBe(
      'https://studio.example/app/api/auth/callback/linuxdo',
    );
    expect(prefixed.allowedOrigins.has('https://studio.example')).toBe(true);
  });

  it('requires an explicit production access mode', () => {
    expect(() => loadGatewayConfig({ NODE_ENV: 'production' })).toThrow('ALLOW_ANONYMOUS');
    expect(
      loadGatewayConfig({ NODE_ENV: 'production', ALLOW_ANONYMOUS: 'true' }).authRequired,
    ).toBe(false);
    expect(
      loadGatewayConfig({
        NODE_ENV: 'production',
        AUTH_REQUIRED: 'true',
        SESSION_SECRET: sessionSecret,
      }).authRequired,
    ).toBe(true);
  });

  it('rejects misspelled boolean configuration with the field name', () => {
    expect(() => loadGatewayConfig({ AUTH_REQUIRED: 'tru' })).toThrow('AUTH_REQUIRED');
    expect(() => loadGatewayConfig({ ALLOW_ANONYMOUS: 'on' })).toThrow('ALLOW_ANONYMOUS');
    expect(loadGatewayConfig({ AUTH_REQUIRED: 'NO' }).authRequired).toBe(false);
  });

  it('keeps proxy trust bounded for defaults, legacy configuration and explicit ranges', () => {
    expect(loadGatewayConfig({}).trustProxy).toBe(false);
    expect(loadGatewayConfig({ TRUST_PROXY: 'true' }).trustProxy).toEqual(['loopback']);
    expect(loadGatewayConfig({ TRUST_PROXY: '10.2.0.3/32,::1/128' }).trustProxy).toEqual([
      '10.2.0.3/32',
      '::1/128',
    ]);
    expect(() => loadGatewayConfig({ TRUST_PROXY: '10.2.0.0/33' })).toThrow('TRUST_PROXY');
    expect(() => loadGatewayConfig({ TRUST_PROXY: '*' })).toThrow('TRUST_PROXY');
  });

  it('allows local editing without an upstream but rejects an explicitly missing key file', () => {
    const config = loadGatewayConfig({});
    expect(config.inkwash.upstreamBaseUrl).toBe('');
    expect(config.inkwash.apiKey).toBeNull();
    expect(() =>
      loadGatewayConfig({ INKWASH_API_KEY_FILE: '/nonexistent-inkwash-config-test/key' }),
    ).toThrow('INKWASH_API_KEY_FILE');
  });

  it('rejects conflicting OAuth provider IDs and reserved authorization parameters', () => {
    expect(() =>
      loadGatewayConfig({
        OAUTH_PROVIDERS_JSON: JSON.stringify([{ ...customProvider, id: 'google' }]),
      }),
    ).toThrow('provider ID');
    expect(() =>
      loadGatewayConfig({
        OAUTH_PROVIDERS_JSON: JSON.stringify([customProvider, customProvider]),
      }),
    ).toThrow('provider ID');
    expect(
      CustomOAuthProviderConfigSchema.safeParse({
        ...customProvider,
        extraAuthorizeParams: { state: 'fixed' },
      }).success,
    ).toBe(false);
  });
});
