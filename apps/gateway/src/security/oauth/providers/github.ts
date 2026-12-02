import { z } from 'zod';
import type { AuthUser } from '@inkwash/core';
import { BaseOAuth2Provider } from '../base-oauth2.js';
import { OAuthFlowError, type OAuthProviderMeta } from '../types.js';

const GitHubUserSchema = z.object({
  id: z.union([z.number(), z.string()]),
  login: z.string().min(1),
  name: z.string().nullable().optional(),
  email: z.string().nullable().optional(),
  avatar_url: z.string().url().optional(),
});

export interface GitHubOAuthOptions {
  enabled?: boolean;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export class GitHubOAuthProvider extends BaseOAuth2Provider {
  readonly meta: OAuthProviderMeta = {
    id: 'github',
    label: 'GitHub',
    buttonLabel: '使用 GitHub 账号登录',
    icon: 'github',
  };

  constructor(options: GitHubOAuthOptions) {
    super({
      enabled: options.enabled,
      clientId: options.clientId,
      clientSecret: options.clientSecret,
      redirectUri: options.redirectUri,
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
    const parsed = GitHubUserSchema.safeParse(raw);
    if (!parsed.success) {
      throw new OAuthFlowError('GitHub 账号信息格式异常', 'GITHUB_USERINFO_INVALID', 502);
    }
    return {
      id: `github:${String(parsed.data.id)}`,
      provider: 'github',
      name: parsed.data.name?.trim() || parsed.data.login,
      username: parsed.data.login,
      ...(parsed.data.email ? { email: parsed.data.email } : {}),
      ...(parsed.data.avatar_url ? { avatarUrl: parsed.data.avatar_url } : {}),
    };
  }
}
