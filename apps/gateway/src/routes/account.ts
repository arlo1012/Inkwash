import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { isEnvAdminUser, type GatewayConfig } from '../config.js';
import { RepositoryError, type GatewayRepository } from '../db/repository.js';
import { enforceRateLimit, type SlidingWindowLimiter } from '../security/middleware.js';

const PagingQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(30),
  offset: z.coerce.number().int().min(0).max(100000).default(0),
});

export function registerAccountRoutes(
  app: FastifyInstance,
  config: GatewayConfig,
  limiter: SlidingWindowLimiter,
  repository: GatewayRepository,
): void {
  const requireSignedIn = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.authUser) {
      void reply.code(401).send({ error: '请先登录后再操作', code: 'AUTH_REQUIRED' });
      return null;
    }
    const user = await repository.ensureUser(
      req.authUser,
      isEnvAdminUser(req.authUser, config.adminUsers),
    );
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

  app.post('/api/account/checkin', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'checkin', 20)) return;
    const user = await requireSignedIn(req, reply);
    if (!user) return;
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
    const q = PagingQuerySchema.safeParse(req.query);
    const { limit, offset } = q.success ? q.data : { limit: 30, offset: 0 };
    return repository.listLedger(user.id, limit, offset);
  });

  app.get('/api/account/logs', async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'account', 60)) return;
    const user = await requireSignedIn(req, reply);
    if (!user) return;
    const q = PagingQuerySchema.safeParse(req.query);
    const { limit, offset } = q.success ? q.data : { limit: 30, offset: 0 };
    return repository.listCallLogs({ userId: user.id, limit, offset });
  });
}
