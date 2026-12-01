import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  GatewayRewriteJobRequestSchema,
  GatewayScanRequestSchema,
  GatewaySurgicalBatchRequestSchema,
  GatewaySurgicalRequestSchema,
} from '@deai-studio/core';
import type { GatewayConfig } from '../config.js';
import { TaskCancelledError, TaskQueueFullError } from '../deai/task-queue.js';
import { ensureDeaiActor, getDeaiActor } from '../deai/actor.js';
import type { RewriteJobManager } from '../deai/jobs.js';
import { UpstreamError, type DeaiUpstreamClient } from '../deai/upstream.js';
import {
  enforceRateLimit,
  requireDeaiSession,
  type SlidingWindowLimiter,
} from '../security/middleware.js';

const OPERATION_ID = /^[A-Za-z0-9_-]{8,64}$/;

export async function withClientSignal<T>(
  request: FastifyRequest,
  reply: FastifyReply,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  const onClose = () => {
    if (!reply.raw.writableFinished) controller.abort();
  };
  request.raw.once('aborted', abort);
  reply.raw.once('close', onClose);
  if (request.raw.aborted || reply.raw.destroyed) controller.abort();
  try {
    return await run(controller.signal);
  } finally {
    request.raw.removeListener('aborted', abort);
    reply.raw.removeListener('close', onClose);
  }
}

export function registerDeaiRoutes(
  app: FastifyInstance,
  config: GatewayConfig,
  limiter: SlidingWindowLimiter,
  upstream: DeaiUpstreamClient,
  jobs: RewriteJobManager,
): void {
  const handleError = (
    err: unknown,
    reply: { code: (s: number) => { send: (b: unknown) => unknown } },
  ) => {
    if (err instanceof TaskQueueFullError || err instanceof TaskCancelledError) {
      return reply.code(err.status).send({ error: err.message, code: err.code });
    }
    if (err instanceof UpstreamError) {
      return reply.code(err.status).send({ error: err.message, code: err.code });
    }
    app.log.error({ err }, 'Unhandled De-AI route error');
    return reply.code(500).send({ error: '服务处理异常，请稍后重试', code: 'INTERNAL_ERROR' });
  };

  app.get('/api/inkwash/health', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'scan', config.rateLimits.scanPerMin)) return;
    if (!requireDeaiSession(config, req, reply)) return;
    const actorId = ensureDeaiActor(config, req, reply);
    const query = req.query as { async?: string };
    const asyncTrigger = query.async === 'true' || query.async === '1';
    try {
      return await upstream.health(asyncTrigger, actorId);
    } catch (err) {
      return handleError(err, reply);
    }
  });

  app.post('/api/inkwash/scan', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'scan', config.rateLimits.scanPerMin)) return;
    if (!requireDeaiSession(config, req, reply)) return;

    const parsed = GatewayScanRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: '正文长度须在 10 到 30000 字之间',
        code: 'VALIDATION_ERROR',
      });
    }

    try {
      const taskId = `scan_${randomUUID()}`;
      const actorId = ensureDeaiActor(config, req, reply);
      const res = await withClientSignal(req, reply, (signal) =>
        upstream.scan(taskId, parsed.data, signal, { actorId }),
      );
      return {
        data: res.data,
        elapsedMs: res.elapsedMs,
        queueWaitMs: res.queueWaitMs,
      };
    } catch (err) {
      return handleError(err, reply);
    }
  });

  app.post('/api/inkwash/jobs/rewrite', async (req, reply) => {
    if (!requireDeaiSession(config, req, reply)) return;
    const operationId = req.headers['x-client-op-id'];
    if (
      operationId !== undefined &&
      (typeof operationId !== 'string' || !OPERATION_ID.test(operationId))
    ) {
      return reply.code(400).send({ error: '操作编号无效', code: 'VALIDATION_ERROR' });
    }
    const actorId = getDeaiActor(config, req);
    if (actorId) ensureDeaiActor(config, req, reply);
    if (actorId && operationId) {
      const existing = jobs.getByOperation(operationId, actorId);
      if (existing) return reply.code(202).send(existing);
    }
    const parsed = GatewayRewriteJobRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: '整章精修请求参数无效', code: 'VALIDATION_ERROR' });
    }
    if (!actorId) {
      ensureDeaiActor(config, req, reply);
      return reply
        .code(428)
        .send({ error: '请在建立会话后重试', code: 'ANONYMOUS_SESSION_REQUIRED' });
    }
    if (!enforceRateLimit(limiter, req, reply, 'rewrite', config.rateLimits.rewritePerMin)) return;
    try {
      const job = jobs.start(parsed.data, actorId, operationId);
      return reply.code(202).send(job);
    } catch (err) {
      return handleError(err, reply);
    }
  });

  app.delete('/api/inkwash/jobs/by-op/:opId', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'job-cancel', 60)) return;
    if (!requireDeaiSession(config, req, reply)) return;
    const { opId } = req.params as { opId: string };
    if (!OPERATION_ID.test(opId)) {
      return reply.code(400).send({ error: '操作编号无效', code: 'VALIDATION_ERROR' });
    }
    const actorId = getDeaiActor(config, req);
    if (actorId) jobs.cancelByOperation(opId, actorId);
    return { ok: true };
  });

  app.get('/api/inkwash/jobs/:jobId', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'job-poll', 120)) return;
    if (!requireDeaiSession(config, req, reply)) return;
    const { jobId } = req.params as { jobId: string };
    const actorId = getDeaiActor(config, req);
    if (actorId) ensureDeaiActor(config, req, reply);
    const job = actorId ? jobs.get(jobId, actorId) : null;
    if (!job) {
      return reply.code(404).send({ error: '任务不存在或已过期', code: 'JOB_NOT_FOUND' });
    }
    return job;
  });

  app.delete('/api/inkwash/jobs/:jobId', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'job-cancel', 60)) return;
    if (!requireDeaiSession(config, req, reply)) return;
    const { jobId } = req.params as { jobId: string };
    const actorId = getDeaiActor(config, req);
    const cancelled = actorId ? jobs.cancel(jobId, actorId) : false;
    if (!cancelled) {
      return reply.code(404).send({ error: '任务不可取消或不存在', code: 'JOB_NOT_FOUND' });
    }
    return { ok: true };
  });

  app.post('/api/inkwash/surgical', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'rewrite', config.rateLimits.rewritePerMin * 2)) {
      return;
    }
    if (!requireDeaiSession(config, req, reply)) return;

    const parsed = GatewaySurgicalRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: '局部精修正文长度须在 10 到 4000 字之间',
        code: 'VALIDATION_ERROR',
      });
    }

    try {
      const taskId = `surg_${randomUUID()}`;
      const actorId = ensureDeaiActor(config, req, reply);
      return await withClientSignal(req, reply, (signal) =>
        upstream.surgical(taskId, parsed.data, signal, { actorId }),
      );
    } catch (err) {
      return handleError(err, reply);
    }
  });

  app.post('/api/inkwash/surgical-batch', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'rewrite', config.rateLimits.rewritePerMin * 2)) {
      return;
    }
    if (!requireDeaiSession(config, req, reply)) return;

    const parsed = GatewaySurgicalBatchRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: '批量精修仅支持 1 到 12 段，每段 10 到 4000 字',
        code: 'VALIDATION_ERROR',
      });
    }

    try {
      const taskId = `batch_${randomUUID()}`;
      const actorId = ensureDeaiActor(config, req, reply);
      const res = await withClientSignal(req, reply, (signal) =>
        upstream.surgicalBatch(taskId, parsed.data, signal, { actorId }),
      );
      return {
        data: res.data,
        elapsedMs: res.elapsedMs,
        queueWaitMs: res.queueWaitMs,
      };
    } catch (err) {
      return handleError(err, reply);
    }
  });
}
