import { z } from 'zod';
import { CallLogStatusSchema, EngineOperationSchema } from '@inkwash/core';
import { enforceRateLimit } from '../../security/middleware.js';
import type { AdminRouteContext } from './index.js';

const AdminLogsQuerySchema = z.object({
  userId: z.string().max(120).optional(),
  modelId: z.string().max(64).optional(),
  operation: EngineOperationSchema.optional(),
  status: CallLogStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  offset: z.coerce.number().int().min(0).max(100000).default(0),
});

export function registerAdminLogRoutes(ctx: AdminRouteContext): void {
  const { app, limiter, repository, requireAdmin, handleRepoError } = ctx;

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
}
