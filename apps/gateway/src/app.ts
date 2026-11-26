import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import type { GatewayCapabilities } from '@deai-studio/core';
import type { GatewayConfig } from './config.js';
import { SerialTaskQueue } from './deai/task-queue.js';
import { RewriteJobManager } from './deai/jobs.js';
import { DeaiUpstreamClient } from './deai/upstream.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerDeaiRoutes } from './routes/deai.js';
import { registerSecurityHooks, SlidingWindowLimiter } from './security/middleware.js';
import { createDefaultOAuthRegistry, type OAuthProviderRegistry } from './security/oauth/index.js';

export interface BuildGatewayOptions {
  config: GatewayConfig;
  oauthRegistry?: OAuthProviderRegistry;
  deaiFetch?: typeof fetch;
  oauthFetch?: typeof fetch;
  logger?: boolean;
}

export async function buildGatewayApp(options: BuildGatewayOptions): Promise<FastifyInstance> {
  const { config } = options;

  const app = Fastify({
    trustProxy: config.trustProxy,
    bodyLimit: 512 * 1024,
    logger: options.logger ?? config.nodeEnv !== 'test',
  });

  await app.register(cookie);

  registerSecurityHooks(app, config);

  const limiter = new SlidingWindowLimiter();
  const oauthRegistry = options.oauthRegistry ?? createDefaultOAuthRegistry(config);
  const taskQueue = new SerialTaskQueue(config.deai.maxQueueDepth);
  const upstream = new DeaiUpstreamClient(config.deai, taskQueue, options.deaiFetch, app.log);
  const jobs = new RewriteJobManager(upstream, taskQueue);

  app.get('/api/health', (_req, reply) => {
    void reply.send({
      status: 'ok',
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/capabilities', (req, reply) => {
    const caps: GatewayCapabilities = {
      authRequired: config.authRequired,
      oauthProviders: oauthRegistry.listDescriptors(),
      deaiConfigured: upstream.isConfigured,
      user: req.authUser,
    };
    void reply.send(caps);
  });

  registerAuthRoutes(app, config, limiter, oauthRegistry, options.oauthFetch);
  registerDeaiRoutes(app, config, limiter, upstream, jobs);

  return app;
}
