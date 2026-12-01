import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { AuthProviderIdSchema, AuthUserSchema, type AuthUser } from '@deai-studio/core';

const SessionPayloadSchema = z.object({
  user: AuthUserSchema,
  iat: z.number().int(),
  exp: z.number().int(),
});

const OAuthStatePayloadSchema = z.object({
  provider: AuthProviderIdSchema,
  state: z.string().min(16),
  codeVerifier: z.string().min(32).optional(),
  returnTo: z.string().default('/'),
  exp: z.number().int(),
});
export type OAuthStatePayload = z.infer<typeof OAuthStatePayloadSchema>;

function toBase64Url(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(input: string): Buffer {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  return Buffer.from(padded + '='.repeat(padLen), 'base64');
}

function hmacSign(payloadB64: string, secret: string): string {
  return toBase64Url(createHmac('sha256', secret).update(payloadB64).digest());
}

export function signToken(payload: object, secret: string): string {
  const payloadB64 = toBase64Url(JSON.stringify(payload));
  const sig = hmacSign(payloadB64, secret);
  return `${payloadB64}.${sig}`;
}

export function verifyToken<T>(
  token: string | undefined,
  secret: string,
  schema: z.ZodType<T>,
): T | null {
  if (!token) return null;
  const dot = token.indexOf('.');
  if (dot <= 0) return null;
  const payloadB64 = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  if (!payloadB64 || !sig) return null;

  const expected = hmacSign(payloadB64, secret);
  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return null;
  }

  try {
    const raw = JSON.parse(fromBase64Url(payloadB64).toString('utf8')) as unknown;
    const parsed = schema.safeParse(raw);
    if (!parsed.success) return null;
    return parsed.data;
  } catch {
    return null;
  }
}

export function sessionCookieName(isHttps: boolean): string {
  return isHttps ? '__Host-inkwash_session' : 'inkwash_session';
}

export function oauthStateCookieName(isHttps: boolean, state?: string): string {
  const baseName = isHttps ? '__Host-inkwash_oauth_state' : 'inkwash_oauth_state';
  return state ? `${baseName}_${state}` : baseName;
}

export function createSessionToken(user: AuthUser, secret: string, ttlSec: number): string {
  const nowSec = Math.floor(Date.now() / 1000);
  return signToken(
    {
      user,
      iat: nowSec,
      exp: nowSec + ttlSec,
    },
    secret,
  );
}

export function readSessionUser(token: string | undefined, secret: string): AuthUser | null {
  const payload = verifyToken(token, secret, SessionPayloadSchema);
  if (!payload) return null;
  if (payload.exp <= Math.floor(Date.now() / 1000)) return null;
  return payload.user;
}

export function createOAuthStateToken(
  payload: Omit<OAuthStatePayload, 'exp'>,
  secret: string,
): string {
  return signToken(
    {
      ...payload,
      exp: Math.floor(Date.now() / 1000) + 600,
    },
    secret,
  );
}

export function readOAuthStateToken(
  token: string | undefined,
  secret: string,
): OAuthStatePayload | null {
  const payload = verifyToken(token, secret, OAuthStatePayloadSchema);
  if (!payload) return null;
  if (payload.exp <= Math.floor(Date.now() / 1000)) return null;
  return payload;
}

export function generateRandomState(): string {
  return toBase64Url(randomBytes(24));
}

export function generatePkcePair(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = toBase64Url(randomBytes(48));
  const codeChallenge = toBase64Url(createHash('sha256').update(codeVerifier).digest());
  return { codeVerifier, codeChallenge };
}

/**
 * Only allow relative internal paths for post-login redirects (prevents open redirect attacks).
 */
export function sanitizeReturnTo(raw: string | undefined): string {
  if (!raw) return '/';
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\')) {
    return '/';
  }
  return trimmed;
}
