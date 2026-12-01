import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import type { GatewayCapabilities } from '@inkwash/core';
import { isAdminUser, isEnvAdminUser, type GatewayConfig } from './config.js';
import { MemoryGatewayRepository } from './db/memory-repository.js';
import { PostgresGatewayRepository } from './db/pg-repository.js';
import { toPublicModelInfo, type GatewayRepository } from './db/repository.js';
import { ensureInkwashActor } from './inkwash/actor.js';
import { RewriteJobManager } from './inkwash/jobs.js';
import { ModelRouter } from './inkwash/model-router.js';
import { SerialTaskQueue } from './inkwash/task-queue.js';
import { InkwashUpstreamClient } from './inkwash/upstream.js';
import { registerAccountRoutes } from './routes/account.js';
import { registerAdminRoutes } from './routes/admin.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerInkwashRoutes } from './routes/inkwash.js';
import { registerSecurityHooks, SlidingWindowLimiter } from './security/middleware.js';
import { createDefaultOAuthRegistry, type OAuthProviderRegistry } from './security/oauth/index.js';

export interface BuildGatewayOptions {
  config: GatewayConfig;
  oauthRegistry?: OAuthProviderRegistry;
  inkwashFetch?: typeof fetch;
  oauthFetch?: typeof fetch;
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

  registerSecurityHooks(app, config);

  const repository: GatewayRepository =
    options.repository ??
    (config.databaseUrl
      ? new PostgresGatewayRepository(config.databaseUrl, config)
      : new MemoryGatewayRepository(config));

  await repository.init();
  app.addHook('onClose', async () => {
    await repository.close();
  });

  const limiter = new SlidingWindowLimiter();
  const oauthRegistry = options.oauthRegistry ?? createDefaultOAuthRegistry(config);
  const taskQueue = new SerialTaskQueue(config.inkwash.maxQueueDepth, {
    globalMaxConcurrent: config.inkwash.globalMaxConcurrent,
    actorMaxConcurrent: config.inkwash.actorMaxConcurrent,
    actorMaxQueued: config.inkwash.actorMaxQueued,
    globalRequestsPerMinute: config.inkwash.globalRequestsPerMinute,
  });
  const upstream = new InkwashUpstreamClient(
    config.inkwash,
    taskQueue,
    options.inkwashFetch,
    app.log,
  );
  const modelRouter = new ModelRouter(
    config,
    repository,
    taskQueue,
    upstream,
    options.inkwashFetch,
    app.log,
  );
  const jobs = new RewriteJobManager(upstream, taskQueue);

  app.get('/api/health', (req, reply) => {
    ensureInkwashActor(config, req, reply);
    void reply.send({
      status: 'ok',
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/capabilities', async (req, reply) => {
    ensureInkwashActor(config, req, reply);
    let isAdmin = false;
    let credits = null;
    if (req.authUser) {
      const dbUser = await repository.ensureUser(
        req.authUser,
        isEnvAdminUser(req.authUser, config.adminUsers),
      );
      isAdmin = isAdminUser(req.authUser, config.adminUsers, dbUser.role);
      credits = await repository.getAccountSummary(dbUser.id);
    }
    const [models, engineConfigured] = await Promise.all([
      repository.listModels(false),
      modelRouter.hasConfiguredEngine(),
    ]);
    const caps: GatewayCapabilities = {
      authRequired: config.authRequired,
      passcodeEnabled: config.passcode.enabled,
      oauthProviders: oauthRegistry.listDescriptors(),
      engineConfigured,
      user: req.authUser,
      isAdmin,
      credits,
      models: models.map(toPublicModelInfo),
    };
    return reply.send(caps);
  });

  registerAuthRoutes(app, config, limiter, oauthRegistry, options.oauthFetch, repository);
  registerAccountRoutes(app, config, limiter, repository);
  registerAdminRoutes(app, config, limiter, repository, modelRouter);
  registerInkwashRoutes(app, config, limiter, modelRouter, jobs, repository);

  return app;
}
