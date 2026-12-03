import { AdminModelUpsertSchema, ModelIdSchema, type AdminModelUpsert } from '@inkwash/core';
import {
  hasSameHttpOrigin,
  readSandboxedModelKeyFile,
  validateDynamicUpstreamTarget,
} from '../../config.js';
import { toAdminModelConfig, type DbModelRecord } from '../../db/repository.js';
import { enforceRateLimit } from '../../security/middleware.js';
import { encryptSecret } from '../../security/secret-box.js';
import type { AdminRouteContext } from './index.js';

export function registerAdminModelRoutes(ctx: AdminRouteContext): void {
  const { app, limiter, repository, runtimeConfig, modelRouter, requireAdmin, handleRepoError } =
    ctx;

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
}
