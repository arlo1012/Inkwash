import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AuthUser } from '@inkwash/core';
import type { GatewayConfig } from '../config.js';
import { readSessionUser, sessionCookieName } from './session.js';

declare module 'fastify' {
  interface FastifyRequest {
    authUser: AuthUser | null;
  }
}

export class SlidingWindowLimiter {
  private readonly hits = new Map<string, number[]>();
  private nextCleanupAt = 0;

  check(key: string, maxPerMinute: number): { allowed: boolean; retryAfterSec: number } {
    const now = Date.now();
    const cutoff = now - 60_000;
    const prev = (this.hits.get(key) ?? []).filter((ts) => ts > cutoff);
    if (prev.length >= maxPerMinute) {
      const oldest = prev[0] ?? now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + 60_000 - now) / 1000));
      this.hits.set(key, prev);
      return { allowed: false, retryAfterSec };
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

export function registerSecurityHooks(app: FastifyInstance, config: GatewayConfig): void {
  app.decorateRequest('authUser', null);

  // 1. Companion + core HTTP security headers
  app.addHook('onSend', async (req, reply, payload) => {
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

    // Attach verified OAuth session user if present
    const cookieName = sessionCookieName(config.isHttps);
    const rawCookie = req.cookies[cookieName];
    req.authUser = readSessionUser(rawCookie, config.sessionSecret);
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
