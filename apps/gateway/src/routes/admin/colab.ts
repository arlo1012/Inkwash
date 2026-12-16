import { readFileSync } from 'node:fs';
import type { FastifyReply, FastifyRequest } from 'fastify';
import {
  AdminColabStartBodySchema,
  AdminColabStatusSchema,
  AdminColabStopBodySchema,
  type AdminColabStatus,
} from '@inkwash/core';

interface AdminRouteRegistrar {
  (
    method: 'get' | 'post' | 'put' | 'patch' | 'delete',
    path: string,
    rateLimit: number,
    handler: (req: FastifyRequest, reply: FastifyReply, admin: { id: string }) => Promise<unknown>,
  ): void;
}

function resolveColabControlConfig(): { url: string; token: string } | null {
  const url = (process.env.COLAB_CONTROL_URL ?? '').trim().replace(/\/+$/, '');
  if (!url) return null;
  let token = (process.env.COLAB_CONTROL_TOKEN ?? '').trim();
  const tokenFile = (process.env.COLAB_CONTROL_TOKEN_FILE ?? '').trim();
  if (!token && tokenFile) {
    try {
      token = readFileSync(tokenFile, 'utf-8').trim();
    } catch {
      return null;
    }
  }
  if (!token) return null;
  return { url, token };
}

async function callControlProxy(
  cfg: { url: string; token: string },
  method: 'GET' | 'POST',
  path: string,
  timeoutMs: number,
  body?: unknown,
): Promise<{ status: number; data: unknown }> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(`${cfg.url}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: ac.signal,
    });
    const text = await res.text();
    let parsed: unknown = {};
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = { error: text.slice(0, 200) || `HTTP ${res.status}`, code: 'UPSTREAM_INVALID_JSON' };
    }
    return { status: res.status, data: parsed };
  } catch (err) {
    const isTimeout = err instanceof Error && err.name === 'AbortError';
    return {
      status: 502,
      data: {
        error: isTimeout ? '宿主机 Colab 控制代理响应超时，请稍后刷新' : '无法连接宿主机 Colab 控制代理，请检查 systemd 服务状态',
        code: isTimeout ? 'COLAB_CONTROL_TIMEOUT' : 'COLAB_CONTROL_UNREACHABLE',
      },
    };
  } finally {
    clearTimeout(timer);
  }
}

export function registerAdminColabRoutes(adminRoute: AdminRouteRegistrar): void {
  const unconfigured = (): AdminColabStatus => ({
    configured: false,
    profiles: [],
    recipes: [],
    active: null,
  });

  adminRoute('get', '/api/admin/colab/status', 30, async (req, reply) => {
    const cfg = resolveColabControlConfig();
    if (!cfg) return unconfigured();
    const q = req.query as { refresh?: string };
    const refresh = q.refresh === '1' || q.refresh === 'true' ? '1' : '0';
    const res = await callControlProxy(cfg, 'GET', `/status?refresh=${refresh}`, 45_000);
    if (res.status >= 400) {
      return reply.code(res.status).send(res.data);
    }
    const parsed = AdminColabStatusSchema.safeParse({ configured: true, ...(res.data as Record<string, unknown>) });
    if (!parsed.success) {
      return reply.code(502).send({ error: 'Colab 控制代理返回格式异常', code: 'COLAB_CONTROL_BAD_PAYLOAD' });
    }
    return parsed.data;
  });

  adminRoute('post', '/api/admin/colab/start', 10, async (req, reply) => {
    const cfg = resolveColabControlConfig();
    if (!cfg) {
      return reply.code(503).send({ error: '当前环境未配置宿主机 Colab 控制代理', code: 'COLAB_CONTROL_UNCONFIGURED' });
    }
    const parsedBody = AdminColabStartBodySchema.safeParse(req.body ?? {});
    if (!parsedBody.success) {
      return reply
        .code(400)
        .send({ error: parsedBody.error.issues[0]?.message ?? '启动参数无效', code: 'VALIDATION_ERROR' });
    }
    const res = await callControlProxy(cfg, 'POST', '/start', 20_000, parsedBody.data);
    if (res.status >= 400) {
      return reply.code(res.status).send(res.data);
    }
    const parsed = AdminColabStatusSchema.safeParse({ configured: true, ...(res.data as Record<string, unknown>) });
    if (!parsed.success) {
      return reply.code(502).send({ error: 'Colab 控制代理返回格式异常', code: 'COLAB_CONTROL_BAD_PAYLOAD' });
    }
    return parsed.data;
  });

  adminRoute('post', '/api/admin/colab/stop', 10, async (req, reply) => {
    const cfg = resolveColabControlConfig();
    if (!cfg) {
      return reply.code(503).send({ error: '当前环境未配置宿主机 Colab 控制代理', code: 'COLAB_CONTROL_UNCONFIGURED' });
    }
    const parsedBody = AdminColabStopBodySchema.safeParse(req.body ?? {});
    if (!parsedBody.success) {
      return reply
        .code(400)
        .send({ error: parsedBody.error.issues[0]?.message ?? '停止参数无效', code: 'VALIDATION_ERROR' });
    }
    const res = await callControlProxy(cfg, 'POST', '/stop', 45_000, parsedBody.data);
    if (res.status >= 400) {
      return reply.code(res.status).send(res.data);
    }
    const parsed = AdminColabStatusSchema.safeParse({ configured: true, ...(res.data as Record<string, unknown>) });
    if (!parsed.success) {
      return reply.code(502).send({ error: 'Colab 控制代理返回格式异常', code: 'COLAB_CONTROL_BAD_PAYLOAD' });
    }
    return parsed.data;
  });
}
