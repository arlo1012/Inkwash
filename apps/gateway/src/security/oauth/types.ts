import { z } from 'zod';
import {
  AuthProviderIdSchema,
  type AuthErrorCode,
  type AuthUser,
  type OAuthProviderDescriptor,
} from '@inkwash/core';

export class OAuthFlowError extends Error {
  readonly code: Uppercase<AuthErrorCode>;
  readonly status: number;

  constructor(message: string, code: Uppercase<AuthErrorCode>, status = 400) {
    super(message);
    this.name = 'OAuthFlowError';
    this.code = code;
    this.status = status;
  }
}

export interface OAuthProviderMeta {
  readonly id: string;
  readonly label: string;
  readonly buttonLabel: string;
  readonly icon: string;
  readonly badge?: string;
}

export interface OAuthAuthorizeParams {
  state: string;
  codeChallenge?: string;
}

export interface OAuthExchangeParams {
  code: string;
  codeVerifier?: string;
  fetchImpl?: typeof fetch;
}

/**
 * Strategy interface for pluggable OAuth2 / OIDC identity providers.
 * Adding a new login provider only requires implementing this interface
 * (typically by extending BaseOAuth2Provider) and registering it in OAuthProviderRegistry.
 */
export interface OAuthProviderStrategy {
  readonly meta: OAuthProviderMeta;
  readonly supportsPkce: boolean;
  isEnabled(): boolean;
  toDescriptor(): OAuthProviderDescriptor;
  buildAuthorizeUrl(params: OAuthAuthorizeParams): string;
  exchangeCode(params: OAuthExchangeParams): Promise<AuthUser>;
}

export const TokenAuthMethodSchema = z.enum(['client_secret_post', 'client_secret_basic', 'both']);
export type TokenAuthMethod = z.infer<typeof TokenAuthMethodSchema>;

export const OAUTH_RESERVED_AUTHORIZE_PARAMS = new Set([
  'client_id',
  'client_secret',
  'redirect_uri',
  'response_type',
  'scope',
  'state',
  'code_challenge',
  'code_challenge_method',
  'code_verifier',
]);

export const CustomOAuthProviderConfigSchema = z.object({
  id: AuthProviderIdSchema,
  label: z.string().min(1).max(60),
  buttonLabel: z.string().min(1).max(80).optional(),
  icon: z.string().min(1).max(32).default('oidc'),
  badge: z.string().max(24).optional(),
  clientId: z.string().min(1),
  clientSecret: z.string().min(1),
  redirectUri: z.string().url().optional(),
  authorizeUrl: z.string().url(),
  tokenUrl: z.string().url(),
  userInfoUrl: z.string().url(),
  scopes: z.array(z.string().min(1)).default(['openid', 'profile', 'email']),
  pkce: z.boolean().default(true),
  tokenAuthMethod: TokenAuthMethodSchema.default('client_secret_post'),
  extraAuthorizeParams: z
    .record(z.string(), z.string())
    .default({})
    .superRefine((params, ctx) => {
      for (const key of Object.keys(params)) {
        if (OAUTH_RESERVED_AUTHORIZE_PARAMS.has(key)) {
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message: `OAuth parameter ${key} is reserved`,
          });
        }
      }
    }),
  claimMap: z
    .object({
      id: z.string().default('sub'),
      name: z.string().default('name'),
      username: z.string().default('preferred_username'),
      email: z.string().default('email'),
      emailVerified: z.string().default('email_verified'),
      avatarUrl: z.string().default('picture'),
    })
    .default({
      id: 'sub',
      name: 'name',
      username: 'preferred_username',
      email: 'email',
      emailVerified: 'email_verified',
      avatarUrl: 'picture',
    }),
});
export type CustomOAuthProviderConfig = z.infer<typeof CustomOAuthProviderConfigSchema>;
