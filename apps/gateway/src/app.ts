import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import type { GatewayCapabilities } from '@deai-studio/core';
import type { GatewayConfig } from './config.js';
import { SerialTaskQueue } from './deai/task-queue.js';
import { RewriteJobManager } from './deai/jobs.js';
import { DeaiUpstreamClient } from './deai/upstream.js';
import { ensureDeaiActor } from './deai/actor.js';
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

  const limiter = new SlidingWindowLimiter();
  const oauthRegistry = options.oauthRegistry ?? createDefaultOAuthRegistry(config);
  const taskQueue = new SerialTaskQueue(config.deai.maxQueueDepth, {
    globalMaxConcurrent: config.deai.globalMaxConcurrent,
    actorMaxConcurrent: config.deai.actorMaxConcurrent,
    actorMaxQueued: config.deai.actorMaxQueued,
    globalRequestsPerMinute: config.deai.globalRequestsPerMinute,
  });
  const upstream = new DeaiUpstreamClient(config.deai, taskQueue, options.deaiFetch, app.log);
  const jobs = new RewriteJobManager(upstream, taskQueue);

  app.get('/api/health', (req, reply) => {
    ensureDeaiActor(config, req, reply);
    void reply.send({
      status: 'ok',
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/capabilities', (req, reply) => {
    ensureDeaiActor(config, req, reply);
    const caps: GatewayCapabilities = {
      authRequired: config.authRequired,
      passcodeEnabled: config.passcode.enabled,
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
