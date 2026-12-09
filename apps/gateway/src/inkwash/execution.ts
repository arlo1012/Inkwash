import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  calculateTokenCredits,
  estimateTokens,
  type EngineOperation,
  type UsageBillingSummary,
} from '@inkwash/core';
import { isAdminUser, isLocalDevAuthBypass } from '../config.js';
import { RepositoryError, type DbModelRecord, type GatewayRepository } from '../db/repository.js';
import type { RuntimeConfigManager } from '../runtime-config.js';
import { resolveActiveDbUser } from '../security/middleware.js';
import type { SensitiveWordCache } from '../security/sensitive-words.js';
import { ensureInkwashActor } from './actor.js';
import { EngineHealthLockError } from './health-coordinator.js';
import type { ModelRouter, ResolvedModelRunner } from './model-router.js';
import { TaskCancelledError, TaskQueueFullError } from './task-queue.js';
import { UpstreamError, type UpstreamUsage } from './upstream.js';

export interface PreparedTextEnvelope {
  sensitiveText: string;
  estimateText: string;
  inputChars: number;
}

export function buildTextEnvelope(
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

export function classifyEngineError(err: unknown): {
  status: number;
  code: string;
  message: string;
  extra?: Record<string, unknown>;
} {
  if (err instanceof EngineHealthLockError) {
    return {
      status: err.status,
      code: err.code,
      message: err.message,
      extra: { state: err.state, retryAfterMs: err.retryAfterMs },
    };
  }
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

export interface EngineExecutionContext {
  app: FastifyInstance;
  runtimeConfig: RuntimeConfigManager;
  modelRouter: ModelRouter;
  repository: GatewayRepository;
  sensitiveWordCache: SensitiveWordCache;
}

export interface PreparedExecution {
  runner: ResolvedModelRunner;
  billingEnabled: boolean;
  reservedCredits: number;
  reservationId: string;
  inputChars: number;
  estimatedInputTokens: number;
}

export function handleEngineError(
  app: FastifyInstance,
  err: unknown,
  reply: FastifyReply,
): FastifyReply {
  const info = classifyEngineError(err);
  if (info.status >= 500 && info.code === 'INTERNAL_ERROR') {
    app.log.error({ err }, 'Unhandled Inkwash engine route error');
  }
  return reply.code(info.status).send({
    error: info.message,
    code: info.code,
    ...(info.extra ?? {}),
  });
}

export async function prepareEngineExecution(
  ctx: EngineExecutionContext,
  req: FastifyRequest,
  reply: FastifyReply,
  operation: EngineOperation,
  requestedModelId: string | undefined,
  envelope: PreparedTextEnvelope,
  reservationId: string,
): Promise<PreparedExecution | null> {
  const config = ctx.runtimeConfig.current();
  const [userRecord, , policy] = await Promise.all([
    req.authUser ? resolveActiveDbUser(ctx.repository, req.authUser) : Promise.resolve(null),
    ctx.sensitiveWordCache.ensureFresh(),
    ctx.repository.getCreditsPolicy(),
  ]);

  let isAdmin = false;
  if (req.authUser && userRecord) {
    if (userRecord.status === 'disabled') {
      void reply.code(403).send({
        error: '当前账号已被禁用，请联系管理员',
        code: 'ACCOUNT_DISABLED',
      });
      return null;
    }
    isAdmin = isAdminUser(
      req.authUser,
      config.adminUsers,
      userRecord.role,
      isLocalDevAuthBypass(config),
    );
  }

  const swPolicy = ctx.sensitiveWordCache.getPolicy();
  const shouldEnforceSensitive =
    swPolicy.enabled && (operation === 'scan' ? swPolicy.enforceOnScan : swPolicy.enforceOnRewrite);
  if (shouldEnforceSensitive) {
    const swResult = ctx.sensitiveWordCache.check(envelope.sensitiveText, { maxMatches: 10 });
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

  const runner = await ctx.modelRouter.resolve(requestedModelId, {
    allowDisabled: isAdmin,
    operation,
  });
  if (policy.billingEnabled && !req.authUser) {
    void reply.code(401).send({
      error: '请先登录后再使用此服务',
      code: 'AUTH_REQUIRED',
    });
    return null;
  }

  // Enforce global per-model health/warmup/cooldown lock BEFORE reserving credits or queueing.
  ctx.modelRouter.healthCoordinator.assertReadyForInference(runner.model, runner.client);

  const estimatedInputTokens = estimateTokens(envelope.estimateText);
  let reservedCredits = 0;

  const opTimeoutMs =
    operation === 'scan'
      ? runner.model.scanTimeoutMs
      : operation === 'rewrite'
        ? runner.model.rewriteTimeoutMs
        : runner.model.surgicalTimeoutMs;
  const reservationTtlMs = Math.max(30 * 60_000, opTimeoutMs * 3 + 5 * 60_000);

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
        const reserved = await ctx.repository.reserveCredits(
          req.authUser.id,
          requiredCredits,
          reservationId,
          `${runner.model.name} · ${operation} 预占`,
          reservationTtlMs,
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
    reservationId,
    inputChars: envelope.inputChars,
    estimatedInputTokens,
  };
}

export async function settleEngineSuccess(
  ctx: EngineExecutionContext,
  params: {
    requestId: string;
    reservationId?: string;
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
  },
): Promise<UsageBillingSummary> {
  ctx.modelRouter.healthCoordinator.recordActivity(params.model);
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

  let actualCharged = desiredCredits;
  let balanceAfter: number | null = null;
  try {
    const settled = await ctx.repository.settleReservedCall(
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
            reservationId: params.reservationId ?? params.requestId,
          }
        : undefined,
    );
    actualCharged = settled.creditsCharged;
    balanceAfter = settled.balanceAfter;
  } catch (err) {
    ctx.app.log.warn(
      { err, requestId: params.requestId },
      'Failed to record billing/call log settlement',
    );
  }

  return {
    modelId: params.model.id,
    inputTokens,
    outputTokens,
    totalTokens,
    tokenSource,
    creditsCharged: actualCharged,
    balanceAfter,
  };
}

export async function recordEngineFailure(
  ctx: EngineExecutionContext,
  params: {
    requestId: string;
    reservationId?: string;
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
  },
): Promise<void> {
  const info = params.err ? classifyEngineError(params.err) : null;
  const httpStatus = params.httpStatus ?? info?.status ?? 500;
  const errorCode = params.errorCode !== undefined ? params.errorCode : (info?.code ?? 'ERROR');
  const status = httpStatus === 499 || errorCode === 'SERVER_SHUTDOWN' ? 'cancelled' : 'error';
  try {
    await ctx.repository.settleReservedCall(
      {
        requestId: params.requestId,
        userId: params.userId,
        modelId: params.model.id,
        modelName: params.model.name,
        operation: params.operation,
        status,
        httpStatus,
        errorCode,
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
            reservationId: params.reservationId ?? params.requestId,
          }
        : undefined,
    );
  } catch {
    // Do not mask primary request error
  }
}

export interface SyncEngineCallResult<TData> {
  data: TData;
  elapsedMs: number;
  queueWaitMs: number;
  upstreamUsage?: UpstreamUsage;
}

export async function resolveHealthAccess(
  ctx: EngineExecutionContext,
  req: FastifyRequest,
  reply: FastifyReply,
): Promise<{ isAdmin: boolean } | null> {
  if (!req.authUser) return { isAdmin: false };
  const config = ctx.runtimeConfig.current();
  const dbUser = await ctx.repository.getUserById(req.authUser.id);
  if (dbUser?.status === 'disabled') {
    void reply.code(403).send({
      error: '当前账号已被禁用，请联系管理员',
      code: 'ACCOUNT_DISABLED',
    });
    return null;
  }
  return {
    isAdmin: isAdminUser(
      req.authUser,
      config.adminUsers,
      dbUser?.role,
      isLocalDevAuthBypass(config),
    ),
  };
}

export async function runSyncEngineOperation<TData, TResponse>(
  ctx: EngineExecutionContext,
  req: FastifyRequest,
  reply: FastifyReply,
  options: {
    operation: EngineOperation;
    taskId: string;
    requestedModelId: string | undefined;
    envelope: PreparedTextEnvelope;
    execute: (params: {
      runner: ResolvedModelRunner;
      signal: AbortSignal;
      actorId: string;
    }) => Promise<SyncEngineCallResult<TData>>;
    extractOutputText: (data: TData) => string;
    formatResponse: (res: SyncEngineCallResult<TData>, billing: UsageBillingSummary) => TResponse;
  },
): Promise<TResponse | FastifyReply | undefined> {
  let prep: PreparedExecution | null;
  try {
    prep = await prepareEngineExecution(
      ctx,
      req,
      reply,
      options.operation,
      options.requestedModelId,
      options.envelope,
      options.taskId,
    );
  } catch (err) {
    return handleEngineError(ctx.app, err, reply);
  }
  if (!prep) return undefined;

  const activePrep = prep;
  const userId = req.authUser?.id ?? null;
  const clientIp = req.ip ?? null;
  const t0 = Date.now();
  try {
    const actorId = ensureInkwashActor(ctx.runtimeConfig.current(), req, reply);
    const res = await withClientSignal(req, reply, (signal) =>
      options.execute({ runner: activePrep.runner, signal, actorId }),
    );
    const billing = await settleEngineSuccess(ctx, {
      requestId: options.taskId,
      userId,
      clientIp,
      model: activePrep.runner.model,
      operation: options.operation,
      billingEnabled: activePrep.billingEnabled,
      reservedCredits: activePrep.reservedCredits,
      inputChars: activePrep.inputChars,
      outputText: options.extractOutputText(res.data),
      estimatedInputTokens: activePrep.estimatedInputTokens,
      upstreamUsage: res.upstreamUsage,
      queueWaitMs: res.queueWaitMs,
      elapsedMs: res.elapsedMs,
    });
    return options.formatResponse(res, billing);
  } catch (err) {
    await recordEngineFailure(ctx, {
      requestId: options.taskId,
      userId,
      clientIp,
      model: activePrep.runner.model,
      operation: options.operation,
      reservedCredits: activePrep.reservedCredits,
      inputChars: activePrep.inputChars,
      estimatedInputTokens: activePrep.estimatedInputTokens,
      err,
      elapsedMs: Date.now() - t0,
    });
    return handleEngineError(ctx.app, err, reply);
  }
}
