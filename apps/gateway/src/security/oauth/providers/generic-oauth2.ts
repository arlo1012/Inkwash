import type { AuthUser } from '@inkwash/core';
import { BaseOAuth2Provider } from '../base-oauth2.js';
import {
  OAuthFlowError,
  type CustomOAuthProviderConfig,
  type OAuthProviderMeta,
} from '../types.js';

function readPath(obj: unknown, dotPath: string): unknown {
  let cur: unknown = obj;
  for (const part of dotPath.split('.')) {
    if (!cur || typeof cur !== 'object' || !(part in cur)) {
      return undefined;
    }
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed || undefined;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return undefined;
}

/**
 * Config-driven OAuth2 / OIDC provider strategy.
 * Allows plugging in any standard OAuth2/OIDC IdP (GitLab, Discord, Keycloak, Authentik,
 * Casdoor, Feishu, etc.) via environment JSON without writing new backend code.
 */
export class GenericOAuth2Provider extends BaseOAuth2Provider {
  readonly meta: OAuthProviderMeta;
  private readonly claimMap: CustomOAuthProviderConfig['claimMap'];

  constructor(config: CustomOAuthProviderConfig, publicBaseUrl: string) {
    super({
      clientId: config.clientId,
      clientSecret: config.clientSecret,
      redirectUri: config.redirectUri ?? `${publicBaseUrl}/api/auth/callback/${config.id}`,
      authorizeUrl: config.authorizeUrl,
      tokenUrl: config.tokenUrl,
      userInfoUrl: config.userInfoUrl,
      scopes: config.scopes,
      pkce: config.pkce,
      tokenAuthMethod: config.tokenAuthMethod,
      extraAuthorizeParams: config.extraAuthorizeParams,
    });
    this.claimMap = config.claimMap;
    this.meta = {
      id: config.id,
      label: config.label,
      buttonLabel: config.buttonLabel ?? `使用 ${config.label} 登录`,
      icon: config.icon,
      ...(config.badge ? { badge: config.badge } : {}),
    };
  }

  protected mapUserProfile(raw: unknown): AuthUser {
    const rawId = asNonEmptyString(readPath(raw, this.claimMap.id));
    if (!rawId) {
      throw new OAuthFlowError(
        `${this.meta.label} 返回的用户标识缺失`,
        'OAUTH_USERINFO_INVALID',
        502,
      );
    }
    const username = asNonEmptyString(readPath(raw, this.claimMap.username));
    const rawEmail = asNonEmptyString(readPath(raw, this.claimMap.email));
    const emailVerifiedClaim = readPath(raw, this.claimMap.emailVerified ?? 'email_verified');
    const verifiedEmail = rawEmail && emailVerifiedClaim === true ? rawEmail : undefined;
    const name =
      asNonEmptyString(readPath(raw, this.claimMap.name)) ??
      username ??
      verifiedEmail ??
      `${this.meta.label} 用户`;
    const avatarRaw = asNonEmptyString(readPath(raw, this.claimMap.avatarUrl));
    const avatarUrl = avatarRaw && /^https:\/\//i.test(avatarRaw) ? avatarRaw : undefined;

    return {
      id: `${this.meta.id}:${rawId}`,
      provider: this.meta.id,
      name,
      ...(username ? { username } : {}),
      ...(verifiedEmail ? { email: verifiedEmail } : {}),
      ...(avatarUrl ? { avatarUrl } : {}),
    };
  }
}
