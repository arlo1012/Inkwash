import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AuthProviderIdSchema, type AuthErrorCode } from '@deai-studio/core';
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
  const stateCookiePrefix = `${oauthStateCookieName(config.isHttps)}_`;
  const pendingStates = new Map<
    string,
    { expiresAt: number; codeVerifier?: string; returnTo: string }
  >();
  const cookieOptions = {
    httpOnly: true,
    secure: config.isHttps,
    sameSite: 'lax' as const,
    path: '/',
  };
  const collectExpiredStates = () => {
    const now = Date.now();
    for (const [state, transaction] of pendingStates) {
      if (transaction.expiresAt <= now) pendingStates.delete(state);
    }
  };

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
    const requestedReturnTo = sanitizeReturnTo(query.success ? query.data.returnTo : '/');
    const returnTo = Buffer.byteLength(requestedReturnTo, 'utf8') <= 1024 ? requestedReturnTo : '/';
    collectExpiredStates();
    const browserStateCount = Object.keys(req.cookies).filter((name) =>
      name.startsWith(stateCookiePrefix),
    ).length;
    if (browserStateCount >= 5 || pendingStates.size >= 10000) {
      return reply.redirect(`${config.publicBaseUrl}/?authError=too_many_logins`);
    }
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
      { provider: strategy.meta.id, state, returnTo: '/' },
      config.sessionSecret,
    );

    pendingStates.set(state, { expiresAt: Date.now() + 600_000, codeVerifier, returnTo });
    reply.setCookie(oauthStateCookieName(config.isHttps, state), stateToken, {
      ...cookieOptions,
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
    const state = query.success ? query.data.state : undefined;
    const validStateFormat = Boolean(state && /^[A-Za-z0-9_-]{32}$/.test(state));
    const stateCookie = validStateFormat ? oauthStateCookieName(config.isHttps, state) : undefined;
    const savedState = readOAuthStateToken(
      stateCookie ? req.cookies[stateCookie] : undefined,
      config.sessionSecret,
    );
    collectExpiredStates();
    const transaction = state ? pendingStates.get(state) : undefined;

    if (
      !query.success ||
      !state ||
      !savedState ||
      savedState.provider !== strategy.meta.id ||
      savedState.state !== state ||
      !transaction
    ) {
      return reply.redirect(`${config.publicBaseUrl}/?authError=state_mismatch`);
    }

    pendingStates.delete(state);
    if (stateCookie) reply.clearCookie(stateCookie, cookieOptions);
    if (query.data.error) {
      return reply.redirect(`${config.publicBaseUrl}/?authError=oauth_denied`);
    }
    if (!query.data.code) {
      return reply.redirect(`${config.publicBaseUrl}/?authError=invalid_query`);
    }

    try {
      const user = await strategy.exchangeCode({
        code: query.data.code,
        codeVerifier: transaction.codeVerifier,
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

      const dest = sanitizeReturnTo(transaction.returnTo);
      return reply.redirect(`${config.publicBaseUrl}${dest}`);
    } catch (err) {
      const reason: AuthErrorCode =
        err instanceof OAuthFlowError ? (err.code.toLowerCase() as AuthErrorCode) : 'oauth_failed';
      app.log.warn(
        { code: reason, provider: strategy.meta.id, requestId: req.id },
        'OAuth callback failed',
      );
      return reply.redirect(`${config.publicBaseUrl}/?authError=${reason}`);
    }
  });

  app.post('/api/auth/logout', async (req, reply) => {
    reply.clearCookie(sCookie, {
      httpOnly: true,
      secure: config.isHttps,
      sameSite: 'lax',
      path: '/',
    });
    reply.clearCookie(oauthStateCookieName(config.isHttps), cookieOptions);
    for (const name of Object.keys(req.cookies)) {
      if (!name.startsWith(stateCookiePrefix)) continue;
      const state = readOAuthStateToken(req.cookies[name], config.sessionSecret);
      if (state) pendingStates.delete(state.state);
      reply.clearCookie(name, cookieOptions);
    }
    return { ok: true };
  });
}
