import { z } from 'zod';
import { UserRoleSchema, UserStatusSchema } from '@inkwash/core';
import { enforceRateLimit } from '../../security/middleware.js';
import type { AdminRouteContext } from './index.js';

const AdminUsersQuerySchema = z.object({
  query: z.string().max(120).optional(),
  role: UserRoleSchema.optional(),
  status: UserStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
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

export function registerAdminUserRoutes(ctx: AdminRouteContext): void {
  const { app, limiter, repository, statusGuard, requireAdmin, handleRepoError } = ctx;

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
}
