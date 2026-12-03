import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { CallLogStatusSchema, CreditLedgerKindSchema, EngineOperationSchema } from '@inkwash/core';
import { RepositoryError, type GatewayRepository } from '../db/repository.js';
import type { RuntimeConfigManager } from '../runtime-config.js';
import {
  enforceRateLimit,
  resolveActiveDbUser,
  type SlidingWindowLimiter,
} from '../security/middleware.js';
import { buildExpectedTurnstileHostnames, verifyTurnstileToken } from '../security/turnstile.js';

const LedgerQuerySchema = z.object({
  kind: CreditLedgerKindSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  offset: z.coerce.number().int().min(0).max(100000).default(0),
});

const AccountLogsQuerySchema = z.object({
  modelId: z.string().max(64).optional(),
  operation: EngineOperationSchema.optional(),
  status: CallLogStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  offset: z.coerce.number().int().min(0).max(100000).default(0),
});

const CheckinBodySchema = z
  .object({
    turnstileToken: z.string().max(2048).optional(),
  })
  .optional()
  .default({});

export function registerAccountRoutes(
  app: FastifyInstance,
  runtimeConfig: RuntimeConfigManager,
  limiter: SlidingWindowLimiter,
  repository: GatewayRepository,
  turnstileFetch?: typeof fetch,
): void {
  const requireSignedIn = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.authUser) {
      void reply.code(401).send({ error: '请先登录后再操作', code: 'AUTH_REQUIRED' });
      return null;
    }
    const user = await resolveActiveDbUser(repository, req.authUser);
    if (user.status === 'disabled') {
      void reply.code(403).send({ error: '当前账号已被禁用', code: 'ACCOUNT_DISABLED' });
      return null;
    }
    return user;
  };

  app.get('/api/account/summary', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'account', 60)) return;
    const user = await requireSignedIn(req, reply);
    if (!user) return;
    const summary = await repository.getAccountSummary(user.id);
    if (!summary) return reply.code(404).send({ error: '用户不存在', code: 'USER_NOT_FOUND' });
    return summary;
  });

  app.get('/api/account/overview', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'account', 60)) return;
    const user = await requireSignedIn(req, reply);
    if (!user) return;
    const overview = await repository.getAccountOverview(user.id);
    if (!overview) return reply.code(404).send({ error: '用户不存在', code: 'USER_NOT_FOUND' });
    return overview;
  });

  app.post('/api/account/checkin', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'checkin', 20)) return;
    const user = await requireSignedIn(req, reply);
    if (!user) return;
    const config = runtimeConfig.current();
    if (config.turnstile.enabled && config.turnstile.protectCheckin) {
      const parsedBody = CheckinBodySchema.safeParse(req.body ?? {});
      const token = parsedBody.success ? (parsedBody.data.turnstileToken?.trim() ?? '') : '';
      if (!token) {
        return reply
          .code(400)
          .send({ error: '请先完成人机验证后再签到', code: 'TURNSTILE_REQUIRED' });
      }
      const verifyRes = await verifyTurnstileToken({
        secretKey: config.turnstile.secretKey,
        token,
        remoteIp: req.ip,
        expectedHostnames: buildExpectedTurnstileHostnames(config),
        expectedAction: 'checkin',
        fetchImpl: turnstileFetch,
      });
      if (!verifyRes.ok) {
        app.log.warn(
          { errorCodes: verifyRes.errorCodes, requestId: req.id },
          'Turnstile checkin check rejected',
        );
        return reply.code(403).send({ error: '人机验证未通过，请重试', code: 'TURNSTILE_FAILED' });
      }
    }
    try {
      return await repository.performDailyCheckin(user.id);
    } catch (err) {
      if (err instanceof RepositoryError) {
        return reply.code(err.status).send({ error: err.message, code: err.code });
      }
      throw err;
    }
  });

  app.get('/api/account/ledger', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'account', 60)) return;
    const user = await requireSignedIn(req, reply);
    if (!user) return;
    const q = LedgerQuerySchema.safeParse(req.query);
    if (!q.success) {
      return reply.code(400).send({ error: '流水筛选参数无效', code: 'VALIDATION_ERROR' });
    }
    return repository.listLedger(user.id, q.data.limit, q.data.offset, q.data.kind);
  });

  app.get('/api/account/logs', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'account', 60)) return;
    const user = await requireSignedIn(req, reply);
    if (!user) return;
    const q = AccountLogsQuerySchema.safeParse(req.query);
    if (!q.success) {
      return reply.code(400).send({ error: '日志筛选参数无效', code: 'VALIDATION_ERROR' });
    }
    return repository.listCallLogs({ ...q.data, userId: user.id });
  });
}
