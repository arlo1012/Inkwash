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

const SeedModelSchema = AdminModelUpsertSchema.extend({
  id: ModelIdSchema,
});
export type SeedModelConfig = AdminModelUpsert & { id: string };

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
  HOST: z.string().optional(),
  PORT: IntEnv(18381, 1, 65535),
  TRUST_PROXY: TrustProxyEnv,
  HSTS_MAX_AGE_SEC: IntEnv(300, 0, 63072000),
  PUBLIC_BASE_URL: z.string().default('http://127.0.0.1:18380'),
  ALLOWED_ORIGINS: z.string().default('http://127.0.0.1:18380,http://localhost:18380'),

  // Production must explicitly choose authenticated or anonymous access.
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

  // Persistence & policy defaults
  DATABASE_URL: z.string().optional(),
  DEV_DATABASE_URL: z.string().optional(),
  DEFAULT_BILLING_ENABLED: BoolEnv.default(true),
  DEFAULT_SIGNUP_CREDITS: IntEnv(500, 0, 1000000),
  DEFAULT_CHECKIN_CREDITS: IntEnv(50, 0, 100000),
  DEFAULT_CHECKIN_STREAK_BONUS: IntEnv(10, 0, 10000),
  DEFAULT_CHECKIN_MAX_CREDITS: IntEnv(100, 0, 100000),

  // Deployed Inkwash backend service relay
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

  // Tiered rate limiting
  RATE_LIMIT_SCAN_PER_MIN: IntEnv(30, 1, 100000),
  RATE_LIMIT_REWRITE_PER_MIN: IntEnv(6, 1, 100000),
  RATE_LIMIT_AUTH_PER_MIN: IntEnv(20, 1, 10000),

  // Optional Cloudflare Turnstile bootstrap defaults (can be managed dynamically via PostgreSQL + /admin)
  TURNSTILE_ENABLED: BoolEnv.default(false),
  TURNSTILE_SITE_KEY: z.string().optional(),
  TURNSTILE_SECRET_KEY: z.string().optional(),
  TURNSTILE_PROTECT_LOGIN: BoolEnv.default(true),
  TURNSTILE_PROTECT_CHECKIN: BoolEnv.default(true),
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
  allowRegistration: boolean;
  showLandingPage: boolean;
  traceUploadMode: TraceUploadMode;
  traceExportDir: string | null;
  devAutoAdmin: boolean;
  sessionSecret: string;
  hasExplicitSessionSecret: boolean;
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
    billingEnabled: boolean;
    signupBonusCredits: number;
    dailyCheckinCredits: number;
    dailyCheckinStreakBonus: number;
    dailyCheckinMaxCredits: number;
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
  rateLimits: {
    scanPerMin: number;
    rewritePerMin: number;
    authPerMin: number;
  };
  turnstile: {
    enabled: boolean;
    siteKey: string;
    secretKey: string;
    protectLogin: boolean;
    protectCheckin: boolean;
  };
}

export function readRegularKeyFile(
  filePath: string,
  fieldName = 'INKWASH_API_KEY_FILE',
): string | null {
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
  const candidate = path.isAbsolute(trimmed)
    ? path.resolve(trimmed)
    : path.resolve(realBase, trimmed);
  const preRel = path.relative(realBase, candidate);
  if (!preRel || preRel.startsWith('..') || path.isAbsolute(preRel)) {
    throw new Error(`${fieldName} must reside within ${allowedDir}`);
  }
  if (!existsSync(candidate)) {
    throw new Error(`${fieldName} does not exist inside ${allowedDir}`);
  }
  const stat = lstatSync(candidate);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`${fieldName} must be a regular file (not symlink)`);
  }
  const realCandidate = realpathSync(candidate);
  const realRel = path.relative(realBase, realCandidate);
  if (!realRel || realRel.startsWith('..') || path.isAbsolute(realRel)) {
    throw new Error(`${fieldName} resolved outside ${allowedDir}`);
  }
  const content = readFileSync(realCandidate, 'utf8').trim();
  if (!content) {
    throw new Error(`${fieldName} is empty`);
  }
  if (/[\r\n]/.test(content)) {
    throw new Error(`${fieldName} must contain a single-line API key`);
  }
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
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT / cloud metadata 100.100.100.200)
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / IMDS
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // 192.0.0.0/24, 192.0.2.0/24
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
  if (a >= 224) return true; // multicast & reserved
  return false;
}

function parseIpv6Words(rawIp: string): number[] | null {
  try {
    const clean = rawIp.split('%', 1)[0] ?? rawIp;
    const normalized = new URL(`http://[${clean}]`).hostname.slice(1, -1);
    const halves = normalized.split('::');
    if (halves.length > 2) return null;
    const parsePart = (part: string): number[] =>
      part ? part.split(':').map((hex) => parseInt(hex, 16)) : [];
    const left = parsePart(halves[0] ?? '');
    const right = halves.length === 2 ? parsePart(halves[1] ?? '') : [];
    const missing = halves.length === 2 ? 8 - left.length - right.length : 0;
    if (missing < 0) return null;
    const words = [...left, ...Array<number>(missing).fill(0), ...right];
    if (words.length !== 8 || words.some((w) => !Number.isInteger(w) || w < 0 || w > 0xffff)) {
      return null;
    }
    return words;
  } catch {
    return null;
  }
}

export function isBlockedUpstreamIp(rawIp: string): boolean {
  const clean = (rawIp.replace(/^\[|\]$/g, '').split('%', 1)[0] ?? '').trim();
  const family = isIP(clean);
  if (family === 4) {
    const parts = clean.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return true;
    }
    return isBlockedIpv4Parts(parts[0]!, parts[1]!, parts[2]!, parts[3]!);
  }
  if (family === 6) {
    const w = parseIpv6Words(clean);
    if (!w) return true;
    const isAllZero = w.every((x) => x === 0);
    const isLoopback = w.slice(0, 7).every((x) => x === 0) && w[7] === 1;
    if (isAllZero || isLoopback) return true;
    // IPv4-mapped ::ffff:0:0/96, IPv4-compatible ::/96, or NAT64 64:ff9b::/96
    const isV4Mapped = w.slice(0, 5).every((x) => x === 0) && w[5] === 0xffff;
    const isV4Compat = w.slice(0, 6).every((x) => x === 0) && (w[6]! !== 0 || w[7]! > 1);
    const isNat64 = w[0] === 0x0064 && w[1] === 0xff9b && w.slice(2, 6).every((x) => x === 0);
    if (isV4Mapped || isV4Compat || isNat64) {
      const a = (w[6]! >> 8) & 0xff;
      const b = w[6]! & 0xff;
      const c = (w[7]! >> 8) & 0xff;
      const d = w[7]! & 0xff;
      return isBlockedIpv4Parts(a, b, c, d);
    }
    if ((w[0]! & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
    if ((w[0]! & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((w[0]! & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    if (w[0] === 0x2001 && w[1] === 0x0db8) return true; // 2001:db8::/32 documentation
    return false;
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
  inkwashConfig: {
    upstreamBaseUrl: string;
    bootUpstreamBaseUrl?: string;
    allowedUpstreamHosts?: ReadonlySet<string>;
  },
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
  const bootRef = inkwashConfig.bootUpstreamBaseUrl ?? inkwashConfig.upstreamBaseUrl;
  const bootHost = normalizeUrlHostname(bootRef);
  const explicitlyAllowed = Boolean(inkwashConfig.allowedUpstreamHosts?.has(hostname));

  // Link-local / cloud metadata endpoints are never allowed unless explicitly allowlisted
  if (!explicitlyAllowed && isIP(hostname)) {
    const clean = hostname;
    if (
      clean.startsWith('169.254.') ||
      clean.toLowerCase().startsWith('fe80:') ||
      clean === '100.100.100.200'
    ) {
      throw new Error('禁止将调度地址指向链路本地或云元数据地址');
    }
  }
  if (!explicitlyAllowed && hostname === 'metadata.google.internal') {
    throw new Error('禁止将调度地址指向云元数据域名');
  }

  const exemptFromPrivateBlock = explicitlyAllowed || Boolean(bootHost && hostname === bootHost);

  if (!exemptFromPrivateBlock) {
    if (isIP(hostname)) {
      if (isBlockedUpstreamIp(hostname)) {
        throw new Error('禁止将动态模型调度地址指向回环、内网或保留 IP 地址');
      }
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

export function loadGatewayConfig(env: NodeJS.ProcessEnv = process.env): GatewayConfig {
  const parsed = RawEnvSchema.parse(env);
  const databaseUrl =
    (parsed.NODE_ENV === 'development' && parsed.DEV_DATABASE_URL?.trim()) ||
    parsed.DATABASE_URL?.trim() ||
    null;

  if (
    parsed.NODE_ENV === 'production' &&
    !databaseUrl &&
    !parsed.AUTH_REQUIRED &&
    !parsed.ALLOW_ANONYMOUS
  ) {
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
    (parsed.AUTH_PASSCODE_FILE
      ? readRegularKeyFile(parsed.AUTH_PASSCODE_FILE, 'AUTH_PASSCODE_FILE')
      : null) ||
    '';
  const passcodeEnabled = rawPasscode.length > 0;
  const passcodeHash = passcodeEnabled
    ? createHash('sha256').update(rawPasscode, 'utf8').digest()
    : null;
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

  let seedModels: SeedModelConfig[] = [];
  if (parsed.INKWASH_SEED_MODELS_JSON?.trim()) {
    let rawSeed: unknown;
    try {
      rawSeed = JSON.parse(parsed.INKWASH_SEED_MODELS_JSON);
    } catch {
      throw new Error('INKWASH_SEED_MODELS_JSON must be valid JSON.');
    }
    seedModels = z.array(SeedModelSchema).parse(rawSeed);
  }

  const anyOAuthEnabled =
    googleEnabled || linuxdoEnabled || githubEnabled || customProviders.length > 0;

  const rawSessionSecret =
    parsed.SESSION_SECRET?.trim() ||
    (parsed.SESSION_SECRET_FILE
      ? readRegularKeyFile(parsed.SESSION_SECRET_FILE, 'SESSION_SECRET_FILE')
      : null) ||
    '';
  const hasExplicitSessionSecret = rawSessionSecret.length > 0;
  let sessionSecret = rawSessionSecret;
  if (!sessionSecret) {
    if (
      parsed.NODE_ENV === 'production' &&
      !databaseUrl &&
      (parsed.AUTH_REQUIRED || anyOAuthEnabled || passcodeEnabled)
    ) {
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

  const modalProxyKey =
    parsed.MODAL_PROXY_KEY?.trim() ||
    (parsed.MODAL_PROXY_KEY_FILE
      ? readRegularKeyFile(parsed.MODAL_PROXY_KEY_FILE, 'MODAL_PROXY_KEY_FILE')
      : null) ||
    null;
  const modalProxySecret =
    parsed.MODAL_PROXY_SECRET?.trim() ||
    (parsed.MODAL_PROXY_SECRET_FILE
      ? readRegularKeyFile(parsed.MODAL_PROXY_SECRET_FILE, 'MODAL_PROXY_SECRET_FILE')
      : null) ||
    null;
  if (Boolean(modalProxyKey) !== Boolean(modalProxySecret)) {
    throw new Error(
      'MODAL_PROXY_KEY and MODAL_PROXY_SECRET must both be configured together (or both omitted).',
    );
  }
  const modalProxyAuthHosts = new Set<string>();
  if (parsed.MODAL_PROXY_AUTH_HOSTS?.trim()) {
    for (const rawHost of parsed.MODAL_PROXY_AUTH_HOSTS.split(',')) {
      const normalizedHost = rawHost
        .trim()
        .toLowerCase()
        .replace(/^\[|\]$/g, '');
      if (normalizedHost) modalProxyAuthHosts.add(normalizedHost);
    }
  }

  const modelKeysDir = path.resolve(
    parsed.INKWASH_MODEL_KEYS_DIR.trim() || '/run/secrets/inkwash-models',
  );
  const allowedUpstreamHosts = new Set<string>();
  if (parsed.INKWASH_ALLOWED_UPSTREAM_HOSTS?.trim()) {
    for (const rawHost of parsed.INKWASH_ALLOWED_UPSTREAM_HOSTS.split(',')) {
      const normalizedHost = rawHost
        .trim()
        .toLowerCase()
        .replace(/^\[|\]$/g, '');
      if (normalizedHost) allowedUpstreamHosts.add(normalizedHost);
    }
  }

  const resolvedHost =
    parsed.HOST?.trim() || (parsed.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1');
  const normalizedBootUpstream = parsed.INKWASH_UPSTREAM_BASE_URL.replace(/\/+$/, '');

  return {
    nodeEnv: parsed.NODE_ENV,
    host: resolvedHost,
    port: parsed.PORT,
    trustProxy: parsed.TRUST_PROXY,
    hstsMaxAgeSec: parsed.HSTS_MAX_AGE_SEC,
    publicBaseUrl,
    isHttps,
    allowedOrigins,
    authRequired:
      parsed.AUTH_REQUIRED ||
      (parsed.NODE_ENV === 'production' && Boolean(databaseUrl) && !parsed.ALLOW_ANONYMOUS),
    allowRegistration: parsed.ALLOW_REGISTRATION,
    showLandingPage: parsed.SHOW_LANDING_PAGE,
    traceUploadMode: parsed.TRACE_UPLOAD_MODE,
    traceExportDir: parsed.TRACE_EXPORT_DIR?.trim()
      ? path.resolve(parsed.TRACE_EXPORT_DIR.trim())
      : null,
    devAutoAdmin: parsed.DEV_AUTO_ADMIN,
    sessionSecret,
    hasExplicitSessionSecret,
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
      billingEnabled: parsed.DEFAULT_BILLING_ENABLED,
      signupBonusCredits: parsed.DEFAULT_SIGNUP_CREDITS,
      dailyCheckinCredits: parsed.DEFAULT_CHECKIN_CREDITS,
      dailyCheckinStreakBonus: parsed.DEFAULT_CHECKIN_STREAK_BONUS,
      dailyCheckinMaxCredits: Math.max(
        parsed.DEFAULT_CHECKIN_CREDITS,
        parsed.DEFAULT_CHECKIN_MAX_CREDITS,
      ),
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
      upstreamBaseUrl: normalizedBootUpstream,
      bootUpstreamBaseUrl: normalizedBootUpstream,
      defaultModelId: parsed.INKWASH_DEFAULT_MODEL_ID,
      defaultModelName: parsed.INKWASH_DEFAULT_MODEL_NAME,
      seedModels,
      apiKey,
      modalProxyKey,
      modalProxySecret,
      modalProxyAuthHosts,
      modelKeysDir,
      allowedUpstreamHosts,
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
      enabled:
        parsed.TURNSTILE_ENABLED &&
        Boolean(parsed.TURNSTILE_SITE_KEY?.trim() && parsed.TURNSTILE_SECRET_KEY?.trim()),
      siteKey: parsed.TURNSTILE_SITE_KEY?.trim() ?? '',
      secretKey: parsed.TURNSTILE_SECRET_KEY?.trim() ?? '',
      protectLogin: parsed.TURNSTILE_PROTECT_LOGIN,
      protectCheckin: parsed.TURNSTILE_PROTECT_CHECKIN,
    },
  };
}

export function isLoopbackAddress(ip: string | undefined | null): boolean {
  if (!ip) return false;
  const trimmed = ip.trim().toLowerCase();
  return trimmed === '127.0.0.1' || trimmed === '::1' || trimmed === '::ffff:127.0.0.1';
}

export function isLocalDevAuthBypass(config: GatewayConfig): boolean {
  return config.nodeEnv === 'development' && !config.authRequired;
}

export function canInjectLocalDevAdmin(
  config: GatewayConfig,
  reqIp?: string | null,
  socketIp?: string | null,
): boolean {
  if (!isLocalDevAuthBypass(config)) return false;
  if (config.devAutoAdmin) return true;
  if (!isLoopbackAddress(reqIp)) return false;
  if (socketIp !== undefined && socketIp !== null && !isLoopbackAddress(socketIp)) {
    return false;
  }
  return true;
}

export function matchesUserAllowEntry(user: AuthUser, allowSet: ReadonlySet<string>): boolean {
  if (allowSet.size === 0) return false;
  const verifiedEmail =
    user.email && user.email.includes('@') ? user.email.trim().toLowerCase() : undefined;
  const candidates = [
    user.id.trim().toLowerCase(),
    user.username ? `${user.provider}:${user.username}`.trim().toLowerCase() : undefined,
    verifiedEmail,
  ];
  return candidates.some((value) => Boolean(value && allowSet.has(value)));
}

export function isEnvAdminUser(
  user: AuthUser | null,
  adminUsers: Set<string>,
  allowLocalDevAdmin = false,
): boolean {
  if (!user) return false;
  if (allowLocalDevAdmin && user.provider === 'dev' && user.id === LOCAL_DEV_ADMIN_USER.id) {
    return true;
  }
  if (user.provider === 'passcode') return true;
  return matchesUserAllowEntry(user, adminUsers);
}

export function isAdminUser(
  user: AuthUser | null,
  adminUsers: Set<string>,
  dbRole?: 'user' | 'admin' | null,
  allowLocalDevAdmin = false,
): boolean {
  if (!user) return false;
  if (dbRole === 'admin') return true;
  return isEnvAdminUser(user, adminUsers, allowLocalDevAdmin);
}
