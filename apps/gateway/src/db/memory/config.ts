import { randomBytes } from 'node:crypto';
import { CreditsPolicySettingsSchema, type CreditsPolicySettings } from '@inkwash/core';
import {
  StoredSystemConfigSchema,
  type RuntimeSecretsRecord,
  type StoredSystemConfig,
} from '../repository.js';
import type { MemoryStore } from '../shared.js';

export function getMemoryCreditsPolicy(store: MemoryStore): Promise<CreditsPolicySettings> {
  return Promise.resolve({ ...store.policy });
}

export function updateMemoryCreditsPolicy(
  store: MemoryStore,
  patch: Partial<CreditsPolicySettings>,
): Promise<CreditsPolicySettings> {
  const next = CreditsPolicySettingsSchema.parse({ ...store.policy, ...patch });
  if (next.dailyCheckinMaxCredits < next.dailyCheckinCredits) {
    next.dailyCheckinMaxCredits = next.dailyCheckinCredits;
  }
  store.policy = next;
  return Promise.resolve({ ...store.policy });
}

export function getMemoryExistingRuntimeSecrets(
  store: MemoryStore,
): Promise<RuntimeSecretsRecord | null> {
  return Promise.resolve(store.runtimeSecrets ? { ...store.runtimeSecrets } : null);
}

export function getOrInitMemoryRuntimeSecrets(
  store: MemoryStore,
  seedSecret?: string,
): Promise<RuntimeSecretsRecord> {
  if (!store.runtimeSecrets) {
    store.runtimeSecrets = {
      sessionSecret:
        seedSecret && seedSecret.length >= 32 ? seedSecret : randomBytes(32).toString('hex'),
    };
  }
  return Promise.resolve({ ...store.runtimeSecrets });
}

export function getMemoryStoredSystemConfig(
  store: MemoryStore,
): Promise<StoredSystemConfig | null> {
  if (!store.storedSystemConfig) return Promise.resolve(null);
  const parsed = StoredSystemConfigSchema.safeParse(store.storedSystemConfig);
  return Promise.resolve(parsed.success ? structuredClone(parsed.data) : null);
}

export function saveMemoryStoredSystemConfig(
  store: MemoryStore,
  value: StoredSystemConfig,
): Promise<StoredSystemConfig> {
  store.storedSystemConfig = structuredClone(value);
  return Promise.resolve(structuredClone(store.storedSystemConfig));
}
