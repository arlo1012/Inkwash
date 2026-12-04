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

const DEFAULT_STORED_TURNSTILE: StoredTurnstileConfig = {
  enabled: false,
  siteKey: '',
  secretKeyEncrypted: null,
  protectLogin: true,
  protectCheckin: true,
};
import { createDefaultOAuthRegistry, type OAuthProviderRegistry } from './security/oauth/index.js';
import { decryptSecret, encryptSecret } from './security/secret-box.js';

function parseValidatedHttpUrl(raw: string, field: string): URL {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new RepositoryError(`${field} 必须是合法的 HTTP(S) URL`, 400, 'VALIDATION_ERROR');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new RepositoryError(
      `${field} 不能包含账号密码且必须使用 HTTP(S)`,
      400,
      'VALIDATION_ERROR',
    );
  }
  return url;
}

function normalizeRedirectUri(raw: string | undefined, fallback: string, field: string): string {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed) return fallback;
  parseValidatedHttpUrl(trimmed, field);
  return trimmed;
}

function safeDecrypt(encrypted: string | null, secret: string): string {
  if (!encrypted) return '';
  try {
    return decryptSecret(encrypted, secret) ?? '';
  } catch {
    return '';
  }
}

export function buildStoredSystemConfigFromBoot(
  boot: GatewayConfig,
  sessionSecret: string,
): StoredSystemConfig {
  const encryptIfPresent = (plain: string): string | null =>
    plain.trim() ? encryptSecret(plain.trim(), sessionSecret) : null;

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
    oauth: {
      google: {
        enabled: boot.oauth.google.enabled,
        clientId: boot.oauth.google.clientId,
        clientSecretEncrypted: encryptIfPresent(boot.oauth.google.clientSecret),
        redirectUri: boot.oauth.google.redirectUri,
      },
      linuxdo: {
        enabled: boot.oauth.linuxdo.enabled,
        clientId: boot.oauth.linuxdo.clientId,
        clientSecretEncrypted: encryptIfPresent(boot.oauth.linuxdo.clientSecret),
        redirectUri: boot.oauth.linuxdo.redirectUri,
        minTrustLevel: boot.oauth.linuxdo.minTrustLevel,
      },
      github: {
        enabled: boot.oauth.github.enabled,
        clientId: boot.oauth.github.clientId,
        clientSecretEncrypted: encryptIfPresent(boot.oauth.github.clientSecret),
        redirectUri: boot.oauth.github.redirectUri,
      },
    },
    turnstile: {
      enabled: boot.turnstile.enabled,
      siteKey: boot.turnstile.siteKey,
      secretKeyEncrypted: encryptIfPresent(boot.turnstile.secretKey),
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
      const secrets = await this.repository.getOrInitRuntimeSecrets();
      this.sessionSecret = secrets.sessionSecret;
    }

    const existing = await this.repository.getStoredSystemConfig();
    if (existing) {
      this.stored = existing;
    } else {
      this.stored = buildStoredSystemConfigFromBoot(this.bootConfig, this.sessionSecret);
      if (this.bootConfig.databaseUrl) {
        await this.repository.saveStoredSystemConfig(this.stored);
      }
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
    return (
      this.bootConfig.nodeEnv === 'development' &&
      !this.bootConfig.authRequired &&
      !this.devAuthExplicitlyEnabled
    );
  }

  current(): GatewayConfig {
    return this.liveConfig;
  }

  oauthRegistry(): OAuthProviderRegistry {
    if (this.injectedRegistry && !this.hasReloadedOAuth) {
      return this.injectedRegistry;
    }
    return this.liveOAuthRegistry;
  }

  toAdminView(): AdminSystemConfig {
    const toProviderView = (
      p: StoredOAuthProviderConfig,
      decryptedSecret: string,
      includeTrustLevel = false,
    ): AdminOAuthProviderView => {
      const hasValidSecret = Boolean(p.clientSecretEncrypted && decryptedSecret);
      return {
        enabled: p.enabled && Boolean(p.clientId) && hasValidSecret,
        clientId: p.clientId,
        hasClientSecret: hasValidSecret,
        redirectUri: p.redirectUri,
        ...(includeTrustLevel ? { minTrustLevel: p.minTrustLevel ?? 0 } : {}),
      };
    };

    const turnstileCfg = this.stored.turnstile ?? DEFAULT_STORED_TURNSTILE;
    const hasValidTurnstileSecret = Boolean(
      turnstileCfg.secretKeyEncrypted && this.liveConfig.turnstile.secretKey,
    );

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
      oauth: {
        google: toProviderView(this.stored.oauth.google, this.liveConfig.oauth.google.clientSecret),
        linuxdo: toProviderView(
          this.stored.oauth.linuxdo,
          this.liveConfig.oauth.linuxdo.clientSecret,
          true,
        ),
        github: toProviderView(this.stored.oauth.github, this.liveConfig.oauth.github.clientSecret),
      },
      turnstile: {
        enabled: turnstileCfg.enabled && Boolean(turnstileCfg.siteKey) && hasValidTurnstileSecret,
        siteKey: turnstileCfg.siteKey,
        hasSecretKey: hasValidTurnstileSecret,
        protectLogin: turnstileCfg.protectLogin,
        protectCheckin: turnstileCfg.protectCheckin,
      },
      limits: { ...this.stored.limits },
      localDevBypassActive: this.isLocalDevNoAuth(),
    };
  }

  async update(patch: AdminSystemConfigUpdate): Promise<AdminSystemConfig> {
    const nextOp = this.updateChain.then(() => this.applyUpdate(patch));
    this.updateChain = nextOp.then(
      () => undefined,
      () => undefined,
    );
    return nextOp;
  }

  private async applyUpdate(patch: AdminSystemConfigUpdate): Promise<AdminSystemConfig> {
    let nextPublicBaseUrl = this.stored.publicBaseUrl;
    if (patch.publicBaseUrl !== undefined) {
      const url = parseValidatedHttpUrl(patch.publicBaseUrl, '站点根地址');
      if (url.search || url.hash) {
        throw new RepositoryError('站点根地址不能包含查询参数或锚点', 400, 'VALIDATION_ERROR');
      }
      nextPublicBaseUrl = url.origin + url.pathname.replace(/\/+$/, '');
    }

    const baseOrigin = new URL(nextPublicBaseUrl).origin;
    const nextAllowedOrigins = new Set<string>([baseOrigin]);
    const originInputs = patch.allowedOrigins ?? this.stored.allowedOrigins;
    for (const raw of originInputs) {
      const clean = raw.trim();
      if (!clean) continue;
      nextAllowedOrigins.add(parseValidatedHttpUrl(clean, '允许的跨域来源').origin);
    }

    const normalizeUserList = (values: string[] | undefined, fallback: string[]): string[] => {
      if (!values) return [...fallback];
      return [...new Set(values.map((s) => s.trim().toLowerCase()).filter(Boolean))];
    };

    let nextPasscodeHashHex = this.stored.passcodeHashHex;
    if (patch.clearPasscode) {
      nextPasscodeHashHex = null;
    } else if (patch.newPasscode?.trim()) {
      nextPasscodeHashHex = createHash('sha256')
        .update(patch.newPasscode.trim(), 'utf8')
        .digest('hex');
    }

    const nextPasscodeEnabled = patch.passcodeEnabled ?? this.stored.passcodeEnabled;
    if (nextPasscodeEnabled && !nextPasscodeHashHex) {
      throw new RepositoryError('开启口令门禁前请先设置访问口令', 400, 'VALIDATION_ERROR');
    }

    const updateOAuthProvider = (
      current: StoredOAuthProviderConfig,
      incoming: AdminOAuthProviderUpdate | undefined,
      providerKey: 'google' | 'linuxdo' | 'github',
      withTrustLevel = false,
    ): StoredOAuthProviderConfig => {
      const defaultRedirect = `${nextPublicBaseUrl}/api/auth/callback/${providerKey}`;
      let nextSecretEnc = current.clientSecretEncrypted;
      if (incoming?.clearClientSecret) {
        nextSecretEnc = null;
      } else if (incoming?.clientSecret?.trim()) {
        nextSecretEnc = encryptSecret(incoming.clientSecret.trim(), this.sessionSecret);
      }
      const nextClientId =
        incoming?.clientId !== undefined ? incoming.clientId.trim() : current.clientId;
      const nextRedirectUri =
        incoming?.redirectUri !== undefined
          ? normalizeRedirectUri(incoming.redirectUri, defaultRedirect, `${providerKey} 回调地址`)
          : current.redirectUri.startsWith(this.stored.publicBaseUrl)
            ? defaultRedirect
            : current.redirectUri;
      const nextEnabled = incoming?.enabled ?? current.enabled;
      if (nextEnabled && (!nextClientId || !nextSecretEnc)) {
        throw new RepositoryError(
          `启用 ${providerKey} 登录前请先填写 Client ID 与 Client Secret`,
          400,
          'VALIDATION_ERROR',
        );
      }
      return {
        enabled: nextEnabled,
        clientId: nextClientId,
        clientSecretEncrypted: nextSecretEnc,
        redirectUri: nextRedirectUri,
        ...(withTrustLevel
          ? { minTrustLevel: incoming?.minTrustLevel ?? current.minTrustLevel ?? 0 }
          : {}),
      };
    };

    const currentTurnstile = this.stored.turnstile ?? DEFAULT_STORED_TURNSTILE;
    let nextTurnstileSecretEnc = currentTurnstile.secretKeyEncrypted;
    if (patch.turnstile?.clearSecretKey) {
      nextTurnstileSecretEnc = null;
    } else if (patch.turnstile?.secretKey?.trim()) {
      nextTurnstileSecretEnc = encryptSecret(patch.turnstile.secretKey.trim(), this.sessionSecret);
    }
    const nextTurnstileSiteKey =
      patch.turnstile?.siteKey !== undefined
        ? patch.turnstile.siteKey.trim()
        : currentTurnstile.siteKey;
    const nextTurnstileEnabled = patch.turnstile?.enabled ?? currentTurnstile.enabled;
    if (nextTurnstileEnabled && (!nextTurnstileSiteKey || !nextTurnstileSecretEnc)) {
      throw new RepositoryError(
        '启用 Cloudflare Turnstile 前请先填写 Site Key 与 Secret Key',
        400,
        'VALIDATION_ERROR',
      );
    }

    const nextAuthRequired = patch.authRequired ?? this.stored.authRequired;
    const nextAdminUsers = normalizeUserList(patch.adminUsers, this.stored.adminUsers);
    const nextOAuth = {
      google: updateOAuthProvider(this.stored.oauth.google, patch.oauth?.google, 'google'),
      linuxdo: updateOAuthProvider(
        this.stored.oauth.linuxdo,
        patch.oauth?.linuxdo,
        'linuxdo',
        true,
      ),
      github: updateOAuthProvider(this.stored.oauth.github, patch.oauth?.github, 'github'),
    };

    if (nextAuthRequired && !nextPasscodeEnabled) {
      const enabledProviders: string[] = [];
      if (
        nextOAuth.google.enabled &&
        nextOAuth.google.clientId &&
        nextOAuth.google.clientSecretEncrypted
      ) {
        enabledProviders.push('google');
      }
      if (
        nextOAuth.linuxdo.enabled &&
        nextOAuth.linuxdo.clientId &&
        nextOAuth.linuxdo.clientSecretEncrypted
      ) {
        enabledProviders.push('linuxdo');
      }
      if (
        nextOAuth.github.enabled &&
        nextOAuth.github.clientId &&
        nextOAuth.github.clientSecretEncrypted
      ) {
        enabledProviders.push('github');
      }
      for (const custom of this.bootConfig.oauth.customProviders) {
        enabledProviders.push(custom.id);
      }

      const enabledProviderSet = new Set(enabledProviders);
      const adminAllowSet = new Set(nextAdminUsers);
      const hasDbAdmin = await this.repository.hasActiveAdminForProviders(
        enabledProviders,
        adminAllowSet,
      );
      const hasProviderPrefixedAdmin = nextAdminUsers.some((entry) => {
        const colon = entry.indexOf(':');
        if (colon <= 0) return false;
        const provider = entry.slice(0, colon);
        return enabledProviderSet.has(provider);
      });
      // Email-based adminUsers can match Google/GitHub/custom OIDC verified emails (Linux.do uses private relay unless already linked in DB).
      const hasEmailCapableProvider = enabledProviders.some((p) => p !== 'linuxdo');
      const hasEmailAdmin =
        hasEmailCapableProvider && nextAdminUsers.some((entry) => entry.includes('@'));

      if (!hasDbAdmin && !hasProviderPrefixedAdmin && !hasEmailAdmin) {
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
      traceUploadMode:
        patch.traceUploadMode ?? this.stored.traceUploadMode ?? this.bootConfig.traceUploadMode,
      sessionTtlSec: patch.sessionTtlSec ?? this.stored.sessionTtlSec,
      allowedUsers: normalizeUserList(patch.allowedUsers, this.stored.allowedUsers),
      adminUsers: nextAdminUsers,
      passcodeEnabled: nextPasscodeEnabled,
      passcodeHashHex: nextPasscodeHashHex,
      passcodeDisplayName:
        patch.passcodeDisplayName?.trim() || this.stored.passcodeDisplayName || '站点管理员',
      oauth: nextOAuth,
      turnstile: {
        enabled: nextTurnstileEnabled,
        siteKey: nextTurnstileSiteKey,
        secretKeyEncrypted: nextTurnstileSecretEnc,
        protectLogin: patch.turnstile?.protectLogin ?? currentTurnstile.protectLogin,
        protectCheckin: patch.turnstile?.protectCheckin ?? currentTurnstile.protectCheckin,
      },
      limits: {
        ...this.stored.limits,
        ...(patch.limits ?? {}),
      },
    };

    if (patch.authRequired !== undefined) {
      this.devAuthExplicitlyEnabled = patch.authRequired;
    }

    this.stored = await this.repository.saveStoredSystemConfig(nextStored);
    this.rebuildSnapshot(true);
    return this.toAdminView();
  }

  private rebuildSnapshot(markOAuthReloaded: boolean): void {
    const publicUrl = new URL(this.stored.publicBaseUrl);
    const googleSecret = this.decryptStoredSecret(
      this.stored.oauth.google.clientSecretEncrypted,
      'oauth.google.clientSecret',
    );
    const linuxdoSecret = this.decryptStoredSecret(
      this.stored.oauth.linuxdo.clientSecretEncrypted,
      'oauth.linuxdo.clientSecret',
    );
    const githubSecret = this.decryptStoredSecret(
      this.stored.oauth.github.clientSecretEncrypted,
      'oauth.github.clientSecret',
    );
    const turnstileStored = this.stored.turnstile ?? DEFAULT_STORED_TURNSTILE;
    const turnstileSecret = this.decryptStoredSecret(
      turnstileStored.secretKeyEncrypted,
      'turnstile.secretKey',
    );

    const effectiveAllowedOrigins = new Set(this.stored.allowedOrigins);
    if (this.bootConfig.nodeEnv === 'development') {
      for (const origin of this.bootConfig.allowedOrigins) {
        effectiveAllowedOrigins.add(origin);
      }
    }
    const effectiveIsHttps =
      this.bootConfig.nodeEnv === 'development'
        ? this.bootConfig.isHttps
        : publicUrl.protocol === 'https:';

    const nextConfig: GatewayConfig = {
      ...this.bootConfig,
      publicBaseUrl: this.stored.publicBaseUrl,
      isHttps: effectiveIsHttps,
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
        google: {
          enabled:
            this.stored.oauth.google.enabled &&
            Boolean(this.stored.oauth.google.clientId && googleSecret),
          clientId: this.stored.oauth.google.clientId,
          clientSecret: googleSecret,
          redirectUri: this.stored.oauth.google.redirectUri,
        },
        linuxdo: {
          enabled:
            this.stored.oauth.linuxdo.enabled &&
            Boolean(this.stored.oauth.linuxdo.clientId && linuxdoSecret),
          clientId: this.stored.oauth.linuxdo.clientId,
          clientSecret: linuxdoSecret,
          redirectUri: this.stored.oauth.linuxdo.redirectUri,
          minTrustLevel: this.stored.oauth.linuxdo.minTrustLevel ?? 0,
        },
        github: {
          enabled:
            this.stored.oauth.github.enabled &&
            Boolean(this.stored.oauth.github.clientId && githubSecret),
          clientId: this.stored.oauth.github.clientId,
          clientSecret: githubSecret,
          redirectUri: this.stored.oauth.github.redirectUri,
        },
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
        enabled:
          !this.isLocalDevNoAuth() &&
          turnstileStored.enabled &&
          Boolean(turnstileStored.siteKey && turnstileSecret),
        siteKey: turnstileStored.siteKey,
        secretKey: turnstileSecret,
        protectLogin: turnstileStored.protectLogin,
        protectCheckin: turnstileStored.protectCheckin,
      },
    };

    this.liveConfig = nextConfig;
    if (markOAuthReloaded) {
      this.hasReloadedOAuth = true;
    }
    this.liveOAuthRegistry = createDefaultOAuthRegistry(nextConfig);
    this.onReload?.(nextConfig);
  }
}
