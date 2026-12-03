import type { AdminModelConfig, AdminModelUpsert, ModelAuthMode } from '@inkwash/core';

export interface ModelFormState {
  isNew: boolean;
  id: string;
  name: string;
  description: string;
  upstreamBaseUrl: string;
  authMode: ModelAuthMode;
  apiKeyRef: string;
  inlineApiKey: string;
  hasInlineApiKey: boolean;
  clearInlineApiKey: boolean;
  enabled: boolean;
  isDefault: boolean;
  sortOrder: string;
  supportsScan: boolean;
  supportsSurgical: boolean;
  supportsRewrite: boolean;
  scanCreditsPer1kTokens: string;
  inputCreditsPer1kTokens: string;
  outputCreditsPer1kTokens: string;
  minChargeCredits: string;
  maxConcurrency: string;
  scanTimeoutMs: string;
  surgicalTimeoutMs: string;
  rewriteTimeoutMs: string;
  warmTtlSec: string;
  healthCooldownSec: string;
  healthPath: string;
  authHeader: string;
  authScheme: string;
  notes: string;
}

export function emptyModelForm(): ModelFormState {
  return {
    isNew: true,
    id: '',
    name: '',
    description: '',
    upstreamBaseUrl: '',
    authMode: 'inline',
    apiKeyRef: '',
    inlineApiKey: '',
    hasInlineApiKey: false,
    clearInlineApiKey: false,
    enabled: true,
    isDefault: false,
    sortOrder: '100',
    supportsScan: true,
    supportsSurgical: true,
    supportsRewrite: true,
    scanCreditsPer1kTokens: '',
    inputCreditsPer1kTokens: '',
    outputCreditsPer1kTokens: '',
    minChargeCredits: '',
    maxConcurrency: '1',
    scanTimeoutMs: '300000',
    surgicalTimeoutMs: '360000',
    rewriteTimeoutMs: '600000',
    warmTtlSec: '300',
    healthCooldownSec: '20',
    healthPath: '/health',
    authHeader: 'Authorization',
    authScheme: 'Bearer',
    notes: '',
  };
}

export function modelToForm(m: AdminModelConfig): ModelFormState {
  return {
    isNew: false,
    id: m.id,
    name: m.name,
    description: m.description,
    upstreamBaseUrl: m.upstreamBaseUrl,
    authMode: m.authMode,
    apiKeyRef: m.apiKeyRef ?? '',
    inlineApiKey: '',
    hasInlineApiKey: m.hasInlineApiKey,
    clearInlineApiKey: false,
    enabled: m.enabled,
    isDefault: m.isDefault,
    sortOrder: String(m.sortOrder),
    supportsScan: m.supportsScan,
    supportsSurgical: m.supportsSurgical,
    supportsRewrite: m.supportsRewrite,
    scanCreditsPer1kTokens: String(m.scanCreditsPer1kTokens),
    inputCreditsPer1kTokens: String(m.inputCreditsPer1kTokens),
    outputCreditsPer1kTokens: String(m.outputCreditsPer1kTokens),
    minChargeCredits: String(m.minChargeCredits),
    maxConcurrency: String(m.maxConcurrency),
    scanTimeoutMs: String(m.scanTimeoutMs),
    surgicalTimeoutMs: String(m.surgicalTimeoutMs),
    rewriteTimeoutMs: String(m.rewriteTimeoutMs),
    warmTtlSec: String(m.warmTtlSec ?? 300),
    healthCooldownSec: String(m.healthCooldownSec ?? 20),
    healthPath: m.healthPath ?? '/health',
    authHeader: m.authHeader ?? 'Authorization',
    authScheme: m.authScheme ?? 'Bearer',
    notes: m.notes ?? '',
  };
}

export function parseNonNegInt(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed || !/^\d+$/.test(trimmed)) return null;
  const num = Number(trimmed);
  return Number.isSafeInteger(num) ? num : null;
}

function modelAuthFileRef(form: ModelFormState): string | null {
  return form.authMode === 'file' ? form.apiKeyRef.trim() || null : null;
}

export function buildModelUpsertPayload(form: ModelFormState): AdminModelUpsert | string {
  const scanRate = parseNonNegInt(form.scanCreditsPer1kTokens);
  const inputRate = parseNonNegInt(form.inputCreditsPer1kTokens);
  const outputRate = parseNonNegInt(form.outputCreditsPer1kTokens);
  const minCharge = parseNonNegInt(form.minChargeCredits);
  const concurrency = parseNonNegInt(form.maxConcurrency);
  if (
    scanRate === null ||
    inputRate === null ||
    outputRate === null ||
    minCharge === null ||
    concurrency === null ||
    concurrency < 1
  ) {
    return '请填写合法的非负整数 Token 费率，且最大并发数至少为 1';
  }
  const sortOrderRaw = form.sortOrder.trim();
  const sortOrder = sortOrderRaw === '' ? 100 : parseNonNegInt(sortOrderRaw);
  if (sortOrder === null || sortOrder > 10000) {
    return '排序权重须为 0～10000 之间的非负整数';
  }

  const warmTtlRaw = form.warmTtlSec.trim();
  const warmTtlSec = warmTtlRaw === '' ? 300 : parseNonNegInt(warmTtlRaw);
  if (warmTtlSec === null || warmTtlSec > 86400) {
    return '冷却热窗须为 0～86400 秒之间的非负整数（0 表示常驻不走冷启动锁）';
  }

  const cooldownRaw = form.healthCooldownSec.trim();
  const healthCooldownSec = cooldownRaw === '' ? 20 : parseNonNegInt(cooldownRaw);
  if (healthCooldownSec === null || healthCooldownSec > 3600) {
    return '失败退避冷却须为 0～3600 秒之间的非负整数';
  }

  const healthPath = form.healthPath.trim() || '/health';
  if (!healthPath.startsWith('/') || healthPath.startsWith('//') || /\s/.test(healthPath)) {
    return '健康检测路径须以 / 开头且不能包含空白字符';
  }

  const authHeader = form.authHeader.trim() || 'Authorization';
  if (!/^[A-Za-z0-9-]+$/.test(authHeader) || authHeader.length > 64) {
    return '鉴权请求头名称仅支持字母、数字与连字符';
  }

  const authScheme = form.authScheme.trim();
  if (!/^[A-Za-z0-9._-]*$/.test(authScheme) || authScheme.length > 32) {
    return '鉴权前缀仅支持字母、数字、点、下划线与连字符';
  }

  return {
    ...(form.isNew ? { id: form.id.trim() } : {}),
    name: form.name.trim(),
    description: form.description.trim(),
    upstreamBaseUrl: form.upstreamBaseUrl.trim(),
    authMode: form.authMode,
    apiKeyRef: modelAuthFileRef(form),
    ...(form.authMode === 'inline' && form.inlineApiKey.trim()
      ? { inlineApiKey: form.inlineApiKey.trim() }
      : {}),
    ...(form.clearInlineApiKey ? { clearInlineApiKey: true } : {}),
    enabled: form.enabled,
    isDefault: form.isDefault,
    sortOrder,
    supportsScan: form.supportsScan,
    supportsSurgical: form.supportsSurgical,
    supportsRewrite: form.supportsRewrite,
    scanCreditsPer1kTokens: scanRate,
    inputCreditsPer1kTokens: inputRate,
    outputCreditsPer1kTokens: outputRate,
    minChargeCredits: minCharge,
    maxConcurrency: concurrency,
    scanTimeoutMs: Math.max(5000, Number(form.scanTimeoutMs) || 300000),
    surgicalTimeoutMs: Math.max(5000, Number(form.surgicalTimeoutMs) || 360000),
    rewriteTimeoutMs: Math.max(10000, Number(form.rewriteTimeoutMs) || 600000),
    warmTtlSec,
    healthCooldownSec,
    healthPath,
    authHeader,
    authScheme,
    notes: form.notes.trim(),
  };
}
