import {
  AuthUserSchema,
  GatewayCapabilitiesSchema,
  type AuthUser,
  type GatewayCapabilities,
} from '@inkwash/core';
import { z } from 'zod';
import { requestGateway } from './http';

export function fetchCapabilities(signal?: AbortSignal): Promise<GatewayCapabilities> {
  return requestGateway('/api/capabilities', GatewayCapabilitiesSchema, { signal });
}

export function logoutSession(): Promise<{ ok: boolean }> {
  return requestGateway('/api/auth/logout', z.object({ ok: z.boolean() }), { method: 'POST' });
}

export function verifyLoginTurnstile(token: string): Promise<{ ok: boolean }> {
  return requestGateway('/api/auth/turnstile/verify', z.object({ ok: z.boolean() }), {
    method: 'POST',
    body: { token },
  });
}

export function submitPasscodeLogin(
  passcode: string,
  turnstileToken?: string,
): Promise<{ ok: boolean; user: AuthUser }> {
  return requestGateway('/api/auth/passcode', z.object({ ok: z.boolean(), user: AuthUserSchema }), {
    method: 'POST',
    body: turnstileToken ? { passcode, turnstileToken } : { passcode },
  });
}
