import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { EditTraceCreatePayloadSchema } from '@inkwash/core';
import { isAdminUser, isLocalDevAuthBypass } from '../config.js';
import type { GatewayRepository } from '../db/repository.js';
import type { RuntimeConfigManager } from '../runtime-config.js';
import {
  enforceRateLimit,
  resolveActiveDbUser,
  type SlidingWindowLimiter,
} from '../security/middleware.js';

const MAX_TRACE_BODY_BYTES = 6 * 1024 * 1024;

export function registerTraceRoutes(
  app: FastifyInstance,
  runtimeConfig: RuntimeConfigManager,
  limiter: SlidingWindowLimiter,
  repository: GatewayRepository,
): void {
  app.post('/api/traces', { bodyLimit: MAX_TRACE_BODY_BYTES }, async (req, reply) => {
    if (!enforceRateLimit(limiter, req, reply, 'trace-upload', 20)) return;
    const config = runtimeConfig.current();
    const mode = config.traceUploadMode;

    if (mode === 'off') {
      return reply.code(403).send({
        error: '改造记录手动上传开关已关闭',
        code: 'TRACE_UPLOAD_DISABLED',
      });
    }

    if (req.authMethod === 'api_key') {
      return reply.code(403).send({
        error: 'API 密钥不支持上传改造记录，请在网页工作台操作',
        code: 'API_KEY_SCOPE_DENIED',
      });
    }

    const allowLocalDev = isLocalDevAuthBypass(config);
    let isAdmin = false;
    let userId: string | null = null;

    if (req.authUser) {
      const dbUser = await resolveActiveDbUser(repository, req.authUser);
      if (dbUser.status === 'disabled') {
        return reply.code(403).send({ error: '当前账号已被禁用', code: 'ACCOUNT_DISABLED' });
      }
      userId = dbUser.id;
      isAdmin = isAdminUser(req.authUser, config.adminUsers, dbUser.role, allowLocalDev);
    }

    if (mode === 'admin_only') {
      if (!req.authUser) {
        return reply.code(401).send({ error: '请先登录管理员账号', code: 'AUTH_REQUIRED' });
      }
      if (!isAdmin) {
        return reply.code(403).send({
          error: '当前改造记录上传仅对管理员开放',
          code: 'ADMIN_REQUIRED',
        });
      }
    } else if (config.authRequired && !req.authUser) {
      return reply.code(401).send({ error: '请先登录后再上传记录', code: 'AUTH_REQUIRED' });
    }

    const parsed = EditTraceCreatePayloadSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: parsed.error.issues[0]?.message ?? '改造记录格式无效',
        code: 'VALIDATION_ERROR',
      });
    }

    const serialized = JSON.stringify(parsed.data);
    const payloadBytes = Buffer.byteLength(serialized, 'utf8');
    if (payloadBytes > MAX_TRACE_BODY_BYTES) {
      return reply.code(413).send({
        error: '单条改造记录体积超过 6 MB 限制，请尝试关闭侧分支或对话轨迹后重试',
        code: 'PAYLOAD_TOO_LARGE',
      });
    }

    const id = `tr_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
    try {
      const created = await repository.createEditTrace({
        id,
        userId,
        payload: parsed.data,
        payloadBytes,
      });

      if (config.traceExportDir) {
        try {
          await mkdir(config.traceExportDir, { recursive: true });
          const stamp = created.createdAt.replace(/[:.]/g, '-');
          const filePath = path.join(config.traceExportDir, `${stamp}_${id}.json`);
          await writeFile(
            filePath,
            JSON.stringify({ ...created, payload: parsed.data }, null, 2),
            'utf8',
          );
        } catch (fsErr) {
          app.log.warn({ err: fsErr, id }, 'Failed to mirror edit trace to TRACE_EXPORT_DIR');
        }
      }

      return reply.code(201).send({
        id: created.id,
        createdAt: created.createdAt,
        payloadBytes: created.payloadBytes,
      });
    } catch (err) {
      app.log.error({ err }, 'Failed to persist edit trace');
      return reply.code(500).send({
        error: '保存改造记录失败，请稍后重试',
        code: 'INTERNAL_ERROR',
      });
    }
  });
}
