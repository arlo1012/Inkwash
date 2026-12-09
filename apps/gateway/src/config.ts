import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import path from 'node:path';
import { isIP } from 'node:net';
import { z } from 'zod';
import {
  CustomOAuthProviderConfigSchema,
  type CustomOAuthProviderConfig,
} from './security/oauth/types.js';
import {
  AdminModelUpsertSchema,
  ModelIdSchema,
  TraceUploadModeSchema,
  type AdminModelUpsert,
  type AuthUser,
  type TraceUploadMode,
} from '@inkwash/core';

export const LOCAL_DEV_ADMIN_USER: AuthUser = {
  id: 'dev:local',
  provider: 'dev',
  name: '本地开发者',
  username: 'local-dev',
  email: 'dev@localhost',
};

const SeedModelSchema = AdminModelUpsertSchema.extend({ id: ModelIdSchema });
export type SeedModelConfig = AdminModelUpsert & { id: string };

const BoolEnv = z.union([z.boolean(), z.string()]).transform((value, ctx) => {
  if (typeof value === 'boolean') return value;
  const n = value.trim().toLowerCase();
  if (['1', 'true', 'yes'].includes(n)) return true;
  if (['0', 'false', 'no'].includes(n)) return false;
  ctx.addIssue({ code: 'custom', message: 'Expected true/false, yes/no, or 1/0' });
  return z.NEVER;
});

const TrustProxyEnv = z
  .string()
  .default('false')
  .transform((value, ctx): false | string[] => {
    const low = value.trim().toLowerCase();
    if (['false', '0', 'no'].includes(low)) return false;
    if (['true', '1', 'yes'].includes(low)) return ['loopback'];
    const proxies = value.split(',').map((item) => item.trim());
    const namedRanges = new Set(['loopback', 'linklocal', 'uniquelocal']);
    const valid = proxies.every((item) => {
      if (namedRanges.has(item)) return true;
      const [address, prefix, extra] = item.split('/');
      const version = isIP(address ?? '');
      if (!version || extra !== undefined) return false;
      return prefix === undefined || (/^\d+$/.test(prefix) && Number(prefix) <= (version === 4 ? 32 : 128));
    });
    if (!valid) {
      ctx.addIssue({
        code: 'custom',
        message: 'TRUST_PROXY must be false or an explicit comma-separated IP/CIDR or named range list',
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
  HOST: z.string().optional(),
  PORT: IntEnv(18381, 1, 65535),
  TRUST_PROXY: TrustProxyEnv,
  HSTS_MAX_AGE_SEC: IntEnv(300, 0, 63072000),
  PUBLIC_BASE_URL: z.string().default('http://127.0.0.1:18380'),
  ALLOWED_ORIGINS: z.string().default('http://127.0.0.1:18380,http://localhost:18380'),

  AUTH_REQUIRED: BoolEnv.default(false),
  ALLOW_ANONYMOUS: BoolEnv.default(false),
  ALLOW_REGISTRATION: BoolEnv.default(true),
  SHOW_LANDING_PAGE: BoolEnv.default(true),
  TRACE_UPLOAD_MODE: TraceUploadModeSchema.default('admin_only'),
  TRACE_EXPORT_DIR: z.string().optional(),
  DEV_AUTO_ADMIN: BoolEnv.default(false),
  SESSION_SECRET: z.string().optional(),
  SESSION_SECRET_FILE: z.string().optional(),
  SESSION_TTL_SEC: IntEnv(604800, 300, 2592000),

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
  OAUTH_PROVIDERS_JSON: z.string().optional(),

  AUTH_PASSCODE: z.string().optional(),
  AUTH_PASSCODE_FILE: z.string().optional(),
  AUTH_PASSCODE_NAME: z.string().optional(),
  AUTH_ALLOWED_USERS: z.string().optional(),
  ADMIN_USERS: z.string().optional(),

  DATABASE_URL: z.string().optional(),
  DEV_DATABASE_URL: z.string().optional(),
  DEFAULT_BILLING_ENABLED: BoolEnv.default(true),
  DEFAULT_SIGNUP_CREDITS: IntEnv(500, 0, 1000000),
  DEFAULT_CHECKIN_CREDITS: IntEnv(50, 0, 100000),
  DEFAULT_CHECKIN_STREAK_BONUS: IntEnv(10, 0, 10000),
  DEFAULT_CHECKIN_MAX_CREDITS: IntEnv(100, 0, 100000),

  INKWASH_UPSTREAM_BASE_URL: z.union([z.literal(''), z.string().url()]).default(''),
  INKWASH_DEFAULT_MODEL_ID: ModelIdSchema.default('default'),
  INKWASH_DEFAULT_MODEL_NAME: z.string().trim().min(1).max(80).default('默认引擎'),
  INKWASH_SEED_MODELS_JSON: z.string().optional(),
  INKWASH_API_KEY: z.string().optional(),
  INKWASH_API_KEY_FILE: z.string().optional(),
  MODAL_PROXY_KEY: z.string().optional(),
  MODAL_PROXY_KEY_FILE: z.string().optional(),
  MODAL_PROXY_SECRET: z.string().optional(),
  MODAL_PROXY_SECRET_FILE: z.string().optional(),
  MODAL_PROXY_AUTH_HOSTS: z.string().optional(),
  INKWASH_MODEL_KEYS_DIR: z.string().default('/run/secrets/inkwash-models'),
  INKWASH_ALLOWED_UPSTREAM_HOSTS: z.string().optional(),
  INKWASH_SCAN_TIMEOUT_MS: IntEnv(300000, 5000, 900000),
  INKWASH_REWRITE_TIMEOUT_MS: IntEnv(600000, 10000, 1200000),
  INKWASH_MAX_QUEUE_DEPTH: IntEnv(8, 1, 100000),
  INKWASH_MAX_CONCURRENCY: IntEnv(1, 1, 10000),
  INKWASH_ACTOR_MAX_CONCURRENT: IntEnv(1, 1, 10000),
  INKWASH_ACTOR_MAX_QUEUED: IntEnv(1, 0, 100000),
  INKWASH_GLOBAL_REQUESTS_PER_MINUTE: IntEnv(30, 1, 1000000),
  INKWASH_SURGICAL_TIMEOUT_MS: IntEnv(360000, 5000, 900000),
  INKWASH_WARM_TTL_SEC: IntEnv(300, 0, 86400),
  INKWASH_HEALTH_COOLDOWN_SEC: IntEnv(20, 0, 3600),

  RATE_LIMIT_SCAN_PER_MIN: IntEnv(30, 1, 100000),
  RATE_LIMIT_REWRITE_PER_MIN: IntEnv(6, 1, 100000),
  RATE_LIMIT_AUTH_PER_MIN: IntEnv(20, 1, 10000),

  TURNSTILE_ENABLED: BoolEnv.default(false),
  TURNSTILE_SITE_KEY: z.string().optional(),
  TURNSTILE_SECRET_KEY: z.string().optional(),
  TURNSTILE_PROTECT_LOGIN: BoolEnv.default(true),
  TURNSTILE_PROTECT_CHECKIN: BoolEnv.default(true),
});

export interface OAuthClientConfig {
  enabled: boolean;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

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
  allowRegistration: boolean;
  showLandingPage: boolean;
  traceUploadMode: TraceUploadMode;
  traceExportDir: string | null;
  devAutoAdmin: boolean;
  sessionSecret: string;
  hasExplicitSessionSecret: boolean;
  sessionTtlSec: number;
  passcode: { enabled: boolean; hash: Buffer | null; displayName: string };
  allowedUsers: Set<string>;
  adminUsers: Set<string>;
  databaseUrl: string | null;
  billingDefaults: {
    billingEnabled: boolean;
    signupBonusCredits: number;
    dailyCheckinCredits: number;
    dailyCheckinStreakBonus: number;
    dailyCheckinMaxCredits: number;
  };
  oauth: {
    google: OAuthClientConfig;
    linuxdo: OAuthClientConfig & { minTrustLevel: number };
    github: OAuthClientConfig;
    customProviders: CustomOAuthProviderConfig[];
  };
  inkwash: {
    upstreamBaseUrl: string;
    bootUpstreamBaseUrl?: string;
    defaultModelId: string;
    defaultModelName: string;
    seedModels: SeedModelConfig[];
    apiKey: string | null;
    modalProxyKey?: string | null;
    modalProxySecret?: string | null;
    modalProxyAuthHosts?: Set<string>;
    modelKeysDir: string;
    allowedUpstreamHosts: Set<string>;
    scanTimeoutMs: number;
    rewriteTimeoutMs: number;
    maxQueueDepth: number;
    globalMaxConcurrent: number;
    actorMaxConcurrent: number;
    actorMaxQueued: number;
    globalRequestsPerMinute: number;
    surgicalTimeoutMs: number;
    warmTtlSec: number;
    healthCooldownSec: number;
  };
  rateLimits: { scanPerMin: number; rewritePerMin: number; authPerMin: number };
  turnstile: {
    enabled: boolean;
    siteKey: string;
    secretKey: string;
    protectLogin: boolean;
    protectCheckin: boolean;
  };
}

export function readRegularKeyFile(filePath: string, fieldName = 'INKWASH_API_KEY_FILE'): string | null {
  const trimmed = filePath.trim();
  if (!trimmed) return null;
  if (!path.isAbsolute(trimmed)) throw new Error(`${fieldName} must be an absolute path: ${trimmed}`);
  if (!existsSync(trimmed)) throw new Error(`${fieldName} does not exist: ${trimmed}`);
  const stat = lstatSync(trimmed);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`${fieldName} must be a regular file (not symlink): ${trimmed}`);
  }
  const content = readFileSync(trimmed, 'utf8').trim();
  if (!content) throw new Error(`${fieldName} is empty: ${trimmed}`);
  return content;
}

export function readSandboxedModelKeyFile(
  rawPath: string,
  allowedDir: string,
  fieldName = 'model.apiKeyRef',
): string {
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.includes('\0')) {
    throw new Error(`${fieldName} must be a non-empty file path inside ${allowedDir}`);
  }
  const resolvedBase = path.resolve(allowedDir);
  const realBase = existsSync(resolvedBase) ? realpathSync(resolvedBase) : resolvedBase;
  const candidate = path.isAbsolute(trimmed) ? path.resolve(trimmed) : path.resolve(realBase, trimmed);
  const outside = (target: string) => {
    const rel = path.relative(realBase, target);
    return !rel || rel.startsWith('..') || path.isAbsolute(rel);
  };
  if (outside(candidate)) throw new Error(`${fieldName} must reside within ${allowedDir}`);
  if (!existsSync(candidate)) throw new Error(`${fieldName} does not exist inside ${allowedDir}`);
  const stat = lstatSync(candidate);
  if (stat.isSymbolicLink() || !stat.isFile()) throw new Error(`${fieldName} must be a regular file (not symlink)`);
  const realCandidate = realpathSync(candidate);
  if (outside(realCandidate)) throw new Error(`${fieldName} resolved outside ${allowedDir}`);
  const content = readFileSync(realCandidate, 'utf8').trim();
  if (!content) throw new Error(`${fieldName} is empty`);
  if (/[\r\n]/.test(content)) throw new Error(`${fieldName} must contain a single-line API key`);
  return content;
}

export function hasSameHttpOrigin(urlA: string, urlB: string): boolean {
  if (!urlA || !urlB) return false;
  try {
    return new URL(urlA).origin === new URL(urlB).origin;
  } catch {
    return false;
  }
}

function isBlockedIpv4Parts(a: number, b: number, c: number, _d: number): boolean {
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19))
  );
}

function parseIpv6Words(rawIp: string): number[] | null {
  try {
    const clean = rawIp.split('%', 1)[0] ?? rawIp;
    const halves = new URL(`http://[${clean}]`).hostname.slice(1, -1).split('::');
    if (halves.length > 2) return null;
    const parsePart = (p: string) => (p ? p.split(':').map((h) => parseInt(h, 16)) : []);
    const left = parsePart(halves[0] ?? '');
    const right = halves.length === 2 ? parsePart(halves[1] ?? '') : [];
    const missing = halves.length === 2 ? 8 - left.length - right.length : 0;
    if (missing < 0) return null;
    const words = [...left, ...Array<number>(missing).fill(0), ...right];
    return words.length === 8 && words.every((w) => Number.isInteger(w) && w >= 0 && w <= 0xffff)
      ? words
      : null;
  } catch {
    return null;
  }
}

export function isBlockedUpstreamIp(rawIp: string): boolean {
  const clean = (rawIp.replace(/^\[|\]$/g, '').split('%', 1)[0] ?? '').trim();
  const family = isIP(clean);
  if (family === 4) {
    const p = clean.split('.').map(Number);
    return p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)
      ? true
      : isBlockedIpv4Parts(p[0]!, p[1]!, p[2]!, p[3]!);
  }
  if (family === 6) {
    const w = parseIpv6Words(clean);
    if (!w) return true;
    const zerosTo = (n: number) => w.slice(0, n).every((x) => x === 0);
    if (zerosTo(8) || (zerosTo(7) && w[7] === 1)) return true;
    const isV4Embedded =
      (zerosTo(5) && w[5] === 0xffff) ||
      (zerosTo(6) && (w[6]! !== 0 || w[7]! > 1)) ||
      (w[0] === 0x0064 && w[1] === 0xff9b && w.slice(2, 6).every((x) => x === 0));
    if (isV4Embedded) {
      return isBlockedIpv4Parts((w[6]! >> 8) & 0xff, w[6]! & 0xff, (w[7]! >> 8) & 0xff, w[7]! & 0xff);
    }
    return (
      (w[0]! & 0xfe00) === 0xfc00 ||
      (w[0]! & 0xffc0) === 0xfe80 ||
      (w[0]! & 0xff00) === 0xff00 ||
      (w[0] === 0x2001 && w[1] === 0x0db8)
    );
  }
  return true;
}

export function normalizeUrlHostname(rawUrl: string): string | null {
  if (!rawUrl) return null;
  try {
    return new URL(rawUrl).hostname.toLowerCase().replace(/^\[|\]$/g, '');
  } catch {
    return null;
  }
}

export function validateDynamicUpstreamTarget(
  targetUrlRaw: string,
  inkwashConfig: { upstreamBaseUrl: string; bootUpstreamBaseUrl?: string; allowedUpstreamHosts?: ReadonlySet<string> },
): { url: URL; hostname: string; exemptFromPrivateBlock: boolean } {
  let url: URL;
  try {
    url = new URL(targetUrlRaw.trim());
  } catch {
    throw new Error('调度地址必须是合法的 HTTP(S) URL');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('调度地址必须为不含账号密码的 HTTP(S) URL');
  }
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const bootHost = normalizeUrlHostname(inkwashConfig.bootUpstreamBaseUrl ?? inkwashConfig.upstreamBaseUrl);
  const explicitlyAllowed = Boolean(inkwashConfig.allowedUpstreamHosts?.has(hostname));

  if (!explicitlyAllowed && isIP(hostname)) {
    if (hostname.startsWith('169.254.') || hostname.startsWith('fe80:') || hostname === '100.100.100.200') {
      throw new Error('禁止将调度地址指向链路本地或云元数据地址');
    }
  }
  if (!explicitlyAllowed && hostname === 'metadata.google.internal') {
    throw new Error('禁止将调度地址指向云元数据域名');
  }

  const exemptFromPrivateBlock = explicitlyAllowed || Boolean(bootHost && hostname === bootHost);
  if (!exemptFromPrivateBlock) {
    if (isIP(hostname)) {
      if (isBlockedUpstreamIp(hostname)) throw new Error('禁止将动态模型调度地址指向回环、内网或保留 IP 地址');
    } else if (
      hostname === 'localhost' ||
      hostname.endsWith('.localhost') ||
      hostname.endsWith('.local') ||
      hostname.endsWith('.internal') ||
      !hostname.includes('.')
    ) {
      throw new Error('禁止将动态模型调度地址指向本地或容器内网主机名');
    }
  }
  return { url, hostname, exemptFromPrivateBlock };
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

const parseCsvSet = (raw?: string, stripBrackets = false): Set<string> => {
  const out = new Set<string>();
  if (!raw?.trim()) return out;
  for (const item of raw.split(',')) {
    const clean = item.trim().toLowerCase();
    const norm = stripBrackets ? clean.replace(/^\[|\]$/g, '') : clean;
    if (norm) out.add(norm);
  }
  return out;
};

const readEnvOrFile = (val: string | undefined, file: string | undefined, fileField: string): string | null =>
  val?.trim() || (file ? readRegularKeyFile(file, fileField) : null) || null;

const parseJsonArrayEnv = <T>(raw: string | undefined, field: string, schema: z.ZodType<T>): T[] => {
  if (!raw?.trim()) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`${field} must be valid JSON.`);
  }
  return z.array(schema).parse(parsed);
};

const buildOAuthClient = (
  id: string | undefined,
  secret: string | undefined,
  redirect: string | undefined,
  defaultRedirect: string,
): OAuthClientConfig => {
  const clientId = id?.trim() ?? '';
  const clientSecret = secret?.trim() ?? '';
  return {
    enabled: Boolean(clientId && clientSecret),
    clientId,
    clientSecret,
    redirectUri: redirect?.trim() || defaultRedirect,
  };
};

export function loadGatewayConfig(env: NodeJS.ProcessEnv = process.env): GatewayConfig {
  const parsed = RawEnvSchema.parse(env);
  const databaseUrl =
    (parsed.NODE_ENV === 'development' && parsed.DEV_DATABASE_URL?.trim()) ||
    parsed.DATABASE_URL?.trim() ||
    null;

  if (parsed.NODE_ENV === 'production' && !databaseUrl && !parsed.AUTH_REQUIRED && !parsed.ALLOW_ANONYMOUS) {
    throw new Error('Production requires AUTH_REQUIRED=true or an explicit ALLOW_ANONYMOUS=true.');
  }
  const publicUrl = parseHttpUrl(parsed.PUBLIC_BASE_URL.trim(), 'PUBLIC_BASE_URL');
  if (publicUrl.search || publicUrl.hash) {
    throw new Error('PUBLIC_BASE_URL must not contain a query string or fragment.');
  }
  const publicBaseUrl = publicUrl.origin + publicUrl.pathname.replace(/\/+$/, '');
  const allowedOrigins = new Set<string>([publicUrl.origin]);
  for (const item of parsed.ALLOWED_ORIGINS.split(',')) {
    const clean = item.trim();
    if (clean) allowedOrigins.add(parseHttpUrl(clean, 'ALLOWED_ORIGINS').origin);
  }

  const google = buildOAuthClient(
    parsed.GOOGLE_CLIENT_ID,
    parsed.GOOGLE_CLIENT_SECRET,
    parsed.GOOGLE_REDIRECT_URI,
    `${publicBaseUrl}/api/auth/callback/google`,
  );
  const linuxdo = {
    ...buildOAuthClient(
      parsed.LINUXDO_CLIENT_ID,
      parsed.LINUXDO_CLIENT_SECRET,
      parsed.LINUXDO_REDIRECT_URI,
      `${publicBaseUrl}/api/auth/callback/linuxdo`,
    ),
    minTrustLevel: parsed.LINUXDO_MIN_TRUST_LEVEL,
  };
  const github = buildOAuthClient(
    parsed.GITHUB_CLIENT_ID,
    parsed.GITHUB_CLIENT_SECRET,
    parsed.GITHUB_REDIRECT_URI,
    `${publicBaseUrl}/api/auth/callback/github`,
  );

  const customProviders = parseJsonArrayEnv(
    parsed.OAUTH_PROVIDERS_JSON,
    'OAUTH_PROVIDERS_JSON',
    CustomOAuthProviderConfigSchema,
  );
  const seenProviders = new Set(['google', 'linuxdo', 'github']);
  for (const p of customProviders) {
    if (seenProviders.has(p.id)) throw new Error(`Duplicate or reserved OAuth provider ID: ${p.id}`);
    seenProviders.add(p.id);
  }

  const rawPasscode = readEnvOrFile(parsed.AUTH_PASSCODE, parsed.AUTH_PASSCODE_FILE, 'AUTH_PASSCODE_FILE') ?? '';
  const passcodeEnabled = rawPasscode.length > 0;
  const seedModels = parseJsonArrayEnv(parsed.INKWASH_SEED_MODELS_JSON, 'INKWASH_SEED_MODELS_JSON', SeedModelSchema);

  const anyOAuthEnabled = google.enabled || linuxdo.enabled || github.enabled || customProviders.length > 0;
  const rawSessionSecret =
    readEnvOrFile(parsed.SESSION_SECRET, parsed.SESSION_SECRET_FILE, 'SESSION_SECRET_FILE') ?? '';
  let sessionSecret = rawSessionSecret;
  if (!sessionSecret) {
    if (parsed.NODE_ENV === 'production' && !databaseUrl && (parsed.AUTH_REQUIRED || anyOAuthEnabled || passcodeEnabled)) {
      throw new Error(
        'SESSION_SECRET (>= 32 chars) is required in production when OAuth, passcode, or AUTH_REQUIRED is enabled.',
      );
    }
    sessionSecret = randomBytes(32).toString('hex');
  } else if (sessionSecret.length < 32) {
    throw new Error('SESSION_SECRET must be at least 32 characters long.');
  }

  const apiKey = readEnvOrFile(parsed.INKWASH_API_KEY, parsed.INKWASH_API_KEY_FILE, 'INKWASH_API_KEY_FILE');
  const modalProxyKey = readEnvOrFile(parsed.MODAL_PROXY_KEY, parsed.MODAL_PROXY_KEY_FILE, 'MODAL_PROXY_KEY_FILE');
  const modalProxySecret = readEnvOrFile(
    parsed.MODAL_PROXY_SECRET,
    parsed.MODAL_PROXY_SECRET_FILE,
    'MODAL_PROXY_SECRET_FILE',
  );
  if (Boolean(modalProxyKey) !== Boolean(modalProxySecret)) {
    throw new Error('MODAL_PROXY_KEY and MODAL_PROXY_SECRET must both be configured together (or both omitted).');
  }

  const normalizedBootUpstream = parsed.INKWASH_UPSTREAM_BASE_URL.replace(/\/+$/, '');
  return {
    nodeEnv: parsed.NODE_ENV,
    host: parsed.HOST?.trim() || (parsed.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1'),
    port: parsed.PORT,
    trustProxy: parsed.TRUST_PROXY,
    hstsMaxAgeSec: parsed.HSTS_MAX_AGE_SEC,
    publicBaseUrl,
    isHttps: publicUrl.protocol === 'https:',
    allowedOrigins,
    authRequired:
      parsed.AUTH_REQUIRED || (parsed.NODE_ENV === 'production' && Boolean(databaseUrl) && !parsed.ALLOW_ANONYMOUS),
    allowRegistration: parsed.ALLOW_REGISTRATION,
    showLandingPage: parsed.SHOW_LANDING_PAGE,
    traceUploadMode: parsed.TRACE_UPLOAD_MODE,
    traceExportDir: parsed.TRACE_EXPORT_DIR?.trim() ? path.resolve(parsed.TRACE_EXPORT_DIR.trim()) : null,
    devAutoAdmin: parsed.DEV_AUTO_ADMIN,
    sessionSecret,
    hasExplicitSessionSecret: rawSessionSecret.length > 0,
    sessionTtlSec: parsed.SESSION_TTL_SEC,
    passcode: {
      enabled: passcodeEnabled,
      hash: passcodeEnabled ? createHash('sha256').update(rawPasscode, 'utf8').digest() : null,
      displayName: parsed.AUTH_PASSCODE_NAME?.trim() || '站点管理员',
    },
    allowedUsers: parseCsvSet(parsed.AUTH_ALLOWED_USERS),
    adminUsers: parseCsvSet(parsed.ADMIN_USERS),
    databaseUrl,
    billingDefaults: {
      billingEnabled: parsed.DEFAULT_BILLING_ENABLED,
      signupBonusCredits: parsed.DEFAULT_SIGNUP_CREDITS,
      dailyCheckinCredits: parsed.DEFAULT_CHECKIN_CREDITS,
      dailyCheckinStreakBonus: parsed.DEFAULT_CHECKIN_STREAK_BONUS,
      dailyCheckinMaxCredits: Math.max(parsed.DEFAULT_CHECKIN_CREDITS, parsed.DEFAULT_CHECKIN_MAX_CREDITS),
    },
    oauth: { google, linuxdo, github, customProviders },
    inkwash: {
      upstreamBaseUrl: normalizedBootUpstream,
      bootUpstreamBaseUrl: normalizedBootUpstream,
      defaultModelId: parsed.INKWASH_DEFAULT_MODEL_ID,
      defaultModelName: parsed.INKWASH_DEFAULT_MODEL_NAME,
      seedModels,
      apiKey,
      modalProxyKey,
      modalProxySecret,
      modalProxyAuthHosts: parseCsvSet(parsed.MODAL_PROXY_AUTH_HOSTS, true),
      modelKeysDir: path.resolve(parsed.INKWASH_MODEL_KEYS_DIR.trim() || '/run/secrets/inkwash-models'),
      allowedUpstreamHosts: parseCsvSet(parsed.INKWASH_ALLOWED_UPSTREAM_HOSTS, true),
      scanTimeoutMs: parsed.INKWASH_SCAN_TIMEOUT_MS,
      rewriteTimeoutMs: parsed.INKWASH_REWRITE_TIMEOUT_MS,
      maxQueueDepth: parsed.INKWASH_MAX_QUEUE_DEPTH,
      globalMaxConcurrent: parsed.INKWASH_MAX_CONCURRENCY,
      actorMaxConcurrent: parsed.INKWASH_ACTOR_MAX_CONCURRENT,
      actorMaxQueued: parsed.INKWASH_ACTOR_MAX_QUEUED,
      globalRequestsPerMinute: parsed.INKWASH_GLOBAL_REQUESTS_PER_MINUTE,
      surgicalTimeoutMs: parsed.INKWASH_SURGICAL_TIMEOUT_MS,
      warmTtlSec: parsed.INKWASH_WARM_TTL_SEC,
      healthCooldownSec: parsed.INKWASH_HEALTH_COOLDOWN_SEC,
    },
    rateLimits: {
      scanPerMin: parsed.RATE_LIMIT_SCAN_PER_MIN,
      rewritePerMin: parsed.RATE_LIMIT_REWRITE_PER_MIN,
      authPerMin: parsed.RATE_LIMIT_AUTH_PER_MIN,
    },
    turnstile: {
      enabled: parsed.TURNSTILE_ENABLED && Boolean(parsed.TURNSTILE_SITE_KEY?.trim() && parsed.TURNSTILE_SECRET_KEY?.trim()),
      siteKey: parsed.TURNSTILE_SITE_KEY?.trim() ?? '',
      secretKey: parsed.TURNSTILE_SECRET_KEY?.trim() ?? '',
      protectLogin: parsed.TURNSTILE_PROTECT_LOGIN,
      protectCheckin: parsed.TURNSTILE_PROTECT_CHECKIN,
    },
  };
}

export function isLoopbackAddress(ip: string | undefined | null): boolean {
  if (!ip) return false;
  const t = ip.trim().toLowerCase();
  return t === '127.0.0.1' || t === '::1' || t === '::ffff:127.0.0.1';
}

export const isLocalDevAuthBypass = (config: GatewayConfig): boolean =>
  config.nodeEnv === 'development' && !config.authRequired;

export function canInjectLocalDevAdmin(config: GatewayConfig, reqIp?: string | null, socketIp?: string | null): boolean {
  if (!isLocalDevAuthBypass(config)) return false;
  if (config.devAutoAdmin) return true;
  if (!isLoopbackAddress(reqIp)) return false;
  return socketIp === undefined || socketIp === null || isLoopbackAddress(socketIp);
}

export function matchesUserAllowEntry(user: AuthUser, allowSet: ReadonlySet<string>): boolean {
  if (allowSet.size === 0) return false;
  const email = user.email?.includes('@') ? user.email.trim().toLowerCase() : undefined;
  return [
    user.id.trim().toLowerCase(),
    user.username ? `${user.provider}:${user.username}`.trim().toLowerCase() : undefined,
    email,
  ].some((v) => Boolean(v && allowSet.has(v)));
}

export function isEnvAdminUser(user: AuthUser | null, adminUsers: Set<string>, allowLocalDevAdmin = false): boolean {
  if (!user) return false;
  if (allowLocalDevAdmin && user.provider === 'dev' && user.id === LOCAL_DEV_ADMIN_USER.id) return true;
  return user.provider === 'passcode' || matchesUserAllowEntry(user, adminUsers);
}

export function isAdminUser(
  user: AuthUser | null,
  adminUsers: Set<string>,
  dbRole?: 'user' | 'admin' | null,
  allowLocalDevAdmin = false,
): boolean {
  return Boolean(user && (dbRole === 'admin' || isEnvAdminUser(user, adminUsers, allowLocalDevAdmin)));
}
