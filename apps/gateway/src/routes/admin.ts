import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  AdminModelUpsertSchema,
  AdminSystemConfigUpdateSchema,
  CallLogStatusSchema,
  CreditsPolicySettingsSchema,
  EngineOperationSchema,
  ModelIdSchema,
  SensitiveWordCategorySchema,
  SensitiveWordCreateSchema,
  SensitiveWordImportSchema,
  SensitiveWordPolicySchema,
  SensitiveWordSeveritySchema,
  SensitiveWordUpdateSchema,
  UserApiKeyStatusSchema,
  UserRoleSchema,
  UserStatusSchema,
  type AdminModelUpsert,
} from '@inkwash/core';
import {
  hasSameHttpOrigin,
  isAdminUser,
  isLocalDevAuthBypass,
  readSandboxedModelKeyFile,
  validateDynamicUpstreamTarget,
} from '../config.js';
import {
  RepositoryError,
  toAdminModelConfig,
  type DbModelRecord,
  type GatewayRepository,
} from '../db/repository.js';
import type { ModelRouter } from '../inkwash/model-router.js';
import { UpstreamError } from '../inkwash/upstream.js';
import type { RuntimeConfigManager } from '../runtime-config.js';
import {
  enforceRateLimit,
  resolveActiveDbUser,
  type SlidingWindowLimiter,
  type UserStatusGuard,
} from '../security/middleware.js';
import { encryptSecret } from '../security/secret-box.js';
import type { SensitiveWordCache } from '../security/sensitive-words.js';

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
  delta: z
    .number()
    .int()
    .min(-1000000)
    .max(1000000)
    .refine((v) => v !== 0, '调整数量不能为 0'),
  note: z.string().trim().max(200).default('管理员手动调整'),
});

const UpdateUserBodySchema = z.object({
  role: UserRoleSchema.optional(),
  status: UserStatusSchema.optional(),
});

const AdminSensitiveWordsQuerySchema = z.object({
  query: z.string().max(120).optional(),
  category: SensitiveWordCategorySchema.optional(),
  severity: SensitiveWordSeveritySchema.optional(),
  enabled: z.enum(['true', 'false']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  offset: z.coerce.number().int().min(0).max(100000).default(0),
});

const SensitiveWordTestBodySchema = z.object({
  text: z.string().min(1).max(60000),
});

const AdminApiKeysQuerySchema = z.object({
  query: z.string().max(120).optional(),
  userId: z.string().max(120).optional(),
  status: UserApiKeyStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  offset: z.coerce.number().int().min(0).max(100000).default(0),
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

  const validateModelSecurityConstraints = (
    data: AdminModelUpsert,
    existing: DbModelRecord | null,
  ): string | null => {
    const liveConfig = runtimeConfig.current();
    try {
      validateDynamicUpstreamTarget(data.upstreamBaseUrl, liveConfig.inkwash);
    } catch (err) {
      return err instanceof Error ? err.message : '模型调度地址不受允许';
    }

    if (data.authMode === 'default') {
      const bootOriginUrl =
        liveConfig.inkwash.bootUpstreamBaseUrl ?? liveConfig.inkwash.upstreamBaseUrl;
      if (!hasSameHttpOrigin(data.upstreamBaseUrl, bootOriginUrl)) {
        return '默认密钥模式仅允许用于与系统默认上游同源的调度地址';
      }
    }

    if (data.authMode === 'file') {
      const effectiveRef = data.apiKeyRef?.trim() || existing?.apiKeyRef || '';
      if (!effectiveRef) {
        return '文件密钥模式必须提供受控目录内的密钥文件路径';
      }
      try {
        readSandboxedModelKeyFile(effectiveRef, liveConfig.inkwash.modelKeysDir, 'apiKeyRef');
      } catch {
        return `文件密钥必须位于受控目录 (${liveConfig.inkwash.modelKeysDir}) 内且为单行有效密钥文件`;
      }
    }

    return null;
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
    try {
      return await repository.getAdminOverview();
    } catch (err) {
      return handleRepoError(err, reply);
    }
  });

  app.get('/api/admin/models', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'admin', 60)) return;
    if (!(await requireAdmin(req, reply))) return;
    try {
      const models = await repository.listModels(true);
      return {
        items: models.map((m) => toAdminModelConfig(m, modelRouter.getHealthStatus(m))),
      };
    } catch (err) {
      return handleRepoError(err, reply);
    }
  });

  app.post('/api/admin/models', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'admin', 30)) return;
    if (!(await requireAdmin(req, reply))) return;
    const parsed = AdminModelUpsertSchema.safeParse(req.body);
    if (!parsed.success || !parsed.data.id) {
      return reply.code(400).send({
        error: parsed.success
          ? '新建模型必须填写模型 ID'
          : (parsed.error.issues[0]?.message ?? '模型配置无效'),
        code: 'VALIDATION_ERROR',
      });
    }
    const existing = await repository.getModelById(parsed.data.id);
    if (existing) {
      return reply
        .code(409)
        .send({ error: `模型 ID「${parsed.data.id}」已存在`, code: 'MODEL_EXISTS' });
    }
    const securityErr = validateModelSecurityConstraints(parsed.data, null);
    if (securityErr) {
      return reply.code(400).send({ error: securityErr, code: 'VALIDATION_ERROR' });
    }
    const encrypted =
      parsed.data.authMode === 'inline' && parsed.data.inlineApiKey?.trim()
        ? encryptSecret(parsed.data.inlineApiKey.trim(), runtimeConfig.current().sessionSecret)
        : undefined;
    try {
      const saved = await repository.upsertModel(parsed.data.id, parsed.data, encrypted);
      modelRouter.invalidate(saved.id);
      return toAdminModelConfig(saved, modelRouter.getHealthStatus(saved));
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
    const existing = await repository.getModelById(validId.data);
    const securityErr = validateModelSecurityConstraints(parsed.data, existing);
    if (securityErr) {
      return reply.code(400).send({ error: securityErr, code: 'VALIDATION_ERROR' });
    }
    const encrypted =
      parsed.data.authMode === 'inline' && parsed.data.inlineApiKey?.trim()
        ? encryptSecret(parsed.data.inlineApiKey.trim(), runtimeConfig.current().sessionSecret)
        : undefined;
    try {
      const saved = await repository.upsertModel(validId.data, parsed.data, encrypted);
      modelRouter.invalidate(saved.id);
      return toAdminModelConfig(saved, modelRouter.getHealthStatus(saved));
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
      modelRouter.removeModelQueue(id);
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
      return await modelRouter.healthCoordinator.checkHealth(runner.model, runner.client, {
        asyncTrigger: false,
        force: true,
      });
    } catch (err) {
      return handleRepoError(err, reply);
    }
  });

  app.post('/api/admin/models/:id/health-test', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'admin', 20)) return;
    const admin = await requireAdmin(req, reply);
    if (!admin) return;
    const { id } = req.params as { id: string };
    try {
      const runner = await modelRouter.resolve(id, { allowDisabled: true });
      return await modelRouter.healthCoordinator.runAdminHealthTest(runner.model, runner.client);
    } catch (err) {
      return handleRepoError(err, reply);
    }
  });

  app.get('/api/admin/api-keys', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'admin', 60)) return;
    if (!(await requireAdmin(req, reply))) return;
    const q = AdminApiKeysQuerySchema.safeParse(req.query);
    if (!q.success) {
      return reply.code(400).send({ error: 'API 密钥查询参数无效', code: 'VALIDATION_ERROR' });
    }
    try {
      return await repository.listAdminApiKeys(q.data);
    } catch (err) {
      return handleRepoError(err, reply);
    }
  });

  app.delete('/api/admin/api-keys/:id', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'admin', 30)) return;
    if (!(await requireAdmin(req, reply))) return;
    const { id } = req.params as { id: string };
    try {
      const revoked = await repository.revokeUserApiKey(id);
      if (!revoked) {
        return reply.code(404).send({ error: 'API 密钥不存在', code: 'API_KEY_NOT_FOUND' });
      }
      return { ok: true };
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
    try {
      return await repository.listUsers(q.data);
    } catch (err) {
      return handleRepoError(err, reply);
    }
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
      return reply
        .code(400)
        .send({ error: '不能禁用当前正在操作的管理员账号', code: 'SELF_DISABLE_FORBIDDEN' });
    }
    try {
      const updated = await repository.updateUser(id, parsed.data);
      statusGuard?.invalidate(id);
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
    try {
      return await repository.listCallLogs(q.data);
    } catch (err) {
      return handleRepoError(err, reply);
    }
  });

  app.get('/api/admin/settings', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'admin', 60)) return;
    if (!(await requireAdmin(req, reply))) return;
    try {
      return await repository.getCreditsPolicy();
    } catch (err) {
      return handleRepoError(err, reply);
    }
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

  app.get('/api/admin/system-config', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'admin', 60)) return;
    if (!(await requireAdmin(req, reply))) return;
    return runtimeConfig.toAdminView();
  });

  app.put('/api/admin/system-config', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'admin', 20)) return;
    if (!(await requireAdmin(req, reply))) return;
    const parsed = AdminSystemConfigUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? '系统配置参数无效',
        code: 'VALIDATION_ERROR',
      });
    }
    try {
      return await runtimeConfig.update(parsed.data);
    } catch (err) {
      return handleRepoError(err, reply);
    }
  });

  app.get('/api/admin/sensitive-words', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'admin', 60)) return;
    if (!(await requireAdmin(req, reply))) return;
    const q = AdminSensitiveWordsQuerySchema.safeParse(req.query);
    if (!q.success) {
      return reply.code(400).send({ error: '敏感词筛选参数无效', code: 'VALIDATION_ERROR' });
    }
    try {
      await sensitiveWordCache.ensureFresh();
      const [paged, dbStats] = await Promise.all([
        repository.listSensitiveWords({
          query: q.data.query,
          category: q.data.category,
          severity: q.data.severity,
          enabled: q.data.enabled === undefined ? undefined : q.data.enabled === 'true',
          limit: q.data.limit,
          offset: q.data.offset,
        }),
        repository.getSensitiveWordStats(),
      ]);
      return {
        ...paged,
        stats: {
          ...dbStats,
          cache: sensitiveWordCache.getStatus(),
        },
        policy: sensitiveWordCache.getPolicy(),
      };
    } catch (err) {
      return handleRepoError(err, reply);
    }
  });

  app.post('/api/admin/sensitive-words', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'admin', 30)) return;
    if (!(await requireAdmin(req, reply))) return;
    const parsed = SensitiveWordCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? '敏感词参数无效',
        code: 'VALIDATION_ERROR',
      });
    }
    try {
      const created = await repository.createSensitiveWord({
        ...parsed.data,
        source: 'manual',
      });
      await sensitiveWordCache.reload();
      return created;
    } catch (err) {
      return handleRepoError(err, reply);
    }
  });

  app.post('/api/admin/sensitive-words/import', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'admin', 20)) return;
    if (!(await requireAdmin(req, reply))) return;
    const parsed = SensitiveWordImportSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? '批量导入参数无效',
        code: 'VALIDATION_ERROR',
      });
    }
    try {
      const summary = await repository.bulkImportSensitiveWords(parsed.data);
      const cache = await sensitiveWordCache.reload();
      return { ...summary, cache };
    } catch (err) {
      return handleRepoError(err, reply);
    }
  });

  app.patch('/api/admin/sensitive-words/:id', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'admin', 30)) return;
    if (!(await requireAdmin(req, reply))) return;
    const rawId = Number((req.params as { id: string }).id);
    if (!Number.isInteger(rawId) || rawId <= 0) {
      return reply.code(400).send({ error: '词条 ID 无效', code: 'VALIDATION_ERROR' });
    }
    const parsed = SensitiveWordUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? '更新参数无效',
        code: 'VALIDATION_ERROR',
      });
    }
    try {
      const updated = await repository.updateSensitiveWord(rawId, parsed.data);
      await sensitiveWordCache.reload();
      return updated;
    } catch (err) {
      return handleRepoError(err, reply);
    }
  });

  app.delete('/api/admin/sensitive-words/:id', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'admin', 30)) return;
    if (!(await requireAdmin(req, reply))) return;
    const rawId = Number((req.params as { id: string }).id);
    if (!Number.isInteger(rawId) || rawId <= 0) {
      return reply.code(400).send({ error: '词条 ID 无效', code: 'VALIDATION_ERROR' });
    }
    try {
      await repository.deleteSensitiveWord(rawId);
      await sensitiveWordCache.reload();
      return { ok: true };
    } catch (err) {
      return handleRepoError(err, reply);
    }
  });

  app.put('/api/admin/sensitive-words/policy', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'admin', 30)) return;
    if (!(await requireAdmin(req, reply))) return;
    const parsed = SensitiveWordPolicySchema.partial().safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? '敏感词策略无效',
        code: 'VALIDATION_ERROR',
      });
    }
    try {
      const updated = await repository.updateSensitiveWordPolicy(parsed.data);
      await sensitiveWordCache.reload();
      return updated;
    } catch (err) {
      return handleRepoError(err, reply);
    }
  });

  app.post('/api/admin/sensitive-words/reload', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'admin', 30)) return;
    if (!(await requireAdmin(req, reply))) return;
    try {
      const cache = await sensitiveWordCache.reload();
      return { cache };
    } catch (err) {
      return handleRepoError(err, reply);
    }
  });

  app.post('/api/admin/sensitive-words/test', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'admin', 60)) return;
    if (!(await requireAdmin(req, reply))) return;
    const parsed = SensitiveWordTestBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: '测试文本长度须在 1 到 60000 字之间',
        code: 'VALIDATION_ERROR',
      });
    }
    try {
      await sensitiveWordCache.ensureFresh();
      return sensitiveWordCache.check(parsed.data.text);
    } catch (err) {
      return handleRepoError(err, reply);
    }
  });
}
