import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  AdminModelUpsertSchema,
  CallLogStatusSchema,
  CreditsPolicySettingsSchema,
  EngineOperationSchema,
  ModelIdSchema,
  UserRoleSchema,
  UserStatusSchema,
} from '@inkwash/core';
import { isAdminUser, isEnvAdminUser, type GatewayConfig } from '../config.js';
import {
  RepositoryError,
  toAdminModelConfig,
  type GatewayRepository,
} from '../db/repository.js';
import type { ModelRouter } from '../inkwash/model-router.js';
import { UpstreamError } from '../inkwash/upstream.js';
import { enforceRateLimit, type SlidingWindowLimiter } from '../security/middleware.js';
import { encryptSecret } from '../security/secret-box.js';

const AdminUsersQuerySchema = z.object({
  query: z.string().max(120).optional(),
  role: UserRoleSchema.optional(),
  status: UserStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).max(100000).default(0),
});

const AdminLogsQuerySchema = z.object({
  userId: z.string().max(120).optional(),
  modelId: z.string().max(64).optional(),
  operation: EngineOperationSchema.optional(),
  status: CallLogStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  offset: z.coerce.number().int().min(0).max(100000).default(0),
});

const AdjustCreditsBodySchema = z.object({
  delta: z.number().int().min(-1000000).max(1000000).refine((v) => v !== 0, '调整数量不能为 0'),
  note: z.string().trim().max(200).default('管理员手动调整'),
});

const UpdateUserBodySchema = z.object({
  role: UserRoleSchema.optional(),
  status: UserStatusSchema.optional(),
});

export function registerAdminRoutes(
  app: FastifyInstance,
  config: GatewayConfig,
  limiter: SlidingWindowLimiter,
  repository: GatewayRepository,
  modelRouter: ModelRouter,
): void {
  const requireAdmin = async (
    req: FastifyRequest,
    reply: FastifyReply,
  ): Promise<{ id: string } | null> => {
    if (!req.authUser) {
      void reply.code(401).send({ error: '请先登录管理员账号', code: 'AUTH_REQUIRED' });
      return null;
    }
    const dbUser = await repository.ensureUser(
      req.authUser,
      isEnvAdminUser(req.authUser, config.adminUsers),
    );
    if (dbUser.status === 'disabled') {
      void reply.code(403).send({ error: '当前账号已被禁用', code: 'ACCOUNT_DISABLED' });
      return null;
    }
    if (!isAdminUser(req.authUser, config.adminUsers, dbUser.role)) {
      void reply.code(403).send({ error: '需要管理员权限', code: 'ADMIN_REQUIRED' });
      return null;
    }
    return { id: dbUser.id };
  };

  const handleRepoError = (err: unknown, reply: FastifyReply) => {
    if (err instanceof RepositoryError || err instanceof UpstreamError) {
      return reply.code(err.status).send({ error: err.message, code: err.code });
    }
    app.log.error({ err }, 'Unhandled admin route error');
    return reply.code(500).send({ error: '后台处理异常，请稍后重试', code: 'INTERNAL_ERROR' });
  };

  app.get('/api/admin/overview', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'admin', 60)) return;
    if (!(await requireAdmin(req, reply))) return;
    return repository.getAdminOverview();
  });

  app.get('/api/admin/models', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'admin', 60)) return;
    if (!(await requireAdmin(req, reply))) return;
    const models = await repository.listModels(true);
    return { items: models.map(toAdminModelConfig) };
  });

  app.post('/api/admin/models', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'admin', 30)) return;
    if (!(await requireAdmin(req, reply))) return;
    const parsed = AdminModelUpsertSchema.safeParse(req.body);
    if (!parsed.success || !parsed.data.id) {
      return reply.code(400).send({
        error: parsed.success ? '新建模型必须填写模型 ID' : (parsed.error.issues[0]?.message ?? '模型配置无效'),
        code: 'VALIDATION_ERROR',
      });
    }
    const existing = await repository.getModelById(parsed.data.id);
    if (existing) {
      return reply.code(409).send({ error: `模型 ID「${parsed.data.id}」已存在`, code: 'MODEL_EXISTS' });
    }
    const encrypted =
      parsed.data.authMode === 'inline' && parsed.data.inlineApiKey?.trim()
        ? encryptSecret(parsed.data.inlineApiKey.trim(), config.sessionSecret)
        : undefined;
    try {
      const saved = await repository.upsertModel(parsed.data.id, parsed.data, encrypted);
      modelRouter.invalidate(saved.id);
      return toAdminModelConfig(saved);
    } catch (err) {
      return handleRepoError(err, reply);
    }
  });

  app.put('/api/admin/models/:id', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'admin', 30)) return;
    if (!(await requireAdmin(req, reply))) return;
    const { id } = req.params as { id: string };
    const validId = ModelIdSchema.safeParse(id);
    if (!validId.success) {
      return reply.code(400).send({ error: '模型 ID 无效', code: 'VALIDATION_ERROR' });
    }
    const parsed = AdminModelUpsertSchema.safeParse({ ...(req.body as object), id: validId.data });
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? '模型配置无效',
        code: 'VALIDATION_ERROR',
      });
    }
    const encrypted =
      parsed.data.authMode === 'inline' && parsed.data.inlineApiKey?.trim()
        ? encryptSecret(parsed.data.inlineApiKey.trim(), config.sessionSecret)
        : undefined;
    try {
      const saved = await repository.upsertModel(validId.data, parsed.data, encrypted);
      modelRouter.invalidate(saved.id);
      return toAdminModelConfig(saved);
    } catch (err) {
      return handleRepoError(err, reply);
    }
  });

  app.delete('/api/admin/models/:id', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'admin', 30)) return;
    if (!(await requireAdmin(req, reply))) return;
    const { id } = req.params as { id: string };
    try {
      await repository.deleteModel(id);
      modelRouter.invalidate(id);
      return { ok: true };
    } catch (err) {
      return handleRepoError(err, reply);
    }
  });

  app.post('/api/admin/models/:id/test', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'admin', 20)) return;
    const admin = await requireAdmin(req, reply);
    if (!admin) return;
    const { id } = req.params as { id: string };
    try {
      const runner = await modelRouter.resolve(id, { allowDisabled: true });
      return await runner.client.health(false, `admin:${admin.id}`);
    } catch (err) {
      return handleRepoError(err, reply);
    }
  });

  app.get('/api/admin/users', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'admin', 60)) return;
    if (!(await requireAdmin(req, reply))) return;
    const q = AdminUsersQuerySchema.safeParse(req.query);
    if (!q.success) {
      return reply.code(400).send({ error: '查询参数无效', code: 'VALIDATION_ERROR' });
    }
    return repository.listUsers(q.data);
  });

  app.post('/api/admin/users/:id/credits', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'admin', 30)) return;
    const admin = await requireAdmin(req, reply);
    if (!admin) return;
    const { id } = req.params as { id: string };
    const parsed = AdjustCreditsBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? '调整参数无效',
        code: 'VALIDATION_ERROR',
      });
    }
    try {
      const res = await repository.adjustCredits(id, parsed.data.delta, parsed.data.note, admin.id);
      return { ok: true, balanceAfter: res.balanceAfter };
    } catch (err) {
      return handleRepoError(err, reply);
    }
  });

  app.patch('/api/admin/users/:id', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'admin', 30)) return;
    const admin = await requireAdmin(req, reply);
    if (!admin) return;
    const { id } = req.params as { id: string };
    const parsed = UpdateUserBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: '用户更新参数无效', code: 'VALIDATION_ERROR' });
    }
    if (id === admin.id && parsed.data.status === 'disabled') {
      return reply.code(400).send({ error: '不能禁用当前正在操作的管理员账号', code: 'SELF_DISABLE_FORBIDDEN' });
    }
    try {
      const updated = await repository.updateUser(id, parsed.data);
      return updated;
    } catch (err) {
      return handleRepoError(err, reply);
    }
  });

  app.get('/api/admin/logs', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'admin', 60)) return;
    if (!(await requireAdmin(req, reply))) return;
    const q = AdminLogsQuerySchema.safeParse(req.query);
    if (!q.success) {
      return reply.code(400).send({ error: '日志查询参数无效', code: 'VALIDATION_ERROR' });
    }
    return repository.listCallLogs(q.data);
  });

  app.get('/api/admin/settings', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'admin', 60)) return;
    if (!(await requireAdmin(req, reply))) return;
    return repository.getCreditsPolicy();
  });

  app.put('/api/admin/settings', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'admin', 30)) return;
    if (!(await requireAdmin(req, reply))) return;
    const parsed = CreditsPolicySettingsSchema.partial().safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? '策略参数无效',
        code: 'VALIDATION_ERROR',
      });
    }
    try {
      return await repository.updateCreditsPolicy(parsed.data);
    } catch (err) {
      return handleRepoError(err, reply);
    }
  });
}
