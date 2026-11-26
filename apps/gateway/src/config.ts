import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';
import {
  CustomOAuthProviderConfigSchema,
  type CustomOAuthProviderConfig,
} from './security/oauth/types.js';

const DEFAULT_DEAI_UPSTREAM =
  'https://engine.example.com';

const BoolEnv = z
  .union([z.boolean(), z.string()])
  .transform((v) => {
    if (typeof v === 'boolean') return v;
    const normalized = v.trim().toLowerCase();
    return normalized === '1' || normalized === 'true' || normalized === 'yes';
  });

const IntEnv = (fallback: number, min: number, max: number) =>
  z
    .union([z.number(), z.string()])
    .optional()
    .transform((v) => {
      if (v === undefined || v === '') return fallback;
      const n = typeof v === 'number' ? v : Number.parseInt(v, 10);
      if (!Number.isSafeInteger(n) || n < min || n > max) {
        throw new Error(`Expected integer in [${min}, ${max}], got ${String(v)}`);
      }
      return n;
    });

const RawEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  HOST: z.string().default('0.0.0.0'),
  PORT: IntEnv(18381, 1, 65535),
  TRUST_PROXY: BoolEnv.default(true),
  PUBLIC_BASE_URL: z.string().default('http://127.0.0.1:18380'),
  ALLOWED_ORIGINS: z.string().default('http://127.0.0.1:18380,http://localhost:18380'),

  // Auth: no static API key gate! Open by default until OAuth is enforced via AUTH_REQUIRED=true.
  AUTH_REQUIRED: BoolEnv.default(false),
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

  // Deployed De-AI backend service relay
  DEAI_UPSTREAM_BASE_URL: z.string().url().default(DEFAULT_DEAI_UPSTREAM),
  DEAI_API_KEY: z.string().optional(),
  DEAI_API_KEY_FILE: z.string().optional(),
  DEAI_SCAN_TIMEOUT_MS: IntEnv(120000, 5000, 600000),
  DEAI_REWRITE_TIMEOUT_MS: IntEnv(480000, 10000, 900000),
  DEAI_MAX_QUEUE_DEPTH: IntEnv(8, 1, 64),

  // Tiered rate limiting
  RATE_LIMIT_SCAN_PER_MIN: IntEnv(30, 1, 600),
  RATE_LIMIT_REWRITE_PER_MIN: IntEnv(6, 1, 120),
  RATE_LIMIT_AUTH_PER_MIN: IntEnv(20, 1, 200),
});

export interface GatewayConfig {
  nodeEnv: 'development' | 'production' | 'test';
  host: string;
  port: number;
  trustProxy: boolean;
  publicBaseUrl: string;
  isHttps: boolean;
  allowedOrigins: Set<string>;
  authRequired: boolean;
  sessionSecret: string;
  sessionTtlSec: number;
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
  deai: {
    upstreamBaseUrl: string;
    apiKey: string | null;
    scanTimeoutMs: number;
    rewriteTimeoutMs: number;
    maxQueueDepth: number;
  };
  rateLimits: {
    scanPerMin: number;
    rewritePerMin: number;
    authPerMin: number;
  };
}

function readRegularKeyFile(filePath: string): string | null {
  const trimmed = filePath.trim();
  if (!trimmed) return null;
  if (!path.isAbsolute(trimmed)) {
    throw new Error(`DEAI_API_KEY_FILE must be an absolute path: ${trimmed}`);
  }
  if (!existsSync(trimmed)) return null;
  const stat = lstatSync(trimmed);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`DEAI_API_KEY_FILE must be a regular file (not symlink): ${trimmed}`);
  }
  const content = readFileSync(trimmed, 'utf8').trim();
  return content || null;
}

export function loadGatewayConfig(env: NodeJS.ProcessEnv = process.env): GatewayConfig {
  const parsed = RawEnvSchema.parse(env);
  const publicBaseUrl = parsed.PUBLIC_BASE_URL.trim().replace(/\/+$/, '');
  const publicUrl = new URL(publicBaseUrl);
  const isHttps = publicUrl.protocol === 'https:';

  const allowedOrigins = new Set<string>([publicUrl.origin]);
  for (const item of parsed.ALLOWED_ORIGINS.split(',')) {
    const clean = item.trim();
    if (!clean) continue;
    try {
      allowedOrigins.add(new URL(clean).origin);
    } catch {
      throw new Error(`Invalid URL in ALLOWED_ORIGINS: ${clean}`);
    }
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
  }

  const anyOAuthEnabled =
    googleEnabled || linuxdoEnabled || githubEnabled || customProviders.length > 0;

  let sessionSecret = parsed.SESSION_SECRET?.trim() ?? '';
  if (!sessionSecret) {
    if (parsed.NODE_ENV === 'production' && (parsed.AUTH_REQUIRED || anyOAuthEnabled)) {
      throw new Error(
        'SESSION_SECRET (>= 32 chars) is required in production when OAuth or AUTH_REQUIRED is enabled.',
      );
    }
    sessionSecret = randomBytes(32).toString('hex');
  } else if (sessionSecret.length < 32) {
    throw new Error('SESSION_SECRET must be at least 32 characters long.');
  }

  const apiKey =
    parsed.DEAI_API_KEY?.trim() ||
    (parsed.DEAI_API_KEY_FILE ? readRegularKeyFile(parsed.DEAI_API_KEY_FILE) : null) ||
    null;

  return {
    nodeEnv: parsed.NODE_ENV,
    host: parsed.HOST,
    port: parsed.PORT,
    trustProxy: parsed.TRUST_PROXY,
    publicBaseUrl,
    isHttps,
    allowedOrigins,
    authRequired: parsed.AUTH_REQUIRED,
    sessionSecret,
    sessionTtlSec: parsed.SESSION_TTL_SEC,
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
    deai: {
      upstreamBaseUrl: parsed.DEAI_UPSTREAM_BASE_URL.replace(/\/+$/, ''),
      apiKey,
      scanTimeoutMs: parsed.DEAI_SCAN_TIMEOUT_MS,
      rewriteTimeoutMs: parsed.DEAI_REWRITE_TIMEOUT_MS,
      maxQueueDepth: parsed.DEAI_MAX_QUEUE_DEPTH,
    },
    rateLimits: {
      scanPerMin: parsed.RATE_LIMIT_SCAN_PER_MIN,
      rewritePerMin: parsed.RATE_LIMIT_REWRITE_PER_MIN,
      authPerMin: parsed.RATE_LIMIT_AUTH_PER_MIN,
    },
  };
}
