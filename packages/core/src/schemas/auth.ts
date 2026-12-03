import { z } from 'zod';

export const AuthProviderIdSchema = z
  .string()
  .min(1)
  .max(40)
  .regex(/^[a-z0-9][a-z0-9_-]*$/, 'Invalid auth provider identifier');
export type AuthProviderId = z.infer<typeof AuthProviderIdSchema>;

const knownAuthErrorMessages = {
  invalid_provider: '不支持的登录方式，请重新选择',
  provider_unavailable: '该登录方式暂未启用，请选择其他方式',
  invalid_query: '登录回调参数无效，请重新登录',
  oauth_denied: '登录授权已取消，请重试',
  state_mismatch: '登录状态已过期或不匹配，请重新登录',
  too_many_logins: '待完成的登录过多，请稍后重新登录',
  oauth_failed: '第三方登录失败，请重试',
  oauth_token_failed: '第三方授权验证失败，请重新登录',
  oauth_token_invalid: '第三方令牌响应异常，请重新登录',
  oauth_userinfo_failed: '获取第三方账号信息失败，请重试',
  oauth_userinfo_invalid: '第三方账号信息格式异常，请重试',
  google_userinfo_invalid: 'Google 账号信息格式异常，请重试',
  google_email_unverified: '请使用已验证邮箱的 Google 账号登录',
  github_userinfo_invalid: 'GitHub 账号信息格式异常，请重试',
  linuxdo_userinfo_invalid: 'Linux.do 账号信息格式异常，请重试',
  linuxdo_inactive: '当前 Linux.do 账号未激活，无法登录',
  linuxdo_silenced: '当前 Linux.do 账号处于受限状态，无法登录',
  linuxdo_trust_level_low: '当前 Linux.do 账号未达到站点要求的信任等级',
  user_not_allowed: '当前账号不在站点允许访问的白名单内',
  registration_disabled: '当前已关闭新用户注册，请使用已有账号登录或联系管理员',
  turnstile_failed: '人机验证未通过，请重新验证后登录',
} as const;

export const AUTH_ERROR_MESSAGES: Record<string, string> = knownAuthErrorMessages;

export type AuthErrorCode = keyof typeof knownAuthErrorMessages;

export function normalizeAuthErrorCode(value: unknown): AuthErrorCode {
  if (typeof value === 'string' && Object.hasOwn(knownAuthErrorMessages, value)) {
    return value as AuthErrorCode;
  }
  return 'oauth_failed';
}
