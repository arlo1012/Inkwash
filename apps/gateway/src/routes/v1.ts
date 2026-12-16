import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  GatewayRewriteJobRequestSchema,
  GatewayScanRequestSchema,
  GatewaySurgicalBatchRequestSchema,
  GatewaySurgicalRequestSchema,
  ModelIdSchema,
  type EngineOperation,
} from '@inkwash/core';
import type { GatewayRepository } from '../db/repository.js';
import {
  buildTextEnvelope,
  handleEngineError,
  resolveHealthAccess,
  runSyncEngineOperation,
  type EngineExecutionContext,
  type PreparedTextEnvelope,
} from '../inkwash/execution.js';
import type { ModelRouter, ResolvedModelRunner } from '../inkwash/model-router.js';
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
  return parsed.success ? { ok: true, modelId: parsed.data } : { ok: false };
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

  function registerSyncV1Route<TPayload extends { modelId?: string }, TRes extends object>(spec: {
    path: string;
    rateBucket: 'scan' | 'rewrite';
    rateMultiplier?: number;
    operation: EngineOperation;
    taskPrefix: string;
    schema: { safeParse: (b: unknown) => { success: true; data: TPayload } | { success: false } };
    invalidError: string;
    buildEnvelope: (payload: Omit<TPayload, 'modelId'>) => PreparedTextEnvelope;
    execute: (
      payload: Omit<TPayload, 'modelId'>,
      args: { runner: ResolvedModelRunner; signal: AbortSignal; actorId: string; taskId: string },
    ) => Promise<{ data: TRes; elapsedMs: number; queueWaitMs: number; upstreamUsage?: { inputTokens: number; outputTokens: number } }>;
    extractOutputText: (data: TRes) => string;
  }): void {
    app.post(spec.path, async (req, reply) => {
      const config = runtimeConfig.current();
      const baseRate = spec.rateBucket === 'scan' ? config.rateLimits.scanPerMin : config.rateLimits.rewritePerMin;
      if (!enforceRateLimit(limiter, req, reply, spec.rateBucket, baseRate * (spec.rateMultiplier ?? 1))) return;
      if (!requireInkwashSession(config, req, reply)) return;

      const parsed = spec.schema.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: spec.invalidError, code: 'VALIDATION_ERROR' });
      }
      const { modelId: bodyModelId, ...upstreamPayload } = parsed.data;
      const resolvedModel = resolveRequestedModelId(req, bodyModelId);
      if (!resolvedModel.ok) {
        return reply.code(400).send({ error: '模型 ID 无效', code: 'VALIDATION_ERROR' });
      }

      const taskId = `${spec.taskPrefix}_${randomUUID()}`;
      return runSyncEngineOperation(ctx, req, reply, {
        operation: spec.operation,
        taskId,
        requestedModelId: resolvedModel.modelId,
        envelope: spec.buildEnvelope(upstreamPayload),
        execute: ({ runner, signal, actorId }) => spec.execute(upstreamPayload, { runner, signal, actorId, taskId }),
        extractOutputText: spec.extractOutputText,
        formatResponse: (res, billing) => ({
          ...res.data,
          usage: { prompt_tokens: billing.inputTokens, completion_tokens: billing.outputTokens },
        }),
      });
    });
  }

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
      const runner = await modelRouter.resolve(resolvedModel.modelId, { allowDisabled: access.isAdmin });
      const res = await modelRouter.healthCoordinator.checkHealth(runner.model, runner.client, { asyncTrigger });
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
        ...(res.service?.dpoAdapterMounted !== undefined
          ? { dpo_adapter_mounted: res.service.dpoAdapterMounted }
          : {}),
        ...(res.service?.dpoAdapterName ? { dpo_adapter_name: res.service.dpoAdapterName } : {}),
      };
    } catch (err) {
      return handleEngineError(app, err, reply);
    }
  });

  registerSyncV1Route({
    path: '/v1/jev/scan',
    rateBucket: 'scan',
    operation: 'scan',
    taskPrefix: 'v1_scan',
    schema: GatewayScanRequestSchema,
    invalidError: '正文长度须在 10 到 30000 字之间',
    buildEnvelope: (p) => buildTextEnvelope([p.text]),
    execute: (p, { runner, signal, actorId, taskId }) => runner.client.scan(taskId, p, signal, { actorId }),
    extractOutputText: () => '',
  });

  registerSyncV1Route({
    path: '/v1/rewrite',
    rateBucket: 'rewrite',
    operation: 'rewrite',
    taskPrefix: 'v1_rewrite',
    schema: GatewayRewriteJobRequestSchema,
    invalidError: '整章精修请求参数无效',
    buildEnvelope: (p) => buildTextEnvelope([p.text], [p.prev_context]),
    execute: (p, { runner, signal, actorId, taskId }) => runner.client.rewrite(taskId, p, signal, { actorId }),
    extractOutputText: (data) => data.rewritten_text,
  });

  registerSyncV1Route({
    path: '/v1/rewrite/surgical',
    rateBucket: 'rewrite',
    rateMultiplier: 2,
    operation: 'surgical',
    taskPrefix: 'v1_surg',
    schema: GatewaySurgicalRequestSchema,
    invalidError: '局部精修正文长度须在 10 到 4000 字之间',
    buildEnvelope: (p) =>
      buildTextEnvelope([p.text], [p.prev_context], [p.next_context ?? '', p.source_reference ?? '', p.repair_notes ?? '']),
    execute: (p, { runner, signal, actorId, taskId }) => runner.client.surgical(taskId, p, signal, { actorId }),
    extractOutputText: (data) => data.rewritten_text,
  });

  registerSyncV1Route({
    path: '/v1/rewrite/surgical-batch',
    rateBucket: 'rewrite',
    rateMultiplier: 2,
    operation: 'surgical-batch',
    taskPrefix: 'v1_batch',
    schema: GatewaySurgicalBatchRequestSchema,
    invalidError: '批量精修仅支持 1 到 12 段，每段 10 到 4000 字',
    buildEnvelope: (p) =>
      buildTextEnvelope(
        p.items.map((i) => i.text),
        p.items.map((i) => i.prev_context),
        p.items.flatMap((i) => [i.next_context ?? '', i.source_reference ?? '', i.repair_notes ?? '']),
      ),
    execute: (p, { runner, signal, actorId, taskId }) => runner.client.surgicalBatch(taskId, p, signal, { actorId }),
    extractOutputText: (data) => data.results.map((r) => r.rewritten_text).join('\n\n'),
  });
}
