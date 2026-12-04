import { TraceVerdictSchema } from '@inkwash/core';
import { enforceRateLimit } from '../../security/middleware.js';
import type { AdminRouteContext } from './index.js';

export function registerAdminTraceRoutes(ctx: AdminRouteContext): void {
  const { app, limiter, repository, requireAdmin, handleRepoError } = ctx;

  app.get('/api/admin/traces', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'admin', 60)) return;
    if (!(await requireAdmin(req, reply))) return;
    const q = req.query as {
      verdict?: string;
      tag?: string;
      query?: string;
      userId?: string;
      limit?: string;
      offset?: string;
    };
    let verdict: ReturnType<typeof TraceVerdictSchema.parse> | undefined;
    if (q.verdict?.trim()) {
      const parsed = TraceVerdictSchema.safeParse(q.verdict.trim());
      if (!parsed.success) {
        return reply.code(400).send({ error: '无效的结果状态筛选', code: 'VALIDATION_ERROR' });
      }
      verdict = parsed.data;
    }
    try {
      return await repository.listEditTraces({
        verdict,
        tag: q.tag?.trim() || undefined,
        query: q.query?.trim() || undefined,
        userId: q.userId?.trim() || undefined,
        limit: q.limit ? Number(q.limit) : undefined,
        offset: q.offset ? Number(q.offset) : undefined,
      });
    } catch (err) {
      return handleRepoError(err, reply);
    }
  });

  app.get('/api/admin/traces/export', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'admin', 20)) return;
    if (!(await requireAdmin(req, reply))) return;
    const q = req.query as {
      verdict?: string;
      tag?: string;
      query?: string;
      userId?: string;
    };
    let verdict: ReturnType<typeof TraceVerdictSchema.parse> | undefined;
    if (q.verdict?.trim()) {
      const parsed = TraceVerdictSchema.safeParse(q.verdict.trim());
      if (!parsed.success) {
        return reply.code(400).send({ error: '无效的结果状态筛选', code: 'VALIDATION_ERROR' });
      }
      verdict = parsed.data;
    }
    try {
      const records = await repository.exportEditTraces({
        verdict,
        tag: q.tag?.trim() || undefined,
        query: q.query?.trim() || undefined,
        userId: q.userId?.trim() || undefined,
      });
      const dateStamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      const body =
        records.map((row) => JSON.stringify(row)).join('\n') + (records.length ? '\n' : '');
      return reply
        .header('Content-Type', 'application/x-ndjson; charset=utf-8')
        .header(
          'Content-Disposition',
          `attachment; filename="inkwash-edit-traces-${dateStamp}.jsonl"`,
        )
        .send(body);
    } catch (err) {
      return handleRepoError(err, reply);
    }
  });

  app.get('/api/admin/traces/:id', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'admin', 60)) return;
    if (!(await requireAdmin(req, reply))) return;
    const { id } = req.params as { id: string };
    try {
      const detail = await repository.getEditTraceById(id);
      if (!detail) {
        return reply.code(404).send({ error: '改造记录不存在', code: 'NOT_FOUND' });
      }
      return detail;
    } catch (err) {
      return handleRepoError(err, reply);
    }
  });

  app.delete('/api/admin/traces/:id', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'admin', 30)) return;
    if (!(await requireAdmin(req, reply))) return;
    const { id } = req.params as { id: string };
    try {
      const deleted = await repository.deleteEditTrace(id);
      if (!deleted) {
        return reply.code(404).send({ error: '改造记录不存在', code: 'NOT_FOUND' });
      }
      return { ok: true };
    } catch (err) {
      return handleRepoError(err, reply);
    }
  });
}
