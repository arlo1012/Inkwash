import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { GatewayConfig } from '../config.js';
import { signToken, verifyToken } from './session.js';

const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const TURNSTILE_TIMEOUT_MS = 8_000;

const TurnstilePassPayloadSchema = z.object({
  purpose: z.literal('oauth_login'),
  nonce: z.string().min(16),
  exp: z.number().int(),
});

export interface TurnstileVerifyParams {
  secretKey: string;
  token: string;
  remoteIp?: string;
  expectedHostnames?: Set<string>;
  expectedAction?: string;
  fetchImpl?: typeof fetch;
}

export interface TurnstileVerifyResult {
  ok: boolean;
  errorCodes: string[];
  hostname?: string;
  action?: string;
}

export async function verifyTurnstileToken(
  params: TurnstileVerifyParams,
): Promise<TurnstileVerifyResult> {
  const token = params.token.trim();
  if (!token || token.length > 2048 || !params.secretKey.trim()) {
    return { ok: false, errorCodes: ['invalid-input-response'] };
  }

  const form = new URLSearchParams();
  form.set('secret', params.secretKey.trim());
  form.set('response', token);
  form.set('idempotency_key', randomUUID());
  if (params.remoteIp?.trim()) {
    form.set('remoteip', params.remoteIp.trim());
  }

  const fetchFn = params.fetchImpl ?? fetch;
  try {
    const res = await fetchFn(TURNSTILE_VERIFY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
      signal: AbortSignal.timeout(TURNSTILE_TIMEOUT_MS),
    });

    if (!res.ok) {
      return { ok: false, errorCodes: [`http-${res.status}`] };
    }

    const data = (await res.json()) as {
      success?: unknown;
      'error-codes'?: unknown;
      hostname?: unknown;
      action?: unknown;
      metadata?: { result_with_testing_key?: unknown };
    };

    const errorCodes = Array.isArray(data['error-codes'])
      ? data['error-codes'].filter((c): c is string => typeof c === 'string')
      : [];
    const hostname = typeof data.hostname === 'string' ? data.hostname.toLowerCase() : undefined;
    const action = typeof data.action === 'string' ? data.action : undefined;

    if (data.success !== true) {
      return {
        ok: false,
        errorCodes: errorCodes.length ? errorCodes : ['verification-failed'],
        hostname,
        action,
      };
    }

    const isTestKey = data.metadata?.result_with_testing_key === true;
    if (!isTestKey && params.expectedHostnames && params.expectedHostnames.size > 0) {
      if (!hostname || !params.expectedHostnames.has(hostname)) {
        return { ok: false, errorCodes: ['hostname-mismatch'], hostname, action };
      }
    }

    if (!isTestKey && params.expectedAction) {
      if (!action || action !== params.expectedAction) {
        return { ok: false, errorCodes: ['action-mismatch'], hostname, action };
      }
    }

    return { ok: true, errorCodes: [], hostname, action };
  } catch {
    return { ok: false, errorCodes: ['siteverify-network-error'] };
  }
}

export function buildExpectedTurnstileHostnames(config: GatewayConfig): Set<string> {
  const hosts = new Set<string>();
  const addUrlHost = (raw: string) => {
    try {
      const host = new URL(raw).hostname.toLowerCase();
      if (config.nodeEnv === 'production' && (host === 'localhost' || host === '127.0.0.1')) {
        return;
      }
      hosts.add(host);
    } catch {
      // Ignore malformed origin entries
    }
  };
  addUrlHost(config.publicBaseUrl);
  for (const origin of config.allowedOrigins) {
    addUrlHost(origin);
  }
  return hosts;
}

export function turnstilePassCookieName(isHttps: boolean): string {
  return isHttps ? '__Host-inkwash_turnstile_pass' : 'inkwash_turnstile_pass';
}

export function createTurnstilePassToken(secret: string, ttlSec = 120): string {
  return signToken(
    {
      purpose: 'oauth_login' as const,
      nonce: randomUUID(),
      exp: Math.floor(Date.now() / 1000) + ttlSec,
    },
    secret,
  );
}

export function readTurnstilePassToken(
  raw: string | undefined,
  secret: string,
): { nonce: string; exp: number } | null {
  const payload = verifyToken(raw, secret, TurnstilePassPayloadSchema);
  if (!payload) return null;
  if (payload.exp <= Math.floor(Date.now() / 1000)) return null;
  return { nonce: payload.nonce, exp: payload.exp };
}
