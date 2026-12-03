import { AdminSystemConfigUpdateSchema, CreditsPolicySettingsSchema } from '@inkwash/core';
import { enforceRateLimit } from '../../security/middleware.js';
import type { AdminRouteContext } from './index.js';

export function registerAdminSettingsRoutes(ctx: AdminRouteContext): void {
  const { app, limiter, repository, runtimeConfig, requireAdmin, handleRepoError } = ctx;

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
}
