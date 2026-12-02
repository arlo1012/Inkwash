import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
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
import { isAdminUser, isLocalDevAuthBypass } from '../config.js';
import { RepositoryError, type DbModelRecord, type GatewayRepository } from '../db/repository.js';
import { getInkwashActor, ensureInkwashActor } from '../inkwash/actor.js';
import type { RewriteJobManager } from '../inkwash/jobs.js';
import type { ModelRouter, ResolvedModelRunner } from '../inkwash/model-router.js';
import { TaskCancelledError, TaskQueueFullError } from '../inkwash/task-queue.js';
import { UpstreamError, type UpstreamUsage } from '../inkwash/upstream.js';
import type { RuntimeConfigManager } from '../runtime-config.js';
import {
  enforceRateLimit,
  requireInkwashSession,
  resolveActiveDbUser,
  type SlidingWindowLimiter,
} from '../security/middleware.js';
import type { SensitiveWordCache } from '../security/sensitive-words.js';

const OPERATION_ID = /^[A-Za-z0-9_-]{8,64}$/;

const SensitiveCheckBodySchema = z.object({
  text: z.string().min(1).max(60000),
});

interface PreparedTextEnvelope {
  sensitiveText: string;
  estimateText: string;
  inputChars: number;
}

function buildTextEnvelope(
  primarySegments: readonly string[],
  contextSegments: readonly string[] = [],
  auditOnlySegments: readonly string[] = [],
): PreparedTextEnvelope {
  const nonEmptyContext = contextSegments.filter((seg) => seg.length > 0);
  const nonEmptyAuditOnly = auditOnlySegments.filter((seg) => seg.length > 0);
  const billedSegments = [...nonEmptyContext, ...primarySegments];
  const estimateText = billedSegments.join('\n\n');
  return {
    sensitiveText: [...billedSegments, ...nonEmptyAuditOnly].join('\n\uFFFC\n'),
    estimateText,
    inputChars: estimateText.length,
  };
}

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
  runtimeConfig: RuntimeConfigManager,
  limiter: SlidingWindowLimiter,
  modelRouter: ModelRouter,
  jobs: RewriteJobManager,
  repository: GatewayRepository,
  sensitiveWordCache: SensitiveWordCache,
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
    envelope: PreparedTextEnvelope,
    reservationId: string,
  ): Promise<{
    runner: ResolvedModelRunner;
    billingEnabled: boolean;
    reservedCredits: number;
    inputChars: number;
    estimatedInputTokens: number;
  } | null> {
    let isAdmin = false;
    if (req.authUser) {
      const config = runtimeConfig.current();
      const allowLocalDev = isLocalDevAuthBypass(config);
      const userRecord = await resolveActiveDbUser(repository, req.authUser);
      if (userRecord.status === 'disabled') {
        void reply.code(403).send({
          error: '当前账号已被禁用，请联系管理员',
          code: 'ACCOUNT_DISABLED',
        });
        return null;
      }
      isAdmin = isAdminUser(req.authUser, config.adminUsers, userRecord.role, allowLocalDev);
    }

    await sensitiveWordCache.ensureFresh();
    const swPolicy = sensitiveWordCache.getPolicy();
    const shouldEnforceSensitive =
      swPolicy.enabled &&
      (operation === 'scan' ? swPolicy.enforceOnScan : swPolicy.enforceOnRewrite);
    if (shouldEnforceSensitive) {
      const swResult = sensitiveWordCache.check(envelope.sensitiveText, { maxMatches: 10 });
      if (swResult.blocked) {
        const blockMatches = swResult.matches.filter((m) => m.severity === 'block');
        const previewSource = blockMatches.length > 0 ? blockMatches : swResult.matches;
        const preview = previewSource
          .slice(0, 3)
          .map((m) => m.word)
          .join('」「');
        void reply.code(422).send({
          error: `正文命中敏感词拦截规则（共 ${swResult.totalHits} 处，含「${preview}」），请修改后重试`,
          code: 'SENSITIVE_WORD_BLOCKED',
          matches: swResult.matches,
        });
        return null;
      }
    }

    const runner = await modelRouter.resolve(requestedModelId, {
      allowDisabled: isAdmin,
      operation,
    });
    const policy = await repository.getCreditsPolicy();
    if (policy.billingEnabled && !req.authUser) {
      void reply.code(401).send({
        error: '请先登录后再使用此服务',
        code: 'AUTH_REQUIRED',
      });
      return null;
    }

    const estimatedInputTokens = estimateTokens(envelope.estimateText);
    let reservedCredits = 0;

    if (req.authUser && policy.billingEnabled) {
      const estOutputTokens = operation === 'scan' ? 0 : Math.ceil(estimatedInputTokens * 0.8);
      const requiredCredits = calculateTokenCredits({
        operation,
        inputTokens: estimatedInputTokens,
        outputTokens: estOutputTokens,
        rates: runner.model,
        billingEnabled: true,
      });
      if (requiredCredits > 0) {
        try {
          const reserved = await repository.reserveCredits(
            req.authUser.id,
            requiredCredits,
            reservationId,
            `${runner.model.name} · ${operation} 预占`,
          );
          reservedCredits = reserved.reserved;
        } catch (err) {
          if (err instanceof RepositoryError && err.code === 'INSUFFICIENT_CREDITS') {
            void reply.code(402).send({
              error: err.message,
              code: err.code,
              ...(err.details ?? {}),
            });
            return null;
          }
          if (err instanceof RepositoryError && err.code === 'ACCOUNT_DISABLED') {
            void reply.code(403).send({
              error: err.message,
              code: err.code,
            });
            return null;
          }
          throw err;
        }
      }
    }

    return {
      runner,
      billingEnabled: policy.billingEnabled,
      reservedCredits,
      inputChars: envelope.inputChars,
      estimatedInputTokens,
    };
  }

  async function settleSuccess(params: {
    requestId: string;
    userId: string | null;
    clientIp: string | null;
    model: DbModelRecord;
    operation: EngineOperation;
    billingEnabled: boolean;
    reservedCredits: number;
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

    const desiredCredits =
      params.userId && params.billingEnabled
        ? calculateTokenCredits({
            operation: params.operation,
            inputTokens,
            outputTokens,
            rates: params.model,
            billingEnabled: true,
          })
        : 0;

    let creditsCharged = desiredCredits;
    let balanceAfter: number | null = null;
    try {
      const settled = await repository.settleReservedCall(
        {
          requestId: params.requestId,
          userId: params.userId,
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
          creditsCharged: desiredCredits,
          queueWaitMs: params.queueWaitMs,
          elapsedMs: params.elapsedMs,
          upstreamVersion: null,
          clientIp: params.clientIp,
        },
        params.userId && (params.reservedCredits > 0 || desiredCredits > 0)
          ? {
              userId: params.userId,
              reservedCredits: params.reservedCredits,
              desiredCredits,
              note: `${params.model.name} · ${params.operation} (${totalTokens} tokens)`,
            }
          : undefined,
      );
      creditsCharged = settled.creditsCharged;
      balanceAfter = settled.balanceAfter;
      if (params.userId && balanceAfter === null) {
        const u = await repository.getUserById(params.userId);
        balanceAfter = u?.creditBalance ?? null;
      }
    } catch (err) {
      app.log.warn(
        { err: err instanceof Error ? err.message : String(err), requestId: params.requestId },
        'Failed to record usage log or settle reserved credits',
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
    userId: string | null;
    clientIp: string | null;
    model: DbModelRecord;
    operation: EngineOperation;
    reservedCredits: number;
    inputChars: number;
    estimatedInputTokens: number;
    err?: unknown;
    httpStatus?: number;
    errorCode?: string | null;
    queueWaitMs?: number;
    elapsedMs?: number;
  }): Promise<void> {
    const info = params.err
      ? classifyError(params.err)
      : {
          status: params.httpStatus ?? 500,
          code: params.errorCode ?? 'JOB_FAILED',
          message: '',
        };
    const status = info.code === 'REQUEST_CANCELLED' ? 'cancelled' : 'error';
    try {
      await repository.settleReservedCall(
        {
          requestId: params.requestId,
          userId: params.userId,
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
          queueWaitMs: params.queueWaitMs ?? 0,
          elapsedMs: params.elapsedMs ?? 0,
          upstreamVersion: null,
          clientIp: params.clientIp,
        },
        params.userId && params.reservedCredits > 0
          ? {
              userId: params.userId,
              reservedCredits: params.reservedCredits,
              desiredCredits: 0,
              note: `${params.model.name} · ${params.operation} 退回预占`,
            }
          : undefined,
      );
    } catch {
      // Do not mask primary request error
    }
  }

  app.get('/api/inkwash/health', async (req, reply) => {
    const config = runtimeConfig.current();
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
      return await runner.client.health(asyncTrigger, actorId);
    } catch (err) {
      return handleError(err, reply);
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
      return handleError(err, reply);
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
    let prep: Awaited<ReturnType<typeof prepareExecution>>;
    try {
      prep = await prepareExecution(req, reply, 'scan', modelId, envelope, taskId);
    } catch (err) {
      return handleError(err, reply);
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
      const billing = await settleSuccess({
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
      await recordFailure({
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
      return handleError(err, reply);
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
    let prep: Awaited<ReturnType<typeof prepareExecution>>;
    try {
      prep = await prepareExecution(req, reply, 'rewrite', modelId, envelope, reservationId);
    } catch (err) {
      return handleError(err, reply);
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
            const billing = await settleSuccess({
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
            await recordFailure({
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
        await recordFailure({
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
      return handleError(err, reply);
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
    let prep: Awaited<ReturnType<typeof prepareExecution>>;
    try {
      prep = await prepareExecution(req, reply, 'surgical', modelId, envelope, taskId);
    } catch (err) {
      return handleError(err, reply);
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
      const billing = await settleSuccess({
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
      await recordFailure({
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
      return handleError(err, reply);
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
    let prep: Awaited<ReturnType<typeof prepareExecution>>;
    try {
      prep = await prepareExecution(req, reply, 'surgical-batch', modelId, envelope, taskId);
    } catch (err) {
      return handleError(err, reply);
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
      const billing = await settleSuccess({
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
      await recordFailure({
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
      return handleError(err, reply);
    }
  });
}
