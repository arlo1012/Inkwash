import { z } from 'zod';
import {
  SensitiveWordCategorySchema,
  SensitiveWordCreateSchema,
  SensitiveWordImportSchema,
  SensitiveWordPolicySchema,
  SensitiveWordSeveritySchema,
  SensitiveWordUpdateSchema,
} from '@inkwash/core';
import { enforceRateLimit } from '../../security/middleware.js';
import type { AdminRouteContext } from './index.js';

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

export function registerAdminSensitiveWordRoutes(ctx: AdminRouteContext): void {
  const { app, limiter, repository, sensitiveWordCache, requireAdmin, handleRepoError } = ctx;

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
