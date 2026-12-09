import { z } from 'zod';
import type { AuthUser } from '@inkwash/core';
import { BaseOAuth2Provider } from '../base-oauth2.js';
import { OAuthFlowError, type OAuthProviderMeta } from '../types.js';

export interface BasicOAuthOptions {
  enabled?: boolean;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}
export type GoogleOAuthOptions = BasicOAuthOptions;
export type GitHubOAuthOptions = BasicOAuthOptions;
export interface LinuxdoOAuthOptions extends BasicOAuthOptions {
  minTrustLevel: number;
}

const GoogleUserSchema = z.object({
  sub: z.string().min(1),
  name: z.string().optional(),
  email: z.string().email().optional(),
  email_verified: z.boolean().optional(),
  picture: z.string().url().optional(),
});

const GitHubUserSchema = z.object({
  id: z.union([z.number(), z.string()]),
  login: z.string().min(1),
  name: z.string().nullable().optional(),
  email: z.string().nullable().optional(),
  avatar_url: z.string().url().optional(),
});

const LinuxdoUserCoreSchema = z.object({
  id: z.union([z.number(), z.string()]),
  username: z.string().min(1),
  name: z.string().nullable().optional(),
  email: z.string().nullable().optional(),
  email_verified: z.boolean().optional(),
  avatar_template: z.string().nullable().optional(),
  avatar_url: z.string().nullable().optional(),
  active: z.boolean().optional(),
  silenced: z.boolean().optional(),
  trust_level: z.number().int().min(0).max(4).optional(),
});
const LinuxdoResponseSchema = z.union([LinuxdoUserCoreSchema, z.object({ user: LinuxdoUserCoreSchema })]);

export class GoogleOAuthProvider extends BaseOAuth2Provider {
  readonly meta: OAuthProviderMeta = { id: 'google', label: 'Google', buttonLabel: '使用 Google 账号登录', icon: 'google' };
  constructor(o: GoogleOAuthOptions) {
    super({
      ...o,
      authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
      tokenUrl: 'https://oauth2.googleapis.com/token',
      userInfoUrl: 'https://openidconnect.googleapis.com/v1/userinfo',
      scopes: ['openid', 'email', 'profile'],
      pkce: true,
      tokenAuthMethod: 'client_secret_post',
      extraAuthorizeParams: { prompt: 'select_account' },
    });
  }
  protected mapUserProfile(raw: unknown): AuthUser {
    const p = GoogleUserSchema.safeParse(raw);
    if (!p.success) throw new OAuthFlowError('Google 账号信息格式异常', 'GOOGLE_USERINFO_INVALID', 502);
    if (p.data.email && p.data.email_verified === false) {
      throw new OAuthFlowError('请使用已验证邮箱的 Google 账号登录', 'GOOGLE_EMAIL_UNVERIFIED', 403);
    }
    const email = p.data.email && p.data.email_verified === true ? p.data.email : undefined;
    return {
      id: `google:${p.data.sub}`,
      provider: 'google',
      name: p.data.name?.trim() || email || 'Google 用户',
      ...(email ? { email } : {}),
      ...(p.data.picture ? { avatarUrl: p.data.picture } : {}),
    };
  }
}

export class GitHubOAuthProvider extends BaseOAuth2Provider {
  readonly meta: OAuthProviderMeta = { id: 'github', label: 'GitHub', buttonLabel: '使用 GitHub 账号登录', icon: 'github' };
  constructor(o: GitHubOAuthOptions) {
    super({
      ...o,
      authorizeUrl: 'https://github.com/login/oauth/authorize',
      tokenUrl: 'https://github.com/login/oauth/access_token',
      userInfoUrl: 'https://api.github.com/user',
      scopes: ['read:user', 'user:email'],
      pkce: false,
      tokenAuthMethod: 'client_secret_post',
    });
  }
  protected override extraUserInfoHeaders(): Record<string, string> {
    return { 'User-Agent': 'inkwash-oauth-client' };
  }
  protected mapUserProfile(raw: unknown): AuthUser {
    const p = GitHubUserSchema.safeParse(raw);
    if (!p.success) throw new OAuthFlowError('GitHub 账号信息格式异常', 'GITHUB_USERINFO_INVALID', 502);
    return {
      id: `github:${String(p.data.id)}`,
      provider: 'github',
      name: p.data.name?.trim() || p.data.login,
      username: p.data.login,
      ...(p.data.email ? { email: p.data.email } : {}),
      ...(p.data.avatar_url ? { avatarUrl: p.data.avatar_url } : {}),
    };
  }
}

export class LinuxdoOAuthProvider extends BaseOAuth2Provider {
  readonly meta: OAuthProviderMeta;
  private readonly minTrustLevel: number;
  constructor(o: LinuxdoOAuthOptions) {
    super({
      enabled: o.enabled,
      clientId: o.clientId,
      clientSecret: o.clientSecret,
      redirectUri: o.redirectUri,
      authorizeUrl: 'https://connect.linux.do/oauth2/authorize',
      tokenUrl: 'https://connect.linux.do/oauth2/token',
      userInfoUrl: 'https://connect.linux.do/api/user',
      scopes: [],
      pkce: false,
      tokenAuthMethod: 'both',
    });
    this.minTrustLevel = o.minTrustLevel;
    this.meta = {
      id: 'linuxdo',
      label: 'Linux.do',
      buttonLabel: o.minTrustLevel > 0 ? `使用 Linux.do 登录（需 TL${o.minTrustLevel}+）` : '使用 Linux.do 账号登录',
      icon: 'linuxdo',
      ...(o.minTrustLevel > 0 ? { badge: `TL${o.minTrustLevel}+` } : {}),
    };
  }
  protected mapUserProfile(raw: unknown): AuthUser {
    const parsed = LinuxdoResponseSchema.safeParse(raw);
    if (!parsed.success) throw new OAuthFlowError('Linux.do 账号信息格式异常', 'LINUXDO_USERINFO_INVALID', 502);
    const p = 'user' in parsed.data ? parsed.data.user : parsed.data;
    if (p.active === false) throw new OAuthFlowError('当前 Linux.do 账号未激活，无法登录', 'LINUXDO_INACTIVE', 403);
    if (p.silenced === true) throw new OAuthFlowError('当前 Linux.do 账号处于受限状态，无法登录', 'LINUXDO_SILENCED', 403);
    const trustLevel = p.trust_level ?? 0;
    if (trustLevel < this.minTrustLevel) {
      throw new OAuthFlowError(`当前站点要求 Linux.do 信任等级达到 TL${this.minTrustLevel}（当前为 TL${trustLevel}）`, 'LINUXDO_TRUST_LEVEL_LOW', 403);
    }
    const avatarUrl =
      p.avatar_url && /^https:\/\//i.test(p.avatar_url)
        ? p.avatar_url
        : p.avatar_template
          ? p.avatar_template.replace('{size}', '120').replace(/^\//, 'https://linux.do/')
          : undefined;
    const email = p.email && p.email_verified === true ? p.email : undefined;
    return {
      id: `linuxdo:${String(p.id)}`,
      provider: 'linuxdo',
      name: p.name?.trim() || p.username,
      username: p.username,
      ...(email ? { email } : {}),
      ...(avatarUrl?.startsWith('https://') ? { avatarUrl } : {}),
      trustLevel,
    };
  }
}
