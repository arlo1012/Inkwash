import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import path from 'node:path';
import { isIP } from 'node:net';
import { z } from 'zod';
import {
  CustomOAuthProviderConfigSchema,
  type CustomOAuthProviderConfig,
} from './security/oauth/types.js';
import type { AuthUser } from '@inkwash/core';

const BoolEnv = z.union([z.boolean(), z.string()]).transform((value, ctx) => {
  if (typeof value === 'boolean') return value;
  const normalized = value.trim().toLowerCase();
  if (['1', 'true', 'yes'].includes(normalized)) return true;
  if (['0', 'false', 'no'].includes(normalized)) return false;
  ctx.addIssue({ code: 'custom', message: 'Expected true/false, yes/no, or 1/0' });
  return z.NEVER;
});

const TrustProxyEnv = z
  .string()
  .default('false')
  .transform((value, ctx): false | string[] => {
    if (['false', '0', 'no'].includes(value.trim().toLowerCase())) return false;
    // Legacy true remains usable while trusting only direct loopback proxies.
    if (['true', '1', 'yes'].includes(value.trim().toLowerCase())) return ['loopback'];
    const proxies = value.split(',').map((item) => item.trim());
    const namedRanges = new Set(['loopback', 'linklocal', 'uniquelocal']);
    const valid = proxies.every((item) => {
      if (namedRanges.has(item)) return true;
      const [address, prefix, extra] = item.split('/');
      const version = isIP(address ?? '');
      if (!version || extra !== undefined) return false;
      if (prefix === undefined) return true;
      return /^\d+$/.test(prefix) && Number(prefix) <= (version === 4 ? 32 : 128);
    });
    if (!valid) {
      ctx.addIssue({
        code: 'custom',
        message:
          'TRUST_PROXY must be false or an explicit comma-separated IP/CIDR or named range list',
      });
      return z.NEVER;
    }
    return proxies;
  });

const IntEnv = (fallback: number, min: number, max: number) =>
  z
    .union([z.number(), z.string()])
    .optional()
    .transform((v) => {
      if (v === undefined || v === '') return fallback;
      const n = typeof v === 'number' ? v : Number(v);
      if (!Number.isSafeInteger(n) || n < min || n > max) {
        throw new Error(`Expected integer in [${min}, ${max}], got ${String(v)}`);
      }
      return n;
    });

const RawEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  HOST: z.string().default('0.0.0.0'),
  PORT: IntEnv(18381, 1, 65535),
  TRUST_PROXY: TrustProxyEnv,
  HSTS_MAX_AGE_SEC: IntEnv(300, 0, 63072000),
  PUBLIC_BASE_URL: z.string().default('http://127.0.0.1:18380'),
  ALLOWED_ORIGINS: z.string().default('http://127.0.0.1:18380,http://localhost:18380'),

  // Production must explicitly choose authenticated or anonymous access.
  AUTH_REQUIRED: BoolEnv.default(false),
  ALLOW_ANONYMOUS: BoolEnv.default(false),
  SESSION_SECRET: z.string().optional(),
  SESSION_TTL_SEC: IntEnv(604800, 300, 2592000),

  // Built-in OAuth 2.0 providers
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  GOOGLE_REDIRECT_URI: z.string().optional(),

  LINUXDO_CLIENT_ID: z.string().optional(),
  LINUXDO_CLIENT_SECRET: z.string().optional(),
  LINUXDO_REDIRECT_URI: z.string().optional(),
  LINUXDO_MIN_TRUST_LEVEL: IntEnv(0, 0, 4),

  GITHUB_CLIENT_ID: z.string().optional(),
  GITHUB_CLIENT_SECRET: z.string().optional(),
  GITHUB_REDIRECT_URI: z.string().optional(),

  // Arbitrary additional OAuth2 / OIDC providers (JSON array matching CustomOAuthProviderConfigSchema)
  OAUTH_PROVIDERS_JSON: z.string().optional(),

  // Minimalist owner passcode login & optional OAuth account allowlist
  AUTH_PASSCODE: z.string().optional(),
  AUTH_PASSCODE_FILE: z.string().optional(),
  AUTH_PASSCODE_NAME: z.string().optional(),
  AUTH_ALLOWED_USERS: z.string().optional(),
  ADMIN_USERS: z.string().optional(),

  // Persistence & credits defaults
  DATABASE_URL: z.string().optional(),
  DEFAULT_SIGNUP_CREDITS: IntEnv(500, 0, 1000000),
  DEFAULT_CHECKIN_CREDITS: IntEnv(50, 0, 100000),

  // Deployed Inkwash backend service relay
  INKWASH_UPSTREAM_BASE_URL: z.union([z.literal(''), z.string().url()]).default(''),
  INKWASH_API_KEY: z.string().optional(),
  INKWASH_API_KEY_FILE: z.string().optional(),
  INKWASH_SCAN_TIMEOUT_MS: IntEnv(210000, 5000, 600000),
  INKWASH_REWRITE_TIMEOUT_MS: IntEnv(480000, 10000, 900000),
  INKWASH_MAX_QUEUE_DEPTH: IntEnv(8, 1, 64),
  INKWASH_MAX_CONCURRENCY: IntEnv(1, 1, 16),
  INKWASH_ACTOR_MAX_CONCURRENT: IntEnv(1, 1, 16),
  INKWASH_ACTOR_MAX_QUEUED: IntEnv(1, 0, 64),
  INKWASH_GLOBAL_REQUESTS_PER_MINUTE: IntEnv(30, 1, 6000),
  INKWASH_SURGICAL_TIMEOUT_MS: IntEnv(240000, 5000, 900000),

  // Tiered rate limiting
  RATE_LIMIT_SCAN_PER_MIN: IntEnv(30, 1, 600),
  RATE_LIMIT_REWRITE_PER_MIN: IntEnv(6, 1, 120),
  RATE_LIMIT_AUTH_PER_MIN: IntEnv(20, 1, 200),
});

export interface GatewayConfig {
  nodeEnv: 'development' | 'production' | 'test';
  host: string;
  port: number;
  trustProxy: false | string[];
  hstsMaxAgeSec: number;
  publicBaseUrl: string;
  isHttps: boolean;
  allowedOrigins: Set<string>;
  authRequired: boolean;
  sessionSecret: string;
  sessionTtlSec: number;
  passcode: {
    enabled: boolean;
    hash: Buffer | null;
    displayName: string;
  };
  allowedUsers: Set<string>;
  adminUsers: Set<string>;
  databaseUrl: string | null;
  billingDefaults: {
    signupBonusCredits: number;
    dailyCheckinCredits: number;
  };
  oauth: {
    google: {
      enabled: boolean;
      clientId: string;
      clientSecret: string;
      redirectUri: string;
    };
    linuxdo: {
      enabled: boolean;
      clientId: string;
      clientSecret: string;
      redirectUri: string;
      minTrustLevel: number;
    };
    github: {
      enabled: boolean;
      clientId: string;
      clientSecret: string;
      redirectUri: string;
    };
    customProviders: CustomOAuthProviderConfig[];
  };
  inkwash: {
    upstreamBaseUrl: string;
    apiKey: string | null;
    scanTimeoutMs: number;
    rewriteTimeoutMs: number;
    maxQueueDepth: number;
    globalMaxConcurrent: number;
    actorMaxConcurrent: number;
    actorMaxQueued: number;
    globalRequestsPerMinute: number;
    surgicalTimeoutMs: number;
  };
  rateLimits: {
    scanPerMin: number;
    rewritePerMin: number;
    authPerMin: number;
  };
}

export function readRegularKeyFile(filePath: string, fieldName = 'INKWASH_API_KEY_FILE'): string | null {
  const trimmed = filePath.trim();
  if (!trimmed) return null;
  if (!path.isAbsolute(trimmed)) {
    throw new Error(`${fieldName} must be an absolute path: ${trimmed}`);
  }
  if (!existsSync(trimmed)) {
    throw new Error(`${fieldName} does not exist: ${trimmed}`);
  }
  const stat = lstatSync(trimmed);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`${fieldName} must be a regular file (not symlink): ${trimmed}`);
  }
  const content = readFileSync(trimmed, 'utf8').trim();
  if (!content) throw new Error(`${fieldName} is empty: ${trimmed}`);
  return content;
}

function parseHttpUrl(value: string, field: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${field} must be an absolute HTTP(S) URL.`);
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error(`${field} must be an HTTP(S) URL without credentials.`);
  }
  return url;
}

export function loadGatewayConfig(env: NodeJS.ProcessEnv = process.env): GatewayConfig {
  const parsed = RawEnvSchema.parse(env);
  if (parsed.NODE_ENV === 'production' && !parsed.AUTH_REQUIRED && !parsed.ALLOW_ANONYMOUS) {
    throw new Error('Production requires AUTH_REQUIRED=true or an explicit ALLOW_ANONYMOUS=true.');
  }
  const publicUrl = parseHttpUrl(parsed.PUBLIC_BASE_URL.trim(), 'PUBLIC_BASE_URL');
  if (publicUrl.search || publicUrl.hash) {
    throw new Error('PUBLIC_BASE_URL must not contain a query string or fragment.');
  }
  const publicBaseUrl = publicUrl.origin + publicUrl.pathname.replace(/\/+$/, '');
  const isHttps = publicUrl.protocol === 'https:';

  const allowedOrigins = new Set<string>([publicUrl.origin]);
  for (const item of parsed.ALLOWED_ORIGINS.split(',')) {
    const clean = item.trim();
    if (!clean) continue;
    allowedOrigins.add(parseHttpUrl(clean, 'ALLOWED_ORIGINS').origin);
  }

  const googleClientId = parsed.GOOGLE_CLIENT_ID?.trim() ?? '';
  const googleClientSecret = parsed.GOOGLE_CLIENT_SECRET?.trim() ?? '';
  const googleEnabled = Boolean(googleClientId && googleClientSecret);

  const linuxdoClientId = parsed.LINUXDO_CLIENT_ID?.trim() ?? '';
  const linuxdoClientSecret = parsed.LINUXDO_CLIENT_SECRET?.trim() ?? '';
  const linuxdoEnabled = Boolean(linuxdoClientId && linuxdoClientSecret);

  const githubClientId = parsed.GITHUB_CLIENT_ID?.trim() ?? '';
  const githubClientSecret = parsed.GITHUB_CLIENT_SECRET?.trim() ?? '';
  const githubEnabled = Boolean(githubClientId && githubClientSecret);

  let customProviders: CustomOAuthProviderConfig[] = [];
  if (parsed.OAUTH_PROVIDERS_JSON?.trim()) {
    let rawJson: unknown;
    try {
      rawJson = JSON.parse(parsed.OAUTH_PROVIDERS_JSON);
    } catch {
      throw new Error('OAUTH_PROVIDERS_JSON must be valid JSON.');
    }
    customProviders = z.array(CustomOAuthProviderConfigSchema).parse(rawJson);
    const providerIds = new Set(['google', 'linuxdo', 'github']);
    for (const provider of customProviders) {
      if (providerIds.has(provider.id)) {
        throw new Error(`Duplicate or reserved OAuth provider ID: ${provider.id}`);
      }
      providerIds.add(provider.id);
    }
  }

  const rawPasscode =
    parsed.AUTH_PASSCODE?.trim() ||
    (parsed.AUTH_PASSCODE_FILE ? readRegularKeyFile(parsed.AUTH_PASSCODE_FILE, 'AUTH_PASSCODE_FILE') : null) ||
    '';
  const passcodeEnabled = rawPasscode.length > 0;
  const passcodeHash = passcodeEnabled ? createHash('sha256').update(rawPasscode, 'utf8').digest() : null;
  const passcodeDisplayName = parsed.AUTH_PASSCODE_NAME?.trim() || '站点管理员';

  const allowedUsers = new Set<string>();
  if (parsed.AUTH_ALLOWED_USERS?.trim()) {
    for (const entry of parsed.AUTH_ALLOWED_USERS.split(',')) {
      const normalized = entry.trim().toLowerCase();
      if (normalized) allowedUsers.add(normalized);
    }
  }

  const adminUsers = new Set<string>();
  if (parsed.ADMIN_USERS?.trim()) {
    for (const entry of parsed.ADMIN_USERS.split(',')) {
      const normalized = entry.trim().toLowerCase();
      if (normalized) adminUsers.add(normalized);
    }
  }

  const databaseUrl = parsed.DATABASE_URL?.trim() || null;

  const anyOAuthEnabled =
    googleEnabled || linuxdoEnabled || githubEnabled || customProviders.length > 0;

  let sessionSecret = parsed.SESSION_SECRET?.trim() ?? '';
  if (!sessionSecret) {
    if (parsed.NODE_ENV === 'production' && (parsed.AUTH_REQUIRED || anyOAuthEnabled || passcodeEnabled)) {
      throw new Error(
        'SESSION_SECRET (>= 32 chars) is required in production when OAuth, passcode, or AUTH_REQUIRED is enabled.',
      );
    }
    sessionSecret = randomBytes(32).toString('hex');
  } else if (sessionSecret.length < 32) {
    throw new Error('SESSION_SECRET must be at least 32 characters long.');
  }

  const apiKey =
    parsed.INKWASH_API_KEY?.trim() ||
    (parsed.INKWASH_API_KEY_FILE ? readRegularKeyFile(parsed.INKWASH_API_KEY_FILE) : null) ||
    null;

  return {
    nodeEnv: parsed.NODE_ENV,
    host: parsed.HOST,
    port: parsed.PORT,
    trustProxy: parsed.TRUST_PROXY,
    hstsMaxAgeSec: parsed.HSTS_MAX_AGE_SEC,
    publicBaseUrl,
    isHttps,
    allowedOrigins,
    authRequired: parsed.AUTH_REQUIRED,
    sessionSecret,
    sessionTtlSec: parsed.SESSION_TTL_SEC,
    passcode: {
      enabled: passcodeEnabled,
      hash: passcodeHash,
      displayName: passcodeDisplayName,
    },
    allowedUsers,
    adminUsers,
    databaseUrl,
    billingDefaults: {
      signupBonusCredits: parsed.DEFAULT_SIGNUP_CREDITS,
      dailyCheckinCredits: parsed.DEFAULT_CHECKIN_CREDITS,
    },
    oauth: {
      google: {
        enabled: googleEnabled,
        clientId: googleClientId,
        clientSecret: googleClientSecret,
        redirectUri:
          parsed.GOOGLE_REDIRECT_URI?.trim() || `${publicBaseUrl}/api/auth/callback/google`,
      },
      linuxdo: {
        enabled: linuxdoEnabled,
        clientId: linuxdoClientId,
        clientSecret: linuxdoClientSecret,
        redirectUri:
          parsed.LINUXDO_REDIRECT_URI?.trim() || `${publicBaseUrl}/api/auth/callback/linuxdo`,
        minTrustLevel: parsed.LINUXDO_MIN_TRUST_LEVEL,
      },
      github: {
        enabled: githubEnabled,
        clientId: githubClientId,
        clientSecret: githubClientSecret,
        redirectUri:
          parsed.GITHUB_REDIRECT_URI?.trim() || `${publicBaseUrl}/api/auth/callback/github`,
      },
      customProviders,
    },
    inkwash: {
      upstreamBaseUrl: parsed.INKWASH_UPSTREAM_BASE_URL.replace(/\/+$/, ''),
      apiKey,
      scanTimeoutMs: parsed.INKWASH_SCAN_TIMEOUT_MS,
      rewriteTimeoutMs: parsed.INKWASH_REWRITE_TIMEOUT_MS,
      maxQueueDepth: parsed.INKWASH_MAX_QUEUE_DEPTH,
      globalMaxConcurrent: parsed.INKWASH_MAX_CONCURRENCY,
      actorMaxConcurrent: parsed.INKWASH_ACTOR_MAX_CONCURRENT,
      actorMaxQueued: parsed.INKWASH_ACTOR_MAX_QUEUED,
      globalRequestsPerMinute: parsed.INKWASH_GLOBAL_REQUESTS_PER_MINUTE,
      surgicalTimeoutMs: parsed.INKWASH_SURGICAL_TIMEOUT_MS,
    },
    rateLimits: {
      scanPerMin: parsed.RATE_LIMIT_SCAN_PER_MIN,
      rewritePerMin: parsed.RATE_LIMIT_REWRITE_PER_MIN,
      authPerMin: parsed.RATE_LIMIT_AUTH_PER_MIN,
    },
  };
}

export function isEnvAdminUser(user: AuthUser | null, adminUsers: Set<string>): boolean {
  if (!user) return false;
  if (user.provider === 'passcode') return true;
  if (adminUsers.size === 0) return false;
  const candidates = [
    user.id,
    user.email,
    user.username ? `${user.provider}:${user.username}` : undefined,
    user.username,
  ];
  return candidates.some((value) => Boolean(value && adminUsers.has(value.trim().toLowerCase())));
}

export function isAdminUser(
  user: AuthUser | null,
  adminUsers: Set<string>,
  dbRole?: 'user' | 'admin' | null,
): boolean {
  if (!user) return false;
  if (dbRole === 'admin') return true;
  return isEnvAdminUser(user, adminUsers);
}
