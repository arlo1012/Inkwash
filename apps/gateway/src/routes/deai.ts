import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import {
  GatewayRewriteJobRequestSchema,
  GatewayScanRequestSchema,
  GatewaySurgicalBatchRequestSchema,
  GatewaySurgicalRequestSchema,
} from '@deai-studio/core';
import type { GatewayConfig } from '../config.js';
import { TaskQueueFullError } from '../deai/task-queue.js';
import type { RewriteJobManager } from '../deai/jobs.js';
import { UpstreamError, type DeaiUpstreamClient } from '../deai/upstream.js';
import {
  enforceRateLimit,
  requireDeaiSession,
  type SlidingWindowLimiter,
} from '../security/middleware.js';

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
    if (err instanceof TaskQueueFullError) {
      return reply.code(err.status).send({ error: err.message, code: err.code });
    }
    if (err instanceof UpstreamError) {
      return reply.code(err.status).send({ error: err.message, code: err.code });
    }
    app.log.error({ err }, 'Unhandled De-AI route error');
    return reply.code(500).send({ error: '服务处理异常，请稍后重试', code: 'INTERNAL_ERROR' });
  };

  app.get('/api/deai/health', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'scan', config.rateLimits.scanPerMin)) return;
    if (!requireDeaiSession(config, req, reply)) return;
    const query = req.query as { async?: string };
    const asyncTrigger = query.async === 'true' || query.async === '1';
    try {
      return await upstream.health(asyncTrigger);
    } catch (err) {
      return handleError(err, reply);
    }
  });

  app.post('/api/deai/scan', async (req, reply) => {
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
      const taskId = `scan_${randomUUID().slice(0, 8)}`;
      const res = await upstream.scan(taskId, parsed.data);
      return {
        data: res.data,
        elapsedMs: res.elapsedMs,
        queueWaitMs: res.queueWaitMs,
      };
    } catch (err) {
      return handleError(err, reply);
    }
  });

  app.post('/api/deai/jobs/rewrite', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'rewrite', config.rateLimits.rewritePerMin)) return;
    if (!requireDeaiSession(config, req, reply)) return;

    const parsed = GatewayRewriteJobRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: '整章去味请求参数无效',
        code: 'VALIDATION_ERROR',
      });
    }

    const job = jobs.start(parsed.data, req.authUser?.id ?? null);
    return reply.code(202).send(job);
  });

  app.get('/api/deai/jobs/:jobId', async (req, reply) => {
    if (!requireDeaiSession(config, req, reply)) return;
    const { jobId } = req.params as { jobId: string };
    const job = jobs.get(jobId, req.authUser?.id ?? null);
    if (!job) {
      return reply.code(404).send({ error: '任务不存在或已过期', code: 'JOB_NOT_FOUND' });
    }
    return job;
  });

  app.delete('/api/deai/jobs/:jobId', async (req, reply) => {
    if (!requireDeaiSession(config, req, reply)) return;
    const { jobId } = req.params as { jobId: string };
    const cancelled = jobs.cancel(jobId, req.authUser?.id ?? null);
    if (!cancelled) {
      return reply.code(404).send({ error: '任务不可取消或不存在', code: 'JOB_NOT_FOUND' });
    }
    return { ok: true };
  });

  app.post('/api/deai/surgical', async (req, reply) => {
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
      const taskId = `surg_${randomUUID().slice(0, 8)}`;
      return await upstream.surgical(taskId, parsed.data);
    } catch (err) {
      return handleError(err, reply);
    }
  });

  app.post('/api/deai/surgical-batch', async (req, reply) => {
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
      const taskId = `batch_${randomUUID().slice(0, 8)}`;
      const res = await upstream.surgicalBatch(taskId, parsed.data);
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
