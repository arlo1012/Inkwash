import type {
  AdminSystemConfig,
  AdminSystemConfigUpdate,
  AdminSystemLimits,
  TraceUploadMode,
} from '@inkwash/core';
import { parseNonNegInt } from './adminModelForm';

export interface OAuthFormDraft {
  enabled: boolean;
  clientId: string;
  clientSecret: string;
  clearClientSecret: boolean;
  redirectUri: string;
  minTrustLevel: string;
  hasClientSecret: boolean;
}

export interface SystemFormState {
  publicBaseUrl: string;
  allowedOriginsText: string;
  authRequired: boolean;
  allowRegistration: boolean;
  showLandingPage: boolean;
  traceUploadMode: TraceUploadMode;
  sessionTtlSec: string;
  allowedUsersText: string;
  adminUsersText: string;
  passcodeEnabled: boolean;
  passcodeDisplayName: string;
  newPasscode: string;
  clearPasscode: boolean;
  hasPasscode: boolean;
  localDevBypassActive: boolean;
  oauth: {
    google: OAuthFormDraft;
    linuxdo: OAuthFormDraft;
    github: OAuthFormDraft;
  };
  turnstile: {
    enabled: boolean;
    siteKey: string;
    secretKey: string;
    clearSecretKey: boolean;
    hasSecretKey: boolean;
    protectLogin: boolean;
    protectCheckin: boolean;
  };
  limits: {
    maxQueueDepth: string;
    globalMaxConcurrent: string;
    actorMaxConcurrent: string;
    actorMaxQueued: string;
    globalRequestsPerMinute: string;
    rateLimitScanPerMin: string;
    rateLimitRewritePerMin: string;
    rateLimitAuthPerMin: string;
  };
}

export function systemConfigToForm(cfg: AdminSystemConfig): SystemFormState {
  return {
    publicBaseUrl: cfg.publicBaseUrl,
    allowedOriginsText: cfg.allowedOrigins.join(', '),
    authRequired: cfg.authRequired,
    allowRegistration: cfg.allowRegistration,
    showLandingPage: cfg.showLandingPage,
    traceUploadMode: cfg.traceUploadMode,
    sessionTtlSec: String(cfg.sessionTtlSec),
    allowedUsersText: cfg.allowedUsers.join(', '),
    adminUsersText: cfg.adminUsers.join(', '),
    passcodeEnabled: cfg.passcodeEnabled,
    passcodeDisplayName: cfg.passcodeDisplayName,
    newPasscode: '',
    clearPasscode: false,
    hasPasscode: cfg.hasPasscode,
    localDevBypassActive: cfg.localDevBypassActive,
    oauth: {
      google: {
        enabled: cfg.oauth.google.enabled,
        clientId: cfg.oauth.google.clientId,
        clientSecret: '',
        clearClientSecret: false,
        redirectUri: cfg.oauth.google.redirectUri,
        minTrustLevel: '0',
        hasClientSecret: cfg.oauth.google.hasClientSecret,
      },
      linuxdo: {
        enabled: cfg.oauth.linuxdo.enabled,
        clientId: cfg.oauth.linuxdo.clientId,
        clientSecret: '',
        clearClientSecret: false,
        redirectUri: cfg.oauth.linuxdo.redirectUri,
        minTrustLevel: String(cfg.oauth.linuxdo.minTrustLevel ?? 0),
        hasClientSecret: cfg.oauth.linuxdo.hasClientSecret,
      },
      github: {
        enabled: cfg.oauth.github.enabled,
        clientId: cfg.oauth.github.clientId,
        clientSecret: '',
        clearClientSecret: false,
        redirectUri: cfg.oauth.github.redirectUri,
        minTrustLevel: '0',
        hasClientSecret: cfg.oauth.github.hasClientSecret,
      },
    },
    turnstile: {
      enabled: cfg.turnstile.enabled,
      siteKey: cfg.turnstile.siteKey,
      secretKey: '',
      clearSecretKey: false,
      hasSecretKey: cfg.turnstile.hasSecretKey,
      protectLogin: cfg.turnstile.protectLogin,
      protectCheckin: cfg.turnstile.protectCheckin,
    },
    limits: {
      maxQueueDepth: String(cfg.limits.maxQueueDepth),
      globalMaxConcurrent: String(cfg.limits.globalMaxConcurrent),
      actorMaxConcurrent: String(cfg.limits.actorMaxConcurrent),
      actorMaxQueued: String(cfg.limits.actorMaxQueued),
      globalRequestsPerMinute: String(cfg.limits.globalRequestsPerMinute),
      rateLimitScanPerMin: String(cfg.limits.rateLimitScanPerMin),
      rateLimitRewritePerMin: String(cfg.limits.rateLimitRewritePerMin),
      rateLimitAuthPerMin: String(cfg.limits.rateLimitAuthPerMin),
    },
  };
}

export function buildSystemConfigUpdatePayload(
  form: SystemFormState,
  splitListFn: (raw: string) => string[],
): AdminSystemConfigUpdate | string {
  const sessionTtlSec = parseNonNegInt(form.sessionTtlSec);
  const maxQueueDepth = parseNonNegInt(form.limits.maxQueueDepth);
  const globalMaxConcurrent = parseNonNegInt(form.limits.globalMaxConcurrent);
  const actorMaxConcurrent = parseNonNegInt(form.limits.actorMaxConcurrent);
  const actorMaxQueued = parseNonNegInt(form.limits.actorMaxQueued);
  const globalRequestsPerMinute = parseNonNegInt(form.limits.globalRequestsPerMinute);
  const rateLimitScanPerMin = parseNonNegInt(form.limits.rateLimitScanPerMin);
  const rateLimitRewritePerMin = parseNonNegInt(form.limits.rateLimitRewritePerMin);
  const rateLimitAuthPerMin = parseNonNegInt(form.limits.rateLimitAuthPerMin);
  const minTrustLevel = parseNonNegInt(form.oauth.linuxdo.minTrustLevel);

  if (
    sessionTtlSec === null ||
    maxQueueDepth === null ||
    globalMaxConcurrent === null ||
    actorMaxConcurrent === null ||
    actorMaxQueued === null ||
    globalRequestsPerMinute === null ||
    rateLimitScanPerMin === null ||
    rateLimitRewritePerMin === null ||
    rateLimitAuthPerMin === null ||
    minTrustLevel === null
  ) {
    return '限流与会话时长配置必须为合法非负整数';
  }

  const limits: AdminSystemLimits = {
    maxQueueDepth,
    globalMaxConcurrent,
    actorMaxConcurrent,
    actorMaxQueued,
    globalRequestsPerMinute,
    rateLimitScanPerMin,
    rateLimitRewritePerMin,
    rateLimitAuthPerMin,
  };

  return {
    publicBaseUrl: form.publicBaseUrl.trim(),
    allowedOrigins: splitListFn(form.allowedOriginsText),
    authRequired: form.authRequired,
    allowRegistration: form.allowRegistration,
    showLandingPage: form.showLandingPage,
    traceUploadMode: form.traceUploadMode,
    sessionTtlSec,
    allowedUsers: splitListFn(form.allowedUsersText),
    adminUsers: splitListFn(form.adminUsersText),
    passcodeEnabled: form.passcodeEnabled,
    passcodeDisplayName: form.passcodeDisplayName.trim() || '站点管理员',
    ...(form.newPasscode.trim() ? { newPasscode: form.newPasscode.trim() } : {}),
    ...(form.clearPasscode ? { clearPasscode: true } : {}),
    oauth: {
      google: {
        enabled: form.oauth.google.enabled,
        clientId: form.oauth.google.clientId.trim(),
        redirectUri: form.oauth.google.redirectUri.trim(),
        ...(form.oauth.google.clientSecret.trim()
          ? { clientSecret: form.oauth.google.clientSecret.trim() }
          : {}),
        ...(form.oauth.google.clearClientSecret ? { clearClientSecret: true } : {}),
      },
      linuxdo: {
        enabled: form.oauth.linuxdo.enabled,
        clientId: form.oauth.linuxdo.clientId.trim(),
        redirectUri: form.oauth.linuxdo.redirectUri.trim(),
        minTrustLevel,
        ...(form.oauth.linuxdo.clientSecret.trim()
          ? { clientSecret: form.oauth.linuxdo.clientSecret.trim() }
          : {}),
        ...(form.oauth.linuxdo.clearClientSecret ? { clearClientSecret: true } : {}),
      },
      github: {
        enabled: form.oauth.github.enabled,
        clientId: form.oauth.github.clientId.trim(),
        redirectUri: form.oauth.github.redirectUri.trim(),
        ...(form.oauth.github.clientSecret.trim()
          ? { clientSecret: form.oauth.github.clientSecret.trim() }
          : {}),
        ...(form.oauth.github.clearClientSecret ? { clearClientSecret: true } : {}),
      },
    },
    turnstile: {
      enabled: form.turnstile.enabled,
      siteKey: form.turnstile.siteKey.trim(),
      protectLogin: form.turnstile.protectLogin,
      protectCheckin: form.turnstile.protectCheckin,
      ...(form.turnstile.secretKey.trim() ? { secretKey: form.turnstile.secretKey.trim() } : {}),
      ...(form.turnstile.clearSecretKey ? { clearSecretKey: true } : {}),
    },
    limits,
  };
}
