import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  calculateTokenCredits,
  estimateTokens,
  GatewayRewriteJobRequestSchema,
  GatewayScanRequestSchema,
  GatewaySurgicalBatchRequestSchema,
  GatewaySurgicalRequestSchema,
  ModelIdSchema,
  type EngineOperation,
  type UsageBillingSummary,
} from '@inkwash/core';
import { isAdminUser, isEnvAdminUser, type GatewayConfig } from '../config.js';
import { RepositoryError, type DbModelRecord, type GatewayRepository } from '../db/repository.js';
import { getInkwashActor, ensureInkwashActor } from '../inkwash/actor.js';
import type { RewriteJobManager } from '../inkwash/jobs.js';
import type { ModelRouter, ResolvedModelRunner } from '../inkwash/model-router.js';
import { TaskCancelledError, TaskQueueFullError } from '../inkwash/task-queue.js';
import { UpstreamError, type UpstreamUsage } from '../inkwash/upstream.js';
import {
  enforceRateLimit,
  requireInkwashSession,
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

function classifyError(err: unknown): { status: number; code: string; message: string } {
  if (
    err instanceof TaskQueueFullError ||
    err instanceof TaskCancelledError ||
    err instanceof UpstreamError ||
    err instanceof RepositoryError
  ) {
    return { status: err.status, code: err.code, message: err.message };
  }
  return { status: 500, code: 'INTERNAL_ERROR', message: '服务处理异常，请稍后重试' };
}

export function registerInkwashRoutes(
  app: FastifyInstance,
  config: GatewayConfig,
  limiter: SlidingWindowLimiter,
  modelRouter: ModelRouter,
  jobs: RewriteJobManager,
  repository: GatewayRepository,
): void {
  const handleError = (err: unknown, reply: FastifyReply) => {
    const info = classifyError(err);
    if (info.status >= 500 && info.code === 'INTERNAL_ERROR') {
      app.log.error({ err }, 'Unhandled Inkwash route error');
    }
    return reply.code(info.status).send({ error: info.message, code: info.code });
  };

  async function prepareExecution(
    req: FastifyRequest,
    reply: FastifyReply,
    operation: EngineOperation,
    requestedModelId: string | undefined,
    inputTextForEstimate: string,
  ): Promise<{
    runner: ResolvedModelRunner;
    billingEnabled: boolean;
    inputChars: number;
    estimatedInputTokens: number;
  } | null> {
    let isAdmin = false;
    let currentBalance: number | null = null;
    if (req.authUser) {
      const userRecord = await repository.ensureUser(
        req.authUser,
        isEnvAdminUser(req.authUser, config.adminUsers),
      );
      if (userRecord.status === 'disabled') {
        void reply.code(403).send({
          error: '当前账号已被禁用，请联系管理员',
          code: 'ACCOUNT_DISABLED',
        });
        return null;
      }
      isAdmin = isAdminUser(req.authUser, config.adminUsers, userRecord.role);
      currentBalance = userRecord.creditBalance;
    }

    const runner = await modelRouter.resolve(requestedModelId, {
      allowDisabled: isAdmin,
      operation,
    });
    const policy = await repository.getCreditsPolicy();
    const estimatedInputTokens = estimateTokens(inputTextForEstimate);

    if (req.authUser && policy.billingEnabled && currentBalance !== null) {
      const estOutputTokens =
        operation === 'scan' ? 0 : Math.ceil(estimatedInputTokens * 0.8);
      const requiredCredits = calculateTokenCredits({
        operation,
        inputTokens: estimatedInputTokens,
        outputTokens: estOutputTokens,
        rates: runner.model,
        billingEnabled: true,
      });
      if (currentBalance < requiredCredits) {
        void reply.code(402).send({
          error: `积分不足：预计至少需要 ${requiredCredits} 积分，当前余额 ${currentBalance} 积分`,
          code: 'INSUFFICIENT_CREDITS',
          requiredCredits,
          balance: currentBalance,
        });
        return null;
      }
    }

    return {
      runner,
      billingEnabled: policy.billingEnabled,
      inputChars: inputTextForEstimate.length,
      estimatedInputTokens,
    };
  }

  async function settleSuccess(params: {
    requestId: string;
    req: FastifyRequest;
    model: DbModelRecord;
    operation: EngineOperation;
    billingEnabled: boolean;
    inputChars: number;
    outputText: string;
    estimatedInputTokens: number;
    upstreamUsage?: UpstreamUsage;
    queueWaitMs: number;
    elapsedMs: number;
  }): Promise<UsageBillingSummary> {
    const tokenSource = params.upstreamUsage ? 'upstream' : 'estimated';
    const inputTokens = params.upstreamUsage?.inputTokens ?? params.estimatedInputTokens;
    const outputTokens =
      params.upstreamUsage?.outputTokens ??
      (params.operation === 'scan' ? 0 : estimateTokens(params.outputText));
    const totalTokens = inputTokens + outputTokens;

    const creditsCharged =
      params.req.authUser && params.billingEnabled
        ? calculateTokenCredits({
            operation: params.operation,
            inputTokens,
            outputTokens,
            rates: params.model,
            billingEnabled: true,
          })
        : 0;

    let balanceAfter: number | null = null;
    try {
      const logId = await repository.recordCallLog({
        requestId: params.requestId,
        userId: params.req.authUser?.id ?? null,
        modelId: params.model.id,
        modelName: params.model.name,
        operation: params.operation,
        status: 'ok',
        httpStatus: 200,
        errorCode: null,
        inputChars: params.inputChars,
        outputChars: params.outputText.length,
        inputTokens,
        outputTokens,
        totalTokens,
        tokenSource,
        creditsCharged,
        queueWaitMs: params.queueWaitMs,
        elapsedMs: params.elapsedMs,
        upstreamVersion: null,
        clientIp: params.req.ip ?? null,
      });
      if (params.req.authUser && creditsCharged > 0) {
        const charged = await repository.chargeUsage(
          params.req.authUser.id,
          creditsCharged,
          String(logId),
          `${params.model.name} · ${params.operation} (${totalTokens} tokens)`,
        );
        balanceAfter = charged.balanceAfter;
      } else if (params.req.authUser) {
        const u = await repository.getUserById(params.req.authUser.id);
        balanceAfter = u?.creditBalance ?? null;
      }
    } catch (err) {
      app.log.warn(
        { err: err instanceof Error ? err.message : String(err), requestId: params.requestId },
        'Failed to record usage log or deduct credits',
      );
    }

    return {
      modelId: params.model.id,
      inputTokens,
      outputTokens,
      totalTokens,
      tokenSource,
      creditsCharged,
      balanceAfter,
    };
  }

  async function recordFailure(params: {
    requestId: string;
    req: FastifyRequest;
    model: DbModelRecord;
    operation: EngineOperation;
    inputChars: number;
    estimatedInputTokens: number;
    err: unknown;
    elapsedMs?: number;
  }): Promise<void> {
    const info = classifyError(params.err);
    const status = info.code === 'REQUEST_CANCELLED' ? 'cancelled' : 'error';
    try {
      await repository.recordCallLog({
        requestId: params.requestId,
        userId: params.req.authUser?.id ?? null,
        modelId: params.model.id,
        modelName: params.model.name,
        operation: params.operation,
        status,
        httpStatus: info.status,
        errorCode: info.code,
        inputChars: params.inputChars,
        outputChars: 0,
        inputTokens: params.estimatedInputTokens,
        outputTokens: 0,
        totalTokens: params.estimatedInputTokens,
        tokenSource: 'estimated',
        creditsCharged: 0,
        queueWaitMs: 0,
        elapsedMs: params.elapsedMs ?? 0,
        upstreamVersion: null,
        clientIp: params.req.ip ?? null,
      });
    } catch {
      // Do not mask primary request error
    }
  }

  app.get('/api/inkwash/health', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'scan', config.rateLimits.scanPerMin)) return;
    if (!requireInkwashSession(config, req, reply)) return;
    const actorId = ensureInkwashActor(config, req, reply);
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
        isAdmin = isAdminUser(req.authUser, config.adminUsers, dbUser?.role);
      }
      const runner = await modelRouter.resolve(requestedModelId, { allowDisabled: isAdmin });
      return await runner.client.health(asyncTrigger, actorId);
    } catch (err) {
      return handleError(err, reply);
    }
  });

  app.post('/api/inkwash/scan', async (req, reply) => {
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
    let prep: Awaited<ReturnType<typeof prepareExecution>>;
    try {
      prep = await prepareExecution(req, reply, 'scan', modelId, upstreamPayload.text);
    } catch (err) {
      return handleError(err, reply);
    }
    if (!prep) return;

    const activePrep = prep;
    const t0 = Date.now();
    try {
      const actorId = ensureInkwashActor(config, req, reply);
      const res = await withClientSignal(req, reply, (signal) =>
        activePrep.runner.client.scan(taskId, upstreamPayload, signal, { actorId }),
      );
      const billing = await settleSuccess({
        requestId: taskId,
        req,
        model: activePrep.runner.model,
        operation: 'scan',
        billingEnabled: activePrep.billingEnabled,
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
      await recordFailure({
        requestId: taskId,
        req,
        model: activePrep.runner.model,
        operation: 'scan',
        inputChars: activePrep.inputChars,
        estimatedInputTokens: activePrep.estimatedInputTokens,
        err,
        elapsedMs: Date.now() - t0,
      });
      return handleError(err, reply);
    }
  });

  app.post('/api/inkwash/jobs/rewrite', async (req, reply) => {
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
    let prep: Awaited<ReturnType<typeof prepareExecution>>;
    try {
      prep = await prepareExecution(req, reply, 'rewrite', modelId, upstreamPayload.text);
    } catch (err) {
      return handleError(err, reply);
    }
    if (!prep) return;

    const activePrep = prep;
    try {
      const authUserSnapshot = req.authUser;
      const clientIp = req.ip ?? null;
      const jobRef: { id: string } = { id: '' };
      const job = jobs.start(upstreamPayload, actorId, operationId, {
        upstream: activePrep.runner.client,
        queue: activePrep.runner.queue,
        modelId: activePrep.runner.model.id,
        onSettled: async (outcome) => {
          const reqId = jobRef.id || `job_${randomUUID()}`;
          if (outcome.status === 'completed') {
            const outputText = outcome.rewrittenText ?? '';
            const tokenSource = outcome.upstreamUsage ? 'upstream' : 'estimated';
            const inputTokens =
              outcome.upstreamUsage?.inputTokens ?? activePrep.estimatedInputTokens;
            const outputTokens =
              outcome.upstreamUsage?.outputTokens ?? estimateTokens(outputText);
            const totalTokens = inputTokens + outputTokens;
            const creditsCharged =
              authUserSnapshot && activePrep.billingEnabled
                ? calculateTokenCredits({
                    operation: 'rewrite',
                    inputTokens,
                    outputTokens,
                    rates: activePrep.runner.model,
                    billingEnabled: true,
                  })
                : 0;
            try {
              const logId = await repository.recordCallLog({
                requestId: reqId,
                userId: authUserSnapshot?.id ?? null,
                modelId: activePrep.runner.model.id,
                modelName: activePrep.runner.model.name,
                operation: 'rewrite',
                status: 'ok',
                httpStatus: 200,
                errorCode: null,
                inputChars: activePrep.inputChars,
                outputChars: outputText.length,
                inputTokens,
                outputTokens,
                totalTokens,
                tokenSource,
                creditsCharged,
                queueWaitMs: outcome.queueWaitMs,
                elapsedMs: outcome.elapsedMs,
                upstreamVersion: null,
                clientIp,
              });
              if (authUserSnapshot && creditsCharged > 0) {
                await repository.chargeUsage(
                  authUserSnapshot.id,
                  creditsCharged,
                  String(logId),
                  `${activePrep.runner.model.name} · rewrite (${totalTokens} tokens)`,
                );
              }
              jobs.updateJobBilling(reqId, {
                creditsCharged,
                inputTokens,
                outputTokens,
                tokenSource,
              });
            } catch (err) {
              app.log.warn(
                { err: err instanceof Error ? err.message : String(err), jobId: reqId },
                'Failed to settle rewrite job billing',
              );
            }
          } else {
            try {
              await repository.recordCallLog({
                requestId: reqId,
                userId: authUserSnapshot?.id ?? null,
                modelId: activePrep.runner.model.id,
                modelName: activePrep.runner.model.name,
                operation: 'rewrite',
                status: outcome.status === 'cancelled' ? 'cancelled' : 'error',
                httpStatus: outcome.httpStatus,
                errorCode: outcome.errorCode,
                inputChars: activePrep.inputChars,
                outputChars: 0,
                inputTokens: activePrep.estimatedInputTokens,
                outputTokens: 0,
                totalTokens: activePrep.estimatedInputTokens,
                tokenSource: 'estimated',
                creditsCharged: 0,
                queueWaitMs: outcome.queueWaitMs,
                elapsedMs: outcome.elapsedMs,
                upstreamVersion: null,
                clientIp,
              });
            } catch {
              // Non-fatal
            }
          }
        },
      });
      jobRef.id = job.jobId;
      return reply.code(202).send(job);
    } catch (err) {
      return handleError(err, reply);
    }
  });

  app.delete('/api/inkwash/jobs/by-op/:opId', async (req, reply) => {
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
    let prep: Awaited<ReturnType<typeof prepareExecution>>;
    try {
      prep = await prepareExecution(req, reply, 'surgical', modelId, upstreamPayload.text);
    } catch (err) {
      return handleError(err, reply);
    }
    if (!prep) return;

    const activePrep = prep;
    const t0 = Date.now();
    try {
      const actorId = ensureInkwashActor(config, req, reply);
      const res = await withClientSignal(req, reply, (signal) =>
        activePrep.runner.client.surgical(taskId, upstreamPayload, signal, { actorId }),
      );
      const outputText =
        typeof res.data.rewritten_text === 'string' ? res.data.rewritten_text : '';
      const billing = await settleSuccess({
        requestId: taskId,
        req,
        model: activePrep.runner.model,
        operation: 'surgical',
        billingEnabled: activePrep.billingEnabled,
        inputChars: activePrep.inputChars,
        outputText,
        estimatedInputTokens: activePrep.estimatedInputTokens,
        upstreamUsage: res.upstreamUsage,
        queueWaitMs: res.queueWaitMs,
        elapsedMs: res.elapsedMs,
      });
      return {
        ...res,
        billing,
      };
    } catch (err) {
      await recordFailure({
        requestId: taskId,
        req,
        model: activePrep.runner.model,
        operation: 'surgical',
        inputChars: activePrep.inputChars,
        estimatedInputTokens: activePrep.estimatedInputTokens,
        err,
        elapsedMs: Date.now() - t0,
      });
      return handleError(err, reply);
    }
  });

  app.post('/api/inkwash/surgical-batch', async (req, reply) => {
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
    const inputText = upstreamPayload.items.map((item) => item.text).join('\n\n');
    const taskId = `batch_${randomUUID()}`;
    let prep: Awaited<ReturnType<typeof prepareExecution>>;
    try {
      prep = await prepareExecution(req, reply, 'surgical-batch', modelId, inputText);
    } catch (err) {
      return handleError(err, reply);
    }
    if (!prep) return;

    const activePrep = prep;
    const t0 = Date.now();
    try {
      const actorId = ensureInkwashActor(config, req, reply);
      const res = await withClientSignal(req, reply, (signal) =>
        activePrep.runner.client.surgicalBatch(taskId, upstreamPayload, signal, { actorId }),
      );
      const outputText = res.data.results.map((r) => r.rewritten_text).join('\n\n');
      const billing = await settleSuccess({
        requestId: taskId,
        req,
        model: activePrep.runner.model,
        operation: 'surgical-batch',
        billingEnabled: activePrep.billingEnabled,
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
      await recordFailure({
        requestId: taskId,
        req,
        model: activePrep.runner.model,
        operation: 'surgical-batch',
        inputChars: activePrep.inputChars,
        estimatedInputTokens: activePrep.estimatedInputTokens,
        err,
        elapsedMs: Date.now() - t0,
      });
      return handleError(err, reply);
    }
  });
}
