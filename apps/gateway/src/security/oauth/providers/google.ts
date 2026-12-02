import { z } from 'zod';
import type { AuthUser } from '@inkwash/core';
import { BaseOAuth2Provider } from '../base-oauth2.js';
import { OAuthFlowError, type OAuthProviderMeta } from '../types.js';

const GoogleUserInfoSchema = z.object({
  sub: z.string().min(1),
  name: z.string().optional(),
  email: z.string().email().optional(),
  email_verified: z.boolean().optional(),
  picture: z.string().url().optional(),
});

export interface GoogleOAuthOptions {
  enabled?: boolean;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export class GoogleOAuthProvider extends BaseOAuth2Provider {
  readonly meta: OAuthProviderMeta = {
    id: 'google',
    label: 'Google',
    buttonLabel: '使用 Google 账号登录',
    icon: 'google',
  };

  constructor(options: GoogleOAuthOptions) {
    super({
      enabled: options.enabled,
      clientId: options.clientId,
      clientSecret: options.clientSecret,
      redirectUri: options.redirectUri,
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
    const parsed = GoogleUserInfoSchema.safeParse(raw);
    if (!parsed.success) {
      throw new OAuthFlowError('Google 账号信息格式异常', 'GOOGLE_USERINFO_INVALID', 502);
    }
    if (parsed.data.email && parsed.data.email_verified === false) {
      throw new OAuthFlowError(
        '请使用已验证邮箱的 Google 账号登录',
        'GOOGLE_EMAIL_UNVERIFIED',
        403,
      );
    }
    const verifiedEmail =
      parsed.data.email && parsed.data.email_verified === true ? parsed.data.email : undefined;
    return {
      id: `google:${parsed.data.sub}`,
      provider: 'google',
      name: parsed.data.name?.trim() || verifiedEmail || 'Google 用户',
      ...(verifiedEmail ? { email: verifiedEmail } : {}),
      ...(parsed.data.picture ? { avatarUrl: parsed.data.picture } : {}),
    };
  }
}
