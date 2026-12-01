import { randomUUID } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { GatewayConfig } from '../config.js';
import { signToken, verifyToken } from '../security/session.js';

const AnonymousActorSchema = z.object({
  kind: z.literal('inkwash-anonymous-actor'),
  id: z.string().uuid(),
  exp: z.number().int(),
});

function cookieName(config: GatewayConfig): string {
  return config.isHttps ? '__Host-inkwash_actor' : 'inkwash_actor';
}

export function getInkwashActor(config: GatewayConfig, request: FastifyRequest): string | null {
  if (request.authUser) return `user:${request.authUser.id}`;
  const payload = verifyToken(
    request.cookies[cookieName(config)],
    config.sessionSecret,
    AnonymousActorSchema,
  );
  if (!payload || payload.exp <= Math.floor(Date.now() / 1000)) return null;
  return `anonymous:${payload.id}`;
}

/** Establish ownership before any asynchronous paid operation can be accepted. */
export function ensureInkwashActor(
  config: GatewayConfig,
  request: FastifyRequest,
  reply: FastifyReply,
): string {
  const existing = getInkwashActor(config, request);
  if (request.authUser && existing) return existing;
  const id = existing ? existing.slice('anonymous:'.length) : randomUUID();
  const ttlSec = config.sessionTtlSec;
  const token = signToken(
    { kind: 'inkwash-anonymous-actor', id, exp: Math.floor(Date.now() / 1000) + ttlSec },
    config.sessionSecret,
  );
  reply.setCookie(cookieName(config), token, {
    path: '/',
    httpOnly: true,
    secure: config.isHttps,
    sameSite: 'lax',
    maxAge: ttlSec,
  });
  return `anonymous:${id}`;
}
