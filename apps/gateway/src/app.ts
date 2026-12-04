import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import type { GatewayCapabilities } from '@inkwash/core';
import { isAdminUser, isLocalDevAuthBypass, type GatewayConfig } from './config.js';
import { MemoryGatewayRepository } from './db/memory-repository.js';
import { PostgresGatewayRepository } from './db/pg-repository.js';
import { toPublicModelInfo, type GatewayRepository } from './db/repository.js';
import { ensureInkwashActor } from './inkwash/actor.js';
import { RewriteJobManager } from './inkwash/jobs.js';
import { ModelRouter } from './inkwash/model-router.js';
import { ActorConcurrencyTracker, SerialTaskQueue } from './inkwash/task-queue.js';
import { InkwashUpstreamClient, type UpstreamDnsLookup } from './inkwash/upstream.js';
import { registerAccountRoutes } from './routes/account.js';
import { registerAdminRoutes } from './routes/admin.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerInkwashRoutes } from './routes/inkwash.js';
import { registerTraceRoutes } from './routes/traces.js';
import { registerV1Routes } from './routes/v1.js';
import { RuntimeConfigManager } from './runtime-config.js';
import {
  enforceRateLimit,
  registerSecurityHooks,
  resolveActiveDbUser,
  SlidingWindowLimiter,
  UserStatusGuard,
} from './security/middleware.js';
import { SensitiveWordCache } from './security/sensitive-words.js';
import type { OAuthProviderRegistry } from './security/oauth/index.js';

export interface BuildGatewayOptions {
  config: GatewayConfig;
  oauthRegistry?: OAuthProviderRegistry;
  inkwashFetch?: typeof fetch;
  oauthFetch?: typeof fetch;
  turnstileFetch?: typeof fetch;
  upstreamDnsLookup?: UpstreamDnsLookup;
  repository?: GatewayRepository;
  logger?: boolean;
}

export async function buildGatewayApp(options: BuildGatewayOptions): Promise<FastifyInstance> {
  const { config } = options;

  const app = Fastify({
    trustProxy: config.trustProxy,
    bodyLimit: 512 * 1024,
    logger:
      (options.logger ?? config.nodeEnv !== 'test')
        ? {
            redact: [
              'req.headers.authorization',
              'req.headers.cookie',
              'res.headers["set-cookie"]',
            ],
            serializers: {
              req(request) {
                return {
                  method: request.method,
                  url: request.url.split('?', 1)[0],
                  host: request.host,
                  remoteAddress: request.ip,
                };
              },
            },
          }
        : false,
  });

  await app.register(cookie);

  const repository: GatewayRepository =
    options.repository ??
    (config.databaseUrl
      ? new PostgresGatewayRepository(config.databaseUrl, config)
      : new MemoryGatewayRepository(config));

  await repository.init();

  const actorTracker = new ActorConcurrencyTracker();
  const taskQueue = new SerialTaskQueue(config.inkwash.maxQueueDepth, {
    globalMaxConcurrent: config.inkwash.globalMaxConcurrent,
    actorMaxConcurrent: config.inkwash.actorMaxConcurrent,
    actorMaxQueued: config.inkwash.actorMaxQueued,
    globalRequestsPerMinute: config.inkwash.globalRequestsPerMinute,
    actorTracker,
  });
  const upstream = new InkwashUpstreamClient(
    config.inkwash,
    taskQueue,
    options.inkwashFetch,
    app.log,
    'default',
    options.upstreamDnsLookup,
  );
  let modelRouter: ModelRouter | null = null;
  const runtimeConfig = new RuntimeConfigManager(
    config,
    repository,
    options.oauthRegistry,
    (nextConfig) => {
      taskQueue.updateLimits({
        maxDepth: nextConfig.inkwash.maxQueueDepth,
        globalMaxConcurrent: nextConfig.inkwash.globalMaxConcurrent,
        actorMaxConcurrent: nextConfig.inkwash.actorMaxConcurrent,
        actorMaxQueued: nextConfig.inkwash.actorMaxQueued,
        globalRequestsPerMinute: nextConfig.inkwash.globalRequestsPerMinute,
      });
      modelRouter?.updateQueueLimits({
        maxDepth: nextConfig.inkwash.maxQueueDepth,
        actorMaxConcurrent: nextConfig.inkwash.actorMaxConcurrent,
        actorMaxQueued: nextConfig.inkwash.actorMaxQueued,
        globalRequestsPerMinute: nextConfig.inkwash.globalRequestsPerMinute,
      });
      modelRouter?.invalidate();
    },
    app.log,
  );
  await runtimeConfig.init();

  const statusGuard = new UserStatusGuard(repository);
  registerSecurityHooks(app, () => runtimeConfig.current(), statusGuard, repository);

  const limiter = new SlidingWindowLimiter();
  const router = new ModelRouter(
    () => runtimeConfig.current(),
    repository,
    taskQueue,
    upstream,
    options.inkwashFetch,
    app.log,
    actorTracker,
    (encrypted, label) => runtimeConfig.decryptStoredSecret(encrypted, label),
    options.upstreamDnsLookup,
  );
  modelRouter = router;
  const jobs = new RewriteJobManager(upstream, taskQueue);
  const sensitiveWordCache = new SensitiveWordCache(repository);
  await sensitiveWordCache.init();

  try {
    const reclaimed = await repository.reclaimExpiredReservations();
    if (reclaimed.reclaimedCount > 0) {
      app.log.info(reclaimed, 'Reclaimed expired credit reservations on startup');
    }
  } catch (err) {
    app.log.warn({ err }, 'Failed to reclaim expired credit reservations on startup');
  }

  const reservationSweeper = setInterval(() => {
    void repository
      .reclaimExpiredReservations()
      .then((reclaimed) => {
        if (reclaimed.reclaimedCount > 0) {
          app.log.info(reclaimed, 'Reclaimed expired credit reservations');
        }
      })
      .catch((err) => {
        app.log.warn({ err }, 'Periodic credit reservation sweeper failed');
      });
  }, 5 * 60_000);
  reservationSweeper.unref();

  app.addHook('onClose', async () => {
    clearInterval(reservationSweeper);
    await jobs.close(5_000);
    router.dispose();
    taskQueue.dispose();
    await repository.close();
  });

  app.get('/api/health', (req, reply) => {
    ensureInkwashActor(runtimeConfig.current(), req, reply);
    void reply.send({
      status: 'ok',
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/capabilities', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'capabilities', 120)) return;
    const liveConfig = runtimeConfig.current();
    ensureInkwashActor(liveConfig, req, reply);
    let isAdmin = false;
    let credits = null;
    if (req.authUser) {
      const allowLocalDev = isLocalDevAuthBypass(liveConfig);
      const dbUser = await resolveActiveDbUser(repository, req.authUser);
      if (dbUser.status === 'disabled') {
        statusGuard.invalidate(req.authUser.id);
        req.authUser = null;
      } else {
        isAdmin = isAdminUser(req.authUser, liveConfig.adminUsers, dbUser.role, allowLocalDev);
        credits = await repository.getAccountSummary(dbUser.id);
      }
    }
    const models = await repository.listModels(false);
    const engineConfigured = await router.hasConfiguredEngine(models);
    const turnstileEnabled =
      liveConfig.turnstile.enabled &&
      Boolean(liveConfig.turnstile.siteKey && liveConfig.turnstile.secretKey);
    const canUploadTraces =
      liveConfig.traceUploadMode === 'admin_only'
        ? isAdmin
        : liveConfig.traceUploadMode === 'all_users'
          ? Boolean(req.authUser) || !liveConfig.authRequired
          : false;
    const caps: GatewayCapabilities = {
      authRequired: liveConfig.authRequired,
      allowRegistration: liveConfig.allowRegistration,
      showLandingPage: liveConfig.showLandingPage,
      passcodeEnabled: liveConfig.passcode.enabled,
      oauthProviders: runtimeConfig.oauthRegistry().listDescriptors(),
      engineConfigured,
      user: req.authUser,
      isAdmin,
      canUploadTraces,
      credits,
      models: models.map(toPublicModelInfo),
      turnstile: {
        enabled: turnstileEnabled,
        siteKey: turnstileEnabled ? liveConfig.turnstile.siteKey : '',
        protectLogin: liveConfig.turnstile.protectLogin,
        protectCheckin: liveConfig.turnstile.protectCheckin,
      },
    };
    return reply.send(caps);
  });

  registerAuthRoutes(
    app,
    runtimeConfig,
    limiter,
    options.oauthFetch,
    repository,
    options.turnstileFetch,
    statusGuard,
  );
  registerAccountRoutes(app, runtimeConfig, limiter, repository, options.turnstileFetch);
  registerAdminRoutes(
    app,
    runtimeConfig,
    limiter,
    repository,
    router,
    sensitiveWordCache,
    statusGuard,
  );
  registerInkwashRoutes(app, runtimeConfig, limiter, router, jobs, repository, sensitiveWordCache);
  registerTraceRoutes(app, runtimeConfig, limiter, repository);
  registerV1Routes(app, runtimeConfig, limiter, router, repository, sensitiveWordCache);

  return app;
}
