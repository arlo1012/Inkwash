import type { AdminModelUpsert } from '@inkwash/core';
import { RepositoryError, type DbModelRecord } from '../repository.js';
import { resolveModelUpsertCredentials, type MemoryStore } from '../shared.js';

export function seedMemoryModels(store: MemoryStore): void {
  if (store.models.size > 0) return;
  const now = new Date().toISOString();
  if (store.config.inkwash.seedModels.length > 0) {
    for (const seed of store.config.inkwash.seedModels) {
      store.models.set(seed.id, {
        id: seed.id,
        name: seed.name,
        description: seed.description,
        upstreamBaseUrl: seed.upstreamBaseUrl.replace(/\/+$/, ''),
        authMode: seed.authMode,
        apiKeyRef: seed.authMode === 'file' ? (seed.apiKeyRef ?? null) : null,
        apiKeyEncrypted: null,
        hasInlineApiKey: false,
        enabled: seed.enabled,
        isDefault: seed.isDefault,
        sortOrder: seed.sortOrder,
        supportsScan: seed.supportsScan,
        supportsSurgical: seed.supportsSurgical,
        supportsRewrite: seed.supportsRewrite,
        scanCreditsPer1kTokens: seed.scanCreditsPer1kTokens,
        inputCreditsPer1kTokens: seed.inputCreditsPer1kTokens,
        outputCreditsPer1kTokens: seed.outputCreditsPer1kTokens,
        minChargeCredits: seed.minChargeCredits,
        maxConcurrency: seed.maxConcurrency,
        scanTimeoutMs: seed.scanTimeoutMs,
        surgicalTimeoutMs: seed.surgicalTimeoutMs,
        rewriteTimeoutMs: seed.rewriteTimeoutMs,
        warmTtlSec: seed.warmTtlSec,
        healthCooldownSec: seed.healthCooldownSec,
        healthPath: seed.healthPath,
        authHeader: seed.authHeader,
        authScheme: seed.authScheme,
        notes: seed.notes,
        createdAt: now,
        updatedAt: now,
      });
    }
  } else if (store.config.inkwash.upstreamBaseUrl) {
    const modelId = store.config.inkwash.defaultModelId;
    store.models.set(modelId, {
      id: modelId,
      name: store.config.inkwash.defaultModelName,
      description: '',
      upstreamBaseUrl: store.config.inkwash.upstreamBaseUrl,
      authMode: 'default',
      apiKeyRef: null,
      apiKeyEncrypted: null,
      hasInlineApiKey: false,
      enabled: true,
      isDefault: true,
      sortOrder: 10,
      supportsScan: true,
      supportsSurgical: true,
      supportsRewrite: true,
      scanCreditsPer1kTokens: 1,
      inputCreditsPer1kTokens: 2,
      outputCreditsPer1kTokens: 6,
      minChargeCredits: 1,
      maxConcurrency: store.config.inkwash.globalMaxConcurrent,
      scanTimeoutMs: store.config.inkwash.scanTimeoutMs,
      surgicalTimeoutMs: store.config.inkwash.surgicalTimeoutMs,
      rewriteTimeoutMs: store.config.inkwash.rewriteTimeoutMs,
      warmTtlSec: store.config.inkwash.warmTtlSec,
      healthCooldownSec: store.config.inkwash.healthCooldownSec,
      healthPath: '/health',
      authHeader: 'Authorization',
      authScheme: 'Bearer',
      notes: '',
      createdAt: now,
      updatedAt: now,
    });
  }
}

export function listMemoryModels(
  store: MemoryStore,
  includeDisabled = false,
): Promise<DbModelRecord[]> {
  return Promise.resolve(
    [...store.models.values()]
      .filter((m) => includeDisabled || m.enabled)
      .sort(
        (a, b) =>
          Number(b.isDefault) - Number(a.isDefault) ||
          a.sortOrder - b.sortOrder ||
          a.id.localeCompare(b.id),
      )
      .map((m) => ({ ...m })),
  );
}

export function getMemoryModelById(store: MemoryStore, id: string): Promise<DbModelRecord | null> {
  const m = store.models.get(id);
  return Promise.resolve(m ? { ...m } : null);
}

export async function getMemoryDefaultModel(store: MemoryStore): Promise<DbModelRecord | null> {
  const list = await listMemoryModels(store, false);
  return list[0] ?? null;
}

export function upsertMemoryModel(
  store: MemoryStore,
  id: string,
  input: AdminModelUpsert,
  encryptedInlineKey?: string | null,
): Promise<DbModelRecord> {
  const existing = store.models.get(id);
  const otherEnabled = [...store.models.values()].filter((m) => m.enabled && m.id !== id);
  if (!input.enabled && existing?.enabled && otherEnabled.length === 0) {
    return Promise.reject(
      new RepositoryError('至少需要保留一个启用状态的模型', 400, 'LAST_ENABLED_MODEL'),
    );
  }
  if (input.isDefault && !input.enabled) {
    return Promise.reject(
      new RepositoryError('默认模型必须处于启用状态', 400, 'DEFAULT_MODEL_MUST_BE_ENABLED'),
    );
  }
  if (input.isDefault) {
    for (const m of store.models.values()) {
      if (m.id !== id && m.isDefault) m.isDefault = false;
    }
  } else if (existing?.isDefault && otherEnabled.length > 0) {
    const nextDef = otherEnabled.sort(
      (a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id),
    )[0];
    if (nextDef) nextDef.isDefault = true;
  }

  const nextIsDefault = input.isDefault || (otherEnabled.length === 0 && input.enabled);
  const { normalizedUpstreamUrl, nextEncrypted, nextApiKeyRef } = resolveModelUpsertCredentials(
    input,
    existing
      ? {
          upstreamBaseUrl: existing.upstreamBaseUrl,
          apiKeyEncrypted: existing.apiKeyEncrypted,
          apiKeyRef: existing.apiKeyRef,
        }
      : null,
    encryptedInlineKey,
  );

  const now = new Date().toISOString();
  const record: DbModelRecord = {
    id,
    name: input.name,
    description: input.description,
    upstreamBaseUrl: normalizedUpstreamUrl,
    authMode: input.authMode,
    apiKeyRef: nextApiKeyRef,
    apiKeyEncrypted: nextEncrypted,
    hasInlineApiKey: Boolean(nextEncrypted),
    enabled: input.enabled,
    isDefault: nextIsDefault,
    sortOrder: input.sortOrder,
    supportsScan: input.supportsScan,
    supportsSurgical: input.supportsSurgical,
    supportsRewrite: input.supportsRewrite,
    scanCreditsPer1kTokens: input.scanCreditsPer1kTokens,
    inputCreditsPer1kTokens: input.inputCreditsPer1kTokens,
    outputCreditsPer1kTokens: input.outputCreditsPer1kTokens,
    minChargeCredits: input.minChargeCredits,
    maxConcurrency: input.maxConcurrency,
    scanTimeoutMs: input.scanTimeoutMs,
    surgicalTimeoutMs: input.surgicalTimeoutMs,
    rewriteTimeoutMs: input.rewriteTimeoutMs,
    warmTtlSec: input.warmTtlSec,
    healthCooldownSec: input.healthCooldownSec,
    healthPath: input.healthPath,
    authHeader: input.authHeader,
    authScheme: input.authScheme,
    notes: input.notes,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  store.models.set(id, record);
  return Promise.resolve({ ...record });
}

export function deleteMemoryModel(store: MemoryStore, id: string): Promise<void> {
  const existing = store.models.get(id);
  if (!existing) return Promise.reject(new RepositoryError('模型不存在', 404, 'MODEL_NOT_FOUND'));
  const otherEnabled = [...store.models.values()].filter((m) => m.enabled && m.id !== id);
  if (existing.enabled && otherEnabled.length === 0) {
    return Promise.reject(
      new RepositoryError('不能删除最后一个启用的模型', 400, 'LAST_ENABLED_MODEL'),
    );
  }
  store.models.delete(id);
  if (existing.isDefault && otherEnabled.length > 0) {
    const nextDef = otherEnabled.sort(
      (a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id),
    )[0];
    if (nextDef) nextDef.isDefault = true;
  }
  return Promise.resolve();
}
