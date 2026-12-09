import { z } from 'zod';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  AdminSystemConfigUpdateSchema,
  CallLogStatusSchema,
  CreditsPolicySettingsSchema,
  EngineOperationSchema,
  UserApiKeyStatusSchema,
  UserRoleSchema,
  UserStatusSchema,
} from '@inkwash/core';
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
import { registerAdminModelRoutes } from './models.js';
import { registerAdminSensitiveWordRoutes } from './sensitive-words.js';
import { registerAdminTraceRoutes } from './traces.js';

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

const PagedQuery = {
  limit: z.coerce.number().int().min(1).max(100).default(30),
  offset: z.coerce.number().int().min(0).max(100000).default(0),
};
const AdminUsersQuerySchema = z.object({
  query: z.string().max(120).optional(),
  role: UserRoleSchema.optional(),
  status: UserStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).max(100000).default(0),
});
const AdjustCreditsBodySchema = z.object({
  delta: z.number().int().min(-1000000).max(1000000).refine((v) => v !== 0, '调整数量不能为 0'),
  note: z.string().trim().max(200).default('管理员手动调整'),
});
const UpdateUserBodySchema = z.object({ role: UserRoleSchema.optional(), status: UserStatusSchema.optional() });
const AdminApiKeysQuerySchema = z.object({
  query: z.string().max(120).optional(),
  userId: z.string().max(120).optional(),
  status: UserApiKeyStatusSchema.optional(),
  ...PagedQuery,
});
const AdminLogsQuerySchema = z.object({
  userId: z.string().max(120).optional(),
  modelId: z.string().max(64).optional(),
  operation: EngineOperationSchema.optional(),
  status: CallLogStatusSchema.optional(),
  ...PagedQuery,
});

export function registerAdminRoutes(
  app: FastifyInstance,
  runtimeConfig: RuntimeConfigManager,
  limiter: SlidingWindowLimiter,
  repository: GatewayRepository,
  modelRouter: ModelRouter,
  sensitiveWordCache: SensitiveWordCache,
  statusGuard?: UserStatusGuard,
): void {
  const requireAdmin = async (req: FastifyRequest, reply: FastifyReply): Promise<{ id: string } | null> => {
    const config = runtimeConfig.current();
    if (req.authMethod === 'api_key') {
      void reply.code(403).send({ error: 'API 密钥无权访问管理后台，请使用网页会话登录', code: 'API_KEY_SCOPE_DENIED' });
      return null;
    }
    if (!req.authUser) {
      void reply.code(401).send({ error: '请先登录管理员账号', code: 'AUTH_REQUIRED' });
      return null;
    }
    const dbUser = await resolveActiveDbUser(repository, req.authUser);
    if (dbUser.status === 'disabled') {
      void reply.code(403).send({ error: '当前账号已被禁用', code: 'ACCOUNT_DISABLED' });
      return null;
    }
    if (!isAdminUser(req.authUser, config.adminUsers, dbUser.role, isLocalDevAuthBypass(config))) {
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

  const adminRoute = (
    method: 'get' | 'post' | 'put' | 'patch' | 'delete',
    path: string,
    rateLimit: number,
    handler: (req: FastifyRequest, reply: FastifyReply, admin: { id: string }) => Promise<unknown>,
  ) => {
    app[method](path, async (req, reply) => {
      if (!enforceRateLimit(limiter, req, reply, 'admin', rateLimit)) return;
      const admin = await requireAdmin(req, reply);
      if (!admin) return;
      try {
        return await handler(req, reply, admin);
      } catch (err) {
        return handleRepoError(err, reply);
      }
    });
  };

  const parseOr400 = <T>(
    schema: z.ZodType<T>,
    raw: unknown,
    fallbackMsg: string,
    reply: FastifyReply,
  ): T | null => {
    const res = schema.safeParse(raw);
    if (!res.success) {
      void reply.code(400).send({ error: res.error.issues[0]?.message ?? fallbackMsg, code: 'VALIDATION_ERROR' });
      return null;
    }
    return res.data;
  };

  adminRoute('get', '/api/admin/overview', 60, () => repository.getAdminOverview());
  adminRoute('get', '/api/admin/logs', 60, async (req, reply) => {
    const q = parseOr400(AdminLogsQuerySchema, req.query, '日志查询参数无效', reply);
    return q ? repository.listCallLogs(q) : undefined;
  });
  adminRoute('get', '/api/admin/api-keys', 60, async (req, reply) => {
    const q = parseOr400(AdminApiKeysQuerySchema, req.query, 'API 密钥查询参数无效', reply);
    return q ? repository.listAdminApiKeys(q) : undefined;
  });
  adminRoute('delete', '/api/admin/api-keys/:id', 30, async (req, reply) => {
    const revoked = await repository.revokeUserApiKey((req.params as { id: string }).id);
    return revoked ? { ok: true } : reply.code(404).send({ error: 'API 密钥不存在', code: 'API_KEY_NOT_FOUND' });
  });
  adminRoute('get', '/api/admin/users', 60, async (req, reply) => {
    const q = parseOr400(AdminUsersQuerySchema, req.query, '查询参数无效', reply);
    return q ? repository.listUsers(q) : undefined;
  });
  adminRoute('post', '/api/admin/users/:id/credits', 30, async (req, reply, admin) => {
    const body = parseOr400(AdjustCreditsBodySchema, req.body, '调整参数无效', reply);
    if (!body) return;
    const res = await repository.adjustCredits((req.params as { id: string }).id, body.delta, body.note, admin.id);
    return { ok: true, balanceAfter: res.balanceAfter };
  });
  adminRoute('patch', '/api/admin/users/:id', 30, async (req, reply, admin) => {
    const { id } = req.params as { id: string };
    const body = parseOr400(UpdateUserBodySchema, req.body, '用户更新参数无效', reply);
    if (!body) return;
    if (id === admin.id && body.status === 'disabled') {
      return reply.code(400).send({ error: '不能禁用当前正在操作的管理员账号', code: 'SELF_DISABLE_FORBIDDEN' });
    }
    const updated = await repository.updateUser(id, body);
    statusGuard?.invalidate(id);
    return updated;
  });
  adminRoute('get', '/api/admin/settings', 60, () => repository.getCreditsPolicy());
  adminRoute('put', '/api/admin/settings', 30, async (req, reply) => {
    const body = parseOr400(CreditsPolicySettingsSchema.partial(), req.body, '策略参数无效', reply);
    return body ? repository.updateCreditsPolicy(body) : undefined;
  });
  adminRoute('get', '/api/admin/system-config', 60, async () => runtimeConfig.toAdminView());
  adminRoute('put', '/api/admin/system-config', 20, async (req, reply) => {
    const body = parseOr400(AdminSystemConfigUpdateSchema, req.body, '系统配置参数无效', reply);
    return body ? runtimeConfig.update(body) : undefined;
  });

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
  registerAdminModelRoutes(ctx);
  registerAdminSensitiveWordRoutes(ctx);
  registerAdminTraceRoutes(ctx);
}
