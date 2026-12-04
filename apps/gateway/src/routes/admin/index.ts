import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { isAdminUser, isLocalDevAuthBypass } from '../../config.js';
import { RepositoryError, type GatewayRepository } from '../../db/repository.js';
import type { ModelRouter } from '../../inkwash/model-router.js';
import { UpstreamError } from '../../inkwash/upstream.js';
import type { RuntimeConfigManager } from '../../runtime-config.js';
import {
  enforceRateLimit,
  resolveActiveDbUser,
  type SlidingWindowLimiter,
  type UserStatusGuard,
} from '../../security/middleware.js';
import type { SensitiveWordCache } from '../../security/sensitive-words.js';
import { registerAdminApiKeyRoutes } from './api-keys.js';
import { registerAdminLogRoutes } from './logs.js';
import { registerAdminModelRoutes } from './models.js';
import { registerAdminSensitiveWordRoutes } from './sensitive-words.js';
import { registerAdminSettingsRoutes } from './settings.js';
import { registerAdminTraceRoutes } from './traces.js';
import { registerAdminUserRoutes } from './users.js';

export interface AdminRouteContext {
  app: FastifyInstance;
  runtimeConfig: RuntimeConfigManager;
  limiter: SlidingWindowLimiter;
  repository: GatewayRepository;
  modelRouter: ModelRouter;
  sensitiveWordCache: SensitiveWordCache;
  statusGuard?: UserStatusGuard;
  requireAdmin: (req: FastifyRequest, reply: FastifyReply) => Promise<{ id: string } | null>;
  handleRepoError: (err: unknown, reply: FastifyReply) => FastifyReply;
}

export function registerAdminRoutes(
  app: FastifyInstance,
  runtimeConfig: RuntimeConfigManager,
  limiter: SlidingWindowLimiter,
  repository: GatewayRepository,
  modelRouter: ModelRouter,
  sensitiveWordCache: SensitiveWordCache,
  statusGuard?: UserStatusGuard,
): void {
  const requireAdmin = async (
    req: FastifyRequest,
    reply: FastifyReply,
  ): Promise<{ id: string } | null> => {
    const config = runtimeConfig.current();
    if (req.authMethod === 'api_key') {
      void reply.code(403).send({
        error: 'API 密钥无权访问管理后台，请使用网页会话登录',
        code: 'API_KEY_SCOPE_DENIED',
      });
      return null;
    }
    if (!req.authUser) {
      void reply.code(401).send({ error: '请先登录管理员账号', code: 'AUTH_REQUIRED' });
      return null;
    }
    const allowLocalDev = isLocalDevAuthBypass(config);
    const dbUser = await resolveActiveDbUser(repository, req.authUser);
    if (dbUser.status === 'disabled') {
      void reply.code(403).send({ error: '当前账号已被禁用', code: 'ACCOUNT_DISABLED' });
      return null;
    }
    if (!isAdminUser(req.authUser, config.adminUsers, dbUser.role, allowLocalDev)) {
      void reply.code(403).send({ error: '需要管理员权限', code: 'ADMIN_REQUIRED' });
      return null;
    }
    return { id: dbUser.id };
  };

  const handleRepoError = (err: unknown, reply: FastifyReply): FastifyReply => {
    if (err instanceof RepositoryError || err instanceof UpstreamError) {
      return reply.code(err.status).send({ error: err.message, code: err.code });
    }
    app.log.error({ err }, 'Unhandled admin route error');
    return reply.code(500).send({ error: '后台处理异常，请稍后重试', code: 'INTERNAL_ERROR' });
  };

  const ctx: AdminRouteContext = {
    app,
    runtimeConfig,
    limiter,
    repository,
    modelRouter,
    sensitiveWordCache,
    statusGuard,
    requireAdmin,
    handleRepoError,
  };

  app.get('/api/admin/overview', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'admin', 60)) return;
    if (!(await requireAdmin(req, reply))) return;
    try {
      return await repository.getAdminOverview();
    } catch (err) {
      return handleRepoError(err, reply);
    }
  });

  registerAdminModelRoutes(ctx);
  registerAdminApiKeyRoutes(ctx);
  registerAdminUserRoutes(ctx);
  registerAdminLogRoutes(ctx);
  registerAdminSettingsRoutes(ctx);
  registerAdminSensitiveWordRoutes(ctx);
  registerAdminTraceRoutes(ctx);
}
