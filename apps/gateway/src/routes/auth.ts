import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AuthProviderIdSchema } from '@deai-studio/core';
import type { GatewayConfig } from '../config.js';
import { OAuthFlowError, type OAuthProviderRegistry } from '../security/oauth/index.js';
import { enforceRateLimit, type SlidingWindowLimiter } from '../security/middleware.js';
import {
  createOAuthStateToken,
  createSessionToken,
  generatePkcePair,
  generateRandomState,
  oauthStateCookieName,
  readOAuthStateToken,
  sanitizeReturnTo,
  sessionCookieName,
} from '../security/session.js';

const ProviderParamSchema = z.object({
  provider: AuthProviderIdSchema,
});

const LoginQuerySchema = z.object({
  returnTo: z.string().optional(),
});

const CallbackQuerySchema = z.object({
  code: z.string().min(1).optional(),
  state: z.string().min(1).optional(),
  error: z.string().optional(),
  error_description: z.string().optional(),
});

export function registerAuthRoutes(
  app: FastifyInstance,
  config: GatewayConfig,
  limiter: SlidingWindowLimiter,
  oauthRegistry: OAuthProviderRegistry,
  oauthFetch?: typeof fetch,
): void {
  const sCookie = sessionCookieName(config.isHttps);
  const oCookie = oauthStateCookieName(config.isHttps);

  app.get('/api/auth/me', (req, reply) => {
    void reply.send({
      authenticated: Boolean(req.authUser),
      authRequired: config.authRequired,
      user: req.authUser,
    });
  });

  app.get('/api/auth/login/:provider', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'auth', config.rateLimits.authPerMin)) return;

    const params = ProviderParamSchema.safeParse(req.params);
    if (!params.success) {
      return reply.code(400).send({ error: '不支持的登录方式', code: 'INVALID_PROVIDER' });
    }

    const strategy = oauthRegistry.get(params.data.provider);
    if (!strategy) {
      return reply.code(400).send({ error: '不支持的登录方式', code: 'INVALID_PROVIDER' });
    }
    if (!strategy.isEnabled()) {
      return reply.code(503).send({
        error: `${strategy.meta.label} 登录暂未启用`,
        code: 'OAUTH_PROVIDER_UNAVAILABLE',
      });
    }

    const query = LoginQuerySchema.safeParse(req.query);
    const returnTo = sanitizeReturnTo(query.success ? query.data.returnTo : '/');
    const state = generateRandomState();

    let codeVerifier: string | undefined;
    let codeChallenge: string | undefined;
    if (strategy.supportsPkce) {
      const pkce = generatePkcePair();
      codeVerifier = pkce.codeVerifier;
      codeChallenge = pkce.codeChallenge;
    }

    const authorizeUrl = strategy.buildAuthorizeUrl({ state, codeChallenge });
    const stateToken = createOAuthStateToken(
      { provider: strategy.meta.id, state, codeVerifier, returnTo },
      config.sessionSecret,
    );

    reply.setCookie(oCookie, stateToken, {
      httpOnly: true,
      secure: config.isHttps,
      sameSite: 'lax',
      path: '/',
      maxAge: 600,
    });

    return reply.redirect(authorizeUrl);
  });

  app.get('/api/auth/callback/:provider', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'auth', config.rateLimits.authPerMin)) return;

    const params = ProviderParamSchema.safeParse(req.params);
    if (!params.success) {
      return reply.redirect(`${config.publicBaseUrl}/?authError=invalid_provider`);
    }

    const strategy = oauthRegistry.getEnabled(params.data.provider);
    if (!strategy) {
      return reply.redirect(`${config.publicBaseUrl}/?authError=provider_unavailable`);
    }

    const query = CallbackQuerySchema.safeParse(req.query);

    const clearStateCookie = () => {
      reply.clearCookie(oCookie, {
        httpOnly: true,
        secure: config.isHttps,
        sameSite: 'lax',
        path: '/',
      });
    };

    if (!query.success || query.data.error) {
      clearStateCookie();
      const errCode = encodeURIComponent(
        query.success ? (query.data.error ?? 'oauth_denied') : 'invalid_query',
      );
      return reply.redirect(`${config.publicBaseUrl}/?authError=${errCode}`);
    }

    const rawStateCookie = req.cookies[oCookie];
    const savedState = readOAuthStateToken(rawStateCookie, config.sessionSecret);
    clearStateCookie();

    if (
      !savedState ||
      savedState.provider !== strategy.meta.id ||
      !query.data.state ||
      savedState.state !== query.data.state ||
      !query.data.code
    ) {
      return reply.redirect(`${config.publicBaseUrl}/?authError=state_mismatch`);
    }

    try {
      const user = await strategy.exchangeCode({
        code: query.data.code,
        codeVerifier: savedState.codeVerifier,
        fetchImpl: oauthFetch,
      });

      const sessionToken = createSessionToken(user, config.sessionSecret, config.sessionTtlSec);
      reply.setCookie(sCookie, sessionToken, {
        httpOnly: true,
        secure: config.isHttps,
        sameSite: 'lax',
        path: '/',
        maxAge: config.sessionTtlSec,
      });

      const dest = sanitizeReturnTo(savedState.returnTo);
      return reply.redirect(`${config.publicBaseUrl}${dest}`);
    } catch (err) {
      app.log.warn({ err, provider: strategy.meta.id }, 'OAuth callback failed');
      const reason = err instanceof OAuthFlowError ? err.message : '第三方登录失败，请重试';
      return reply.redirect(`${config.publicBaseUrl}/?authError=${encodeURIComponent(reason)}`);
    }
  });

  app.post('/api/auth/logout', async (_req, reply) => {
    reply.clearCookie(sCookie, {
      httpOnly: true,
      secure: config.isHttps,
      sameSite: 'lax',
      path: '/',
    });
    // Clear cookies only so local browser drafts and user LLM configs remain intact.
    reply.header('Clear-Site-Data', '"cookies"');
    return { ok: true };
  });
}
