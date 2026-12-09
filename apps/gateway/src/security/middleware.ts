import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AuthUser, UserStatus } from '@inkwash/core';
import { canInjectLocalDevAdmin, LOCAL_DEV_ADMIN_USER, type GatewayConfig } from '../config.js';
import type { GatewayRepository, UserRecord } from '../db/repository.js';
import { readSessionUser, sessionCookieName } from './session.js';

export type RequestAuthMethod = 'session' | 'api_key' | 'dev' | null;

declare module 'fastify' {
  interface FastifyRequest {
    authUser: AuthUser | null;
    authMethod: RequestAuthMethod;
    apiKeyId: string | null;
  }
}

export function hashApiKey(plainKey: string): string {
  return createHash('sha256').update(plainKey, 'utf8').digest('hex');
}

function isApiKeyAllowedPath(urlPath: string): boolean {
  return (
    urlPath.startsWith('/api/inkwash/') ||
    urlPath.startsWith('/v1/') ||
    urlPath === '/api/account/credits'
  );
}

function extractBearerToken(authHeader: string | undefined): string | null {
  if (!authHeader) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
  return match?.[1] ?? null;
}

export class SlidingWindowLimiter {
  private readonly hits = new Map<string, number[]>();
  private nextCleanupAt = 0;

  constructor(private readonly maxKeys = 20_000) {}

  check(key: string, maxPerMinute: number): { allowed: boolean; retryAfterSec: number } {
    const now = Date.now();
    const cutoff = now - 60_000;
    let list = this.hits.get(key);
    if (list) {
      let drop = 0;
      while (drop < list.length && list[drop]! <= cutoff) drop += 1;
      if (drop > 0) list.splice(0, drop);
    } else {
      if (this.hits.size >= this.maxKeys) {
        const oldestKey = this.hits.keys().next().value;
        if (oldestKey !== undefined) this.hits.delete(oldestKey);
      }
      list = [];
      this.hits.set(key, list);
    }
    if (list.length >= maxPerMinute) {
      const oldest = list[0] ?? now;
      return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((oldest + 60_000 - now) / 1000)) };
    }
    list.push(now);

    if (this.hits.size > 5000 && now >= this.nextCleanupAt) {
      this.nextCleanupAt = now + 60_000;
      for (const [k, ts] of this.hits) {
        if (!ts.length || (ts[ts.length - 1] ?? 0) <= cutoff) this.hits.delete(k);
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
  repository?: GatewayRepository,
): void {
  app.decorateRequest('authUser', null);
  app.decorateRequest('authMethod', null);
  app.decorateRequest('apiKeyId', null);

  // 1. Companion + core HTTP security headers
  app.addHook('onSend', async (req, reply, payload) => {
    const config = getConfig();
    // Auth state and job responses are private and change between requests.
    if (req.url.startsWith('/api/') || req.url.startsWith('/v1/')) {
      reply.header('Cache-Control', 'no-store');
    }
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

  const apiKeyLastTouchAt = new Map<string, number>();

  // 2. Dynamic Origin CORS allowlist (never wildcard '*' with credentials) + Fetch Metadata + Bearer API Key auth
  app.addHook('onRequest', async (req: FastifyRequest, reply: FastifyReply) => {
    const config = getConfig();
    reply.header('Vary', 'Origin, Sec-Fetch-Dest, Sec-Fetch-Mode, Sec-Fetch-Site');

    const origin = req.headers.origin;
    if (origin && config.allowedOrigins.has(origin)) {
      reply.header('Access-Control-Allow-Origin', origin);
      reply.header('Access-Control-Allow-Credentials', 'true');
      reply.header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      reply.header(
        'Access-Control-Allow-Headers',
        'Content-Type, X-Client-Op-Id, Authorization, X-Inkwash-Model',
      );
      reply.header('Access-Control-Max-Age', '600');
    }

    if (req.method === 'OPTIONS') {
      if (!origin || !config.allowedOrigins.has(origin)) {
        return reply.code(403).send({ error: 'CORS origin not allowed', code: 'CORS_DENIED' });
      }
      return reply.code(204).send();
    }

    const urlPath = req.routeOptions.url ?? req.url.split('?', 1)[0] ?? '';
    const bearerToken = extractBearerToken(
      typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined,
    );

    if (bearerToken) {
      if (!isApiKeyAllowedPath(urlPath)) {
        return reply.code(403).send({
          error: 'API 密钥无权访问此接口，请使用网页会话登录',
          code: 'API_KEY_SCOPE_DENIED',
        });
      }
      if (!repository || !/^iw_[A-Za-z0-9_-]{16,160}$/.test(bearerToken)) {
        return reply.code(401).send({
          error: 'API 密钥无效、已吊销或已过期',
          code: 'INVALID_API_KEY',
        });
      }
      const matched = await repository.findActiveApiKeyByHash(hashApiKey(bearerToken));
      if (!matched) {
        return reply.code(401).send({
          error: 'API 密钥无效、已吊销或已过期',
          code: 'INVALID_API_KEY',
        });
      }
      if (matched.user.status === 'disabled') {
        return reply.code(403).send({
          error: '当前账号已被禁用，请联系管理员',
          code: 'ACCOUNT_DISABLED',
        });
      }
      req.authUser = {
        id: matched.user.id,
        provider: matched.user.provider,
        name: matched.user.name,
        ...(matched.user.username ? { username: matched.user.username } : {}),
        ...(matched.user.email ? { email: matched.user.email } : {}),
        ...(matched.user.avatarUrl ? { avatarUrl: matched.user.avatarUrl } : {}),
      };
      req.authMethod = 'api_key';
      req.apiKeyId = matched.apiKeyId;
      const nowMs = Date.now();
      const lastTouched = apiKeyLastTouchAt.get(matched.apiKeyId) ?? 0;
      if (nowMs - lastTouched >= 60_000) {
        if (apiKeyLastTouchAt.size >= 4096) apiKeyLastTouchAt.clear();
        apiKeyLastTouchAt.set(matched.apiKeyId, nowMs);
        void repository.touchApiKeyLastUsed(matched.apiKeyId).catch(() => undefined);
      }
      return;
    }

    // Fetch Metadata Resource Isolation for non-navigational /api/* and /v1/* endpoints
    const mode = req.headers['sec-fetch-mode'];
    const isOAuthNavigation =
      req.method === 'GET' &&
      (mode === undefined || mode === 'navigate') &&
      (urlPath === '/api/auth/login/:provider' || urlPath === '/api/auth/callback/:provider');

    if ((urlPath.startsWith('/api/') || urlPath.startsWith('/v1/')) && !isOAuthNavigation) {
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
        req.authMethod = null;
        if (
          (urlPath.startsWith('/api/') || urlPath.startsWith('/v1/')) &&
          !SESSION_BOOTSTRAP_PATHS.has(urlPath)
        ) {
          return reply.code(403).send({
            error: '当前账号已被禁用，请联系管理员',
            code: 'ACCOUNT_DISABLED',
          });
        }
        return;
      }
    }
    if (cookieUser) {
      req.authUser = cookieUser;
      req.authMethod = 'session';
    } else if (canInjectLocalDevAdmin(config, req.ip, req.raw.socket?.remoteAddress)) {
      req.authUser = LOCAL_DEV_ADMIN_USER;
      req.authMethod = 'dev';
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
