import { z } from 'zod';
import type { AuthUser } from '@inkwash/core';
import { BaseOAuth2Provider } from '../base-oauth2.js';
import { OAuthFlowError, type OAuthProviderMeta } from '../types.js';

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

const LinuxdoResponseSchema = z.union([
  LinuxdoUserCoreSchema,
  z.object({ user: LinuxdoUserCoreSchema }),
]);

function resolveLinuxdoAvatar(raw: z.infer<typeof LinuxdoUserCoreSchema>): string | undefined {
  if (raw.avatar_url && /^https:\/\//i.test(raw.avatar_url)) {
    return raw.avatar_url;
  }
  if (raw.avatar_template) {
    const sized = raw.avatar_template.replace('{size}', '120');
    if (sized.startsWith('https://')) return sized;
    if (sized.startsWith('/')) return `https://linux.do${sized}`;
  }
  return undefined;
}

export interface LinuxdoOAuthOptions {
  enabled?: boolean;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  minTrustLevel: number;
}

export class LinuxdoOAuthProvider extends BaseOAuth2Provider {
  readonly meta: OAuthProviderMeta;
  private readonly minTrustLevel: number;

  constructor(options: LinuxdoOAuthOptions) {
    super({
      enabled: options.enabled,
      clientId: options.clientId,
      clientSecret: options.clientSecret,
      redirectUri: options.redirectUri,
      authorizeUrl: 'https://connect.linux.do/oauth2/authorize',
      tokenUrl: 'https://connect.linux.do/oauth2/token',
      userInfoUrl: 'https://connect.linux.do/api/user',
      scopes: [],
      pkce: false,
      tokenAuthMethod: 'both',
    });
    this.minTrustLevel = options.minTrustLevel;
    this.meta = {
      id: 'linuxdo',
      label: 'Linux.do',
      buttonLabel:
        options.minTrustLevel > 0
          ? `使用 Linux.do 登录（需 TL${options.minTrustLevel}+）`
          : '使用 Linux.do 账号登录',
      icon: 'linuxdo',
      ...(options.minTrustLevel > 0 ? { badge: `TL${options.minTrustLevel}+` } : {}),
    };
  }

  protected mapUserProfile(raw: unknown): AuthUser {
    const parsed = LinuxdoResponseSchema.safeParse(raw);
    if (!parsed.success) {
      throw new OAuthFlowError('Linux.do 账号信息格式异常', 'LINUXDO_USERINFO_INVALID', 502);
    }

    const profile = 'user' in parsed.data ? parsed.data.user : parsed.data;
    if (profile.active === false) {
      throw new OAuthFlowError('当前 Linux.do 账号未激活，无法登录', 'LINUXDO_INACTIVE', 403);
    }
    if (profile.silenced === true) {
      throw new OAuthFlowError('当前 Linux.do 账号处于受限状态，无法登录', 'LINUXDO_SILENCED', 403);
    }
    const trustLevel = profile.trust_level ?? 0;
    if (trustLevel < this.minTrustLevel) {
      throw new OAuthFlowError(
        `当前站点要求 Linux.do 信任等级达到 TL${this.minTrustLevel}（当前为 TL${trustLevel}）`,
        'LINUXDO_TRUST_LEVEL_LOW',
        403,
      );
    }

    const avatarUrl = resolveLinuxdoAvatar(profile);
    const verifiedEmail =
      profile.email && profile.email_verified === true ? profile.email : undefined;
    return {
      id: `linuxdo:${String(profile.id)}`,
      provider: 'linuxdo',
      name: profile.name?.trim() || profile.username,
      username: profile.username,
      ...(verifiedEmail ? { email: verifiedEmail } : {}),
      ...(avatarUrl ? { avatarUrl } : {}),
      trustLevel,
    };
  }
}
