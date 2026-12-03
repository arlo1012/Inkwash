import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AuthUser, UserStatus } from '@inkwash/core';
import { canInjectLocalDevAdmin, LOCAL_DEV_ADMIN_USER, type GatewayConfig } from '../config.js';
import type { GatewayRepository, UserRecord } from '../db/repository.js';
import { readSessionUser, sessionCookieName } from './session.js';

declare module 'fastify' {
  interface FastifyRequest {
    authUser: AuthUser | null;
  }
}

export class SlidingWindowLimiter {
  private readonly hits = new Map<string, number[]>();
  private nextCleanupAt = 0;

  constructor(private readonly maxKeys = 20_000) {}

  check(key: string, maxPerMinute: number): { allowed: boolean; retryAfterSec: number } {
    const now = Date.now();
    const cutoff = now - 60_000;
    const existing = this.hits.get(key);
    const prev = (existing ?? []).filter((ts) => ts > cutoff);
    if (prev.length >= maxPerMinute) {
      const oldest = prev[0] ?? now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + 60_000 - now) / 1000));
      this.hits.set(key, prev);
      return { allowed: false, retryAfterSec };
    }
    if (existing === undefined && this.hits.size >= this.maxKeys) {
      const oldestKey = this.hits.keys().next().value;
      if (oldestKey !== undefined) {
        this.hits.delete(oldestKey);
      }
    }
    prev.push(now);
    this.hits.set(key, prev);

    if (this.hits.size > 5000 && now >= this.nextCleanupAt) {
      this.nextCleanupAt = now + 60_000;
      for (const [k, list] of this.hits) {
        if (!list.length || (list[list.length - 1] ?? 0) <= cutoff) {
          this.hits.delete(k);
        }
      }
    }
    return { allowed: true, retryAfterSec: 0 };
  }
}

const STATUS_CACHE_TTL_MS = 5_000;
const STATUS_CACHE_MAX_ENTRIES = 5_000;

export class UserStatusGuard {
  private readonly cache = new Map<string, { status: UserStatus | 'missing'; expiresAt: number }>();

  constructor(private readonly repository: GatewayRepository) {}

  invalidate(userId?: string): void {
    if (userId) {
      this.cache.delete(userId);
    } else {
      this.cache.clear();
    }
  }

  async isDisabled(userId: string): Promise<boolean> {
    const now = Date.now();
    const cached = this.cache.get(userId);
    if (cached && cached.expiresAt > now) {
      return cached.status === 'disabled';
    }
    const dbUser = await this.repository.getUserById(userId);
    const status: UserStatus | 'missing' = dbUser ? dbUser.status : 'missing';
    if (!this.cache.has(userId) && this.cache.size >= STATUS_CACHE_MAX_ENTRIES) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey !== undefined) this.cache.delete(oldestKey);
    }
    this.cache.set(userId, { status, expiresAt: now + STATUS_CACHE_TTL_MS });
    return status === 'disabled';
  }
}

/**
 * Resolve a signed-in user's DB record using lock-free read first, falling back
 * to `ensureUser` only when the user row does not exist yet in the repository.
 */
export async function resolveActiveDbUser(
  repository: GatewayRepository,
  user: AuthUser,
): Promise<UserRecord> {
  const existing = await repository.getUserById(user.id);
  if (existing) return existing;
  return repository.ensureUser(user, false);
}

const SESSION_BOOTSTRAP_PATHS = new Set([
  '/api/health',
  '/api/capabilities',
  '/api/auth/me',
  '/api/auth/logout',
  '/api/auth/passcode',
  '/api/auth/register',
  '/api/auth/turnstile/verify',
  '/api/auth/login/:provider',
  '/api/auth/callback/:provider',
]);

export function registerSecurityHooks(
  app: FastifyInstance,
  getConfig: () => GatewayConfig,
  statusGuard?: UserStatusGuard,
): void {
  app.decorateRequest('authUser', null);

  // 1. Companion + core HTTP security headers
  app.addHook('onSend', async (req, reply, payload) => {
    const config = getConfig();
    // Auth state and job responses are private and change between requests.
    if (req.url.startsWith('/api/')) reply.header('Cache-Control', 'no-store');
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    reply.header('Permissions-Policy', 'camera=(), geolocation=(), microphone=()');
    reply.header('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
    reply.header('Cross-Origin-Resource-Policy', 'same-origin');
    reply.header(
      'Content-Security-Policy',
      "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
    );
    if (config.isHttps && config.hstsMaxAgeSec > 0) {
      reply.header(
        'Strict-Transport-Security',
        `max-age=${config.hstsMaxAgeSec}; includeSubDomains`,
      );
    }
    return payload;
  });

  // 2. Dynamic Origin CORS allowlist (never wildcard '*' with credentials) + Fetch Metadata
  app.addHook('onRequest', async (req: FastifyRequest, reply: FastifyReply) => {
    const config = getConfig();
    reply.header('Vary', 'Origin, Sec-Fetch-Dest, Sec-Fetch-Mode, Sec-Fetch-Site');

    const origin = req.headers.origin;
    if (origin && config.allowedOrigins.has(origin)) {
      reply.header('Access-Control-Allow-Origin', origin);
      reply.header('Access-Control-Allow-Credentials', 'true');
      reply.header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      reply.header('Access-Control-Allow-Headers', 'Content-Type, X-Client-Op-Id');
      reply.header('Access-Control-Max-Age', '600');
    }

    if (req.method === 'OPTIONS') {
      if (!origin || !config.allowedOrigins.has(origin)) {
        return reply.code(403).send({ error: 'CORS origin not allowed', code: 'CORS_DENIED' });
      }
      return reply.code(204).send();
    }

    // Fetch Metadata Resource Isolation for non-navigational /api/* endpoints
    const urlPath = req.routeOptions.url ?? req.url.split('?', 1)[0] ?? '';
    const mode = req.headers['sec-fetch-mode'];
    const isOAuthNavigation =
      req.method === 'GET' &&
      (mode === undefined || mode === 'navigate') &&
      (urlPath === '/api/auth/login/:provider' || urlPath === '/api/auth/callback/:provider');

    if (urlPath.startsWith('/api/') && !isOAuthNavigation) {
      // CORS response headers alone do not prevent a request's side effects.
      if (origin !== undefined && !config.allowedOrigins.has(origin)) {
        return reply.code(403).send({ error: 'CORS origin not allowed', code: 'CORS_DENIED' });
      }
      const site = req.headers['sec-fetch-site'];
      // A different port on the same LAN host is same-site, but a distinct origin.
      if ((site === 'cross-site' || site === 'same-site') && origin === undefined) {
        return reply
          .code(403)
          .send({ error: 'Cross-origin request rejected', code: 'FETCH_METADATA_BLOCKED' });
      }
    }

    // Attach verified OAuth session user if present, or guarded local dev bypass user
    const cookieName = sessionCookieName(config.isHttps);
    const rawCookie = req.cookies[cookieName];
    const cookieUser = readSessionUser(rawCookie, config.sessionSecret);
    if (cookieUser && statusGuard) {
      const disabled = await statusGuard.isDisabled(cookieUser.id);
      if (disabled) {
        reply.clearCookie(cookieName, {
          httpOnly: true,
          secure: config.isHttps,
          sameSite: 'lax',
          path: '/',
        });
        req.authUser = null;
        if (urlPath.startsWith('/api/') && !SESSION_BOOTSTRAP_PATHS.has(urlPath)) {
          return reply.code(403).send({
            error: '当前账号已被禁用，请联系管理员',
            code: 'ACCOUNT_DISABLED',
          });
        }
        return;
      }
    }
    req.authUser = cookieUser;
    if (!req.authUser && canInjectLocalDevAdmin(config, req.ip, req.raw.socket?.remoteAddress)) {
      req.authUser = LOCAL_DEV_ADMIN_USER;
    }
  });
}

export function enforceRateLimit(
  limiter: SlidingWindowLimiter,
  req: FastifyRequest,
  reply: FastifyReply,
  bucket: string,
  maxPerMinute: number,
): boolean {
  const actorKey = req.authUser?.id ?? req.ip ?? 'unknown';
  const result = limiter.check(`${bucket}:${actorKey}`, maxPerMinute);
  if (!result.allowed) {
    reply.header('Retry-After', String(result.retryAfterSec));
    void reply.code(429).send({
      error: `请求过于频繁，请在 ${result.retryAfterSec} 秒后重试`,
      code: 'RATE_LIMITED',
      retryAfterSec: result.retryAfterSec,
    });
    return false;
  }
  return true;
}

export function requireInkwashSession(
  config: GatewayConfig,
  req: FastifyRequest,
  reply: FastifyReply,
): boolean {
  if (!config.authRequired) return true;
  if (req.authUser) return true;
  void reply.code(401).send({
    error: '请先登录后再使用此服务',
    code: 'AUTH_REQUIRED',
  });
  return false;
}
