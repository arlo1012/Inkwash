import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  GatewayRewriteJobRequestSchema,
  GatewayScanRequestSchema,
  GatewaySurgicalBatchRequestSchema,
  GatewaySurgicalRequestSchema,
  ModelIdSchema,
} from '@inkwash/core';
import { isAdminUser, isLocalDevAuthBypass } from '../config.js';
import type { GatewayRepository } from '../db/repository.js';
import { ensureInkwashActor } from '../inkwash/actor.js';
import {
  buildTextEnvelope,
  handleEngineError,
  prepareEngineExecution,
  recordEngineFailure,
  settleEngineSuccess,
  withClientSignal,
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
      let isAdmin = false;
      if (req.authUser) {
        const dbUser = await repository.getUserById(req.authUser.id);
        if (dbUser?.status === 'disabled') {
          return reply.code(403).send({
            error: '当前账号已被禁用，请联系管理员',
            code: 'ACCOUNT_DISABLED',
          });
        }
        isAdmin = isAdminUser(
          req.authUser,
          config.adminUsers,
          dbUser?.role,
          isLocalDevAuthBypass(config),
        );
      }
      const runner = await modelRouter.resolve(resolvedModel.modelId, { allowDisabled: isAdmin });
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
    const envelope = buildTextEnvelope([upstreamPayload.text]);
    let prep;
    try {
      prep = await prepareEngineExecution(
        ctx,
        req,
        reply,
        'scan',
        resolvedModel.modelId,
        envelope,
        taskId,
      );
    } catch (err) {
      return handleEngineError(app, err, reply);
    }
    if (!prep) return;

    const userId = req.authUser?.id ?? null;
    const clientIp = req.ip ?? null;
    const t0 = Date.now();
    try {
      const actorId = ensureInkwashActor(config, req, reply);
      const res = await withClientSignal(req, reply, (signal) =>
        prep.runner.client.scan(taskId, upstreamPayload, signal, { actorId }),
      );
      const billing = await settleEngineSuccess(ctx, {
        requestId: taskId,
        userId,
        clientIp,
        model: prep.runner.model,
        operation: 'scan',
        billingEnabled: prep.billingEnabled,
        reservedCredits: prep.reservedCredits,
        inputChars: prep.inputChars,
        outputText: '',
        estimatedInputTokens: prep.estimatedInputTokens,
        upstreamUsage: res.upstreamUsage,
        queueWaitMs: res.queueWaitMs,
        elapsedMs: res.elapsedMs,
      });
      return {
        ...res.data,
        usage: { prompt_tokens: billing.inputTokens, completion_tokens: billing.outputTokens },
      };
    } catch (err) {
      await recordEngineFailure(ctx, {
        requestId: taskId,
        userId,
        clientIp,
        model: prep.runner.model,
        operation: 'scan',
        reservedCredits: prep.reservedCredits,
        inputChars: prep.inputChars,
        estimatedInputTokens: prep.estimatedInputTokens,
        err,
        elapsedMs: Date.now() - t0,
      });
      return handleEngineError(app, err, reply);
    }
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
    const envelope = buildTextEnvelope([upstreamPayload.text], [upstreamPayload.prev_context]);
    let prep;
    try {
      prep = await prepareEngineExecution(
        ctx,
        req,
        reply,
        'rewrite',
        resolvedModel.modelId,
        envelope,
        taskId,
      );
    } catch (err) {
      return handleEngineError(app, err, reply);
    }
    if (!prep) return;

    const userId = req.authUser?.id ?? null;
    const clientIp = req.ip ?? null;
    const t0 = Date.now();
    try {
      const actorId = ensureInkwashActor(config, req, reply);
      const res = await withClientSignal(req, reply, (signal) =>
        prep.runner.client.rewrite(taskId, upstreamPayload, signal, { actorId }),
      );
      const billing = await settleEngineSuccess(ctx, {
        requestId: taskId,
        userId,
        clientIp,
        model: prep.runner.model,
        operation: 'rewrite',
        billingEnabled: prep.billingEnabled,
        reservedCredits: prep.reservedCredits,
        inputChars: prep.inputChars,
        outputText: res.data.rewritten_text,
        estimatedInputTokens: prep.estimatedInputTokens,
        upstreamUsage: res.upstreamUsage,
        queueWaitMs: res.queueWaitMs,
        elapsedMs: res.elapsedMs,
      });
      return {
        ...res.data,
        usage: { prompt_tokens: billing.inputTokens, completion_tokens: billing.outputTokens },
      };
    } catch (err) {
      await recordEngineFailure(ctx, {
        requestId: taskId,
        userId,
        clientIp,
        model: prep.runner.model,
        operation: 'rewrite',
        reservedCredits: prep.reservedCredits,
        inputChars: prep.inputChars,
        estimatedInputTokens: prep.estimatedInputTokens,
        err,
        elapsedMs: Date.now() - t0,
      });
      return handleEngineError(app, err, reply);
    }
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
    const envelope = buildTextEnvelope(
      [upstreamPayload.text],
      [upstreamPayload.prev_context],
      [upstreamPayload.source_reference ?? '', upstreamPayload.repair_notes ?? ''],
    );
    let prep;
    try {
      prep = await prepareEngineExecution(
        ctx,
        req,
        reply,
        'surgical',
        resolvedModel.modelId,
        envelope,
        taskId,
      );
    } catch (err) {
      return handleEngineError(app, err, reply);
    }
    if (!prep) return;

    const userId = req.authUser?.id ?? null;
    const clientIp = req.ip ?? null;
    const t0 = Date.now();
    try {
      const actorId = ensureInkwashActor(config, req, reply);
      const res = await withClientSignal(req, reply, (signal) =>
        prep.runner.client.surgical(taskId, upstreamPayload, signal, { actorId }),
      );
      const billing = await settleEngineSuccess(ctx, {
        requestId: taskId,
        userId,
        clientIp,
        model: prep.runner.model,
        operation: 'surgical',
        billingEnabled: prep.billingEnabled,
        reservedCredits: prep.reservedCredits,
        inputChars: prep.inputChars,
        outputText: res.data.rewritten_text,
        estimatedInputTokens: prep.estimatedInputTokens,
        upstreamUsage: res.upstreamUsage,
        queueWaitMs: res.queueWaitMs,
        elapsedMs: res.elapsedMs,
      });
      return {
        ...res.data,
        usage: { prompt_tokens: billing.inputTokens, completion_tokens: billing.outputTokens },
      };
    } catch (err) {
      await recordEngineFailure(ctx, {
        requestId: taskId,
        userId,
        clientIp,
        model: prep.runner.model,
        operation: 'surgical',
        reservedCredits: prep.reservedCredits,
        inputChars: prep.inputChars,
        estimatedInputTokens: prep.estimatedInputTokens,
        err,
        elapsedMs: Date.now() - t0,
      });
      return handleEngineError(app, err, reply);
    }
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
    const envelope = buildTextEnvelope(
      upstreamPayload.items.map((item) => item.text),
      upstreamPayload.items.map((item) => item.prev_context),
      upstreamPayload.items.flatMap((item) => [
        item.source_reference ?? '',
        item.repair_notes ?? '',
      ]),
    );
    let prep;
    try {
      prep = await prepareEngineExecution(
        ctx,
        req,
        reply,
        'surgical-batch',
        resolvedModel.modelId,
        envelope,
        taskId,
      );
    } catch (err) {
      return handleEngineError(app, err, reply);
    }
    if (!prep) return;

    const userId = req.authUser?.id ?? null;
    const clientIp = req.ip ?? null;
    const t0 = Date.now();
    try {
      const actorId = ensureInkwashActor(config, req, reply);
      const res = await withClientSignal(req, reply, (signal) =>
        prep.runner.client.surgicalBatch(taskId, upstreamPayload, signal, { actorId }),
      );
      const outputText = res.data.results.map((r) => r.rewritten_text).join('\n\n');
      const billing = await settleEngineSuccess(ctx, {
        requestId: taskId,
        userId,
        clientIp,
        model: prep.runner.model,
        operation: 'surgical-batch',
        billingEnabled: prep.billingEnabled,
        reservedCredits: prep.reservedCredits,
        inputChars: prep.inputChars,
        outputText,
        estimatedInputTokens: prep.estimatedInputTokens,
        upstreamUsage: res.upstreamUsage,
        queueWaitMs: res.queueWaitMs,
        elapsedMs: res.elapsedMs,
      });
      return {
        ...res.data,
        usage: { prompt_tokens: billing.inputTokens, completion_tokens: billing.outputTokens },
      };
    } catch (err) {
      await recordEngineFailure(ctx, {
        requestId: taskId,
        userId,
        clientIp,
        model: prep.runner.model,
        operation: 'surgical-batch',
        reservedCredits: prep.reservedCredits,
        inputChars: prep.inputChars,
        estimatedInputTokens: prep.estimatedInputTokens,
        err,
        elapsedMs: Date.now() - t0,
      });
      return handleEngineError(app, err, reply);
    }
  });
}
