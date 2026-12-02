import { z } from 'zod';
import type { AuthUser, OAuthProviderDescriptor } from '@inkwash/core';
import {
  OAuthFlowError,
  OAUTH_RESERVED_AUTHORIZE_PARAMS,
  type OAuthAuthorizeParams,
  type OAuthExchangeParams,
  type OAuthProviderMeta,
  type OAuthProviderStrategy,
  type TokenAuthMethod,
} from './types.js';

const TokenResponseSchema = z.object({
  access_token: z.string().min(1),
  token_type: z.string().optional(),
});

const MAX_OAUTH_RESPONSE_BYTES = 512 * 1024;

async function readOAuthBodyBounded(
  res: Response,
  label: string,
  code: 'OAUTH_TOKEN_INVALID' | 'OAUTH_USERINFO_FAILED',
): Promise<string> {
  const contentLength = Number(res.headers.get('content-length') ?? '');
  if (Number.isFinite(contentLength) && contentLength > MAX_OAUTH_RESPONSE_BYTES) {
    await res.body?.cancel().catch(() => undefined);
    throw new OAuthFlowError(`${label} 响应体积超出限制，请重试`, code, 502);
  }
  if (!res.body || Object.hasOwn(res, 'text')) {
    const raw = await res.text();
    if (Buffer.byteLength(raw, 'utf8') > MAX_OAUTH_RESPONSE_BYTES) {
      throw new OAuthFlowError(`${label} 响应体积超出限制，请重试`, code, 502);
    }
    return raw;
  }
  const reader = (res.body as ReadableStream<Uint8Array>).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > MAX_OAUTH_RESPONSE_BYTES) {
          await reader.cancel().catch(() => undefined);
          throw new OAuthFlowError(`${label} 响应体积超出限制，请重试`, code, 502);
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString('utf8');
}

export interface BaseOAuth2Config {
  enabled?: boolean;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  authorizeUrl: string;
  tokenUrl: string;
  userInfoUrl: string;
  scopes: string[];
  pkce: boolean;
  tokenAuthMethod: TokenAuthMethod;
  extraAuthorizeParams?: Record<string, string>;
  timeoutMs?: number;
}

/**
 * Template Method base class for RFC 6749 Authorization Code + optional RFC 7636 PKCE providers.
 * Concrete providers only supply endpoint config + `mapUserProfile` (and optional header hooks).
 */
export abstract class BaseOAuth2Provider implements OAuthProviderStrategy {
  abstract readonly meta: OAuthProviderMeta;

  protected readonly cfg: BaseOAuth2Config;

  constructor(cfg: BaseOAuth2Config) {
    for (const key of Object.keys(cfg.extraAuthorizeParams ?? {})) {
      if (OAUTH_RESERVED_AUTHORIZE_PARAMS.has(key)) {
        throw new Error(`OAuth parameter ${key} is reserved`);
      }
    }
    this.cfg = cfg;
  }

  get supportsPkce(): boolean {
    return this.cfg.pkce;
  }

  isEnabled(): boolean {
    return (
      (this.cfg.enabled ?? true) &&
      Boolean(this.cfg.clientId.trim() && this.cfg.clientSecret.trim())
    );
  }

  toDescriptor(): OAuthProviderDescriptor {
    return {
      id: this.meta.id,
      label: this.meta.label,
      buttonLabel: this.meta.buttonLabel,
      icon: this.meta.icon,
      enabled: this.isEnabled(),
      ...(this.meta.badge ? { badge: this.meta.badge } : {}),
    };
  }

  buildAuthorizeUrl(params: OAuthAuthorizeParams): string {
    const url = new URL(this.cfg.authorizeUrl);
    url.searchParams.set('client_id', this.cfg.clientId);
    url.searchParams.set('redirect_uri', this.cfg.redirectUri);
    url.searchParams.set('response_type', 'code');
    if (this.cfg.scopes.length > 0) {
      url.searchParams.set('scope', this.cfg.scopes.join(' '));
    }
    url.searchParams.set('state', params.state);
    if (this.cfg.pkce && params.codeChallenge) {
      url.searchParams.set('code_challenge', params.codeChallenge);
      url.searchParams.set('code_challenge_method', 'S256');
    }
    if (this.cfg.extraAuthorizeParams) {
      for (const [k, v] of Object.entries(this.cfg.extraAuthorizeParams)) {
        url.searchParams.set(k, v);
      }
    }
    return url.toString();
  }

  async exchangeCode(params: OAuthExchangeParams): Promise<AuthUser> {
    const doFetch = params.fetchImpl ?? fetch;
    const accessToken = await this.exchangeToken(params.code, params.codeVerifier, doFetch);
    const rawProfile = await this.fetchUserProfile(accessToken, doFetch);
    return this.mapUserProfile(rawProfile);
  }

  protected extraUserInfoHeaders(): Record<string, string> {
    return {};
  }

  protected async exchangeToken(
    code: string,
    codeVerifier: string | undefined,
    doFetch: typeof fetch,
  ): Promise<string> {
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: this.cfg.redirectUri,
    });
    const headers: Record<string, string> = {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    };

    if (this.cfg.tokenAuthMethod === 'client_secret_basic' || this.cfg.tokenAuthMethod === 'both') {
      // RFC 6749 requires form encoding each credential before HTTP Basic encoding.
      const encodedId = new URLSearchParams({ value: this.cfg.clientId })
        .toString()
        .slice('value='.length);
      const encodedSecret = new URLSearchParams({ value: this.cfg.clientSecret })
        .toString()
        .slice('value='.length);
      const basic = Buffer.from(`${encodedId}:${encodedSecret}`).toString('base64');
      headers.Authorization = `Basic ${basic}`;
    }
    if (this.cfg.tokenAuthMethod === 'client_secret_post' || this.cfg.tokenAuthMethod === 'both') {
      body.set('client_id', this.cfg.clientId);
      body.set('client_secret', this.cfg.clientSecret);
    }
    if (this.cfg.pkce && codeVerifier) {
      body.set('code_verifier', codeVerifier);
    }

    const res = await doFetch(this.cfg.tokenUrl, {
      method: 'POST',
      headers,
      body: body.toString(),
      signal: AbortSignal.timeout(this.cfg.timeoutMs ?? 15_000),
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new OAuthFlowError(
        `${this.meta.label} 授权验证失败，请重试登录`,
        'OAUTH_TOKEN_FAILED',
        502,
      );
    }

    const rawText = await readOAuthBodyBounded(res, this.meta.label, 'OAUTH_TOKEN_INVALID');
    let payload: unknown;
    try {
      payload = JSON.parse(rawText);
    } catch {
      payload = Object.fromEntries(new URLSearchParams(rawText).entries());
    }

    const parsed = TokenResponseSchema.safeParse(payload);
    if (!parsed.success) {
      throw new OAuthFlowError(
        `${this.meta.label} 令牌响应异常，请重试登录`,
        'OAUTH_TOKEN_INVALID',
        502,
      );
    }
    return parsed.data.access_token;
  }

  protected async fetchUserProfile(accessToken: string, doFetch: typeof fetch): Promise<unknown> {
    const res = await doFetch(this.cfg.userInfoUrl, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
        ...this.extraUserInfoHeaders(),
      },
      signal: AbortSignal.timeout(this.cfg.timeoutMs ?? 15_000),
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new OAuthFlowError(
        `获取 ${this.meta.label} 账号信息失败，请重试`,
        'OAUTH_USERINFO_FAILED',
        502,
      );
    }
    const rawText = await readOAuthBodyBounded(res, this.meta.label, 'OAUTH_USERINFO_FAILED');
    try {
      return JSON.parse(rawText) as unknown;
    } catch {
      throw new OAuthFlowError(
        `${this.meta.label} 账号信息格式异常，请重试`,
        'OAUTH_USERINFO_INVALID',
        502,
      );
    }
  }

  protected abstract mapUserProfile(raw: unknown): AuthUser;
}
