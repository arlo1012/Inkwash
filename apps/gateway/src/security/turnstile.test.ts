import { describe, expect, it, vi } from 'vitest';
import { loadGatewayConfig } from '../config.js';
import {
  buildExpectedTurnstileHostnames,
  createTurnstilePassToken,
  readTurnstilePassToken,
  verifyTurnstileToken,
} from './turnstile.js';

describe('Cloudflare Turnstile siteverify & pass cookie helpers', () => {
  it('verifies valid tokens and enforces hostname/action/fail-closed rules', async () => {
    const okFetch = vi.fn(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({ success: true, hostname: 'inkwash.example.com', action: 'login' }),
          { status: 200 },
        ),
      ),
    ) as unknown as typeof fetch;

    const okRes = await verifyTurnstileToken({
      secretKey: 'test-secret',
      token: 'valid-token',
      expectedHostnames: new Set(['inkwash.example.com']),
      expectedAction: 'login',
      fetchImpl: okFetch,
    });
    expect(okRes.ok).toBe(true);

    const wrongHost = await verifyTurnstileToken({
      secretKey: 'test-secret',
      token: 'valid-token',
      expectedHostnames: new Set(['other.example.com']),
      expectedAction: 'login',
      fetchImpl: okFetch,
    });
    expect(wrongHost.ok).toBe(false);
    expect(wrongHost.errorCodes).toContain('hostname-mismatch');

    const wrongAction = await verifyTurnstileToken({
      secretKey: 'test-secret',
      token: 'valid-token',
      expectedHostnames: new Set(['inkwash.example.com']),
      expectedAction: 'checkin',
      fetchImpl: okFetch,
    });
    expect(wrongAction.ok).toBe(false);
    expect(wrongAction.errorCodes).toContain('action-mismatch');

    const failClosed = await verifyTurnstileToken({
      secretKey: 'test-secret',
      token: 'valid-token',
      fetchImpl: () => Promise.reject(new Error('network down')),
    });
    expect(failClosed.ok).toBe(false);
    expect(failClosed.errorCodes).toContain('siteverify-network-error');

    // Empty token rejects without external request
    const empty = await verifyTurnstileToken({
      secretKey: 'test-secret',
      token: '   ',
      fetchImpl: okFetch,
    });
    expect(empty.ok).toBe(false);
    expect(okFetch).toHaveBeenCalledTimes(3);

    // Falsy empty-string or omitted action/hostname must fail closed when !isTestKey (SEC-09)
    const emptyActionFetch = vi.fn(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({ success: true, hostname: 'inkwash.example.com', action: '' }),
          {
            status: 200,
          },
        ),
      ),
    ) as unknown as typeof fetch;
    const emptyActionRes = await verifyTurnstileToken({
      secretKey: 'test-secret',
      token: 'valid-token',
      expectedHostnames: new Set(['inkwash.example.com']),
      expectedAction: 'login',
      fetchImpl: emptyActionFetch,
    });
    expect(emptyActionRes.ok).toBe(false);
    expect(emptyActionRes.errorCodes).toContain('action-mismatch');

    const emptyHostFetch = vi.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify({ success: true, hostname: '', action: 'login' }), {
          status: 200,
        }),
      ),
    ) as unknown as typeof fetch;
    const emptyHostRes = await verifyTurnstileToken({
      secretKey: 'test-secret',
      token: 'valid-token',
      expectedHostnames: new Set(['inkwash.example.com']),
      expectedAction: 'login',
      fetchImpl: emptyHostFetch,
    });
    expect(emptyHostRes.ok).toBe(false);
    expect(emptyHostRes.errorCodes).toContain('hostname-mismatch');
  });

  it('excludes localhost/127.0.0.1 in production expected hostnames and validates signed pass cookies', () => {
    const prodConfig = loadGatewayConfig({
      NODE_ENV: 'production',
      AUTH_REQUIRED: 'true',
      SESSION_SECRET: '0123456789abcdef0123456789abcdef0123456789abcdef',
      PUBLIC_BASE_URL: 'https://inkwash.example.com',
      ALLOWED_ORIGINS: 'https://inkwash.example.com,http://localhost:18380,http://127.0.0.1:18380',
    });
    const prodHosts = buildExpectedTurnstileHostnames(prodConfig);
    expect(prodHosts.has('inkwash.example.com')).toBe(true);
    expect(prodHosts.has('localhost')).toBe(false);
    expect(prodHosts.has('127.0.0.1')).toBe(false);

    const token = createTurnstilePassToken(prodConfig.sessionSecret, 120);
    const parsed = readTurnstilePassToken(token, prodConfig.sessionSecret);
    expect(parsed?.nonce.length).toBeGreaterThanOrEqual(16);

    const tampered = `${token.slice(0, -4)}xxxx`;
    expect(readTurnstilePassToken(tampered, prodConfig.sessionSecret)).toBeNull();
  });
});
