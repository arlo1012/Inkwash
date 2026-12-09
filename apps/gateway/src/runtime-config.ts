import { createHash } from 'node:crypto';
import type {
  AdminOAuthProviderUpdate,
  AdminOAuthProviderView,
  AdminSystemConfig,
  AdminSystemConfigUpdate,
} from '@inkwash/core';
import type { GatewayConfig } from './config.js';
import {
  RepositoryError,
  type GatewayRepository,
  type StoredOAuthProviderConfig,
  type StoredSystemConfig,
  type StoredTurnstileConfig,
} from './db/repository.js';
import { createDefaultOAuthRegistry, type OAuthProviderRegistry } from './security/oauth/index.js';
import { decryptSecret, encryptSecret } from './security/secret-box.js';

type BuiltinOAuthKey = 'google' | 'linuxdo' | 'github';
const BUILTIN_OAUTH_KEYS: readonly BuiltinOAuthKey[] = ['google', 'linuxdo', 'github'];

const DEFAULT_STORED_TURNSTILE: StoredTurnstileConfig = {
  enabled: false,
  siteKey: '',
  secretKeyEncrypted: null,
  protectLogin: true,
  protectCheckin: true,
};

function parseValidatedHttpUrl(raw: string, field: string): URL {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new RepositoryError(`${field} 必须是合法的 HTTP(S) URL`, 400, 'VALIDATION_ERROR');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new RepositoryError(`${field} 不能包含账号密码且必须使用 HTTP(S)`, 400, 'VALIDATION_ERROR');
  }
  return url;
}

const normalizeRedirectUri = (raw: string | undefined, fallback: string, field: string): string => {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed) return fallback;
  parseValidatedHttpUrl(trimmed, field);
  return trimmed;
};

const safeDecrypt = (encrypted: string | null, secret: string): string => {
  if (!encrypted) return '';
  try {
    return decryptSecret(encrypted, secret) ?? '';
  } catch {
    return '';
  }
};

export function buildStoredSystemConfigFromBoot(boot: GatewayConfig, sessionSecret: string): StoredSystemConfig {
  const enc = (plain: string) => (plain.trim() ? encryptSecret(plain.trim(), sessionSecret) : null);
  const storeOAuth = (key: BuiltinOAuthKey): StoredOAuthProviderConfig => {
    const p = boot.oauth[key];
    return {
      enabled: p.enabled,
      clientId: p.clientId,
      clientSecretEncrypted: enc(p.clientSecret),
      redirectUri: p.redirectUri,
      ...(key === 'linuxdo' ? { minTrustLevel: boot.oauth.linuxdo.minTrustLevel } : {}),
    };
  };
  return {
    publicBaseUrl: boot.publicBaseUrl,
    allowedOrigins: [...boot.allowedOrigins],
    authRequired: boot.authRequired,
    allowRegistration: boot.allowRegistration,
    showLandingPage: boot.showLandingPage,
    traceUploadMode: boot.traceUploadMode,
    sessionTtlSec: boot.sessionTtlSec,
    allowedUsers: [...boot.allowedUsers],
    adminUsers: [...boot.adminUsers],
    passcodeEnabled: boot.passcode.enabled,
    passcodeHashHex: boot.passcode.hash ? boot.passcode.hash.toString('hex') : null,
    passcodeDisplayName: boot.passcode.displayName,
    oauth: { google: storeOAuth('google'), linuxdo: storeOAuth('linuxdo'), github: storeOAuth('github') },
    turnstile: {
      enabled: boot.turnstile.enabled,
      siteKey: boot.turnstile.siteKey,
      secretKeyEncrypted: enc(boot.turnstile.secretKey),
      protectLogin: boot.turnstile.protectLogin,
      protectCheckin: boot.turnstile.protectCheckin,
    },
    limits: {
      maxQueueDepth: boot.inkwash.maxQueueDepth,
      globalMaxConcurrent: boot.inkwash.globalMaxConcurrent,
      actorMaxConcurrent: boot.inkwash.actorMaxConcurrent,
      actorMaxQueued: boot.inkwash.actorMaxQueued,
      globalRequestsPerMinute: boot.inkwash.globalRequestsPerMinute,
      rateLimitScanPerMin: boot.rateLimits.scanPerMin,
      rateLimitRewritePerMin: boot.rateLimits.rewritePerMin,
      rateLimitAuthPerMin: boot.rateLimits.authPerMin,
    },
  };
}

export interface RuntimeConfigLogger {
  warn(obj: Record<string, unknown>, msg: string): void;
}

export class RuntimeConfigManager {
  private sessionSecret: string;
  private legacySessionSecret: string | null = null;
  private stored: StoredSystemConfig;
  private liveConfig: GatewayConfig;
  private liveOAuthRegistry: OAuthProviderRegistry;
  private hasReloadedOAuth = false;
  private devAuthExplicitlyEnabled = false;
  private updateChain: Promise<void> = Promise.resolve();

  constructor(
    private readonly bootConfig: GatewayConfig,
    private readonly repository: GatewayRepository,
    private readonly injectedRegistry?: OAuthProviderRegistry,
    private readonly onReload?: (next: GatewayConfig) => void,
    private readonly logger?: RuntimeConfigLogger,
  ) {
    this.sessionSecret = bootConfig.sessionSecret;
    this.stored = buildStoredSystemConfigFromBoot(bootConfig, bootConfig.sessionSecret);
    this.liveConfig = bootConfig;
    this.liveOAuthRegistry = injectedRegistry ?? createDefaultOAuthRegistry(bootConfig);
  }

  async init(): Promise<void> {
    if (this.bootConfig.hasExplicitSessionSecret) {
      this.sessionSecret = this.bootConfig.sessionSecret;
      if (this.bootConfig.databaseUrl) {
        const legacy = await this.repository.getExistingRuntimeSecrets?.();
        if (legacy?.sessionSecret && legacy.sessionSecret !== this.sessionSecret) {
          this.legacySessionSecret = legacy.sessionSecret;
        }
      }
    } else if (this.bootConfig.databaseUrl) {
      this.logger?.warn(
        { code: 'SESSION_SECRET_DB_FALLBACK' },
        'SESSION_SECRET is not set in environment; falling back to database-stored runtime secret. Configure SESSION_SECRET (>= 32 chars) for stronger secret isolation.',
      );
      this.sessionSecret = (await this.repository.getOrInitRuntimeSecrets()).sessionSecret;
    }
    const existing = await this.repository.getStoredSystemConfig();
    if (existing) {
      this.stored = existing;
    } else {
      this.stored = buildStoredSystemConfigFromBoot(this.bootConfig, this.sessionSecret);
      if (this.bootConfig.databaseUrl) await this.repository.saveStoredSystemConfig(this.stored);
    }
    this.rebuildSnapshot(false);
  }

  decryptStoredSecret(encrypted: string | null, fieldLabel: string): string {
    if (!encrypted) return '';
    const primary = safeDecrypt(encrypted, this.sessionSecret);
    if (primary) return primary;
    if (this.legacySessionSecret) {
      const fallback = safeDecrypt(encrypted, this.legacySessionSecret);
      if (fallback) return fallback;
    }
    this.logger?.warn(
      { field: fieldLabel, code: 'SECRET_DECRYPT_FAILED' },
      'Stored secret could not be decrypted with current SESSION_SECRET',
    );
    return '';
  }

  isLocalDevNoAuth(): boolean {
    return this.bootConfig.nodeEnv === 'development' && !this.bootConfig.authRequired && !this.devAuthExplicitlyEnabled;
  }

  current(): GatewayConfig {
    return this.liveConfig;
  }

  oauthRegistry(): OAuthProviderRegistry {
    return this.injectedRegistry && !this.hasReloadedOAuth ? this.injectedRegistry : this.liveOAuthRegistry;
  }

  toAdminView(): AdminSystemConfig {
    const toProviderView = (key: BuiltinOAuthKey): AdminOAuthProviderView => {
      const p = this.stored.oauth[key];
      const hasSecret = Boolean(p.clientSecretEncrypted && this.liveConfig.oauth[key].clientSecret);
      return {
        enabled: p.enabled && Boolean(p.clientId) && hasSecret,
        clientId: p.clientId,
        hasClientSecret: hasSecret,
        redirectUri: p.redirectUri,
        ...(key === 'linuxdo' ? { minTrustLevel: p.minTrustLevel ?? 0 } : {}),
      };
    };
    const ts = this.stored.turnstile ?? DEFAULT_STORED_TURNSTILE;
    const hasTsSecret = Boolean(ts.secretKeyEncrypted && this.liveConfig.turnstile.secretKey);
    return {
      publicBaseUrl: this.stored.publicBaseUrl,
      allowedOrigins: [...this.stored.allowedOrigins],
      authRequired: this.stored.authRequired,
      allowRegistration: this.stored.allowRegistration ?? true,
      showLandingPage: this.stored.showLandingPage ?? true,
      traceUploadMode: this.stored.traceUploadMode ?? this.bootConfig.traceUploadMode,
      sessionTtlSec: this.stored.sessionTtlSec,
      allowedUsers: [...this.stored.allowedUsers],
      adminUsers: [...this.stored.adminUsers],
      passcodeEnabled: this.stored.passcodeEnabled,
      passcodeDisplayName: this.stored.passcodeDisplayName,
      hasPasscode: Boolean(this.stored.passcodeHashHex),
      oauth: { google: toProviderView('google'), linuxdo: toProviderView('linuxdo'), github: toProviderView('github') },
      turnstile: {
        enabled: ts.enabled && Boolean(ts.siteKey) && hasTsSecret,
        siteKey: ts.siteKey,
        hasSecretKey: hasTsSecret,
        protectLogin: ts.protectLogin,
        protectCheckin: ts.protectCheckin,
      },
      limits: { ...this.stored.limits },
      localDevBypassActive: this.isLocalDevNoAuth(),
    };
  }

  async update(patch: AdminSystemConfigUpdate): Promise<AdminSystemConfig> {
    const nextOp = this.updateChain.then(() => this.applyUpdate(patch));
    this.updateChain = nextOp.then(() => undefined, () => undefined);
    return nextOp;
  }

  private async applyUpdate(patch: AdminSystemConfigUpdate): Promise<AdminSystemConfig> {
    let nextPublicBaseUrl = this.stored.publicBaseUrl;
    if (patch.publicBaseUrl !== undefined) {
      const url = parseValidatedHttpUrl(patch.publicBaseUrl, '站点根地址');
      if (url.search || url.hash) throw new RepositoryError('站点根地址不能包含查询参数或锚点', 400, 'VALIDATION_ERROR');
      nextPublicBaseUrl = url.origin + url.pathname.replace(/\/+$/, '');
    }

    const nextAllowedOrigins = new Set<string>([new URL(nextPublicBaseUrl).origin]);
    for (const raw of patch.allowedOrigins ?? this.stored.allowedOrigins) {
      const clean = raw.trim();
      if (clean) nextAllowedOrigins.add(parseValidatedHttpUrl(clean, '允许的跨域来源').origin);
    }

    const normUsers = (vals: string[] | undefined, fb: string[]) =>
      vals ? [...new Set(vals.map((s) => s.trim().toLowerCase()).filter(Boolean))] : [...fb];

    let nextPasscodeHashHex = this.stored.passcodeHashHex;
    if (patch.clearPasscode) nextPasscodeHashHex = null;
    else if (patch.newPasscode?.trim()) {
      nextPasscodeHashHex = createHash('sha256').update(patch.newPasscode.trim(), 'utf8').digest('hex');
    }
    const nextPasscodeEnabled = patch.passcodeEnabled ?? this.stored.passcodeEnabled;
    if (nextPasscodeEnabled && !nextPasscodeHashHex) {
      throw new RepositoryError('开启口令门禁前请先设置访问口令', 400, 'VALIDATION_ERROR');
    }

    const updateOAuth = (key: BuiltinOAuthKey): StoredOAuthProviderConfig => {
      const cur = this.stored.oauth[key];
      const inc: AdminOAuthProviderUpdate | undefined = patch.oauth?.[key];
      const defaultRedirect = `${nextPublicBaseUrl}/api/auth/callback/${key}`;
      const nextSecretEnc = inc?.clearClientSecret
        ? null
        : inc?.clientSecret?.trim()
          ? encryptSecret(inc.clientSecret.trim(), this.sessionSecret)
          : cur.clientSecretEncrypted;
      const nextClientId = inc?.clientId !== undefined ? inc.clientId.trim() : cur.clientId;
      const nextRedirectUri =
        inc?.redirectUri !== undefined
          ? normalizeRedirectUri(inc.redirectUri, defaultRedirect, `${key} 回调地址`)
          : cur.redirectUri.startsWith(this.stored.publicBaseUrl)
            ? defaultRedirect
            : cur.redirectUri;
      const nextEnabled = inc?.enabled ?? cur.enabled;
      if (nextEnabled && (!nextClientId || !nextSecretEnc)) {
        throw new RepositoryError(`启用 ${key} 登录前请先填写 Client ID 与 Client Secret`, 400, 'VALIDATION_ERROR');
      }
      return {
        enabled: nextEnabled,
        clientId: nextClientId,
        clientSecretEncrypted: nextSecretEnc,
        redirectUri: nextRedirectUri,
        ...(key === 'linuxdo' ? { minTrustLevel: inc?.minTrustLevel ?? cur.minTrustLevel ?? 0 } : {}),
      };
    };

    const curTs = this.stored.turnstile ?? DEFAULT_STORED_TURNSTILE;
    const nextTsSecret = patch.turnstile?.clearSecretKey
      ? null
      : patch.turnstile?.secretKey?.trim()
        ? encryptSecret(patch.turnstile.secretKey.trim(), this.sessionSecret)
        : curTs.secretKeyEncrypted;
    const nextTsSiteKey = patch.turnstile?.siteKey !== undefined ? patch.turnstile.siteKey.trim() : curTs.siteKey;
    const nextTsEnabled = patch.turnstile?.enabled ?? curTs.enabled;
    if (nextTsEnabled && (!nextTsSiteKey || !nextTsSecret)) {
      throw new RepositoryError('启用 Cloudflare Turnstile 前请先填写 Site Key 与 Secret Key', 400, 'VALIDATION_ERROR');
    }

    const nextAuthRequired = patch.authRequired ?? this.stored.authRequired;
    const nextAdminUsers = normUsers(patch.adminUsers, this.stored.adminUsers);
    const nextOAuth = { google: updateOAuth('google'), linuxdo: updateOAuth('linuxdo'), github: updateOAuth('github') };

    if (nextAuthRequired && !nextPasscodeEnabled) {
      const enabledProviders = [
        ...BUILTIN_OAUTH_KEYS.filter((k) => nextOAuth[k].enabled && nextOAuth[k].clientId && nextOAuth[k].clientSecretEncrypted),
        ...this.bootConfig.oauth.customProviders.map((c) => c.id),
      ];
      const enabledSet = new Set(enabledProviders);
      const hasDbAdmin = await this.repository.hasActiveAdminForProviders(enabledProviders, new Set(nextAdminUsers));
      const hasPrefixedAdmin = nextAdminUsers.some((e) => {
        const idx = e.indexOf(':');
        return idx > 0 && enabledSet.has(e.slice(0, idx));
      });
      const hasEmailAdmin = enabledProviders.some((p) => p !== 'linuxdo') && nextAdminUsers.some((e) => e.includes('@'));
      if (!hasDbAdmin && !hasPrefixedAdmin && !hasEmailAdmin) {
        throw new RepositoryError(
          '至少需保留一种可登录管理员的认证方式，或先开启站长口令门禁，避免管理后台被锁死',
          400,
          'LAST_ADMIN_LOCKOUT',
        );
      }
    }

    const nextStored: StoredSystemConfig = {
      publicBaseUrl: nextPublicBaseUrl,
      allowedOrigins: [...nextAllowedOrigins],
      authRequired: nextAuthRequired,
      allowRegistration: patch.allowRegistration ?? this.stored.allowRegistration ?? true,
      showLandingPage: patch.showLandingPage ?? this.stored.showLandingPage ?? true,
      traceUploadMode: patch.traceUploadMode ?? this.stored.traceUploadMode ?? this.bootConfig.traceUploadMode,
      sessionTtlSec: patch.sessionTtlSec ?? this.stored.sessionTtlSec,
      allowedUsers: normUsers(patch.allowedUsers, this.stored.allowedUsers),
      adminUsers: nextAdminUsers,
      passcodeEnabled: nextPasscodeEnabled,
      passcodeHashHex: nextPasscodeHashHex,
      passcodeDisplayName: patch.passcodeDisplayName?.trim() || this.stored.passcodeDisplayName || '站点管理员',
      oauth: nextOAuth,
      turnstile: {
        enabled: nextTsEnabled,
        siteKey: nextTsSiteKey,
        secretKeyEncrypted: nextTsSecret,
        protectLogin: patch.turnstile?.protectLogin ?? curTs.protectLogin,
        protectCheckin: patch.turnstile?.protectCheckin ?? curTs.protectCheckin,
      },
      limits: { ...this.stored.limits, ...(patch.limits ?? {}) },
    };

    if (patch.authRequired !== undefined) this.devAuthExplicitlyEnabled = patch.authRequired;
    this.stored = await this.repository.saveStoredSystemConfig(nextStored);
    this.rebuildSnapshot(true);
    return this.toAdminView();
  }

  private rebuildSnapshot(markOAuthReloaded: boolean): void {
    const publicUrl = new URL(this.stored.publicBaseUrl);
    const liveOAuth = (key: BuiltinOAuthKey) => {
      const p = this.stored.oauth[key];
      const secret = this.decryptStoredSecret(p.clientSecretEncrypted, `oauth.${key}.clientSecret`);
      return {
        enabled: p.enabled && Boolean(p.clientId && secret),
        clientId: p.clientId,
        clientSecret: secret,
        redirectUri: p.redirectUri,
      };
    };
    const tsStored = this.stored.turnstile ?? DEFAULT_STORED_TURNSTILE;
    const tsSecret = this.decryptStoredSecret(tsStored.secretKeyEncrypted, 'turnstile.secretKey');

    const effectiveAllowedOrigins = new Set(this.stored.allowedOrigins);
    if (this.bootConfig.nodeEnv === 'development') {
      for (const origin of this.bootConfig.allowedOrigins) effectiveAllowedOrigins.add(origin);
    }

    const nextConfig: GatewayConfig = {
      ...this.bootConfig,
      publicBaseUrl: this.stored.publicBaseUrl,
      isHttps: this.bootConfig.nodeEnv === 'development' ? this.bootConfig.isHttps : publicUrl.protocol === 'https:',
      allowedOrigins: effectiveAllowedOrigins,
      authRequired: this.isLocalDevNoAuth() ? false : this.stored.authRequired,
      allowRegistration: this.stored.allowRegistration ?? true,
      showLandingPage: this.stored.showLandingPage ?? true,
      traceUploadMode: this.stored.traceUploadMode ?? this.bootConfig.traceUploadMode,
      sessionSecret: this.sessionSecret,
      sessionTtlSec: this.stored.sessionTtlSec,
      passcode: {
        enabled: this.stored.passcodeEnabled,
        hash: this.stored.passcodeHashHex ? Buffer.from(this.stored.passcodeHashHex, 'hex') : null,
        displayName: this.stored.passcodeDisplayName,
      },
      allowedUsers: new Set(this.stored.allowedUsers),
      adminUsers: new Set(this.stored.adminUsers),
      oauth: {
        google: liveOAuth('google'),
        linuxdo: { ...liveOAuth('linuxdo'), minTrustLevel: this.stored.oauth.linuxdo.minTrustLevel ?? 0 },
        github: liveOAuth('github'),
        customProviders: this.bootConfig.oauth.customProviders,
      },
      inkwash: {
        ...this.bootConfig.inkwash,
        maxQueueDepth: this.stored.limits.maxQueueDepth,
        globalMaxConcurrent: this.stored.limits.globalMaxConcurrent,
        actorMaxConcurrent: this.stored.limits.actorMaxConcurrent,
        actorMaxQueued: this.stored.limits.actorMaxQueued,
        globalRequestsPerMinute: this.stored.limits.globalRequestsPerMinute,
      },
      rateLimits: {
        scanPerMin: this.stored.limits.rateLimitScanPerMin,
        rewritePerMin: this.stored.limits.rateLimitRewritePerMin,
        authPerMin: this.stored.limits.rateLimitAuthPerMin,
      },
      turnstile: {
        enabled: !this.isLocalDevNoAuth() && tsStored.enabled && Boolean(tsStored.siteKey && tsSecret),
        siteKey: tsStored.siteKey,
        secretKey: tsSecret,
        protectLogin: tsStored.protectLogin,
        protectCheckin: tsStored.protectCheckin,
      },
    };

    this.liveConfig = nextConfig;
    if (markOAuthReloaded) this.hasReloadedOAuth = true;
    this.liveOAuthRegistry = createDefaultOAuthRegistry(nextConfig);
    this.onReload?.(nextConfig);
  }
}
