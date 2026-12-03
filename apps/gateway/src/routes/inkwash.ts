import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  GatewayRewriteJobRequestSchema,
  GatewayScanRequestSchema,
  GatewaySurgicalBatchRequestSchema,
  GatewaySurgicalRequestSchema,
  ModelIdSchema,
} from '@inkwash/core';
import { isAdminUser, isLocalDevAuthBypass } from '../config.js';
import type { GatewayRepository } from '../db/repository.js';
import { ensureInkwashActor, getInkwashActor } from '../inkwash/actor.js';
import {
  buildTextEnvelope,
  handleEngineError,
  prepareEngineExecution,
  recordEngineFailure,
  settleEngineSuccess,
  withClientSignal,
  type EngineExecutionContext,
} from '../inkwash/execution.js';
import type { RewriteJobManager } from '../inkwash/jobs.js';
import type { ModelRouter } from '../inkwash/model-router.js';
import type { RuntimeConfigManager } from '../runtime-config.js';
import {
  enforceRateLimit,
  requireInkwashSession,
  type SlidingWindowLimiter,
} from '../security/middleware.js';
import type { SensitiveWordCache } from '../security/sensitive-words.js';

export { withClientSignal };

const OPERATION_ID = /^[A-Za-z0-9_-]{8,64}$/;

const SensitiveCheckBodySchema = z.object({
  text: z.string().min(1).max(60000),
});

export function registerInkwashRoutes(
  app: FastifyInstance,
  runtimeConfig: RuntimeConfigManager,
  limiter: SlidingWindowLimiter,
  modelRouter: ModelRouter,
  jobs: RewriteJobManager,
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

  app.get('/api/inkwash/health', async (req, reply) => {
    const config = runtimeConfig.current();
    if (!enforceRateLimit(limiter, req, reply, 'scan', config.rateLimits.scanPerMin)) return;
    if (!requireInkwashSession(config, req, reply)) return;
    ensureInkwashActor(config, req, reply);
    const query = req.query as { async?: string; modelId?: string };
    const asyncTrigger = query.async === 'true' || query.async === '1';
    let requestedModelId: string | undefined;
    if (query.modelId !== undefined && query.modelId !== '') {
      const parsedModelId = ModelIdSchema.safeParse(query.modelId);
      if (!parsedModelId.success) {
        return reply.code(400).send({ error: '模型 ID 无效', code: 'VALIDATION_ERROR' });
      }
      requestedModelId = parsedModelId.data;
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
      const runner = await modelRouter.resolve(requestedModelId, { allowDisabled: isAdmin });
      return await modelRouter.healthCoordinator.checkHealth(runner.model, runner.client, {
        asyncTrigger,
      });
    } catch (err) {
      return handleEngineError(app, err, reply);
    }
  });

  app.post('/api/inkwash/sensitive-check', async (req, reply) => {
    const config = runtimeConfig.current();
    if (!enforceRateLimit(limiter, req, reply, 'scan', config.rateLimits.scanPerMin)) return;
    if (!requireInkwashSession(config, req, reply)) return;
    if (req.authUser) {
      const dbUser = await repository.getUserById(req.authUser.id);
      if (dbUser?.status === 'disabled') {
        return reply.code(403).send({
          error: '当前账号已被禁用，请联系管理员',
          code: 'ACCOUNT_DISABLED',
        });
      }
    }
    const parsed = SensitiveCheckBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: '检测正文长度须在 1 到 60000 字之间',
        code: 'VALIDATION_ERROR',
      });
    }
    try {
      await sensitiveWordCache.ensureFresh();
      return sensitiveWordCache.check(parsed.data.text);
    } catch (err) {
      return handleEngineError(app, err, reply);
    }
  });

  app.post('/api/inkwash/scan', async (req, reply) => {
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

    const { modelId, ...upstreamPayload } = parsed.data;
    const taskId = `scan_${randomUUID()}`;
    const envelope = buildTextEnvelope([upstreamPayload.text]);
    let prep;
    try {
      prep = await prepareEngineExecution(ctx, req, reply, 'scan', modelId, envelope, taskId);
    } catch (err) {
      return handleEngineError(app, err, reply);
    }
    if (!prep) return;

    const activePrep = prep;
    const userId = req.authUser?.id ?? null;
    const clientIp = req.ip ?? null;
    const t0 = Date.now();
    try {
      const actorId = ensureInkwashActor(config, req, reply);
      const res = await withClientSignal(req, reply, (signal) =>
        activePrep.runner.client.scan(taskId, upstreamPayload, signal, { actorId }),
      );
      const billing = await settleEngineSuccess(ctx, {
        requestId: taskId,
        userId,
        clientIp,
        model: activePrep.runner.model,
        operation: 'scan',
        billingEnabled: activePrep.billingEnabled,
        reservedCredits: activePrep.reservedCredits,
        inputChars: activePrep.inputChars,
        outputText: '',
        estimatedInputTokens: activePrep.estimatedInputTokens,
        upstreamUsage: res.upstreamUsage,
        queueWaitMs: res.queueWaitMs,
        elapsedMs: res.elapsedMs,
      });
      return {
        data: res.data,
        elapsedMs: res.elapsedMs,
        queueWaitMs: res.queueWaitMs,
        billing,
      };
    } catch (err) {
      await recordEngineFailure(ctx, {
        requestId: taskId,
        userId,
        clientIp,
        model: activePrep.runner.model,
        operation: 'scan',
        reservedCredits: activePrep.reservedCredits,
        inputChars: activePrep.inputChars,
        estimatedInputTokens: activePrep.estimatedInputTokens,
        err,
        elapsedMs: Date.now() - t0,
      });
      return handleEngineError(app, err, reply);
    }
  });

  app.post('/api/inkwash/jobs/rewrite', async (req, reply) => {
    const config = runtimeConfig.current();
    if (!requireInkwashSession(config, req, reply)) return;
    const operationId = req.headers['x-client-op-id'];
    if (
      operationId !== undefined &&
      (typeof operationId !== 'string' || !OPERATION_ID.test(operationId))
    ) {
      return reply.code(400).send({ error: '操作编号无效', code: 'VALIDATION_ERROR' });
    }
    const actorId = getInkwashActor(config, req);
    if (actorId) ensureInkwashActor(config, req, reply);
    if (actorId && operationId) {
      const existing = jobs.getByOperation(operationId, actorId);
      if (existing) return reply.code(202).send(existing);
    }
    const parsed = GatewayRewriteJobRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: '整章精修请求参数无效', code: 'VALIDATION_ERROR' });
    }
    if (!actorId) {
      ensureInkwashActor(config, req, reply);
      return reply
        .code(428)
        .send({ error: '请在建立会话后重试', code: 'ANONYMOUS_SESSION_REQUIRED' });
    }
    if (!enforceRateLimit(limiter, req, reply, 'rewrite', config.rateLimits.rewritePerMin)) return;

    const { modelId, ...upstreamPayload } = parsed.data;
    const reservationId = `rewrite_res_${randomUUID()}`;
    const envelope = buildTextEnvelope([upstreamPayload.text], [upstreamPayload.prev_context]);
    let prep;
    try {
      prep = await prepareEngineExecution(
        ctx,
        req,
        reply,
        'rewrite',
        modelId,
        envelope,
        reservationId,
      );
    } catch (err) {
      return handleEngineError(app, err, reply);
    }
    if (!prep) return;

    const activePrep = prep;
    const userId = req.authUser?.id ?? null;
    const clientIp = req.ip ?? null;
    let settledCallbackFired = false;
    try {
      const job = jobs.start(upstreamPayload, actorId, operationId, {
        upstream: activePrep.runner.client,
        queue: activePrep.runner.queue,
        modelId: activePrep.runner.model.id,
        onSettled: async (outcome) => {
          settledCallbackFired = true;
          const reqId = outcome.jobId;
          if (outcome.status === 'completed') {
            const billing = await settleEngineSuccess(ctx, {
              requestId: reqId,
              userId,
              clientIp,
              model: activePrep.runner.model,
              operation: 'rewrite',
              billingEnabled: activePrep.billingEnabled,
              reservedCredits: activePrep.reservedCredits,
              inputChars: activePrep.inputChars,
              outputText: outcome.rewrittenText ?? '',
              estimatedInputTokens: activePrep.estimatedInputTokens,
              upstreamUsage: outcome.upstreamUsage,
              queueWaitMs: outcome.queueWaitMs,
              elapsedMs: outcome.elapsedMs,
            });
            jobs.updateJobBilling(reqId, {
              creditsCharged: billing.creditsCharged,
              inputTokens: billing.inputTokens,
              outputTokens: billing.outputTokens,
              tokenSource: billing.tokenSource,
            });
          } else {
            await recordEngineFailure(ctx, {
              requestId: reqId,
              userId,
              clientIp,
              model: activePrep.runner.model,
              operation: 'rewrite',
              reservedCredits: activePrep.reservedCredits,
              inputChars: activePrep.inputChars,
              estimatedInputTokens: activePrep.estimatedInputTokens,
              httpStatus: outcome.httpStatus,
              errorCode: outcome.errorCode,
              queueWaitMs: outcome.queueWaitMs,
              elapsedMs: outcome.elapsedMs,
            });
          }
        },
      });
      return reply.code(202).send(job);
    } catch (err) {
      if (!settledCallbackFired) {
        await recordEngineFailure(ctx, {
          requestId: reservationId,
          userId,
          clientIp,
          model: activePrep.runner.model,
          operation: 'rewrite',
          reservedCredits: activePrep.reservedCredits,
          inputChars: activePrep.inputChars,
          estimatedInputTokens: activePrep.estimatedInputTokens,
          err,
        });
      }
      return handleEngineError(app, err, reply);
    }
  });

  app.delete('/api/inkwash/jobs/by-op/:opId', async (req, reply) => {
    const config = runtimeConfig.current();
    if (!enforceRateLimit(limiter, req, reply, 'job-cancel', 60)) return;
    if (!requireInkwashSession(config, req, reply)) return;
    const { opId } = req.params as { opId: string };
    if (!OPERATION_ID.test(opId)) {
      return reply.code(400).send({ error: '操作编号无效', code: 'VALIDATION_ERROR' });
    }
    const actorId = getInkwashActor(config, req);
    if (actorId) jobs.cancelByOperation(opId, actorId);
    return { ok: true };
  });

  app.get('/api/inkwash/jobs/:jobId', async (req, reply) => {
    const config = runtimeConfig.current();
    if (!enforceRateLimit(limiter, req, reply, 'job-poll', 120)) return;
    if (!requireInkwashSession(config, req, reply)) return;
    const { jobId } = req.params as { jobId: string };
    const actorId = getInkwashActor(config, req);
    if (actorId) ensureInkwashActor(config, req, reply);
    const job = actorId ? jobs.get(jobId, actorId) : null;
    if (!job) {
      return reply.code(404).send({ error: '任务不存在或已过期', code: 'JOB_NOT_FOUND' });
    }
    return job;
  });

  app.delete('/api/inkwash/jobs/:jobId', async (req, reply) => {
    const config = runtimeConfig.current();
    if (!enforceRateLimit(limiter, req, reply, 'job-cancel', 60)) return;
    if (!requireInkwashSession(config, req, reply)) return;
    const { jobId } = req.params as { jobId: string };
    const actorId = getInkwashActor(config, req);
    const cancelled = actorId ? jobs.cancel(jobId, actorId) : false;
    if (!cancelled) {
      return reply.code(404).send({ error: '任务不可取消或不存在', code: 'JOB_NOT_FOUND' });
    }
    return { ok: true };
  });

  app.post('/api/inkwash/surgical', async (req, reply) => {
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

    const { modelId, ...upstreamPayload } = parsed.data;
    const taskId = `surg_${randomUUID()}`;
    const envelope = buildTextEnvelope(
      [upstreamPayload.text],
      [upstreamPayload.prev_context],
      [upstreamPayload.source_reference ?? '', upstreamPayload.repair_notes ?? ''],
    );
    let prep;
    try {
      prep = await prepareEngineExecution(ctx, req, reply, 'surgical', modelId, envelope, taskId);
    } catch (err) {
      return handleEngineError(app, err, reply);
    }
    if (!prep) return;

    const activePrep = prep;
    const userId = req.authUser?.id ?? null;
    const clientIp = req.ip ?? null;
    const t0 = Date.now();
    try {
      const actorId = ensureInkwashActor(config, req, reply);
      const res = await withClientSignal(req, reply, (signal) =>
        activePrep.runner.client.surgical(taskId, upstreamPayload, signal, { actorId }),
      );
      const billing = await settleEngineSuccess(ctx, {
        requestId: taskId,
        userId,
        clientIp,
        model: activePrep.runner.model,
        operation: 'surgical',
        billingEnabled: activePrep.billingEnabled,
        reservedCredits: activePrep.reservedCredits,
        inputChars: activePrep.inputChars,
        outputText: res.data.rewritten_text,
        estimatedInputTokens: activePrep.estimatedInputTokens,
        upstreamUsage: res.upstreamUsage,
        queueWaitMs: res.queueWaitMs,
        elapsedMs: res.elapsedMs,
      });
      return {
        data: res.data,
        elapsedMs: res.elapsedMs,
        queueWaitMs: res.queueWaitMs,
        billing,
      };
    } catch (err) {
      await recordEngineFailure(ctx, {
        requestId: taskId,
        userId,
        clientIp,
        model: activePrep.runner.model,
        operation: 'surgical',
        reservedCredits: activePrep.reservedCredits,
        inputChars: activePrep.inputChars,
        estimatedInputTokens: activePrep.estimatedInputTokens,
        err,
        elapsedMs: Date.now() - t0,
      });
      return handleEngineError(app, err, reply);
    }
  });

  app.post('/api/inkwash/surgical-batch', async (req, reply) => {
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

    const { modelId, ...upstreamPayload } = parsed.data;
    const taskId = `batch_${randomUUID()}`;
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
        modelId,
        envelope,
        taskId,
      );
    } catch (err) {
      return handleEngineError(app, err, reply);
    }
    if (!prep) return;

    const activePrep = prep;
    const userId = req.authUser?.id ?? null;
    const clientIp = req.ip ?? null;
    const t0 = Date.now();
    try {
      const actorId = ensureInkwashActor(config, req, reply);
      const res = await withClientSignal(req, reply, (signal) =>
        activePrep.runner.client.surgicalBatch(taskId, upstreamPayload, signal, { actorId }),
      );
      const outputText = res.data.results.map((r) => r.rewritten_text).join('\n\n');
      const billing = await settleEngineSuccess(ctx, {
        requestId: taskId,
        userId,
        clientIp,
        model: activePrep.runner.model,
        operation: 'surgical-batch',
        billingEnabled: activePrep.billingEnabled,
        reservedCredits: activePrep.reservedCredits,
        inputChars: activePrep.inputChars,
        outputText,
        estimatedInputTokens: activePrep.estimatedInputTokens,
        upstreamUsage: res.upstreamUsage,
        queueWaitMs: res.queueWaitMs,
        elapsedMs: res.elapsedMs,
      });
      return {
        data: res.data,
        elapsedMs: res.elapsedMs,
        queueWaitMs: res.queueWaitMs,
        billing,
      };
    } catch (err) {
      await recordEngineFailure(ctx, {
        requestId: taskId,
        userId,
        clientIp,
        model: activePrep.runner.model,
        operation: 'surgical-batch',
        reservedCredits: activePrep.reservedCredits,
        inputChars: activePrep.inputChars,
        estimatedInputTokens: activePrep.estimatedInputTokens,
        err,
        elapsedMs: Date.now() - t0,
      });
      return handleEngineError(app, err, reply);
    }
  });
}
