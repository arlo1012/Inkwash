import { z } from 'zod';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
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
  TraceVerdictSchema,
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
} from '../../config.js';
import {
  RepositoryError,
  toAdminModelConfig,
  type DbModelRecord,
  type GatewayRepository,
} from '../../db/repository.js';
import type { ModelRouter } from '../../inkwash/model-router.js';
import { UpstreamError } from '../../inkwash/upstream.js';
import type { RuntimeConfigManager } from '../../runtime-config.js';
import {
  enforceRateLimit,
  resolveActiveDbUser,
  type SlidingWindowLimiter,
  type UserStatusGuard,
} from '../../security/middleware.js';
import { encryptSecret } from '../../security/secret-box.js';
import type { SensitiveWordCache } from '../../security/sensitive-words.js';
import { registerAdminColabRoutes } from './colab.js';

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
const AdminSensitiveWordsQuerySchema = z.object({
  query: z.string().max(120).optional(),
  category: SensitiveWordCategorySchema.optional(),
  severity: SensitiveWordSeveritySchema.optional(),
  enabled: z.enum(['true', 'false']).optional(),
  ...PagedQuery,
});
const SensitiveWordTestBodySchema = z.object({ text: z.string().min(1).max(60000) });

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

  const parsePosIntId = (req: FastifyRequest, reply: FastifyReply): number | null => {
    const n = Number((req.params as { id: string }).id);
    if (!Number.isInteger(n) || n <= 0) {
      void reply.code(400).send({ error: '词条 ID 无效', code: 'VALIDATION_ERROR' });
      return null;
    }
    return n;
  };

  // --- Overview, Logs, API Keys, Users, Settings, System Config ---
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

  // --- Models ---
  const validateModelSecurity = (data: AdminModelUpsert, existing: DbModelRecord | null): string | null => {
    const live = runtimeConfig.current();
    try {
      validateDynamicUpstreamTarget(data.upstreamBaseUrl, live.inkwash);
    } catch (err) {
      return err instanceof Error ? err.message : '模型调度地址不受允许';
    }
    if (data.authMode === 'default') {
      const bootOriginUrl = live.inkwash.bootUpstreamBaseUrl ?? live.inkwash.upstreamBaseUrl;
      if (!hasSameHttpOrigin(data.upstreamBaseUrl, bootOriginUrl)) {
        return '默认密钥模式仅允许用于与系统默认上游同源的调度地址';
      }
    }
    if (data.authMode === 'file') {
      const effectiveRef = data.apiKeyRef?.trim() || existing?.apiKeyRef || '';
      if (!effectiveRef) return '文件密钥模式必须提供受控目录内的密钥文件路径';
      try {
        readSandboxedModelKeyFile(effectiveRef, live.inkwash.modelKeysDir, 'apiKeyRef');
      } catch {
        return `文件密钥必须位于受控目录 (${live.inkwash.modelKeysDir}) 内且为单行有效密钥文件`;
      }
    }
    return null;
  };

  const upsertModelWithChecks = async (
    id: string,
    data: AdminModelUpsert,
    existing: DbModelRecord | null,
    reply: FastifyReply,
  ) => {
    const secErr = validateModelSecurity(data, existing);
    if (secErr) return reply.code(400).send({ error: secErr, code: 'VALIDATION_ERROR' });
    const encrypted =
      data.authMode === 'inline' && data.inlineApiKey?.trim()
        ? encryptSecret(data.inlineApiKey.trim(), runtimeConfig.current().sessionSecret)
        : undefined;
    const saved = await repository.upsertModel(id, data, encrypted);
    modelRouter.invalidate(saved.id);
    return toAdminModelConfig(saved, modelRouter.getHealthStatus(saved));
  };

  adminRoute('get', '/api/admin/models', 60, async () => {
    const models = await repository.listModels(true);
    return { items: models.map((m) => toAdminModelConfig(m, modelRouter.getHealthStatus(m))) };
  });
  adminRoute('post', '/api/admin/models', 30, async (req, reply) => {
    const data = parseOr400(AdminModelUpsertSchema, req.body, '模型配置无效', reply);
    if (!data) return;
    if (!data.id) return reply.code(400).send({ error: '新建模型必须填写模型 ID', code: 'VALIDATION_ERROR' });
    if (await repository.getModelById(data.id)) {
      return reply.code(409).send({ error: `模型 ID「${data.id}」已存在`, code: 'MODEL_EXISTS' });
    }
    return upsertModelWithChecks(data.id, data, null, reply);
  });
  adminRoute('put', '/api/admin/models/:id', 30, async (req, reply) => {
    const id = parseOr400(ModelIdSchema, (req.params as { id: string }).id, '模型 ID 无效', reply);
    if (!id) return;
    const data = parseOr400(AdminModelUpsertSchema, { ...(req.body as object), id }, '模型配置无效', reply);
    if (!data) return;
    return upsertModelWithChecks(id, data, await repository.getModelById(id), reply);
  });
  adminRoute('delete', '/api/admin/models/:id', 30, async (req) => {
    const { id } = req.params as { id: string };
    await repository.deleteModel(id);
    modelRouter.removeModelQueue(id);
    return { ok: true };
  });
  adminRoute('post', '/api/admin/models/:id/test', 20, async (req) => {
    const runner = await modelRouter.resolve((req.params as { id: string }).id, { allowDisabled: true });
    return modelRouter.healthCoordinator.checkHealth(runner.model, runner.client, { asyncTrigger: false, force: true });
  });
  adminRoute('post', '/api/admin/models/:id/health-test', 20, async (req) => {
    const runner = await modelRouter.resolve((req.params as { id: string }).id, { allowDisabled: true });
    return modelRouter.healthCoordinator.runAdminHealthTest(runner.model, runner.client);
  });

  // --- Sensitive Words ---
  adminRoute('get', '/api/admin/sensitive-words', 60, async (req, reply) => {
    const q = parseOr400(AdminSensitiveWordsQuerySchema, req.query, '敏感词筛选参数无效', reply);
    if (!q) return;
    await sensitiveWordCache.ensureFresh();
    const [paged, dbStats] = await Promise.all([
      repository.listSensitiveWords({
        query: q.query,
        category: q.category,
        severity: q.severity,
        enabled: q.enabled === undefined ? undefined : q.enabled === 'true',
        limit: q.limit,
        offset: q.offset,
      }),
      repository.getSensitiveWordStats(),
    ]);
    return { ...paged, stats: { ...dbStats, cache: sensitiveWordCache.getStatus() }, policy: sensitiveWordCache.getPolicy() };
  });
  adminRoute('post', '/api/admin/sensitive-words', 30, async (req, reply) => {
    const body = parseOr400(SensitiveWordCreateSchema, req.body, '敏感词参数无效', reply);
    if (!body) return;
    const created = await repository.createSensitiveWord({ ...body, source: 'manual' });
    await sensitiveWordCache.reload();
    return created;
  });
  adminRoute('post', '/api/admin/sensitive-words/import', 20, async (req, reply) => {
    const body = parseOr400(SensitiveWordImportSchema, req.body, '批量导入参数无效', reply);
    if (!body) return;
    const summary = await repository.bulkImportSensitiveWords(body);
    return { ...summary, cache: await sensitiveWordCache.reload() };
  });
  adminRoute('patch', '/api/admin/sensitive-words/:id', 30, async (req, reply) => {
    const id = parsePosIntId(req, reply);
    if (!id) return;
    const body = parseOr400(SensitiveWordUpdateSchema, req.body, '更新参数无效', reply);
    if (!body) return;
    const updated = await repository.updateSensitiveWord(id, body);
    await sensitiveWordCache.reload();
    return updated;
  });
  adminRoute('delete', '/api/admin/sensitive-words/:id', 30, async (req, reply) => {
    const id = parsePosIntId(req, reply);
    if (!id) return;
    await repository.deleteSensitiveWord(id);
    await sensitiveWordCache.reload();
    return { ok: true };
  });
  adminRoute('put', '/api/admin/sensitive-words/policy', 30, async (req, reply) => {
    const body = parseOr400(SensitiveWordPolicySchema.partial(), req.body, '敏感词策略无效', reply);
    if (!body) return;
    const updated = await repository.updateSensitiveWordPolicy(body);
    await sensitiveWordCache.reload();
    return updated;
  });
  adminRoute('post', '/api/admin/sensitive-words/reload', 30, async () => ({
    cache: await sensitiveWordCache.reload(),
  }));
  adminRoute('post', '/api/admin/sensitive-words/test', 60, async (req, reply) => {
    const body = parseOr400(SensitiveWordTestBodySchema, req.body, '测试文本长度须在 1 到 60000 字之间', reply);
    if (!body) return;
    await sensitiveWordCache.ensureFresh();
    return sensitiveWordCache.check(body.text);
  });

  // --- Traces ---
  const parseTraceFilter = (raw: Record<string, string | undefined>, reply: FastifyReply) => {
    let verdict: ReturnType<typeof TraceVerdictSchema.parse> | undefined;
    if (raw.verdict?.trim()) {
      const parsed = TraceVerdictSchema.safeParse(raw.verdict.trim());
      if (!parsed.success) {
        void reply.code(400).send({ error: '无效的结果状态筛选', code: 'VALIDATION_ERROR' });
        return null;
      }
      verdict = parsed.data;
    }
    return {
      verdict,
      tag: raw.tag?.trim() || undefined,
      query: raw.query?.trim() || undefined,
      userId: raw.userId?.trim() || undefined,
      limit: raw.limit ? Number(raw.limit) : undefined,
      offset: raw.offset ? Number(raw.offset) : undefined,
    };
  };

  adminRoute('get', '/api/admin/traces', 60, async (req, reply) => {
    const filter = parseTraceFilter(req.query as Record<string, string | undefined>, reply);
    return filter ? repository.listEditTraces(filter) : undefined;
  });
  adminRoute('get', '/api/admin/traces/export', 20, async (req, reply) => {
    const filter = parseTraceFilter(req.query as Record<string, string | undefined>, reply);
    if (!filter) return;
    const records = await repository.exportEditTraces(filter);
    const dateStamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const body = records.map((row) => JSON.stringify(row)).join('\n') + (records.length ? '\n' : '');
    return reply
      .header('Content-Type', 'application/x-ndjson; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="inkwash-edit-traces-${dateStamp}.jsonl"`)
      .send(body);
  });
  adminRoute('get', '/api/admin/traces/:id', 60, async (req, reply) => {
    const detail = await repository.getEditTraceById((req.params as { id: string }).id);
    return detail ?? reply.code(404).send({ error: '改造记录不存在', code: 'NOT_FOUND' });
  });
  adminRoute('delete', '/api/admin/traces/:id', 30, async (req, reply) => {
    const deleted = await repository.deleteEditTrace((req.params as { id: string }).id);
    return deleted ? { ok: true } : reply.code(404).send({ error: '改造记录不存在', code: 'NOT_FOUND' });
  });

  // --- Colab Interactive Control Plane (host proxy, admin session only) ---
  registerAdminColabRoutes(adminRoute);
}
