import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AuthProviderIdSchema, type AuthErrorCode, type AuthUser } from '@inkwash/core';
import { isEnvAdminUser, isLocalDevAuthBypass, matchesUserAllowEntry } from '../config.js';
import type { GatewayRepository } from '../db/repository.js';
import type { RuntimeConfigManager } from '../runtime-config.js';
import { OAuthFlowError } from '../security/oauth/index.js';
import {
  enforceRateLimit,
  type SlidingWindowLimiter,
  type UserStatusGuard,
} from '../security/middleware.js';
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
import {
  buildExpectedTurnstileHostnames,
  createTurnstilePassToken,
  readTurnstilePassToken,
  turnstilePassCookieName,
  verifyTurnstileToken,
} from '../security/turnstile.js';

const ProviderParamSchema = z.object({
  provider: AuthProviderIdSchema,
});

const LoginQuerySchema = z.object({
  returnTo: z.string().optional(),
  intent: z.enum(['login', 'register']).optional(),
});

const CallbackQuerySchema = z.object({
  code: z.string().min(1).optional(),
  state: z.string().min(1).optional(),
  error: z.string().optional(),
  error_description: z.string().optional(),
});

const PasscodeLoginSchema = z.object({
  passcode: z.string().min(1).max(256),
  turnstileToken: z.string().max(2048).optional(),
});

const TurnstileVerifyBodySchema = z.object({
  token: z.string().min(1).max(2048),
});

const MAX_PENDING_STATES_PER_IP = 25;
const MAX_GLOBAL_PENDING_STATES = 10_000;
const MAX_USED_TURNSTILE_NONCES = 10_000;

function isAllowedOAuthUser(user: AuthUser, allowedUsers: Set<string>): boolean {
  if (allowedUsers.size === 0) return true;
  return matchesUserAllowEntry(user, allowedUsers);
}

export function registerAuthRoutes(
  app: FastifyInstance,
  runtimeConfig: RuntimeConfigManager,
  limiter: SlidingWindowLimiter,
  oauthFetch?: typeof fetch,
  repository?: GatewayRepository,
  turnstileFetch?: typeof fetch,
  statusGuard?: UserStatusGuard,
): void {
  const pendingStates = new Map<
    string,
    { expiresAt: number; codeVerifier?: string; returnTo: string; clientIp: string }
  >();
  const usedTurnstileNonces = new Map<string, number>();
  const cookieOpts = (isHttps: boolean) => ({
    httpOnly: true,
    secure: isHttps,
    sameSite: 'lax' as const,
    path: '/',
  });
  const collectExpiredStates = () => {
    const now = Date.now();
    for (const [state, transaction] of pendingStates) {
      if (transaction.expiresAt <= now) pendingStates.delete(state);
    }
    const nowSec = Math.floor(now / 1000);
    for (const [nonce, exp] of usedTurnstileNonces) {
      if (exp <= nowSec) usedTurnstileNonces.delete(nonce);
    }
  };

  app.get('/api/auth/me', (req, reply) => {
    const config = runtimeConfig.current();
    void reply.send({
      authenticated: Boolean(req.authUser),
      authRequired: config.authRequired,
      allowRegistration: config.allowRegistration,
      showLandingPage: config.showLandingPage,
      user: req.authUser,
    });
  });

  app.post('/api/auth/register', (req, reply) => {
    const config = runtimeConfig.current();
    if (!enforceRateLimit(limiter, req, reply, 'auth', config.rateLimits.authPerMin)) return;
    if (!config.allowRegistration) {
      return reply.code(403).send({
        error: '当前已关闭新用户注册',
        code: 'REGISTRATION_DISABLED',
      });
    }
    return reply.code(400).send({
      error: '当前站点请使用第三方账号登录完成注册',
      code: 'OAUTH_REGISTRATION_ONLY',
    });
  });

  app.post('/api/auth/turnstile/verify', async (req, reply) => {
    const config = runtimeConfig.current();
    if (!enforceRateLimit(limiter, req, reply, 'auth', config.rateLimits.authPerMin)) return;
    if (!config.turnstile.enabled || !config.turnstile.protectLogin) {
      return { ok: true };
    }
    const body = TurnstileVerifyBodySchema.safeParse(req.body);
    if (!body.success) {
      return reply.code(400).send({ error: '请先完成人机验证', code: 'TURNSTILE_REQUIRED' });
    }
    const result = await verifyTurnstileToken({
      secretKey: config.turnstile.secretKey,
      token: body.data.token,
      remoteIp: req.ip,
      expectedHostnames: buildExpectedTurnstileHostnames(config),
      expectedAction: 'login',
      fetchImpl: turnstileFetch,
    });
    if (!result.ok) {
      app.log.warn(
        { errorCodes: result.errorCodes, requestId: req.id },
        'Turnstile pre-login verify rejected',
      );
      return reply.code(403).send({ error: '人机验证未通过，请重试', code: 'TURNSTILE_FAILED' });
    }
    const passToken = createTurnstilePassToken(config.sessionSecret, 120);
    reply.setCookie(turnstilePassCookieName(config.isHttps), passToken, {
      ...cookieOpts(config.isHttps),
      maxAge: 120,
    });
    return { ok: true };
  });

  app.post('/api/auth/passcode', async (req, reply) => {
    const config = runtimeConfig.current();
    if (
      !enforceRateLimit(limiter, req, reply, 'passcode', Math.min(config.rateLimits.authPerMin, 10))
    ) {
      return;
    }
    if (!config.passcode.enabled || !config.passcode.hash) {
      return reply.code(404).send({
        error: '未启用口令登录',
        code: 'PASSCODE_DISABLED',
      });
    }

    const body = PasscodeLoginSchema.safeParse(req.body);
    if (!body.success) {
      return reply.code(400).send({
        error: '请输入访问口令',
        code: 'INVALID_PASSCODE',
      });
    }

    if (config.turnstile.enabled && config.turnstile.protectLogin) {
      const token = body.data.turnstileToken?.trim() ?? '';
      if (!token) {
        return reply.code(400).send({ error: '请先完成人机验证', code: 'TURNSTILE_REQUIRED' });
      }
      const verifyRes = await verifyTurnstileToken({
        secretKey: config.turnstile.secretKey,
        token,
        remoteIp: req.ip,
        expectedHostnames: buildExpectedTurnstileHostnames(config),
        expectedAction: 'login',
        fetchImpl: turnstileFetch,
      });
      if (!verifyRes.ok) {
        app.log.warn(
          { errorCodes: verifyRes.errorCodes, requestId: req.id },
          'Turnstile passcode login check rejected',
        );
        return reply.code(403).send({ error: '人机验证未通过，请重试', code: 'TURNSTILE_FAILED' });
      }
    }

    const candidateHash = createHash('sha256').update(body.data.passcode, 'utf8').digest();
    if (!timingSafeEqual(candidateHash, config.passcode.hash)) {
      app.log.warn({ requestId: req.id }, 'Passcode login rejected');
      return reply.code(401).send({
        error: '口令错误，请重试',
        code: 'INVALID_PASSCODE',
      });
    }

    const user: AuthUser = {
      id: 'passcode:owner',
      provider: 'passcode',
      name: config.passcode.displayName,
    };
    if (repository) {
      const dbUser = await repository.ensureUser(
        user,
        isEnvAdminUser(user, config.adminUsers, isLocalDevAuthBypass(config)),
      );
      statusGuard?.invalidate(user.id);
      if (dbUser.status === 'disabled') {
        return reply.code(403).send({ error: '当前账号已被禁用', code: 'ACCOUNT_DISABLED' });
      }
    }
    const sessionToken = createSessionToken(user, config.sessionSecret, config.sessionTtlSec);
    reply.setCookie(sessionCookieName(config.isHttps), sessionToken, {
      ...cookieOpts(config.isHttps),
      maxAge: config.sessionTtlSec,
    });
    return { ok: true, user };
  });

  app.get('/api/auth/login/:provider', async (req, reply) => {
    const config = runtimeConfig.current();
    const oauthRegistry = runtimeConfig.oauthRegistry();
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
    if (query.success && query.data.intent === 'register' && !config.allowRegistration) {
      return reply.redirect(`${config.publicBaseUrl}/?authError=registration_disabled`);
    }
    const requestedReturnTo = sanitizeReturnTo(query.success ? query.data.returnTo : '/');
    const returnTo = Buffer.byteLength(requestedReturnTo, 'utf8') <= 1024 ? requestedReturnTo : '/';
    collectExpiredStates();

    if (config.turnstile.enabled && config.turnstile.protectLogin) {
      const passName = turnstilePassCookieName(config.isHttps);
      const passPayload = readTurnstilePassToken(req.cookies[passName], config.sessionSecret);
      reply.clearCookie(passName, cookieOpts(config.isHttps));
      if (!passPayload || usedTurnstileNonces.has(passPayload.nonce)) {
        return reply.redirect(`${config.publicBaseUrl}/?authError=turnstile_failed`);
      }
      if (usedTurnstileNonces.size >= MAX_USED_TURNSTILE_NONCES) {
        const oldestNonce = usedTurnstileNonces.keys().next().value;
        if (oldestNonce !== undefined) usedTurnstileNonces.delete(oldestNonce);
      }
      usedTurnstileNonces.set(passPayload.nonce, passPayload.exp);
    }

    const clientIp = req.ip ?? 'unknown';
    const stateCookiePrefix = `${oauthStateCookieName(config.isHttps)}_`;
    const browserStateCount = Object.keys(req.cookies).filter((name) =>
      name.startsWith(stateCookiePrefix),
    ).length;
    let ipStateCount = 0;
    for (const tx of pendingStates.values()) {
      if (tx.clientIp === clientIp) ipStateCount += 1;
    }
    if (browserStateCount >= 5 || ipStateCount >= MAX_PENDING_STATES_PER_IP) {
      return reply.redirect(`${config.publicBaseUrl}/?authError=too_many_logins`);
    }
    if (pendingStates.size >= MAX_GLOBAL_PENDING_STATES) {
      const oldestState = pendingStates.keys().next().value;
      if (oldestState !== undefined) pendingStates.delete(oldestState);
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

    pendingStates.set(state, {
      expiresAt: Date.now() + 600_000,
      codeVerifier,
      returnTo,
      clientIp,
    });
    reply.setCookie(oauthStateCookieName(config.isHttps, state), stateToken, {
      ...cookieOpts(config.isHttps),
      maxAge: 600,
    });

    return reply.redirect(authorizeUrl);
  });

  app.get('/api/auth/callback/:provider', async (req, reply) => {
    const config = runtimeConfig.current();
    const oauthRegistry = runtimeConfig.oauthRegistry();
    const cookieOptions = cookieOpts(config.isHttps);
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

      if (!isAllowedOAuthUser(user, config.allowedUsers)) {
        app.log.warn(
          { provider: strategy.meta.id, userId: user.id, requestId: req.id },
          'OAuth user rejected by allowlist',
        );
        return reply.redirect(`${config.publicBaseUrl}/?authError=user_not_allowed`);
      }

      if (repository) {
        const isEnvAdmin = isEnvAdminUser(user, config.adminUsers, isLocalDevAuthBypass(config));
        if (!config.allowRegistration && !isEnvAdmin) {
          const existing = await repository.getUserById(user.id);
          if (!existing) {
            app.log.warn(
              { provider: strategy.meta.id, userId: user.id, requestId: req.id },
              'OAuth new user registration blocked (allowRegistration=false)',
            );
            return reply.redirect(`${config.publicBaseUrl}/?authError=registration_disabled`);
          }
        }
        const dbUser = await repository.ensureUser(user, isEnvAdmin);
        statusGuard?.invalidate(user.id);
        if (dbUser.status === 'disabled') {
          return reply.redirect(`${config.publicBaseUrl}/?authError=user_not_allowed`);
        }
      }

      const sessionToken = createSessionToken(user, config.sessionSecret, config.sessionTtlSec);
      reply.setCookie(sessionCookieName(config.isHttps), sessionToken, {
        ...cookieOptions,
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
    const config = runtimeConfig.current();
    const cookieOptions = cookieOpts(config.isHttps);
    const stateCookiePrefix = `${oauthStateCookieName(config.isHttps)}_`;
    reply.clearCookie(sessionCookieName(config.isHttps), cookieOptions);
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
