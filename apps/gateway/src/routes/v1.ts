import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  GatewayRewriteJobRequestSchema,
  GatewayScanRequestSchema,
  GatewaySurgicalBatchRequestSchema,
  GatewaySurgicalRequestSchema,
  ModelIdSchema,
} from '@inkwash/core';
import type { GatewayRepository } from '../db/repository.js';
import {
  buildTextEnvelope,
  handleEngineError,
  resolveHealthAccess,
  runSyncEngineOperation,
  type EngineExecutionContext,
} from '../inkwash/execution.js';
import type { ModelRouter } from '../inkwash/model-router.js';
import type { RuntimeConfigManager } from '../runtime-config.js';
import {
  enforceRateLimit,
  requireInkwashSession,
  type SlidingWindowLimiter,
} from '../security/middleware.js';
import type { SensitiveWordCache } from '../security/sensitive-words.js';

function resolveRequestedModelId(
  req: FastifyRequest,
  bodyModelId?: string,
): { ok: true; modelId?: string } | { ok: false } {
  const headerRaw = req.headers['x-inkwash-model'];
  const queryRaw = (req.query as { modelId?: string } | undefined)?.modelId;
  const candidate =
    bodyModelId ||
    (typeof headerRaw === 'string' ? headerRaw.trim() : undefined) ||
    (typeof queryRaw === 'string' ? queryRaw.trim() : undefined);
  if (!candidate) return { ok: true, modelId: undefined };
  const parsed = ModelIdSchema.safeParse(candidate);
  if (!parsed.success) return { ok: false };
  return { ok: true, modelId: parsed.data };
}

export function registerV1Routes(
  app: FastifyInstance,
  runtimeConfig: RuntimeConfigManager,
  limiter: SlidingWindowLimiter,
  modelRouter: ModelRouter,
  repository: GatewayRepository,
  sensitiveWordCache: SensitiveWordCache,
): void {
  const ctx: EngineExecutionContext = {
    app,
    runtimeConfig,
    modelRouter,
    repository,
    sensitiveWordCache,
  };

  app.get('/v1/health', async (req, reply) => {
    const config = runtimeConfig.current();
    if (!enforceRateLimit(limiter, req, reply, 'scan', config.rateLimits.scanPerMin)) return;
    if (!requireInkwashSession(config, req, reply)) return;
    const query = req.query as { async?: string; modelId?: string };
    const asyncTrigger = query.async === 'true' || query.async === '1';
    const resolvedModel = resolveRequestedModelId(req);
    if (!resolvedModel.ok) {
      return reply.code(400).send({ error: '模型 ID 无效', code: 'VALIDATION_ERROR' });
    }
    try {
      const access = await resolveHealthAccess(ctx, req, reply);
      if (!access) return;
      const runner = await modelRouter.resolve(resolvedModel.modelId, {
        allowDisabled: access.isAdmin,
      });
      const res = await modelRouter.healthCoordinator.checkHealth(runner.model, runner.client, {
        asyncTrigger,
      });
      return {
        status: res.status === 'ready' ? 'ok' : res.status,
        ok: res.ok,
        configured: res.configured,
        ...(res.state ? { state: res.state } : {}),
        ...(res.retryAfterMs !== undefined ? { retryAfterMs: res.retryAfterMs } : {}),
        ...(res.warmExpiresAt !== undefined ? { warmExpiresAt: res.warmExpiresAt } : {}),
        ...(res.cached !== undefined ? { cached: res.cached } : {}),
        ...(res.service?.version ? { version: res.service.version } : {}),
        ...(res.service?.runName ? { run_name: res.service.runName } : {}),
        ...(res.service?.rewriter ? { rewriter: res.service.rewriter } : {}),
        ...(res.service?.detector ? { detector: res.service.detector } : {}),
      };
    } catch (err) {
      return handleEngineError(app, err, reply);
    }
  });

  app.post('/v1/jev/scan', async (req, reply) => {
    const config = runtimeConfig.current();
    if (!enforceRateLimit(limiter, req, reply, 'scan', config.rateLimits.scanPerMin)) return;
    if (!requireInkwashSession(config, req, reply)) return;

    const parsed = GatewayScanRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: '正文长度须在 10 到 30000 字之间',
        code: 'VALIDATION_ERROR',
      });
    }
    const { modelId: bodyModelId, ...upstreamPayload } = parsed.data;
    const resolvedModel = resolveRequestedModelId(req, bodyModelId);
    if (!resolvedModel.ok) {
      return reply.code(400).send({ error: '模型 ID 无效', code: 'VALIDATION_ERROR' });
    }

    const taskId = `v1_scan_${randomUUID()}`;
    return runSyncEngineOperation(ctx, req, reply, {
      operation: 'scan',
      taskId,
      requestedModelId: resolvedModel.modelId,
      envelope: buildTextEnvelope([upstreamPayload.text]),
      execute: ({ runner, signal, actorId }) =>
        runner.client.scan(taskId, upstreamPayload, signal, { actorId }),
      extractOutputText: () => '',
      formatResponse: (res, billing) => ({
        ...res.data,
        usage: { prompt_tokens: billing.inputTokens, completion_tokens: billing.outputTokens },
      }),
    });
  });

  app.post('/v1/rewrite', async (req, reply) => {
    const config = runtimeConfig.current();
    if (!enforceRateLimit(limiter, req, reply, 'rewrite', config.rateLimits.rewritePerMin)) return;
    if (!requireInkwashSession(config, req, reply)) return;

    const parsed = GatewayRewriteJobRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: '整章精修请求参数无效', code: 'VALIDATION_ERROR' });
    }
    const { modelId: bodyModelId, ...upstreamPayload } = parsed.data;
    const resolvedModel = resolveRequestedModelId(req, bodyModelId);
    if (!resolvedModel.ok) {
      return reply.code(400).send({ error: '模型 ID 无效', code: 'VALIDATION_ERROR' });
    }

    const taskId = `v1_rewrite_${randomUUID()}`;
    return runSyncEngineOperation(ctx, req, reply, {
      operation: 'rewrite',
      taskId,
      requestedModelId: resolvedModel.modelId,
      envelope: buildTextEnvelope([upstreamPayload.text], [upstreamPayload.prev_context]),
      execute: ({ runner, signal, actorId }) =>
        runner.client.rewrite(taskId, upstreamPayload, signal, { actorId }),
      extractOutputText: (data) => data.rewritten_text,
      formatResponse: (res, billing) => ({
        ...res.data,
        usage: { prompt_tokens: billing.inputTokens, completion_tokens: billing.outputTokens },
      }),
    });
  });

  app.post('/v1/rewrite/surgical', async (req, reply) => {
    const config = runtimeConfig.current();
    if (!enforceRateLimit(limiter, req, reply, 'rewrite', config.rateLimits.rewritePerMin * 2)) {
      return;
    }
    if (!requireInkwashSession(config, req, reply)) return;

    const parsed = GatewaySurgicalRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: '局部精修正文长度须在 10 到 4000 字之间',
        code: 'VALIDATION_ERROR',
      });
    }
    const { modelId: bodyModelId, ...upstreamPayload } = parsed.data;
    const resolvedModel = resolveRequestedModelId(req, bodyModelId);
    if (!resolvedModel.ok) {
      return reply.code(400).send({ error: '模型 ID 无效', code: 'VALIDATION_ERROR' });
    }

    const taskId = `v1_surg_${randomUUID()}`;
    return runSyncEngineOperation(ctx, req, reply, {
      operation: 'surgical',
      taskId,
      requestedModelId: resolvedModel.modelId,
      envelope: buildTextEnvelope(
        [upstreamPayload.text],
        [upstreamPayload.prev_context],
        [
          upstreamPayload.next_context ?? '',
          upstreamPayload.source_reference ?? '',
          upstreamPayload.repair_notes ?? '',
        ],
      ),
      execute: ({ runner, signal, actorId }) =>
        runner.client.surgical(taskId, upstreamPayload, signal, { actorId }),
      extractOutputText: (data) => data.rewritten_text,
      formatResponse: (res, billing) => ({
        ...res.data,
        usage: { prompt_tokens: billing.inputTokens, completion_tokens: billing.outputTokens },
      }),
    });
  });

  app.post('/v1/rewrite/surgical-batch', async (req, reply) => {
    const config = runtimeConfig.current();
    if (!enforceRateLimit(limiter, req, reply, 'rewrite', config.rateLimits.rewritePerMin * 2)) {
      return;
    }
    if (!requireInkwashSession(config, req, reply)) return;

    const parsed = GatewaySurgicalBatchRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: '批量精修仅支持 1 到 12 段，每段 10 到 4000 字',
        code: 'VALIDATION_ERROR',
      });
    }
    const { modelId: bodyModelId, ...upstreamPayload } = parsed.data;
    const resolvedModel = resolveRequestedModelId(req, bodyModelId);
    if (!resolvedModel.ok) {
      return reply.code(400).send({ error: '模型 ID 无效', code: 'VALIDATION_ERROR' });
    }

    const taskId = `v1_batch_${randomUUID()}`;
    return runSyncEngineOperation(ctx, req, reply, {
      operation: 'surgical-batch',
      taskId,
      requestedModelId: resolvedModel.modelId,
      envelope: buildTextEnvelope(
        upstreamPayload.items.map((item) => item.text),
        upstreamPayload.items.map((item) => item.prev_context),
        upstreamPayload.items.flatMap((item) => [
          item.next_context ?? '',
          item.source_reference ?? '',
          item.repair_notes ?? '',
        ]),
      ),
      execute: ({ runner, signal, actorId }) =>
        runner.client.surgicalBatch(taskId, upstreamPayload, signal, { actorId }),
      extractOutputText: (data) => data.results.map((r) => r.rewritten_text).join('\n\n'),
      formatResponse: (res, billing) => ({
        ...res.data,
        usage: { prompt_tokens: billing.inputTokens, completion_tokens: billing.outputTokens },
      }),
    });
  });
}
