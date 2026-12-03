import { z } from 'zod';
import { UserApiKeyStatusSchema } from '@inkwash/core';
import { enforceRateLimit } from '../../security/middleware.js';
import type { AdminRouteContext } from './index.js';

const AdminApiKeysQuerySchema = z.object({
  query: z.string().max(120).optional(),
  userId: z.string().max(120).optional(),
  status: UserApiKeyStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  offset: z.coerce.number().int().min(0).max(100000).default(0),
});

export function registerAdminApiKeyRoutes(ctx: AdminRouteContext): void {
  const { app, limiter, repository, requireAdmin, handleRepoError } = ctx;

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
}
