import type { UserApiKeyItem } from '@inkwash/core';
import {
  RepositoryError,
  type ApiKeyAuthRecord,
  type ApiKeyCreateInput,
  type ApiKeyFilter,
  type PagedResult,
} from '../repository.js';
import { clampPagination, type MemoryStore, type StoredApiKeyRecord } from '../shared.js';

function toPublicApiKey(
  store: MemoryStore,
  rec: StoredApiKeyRecord,
  includeUser = false,
): UserApiKeyItem {
  const user = includeUser ? store.users.get(rec.userId) : undefined;
  return {
    id: rec.id,
    userId: rec.userId,
    ...(includeUser ? { userName: user?.name ?? null, userEmail: user?.email ?? null } : {}),
    name: rec.name,
    keyPrefix: rec.keyPrefix,
    status: rec.status,
    lastUsedAt: rec.lastUsedAt,
    expiresAt: rec.expiresAt,
    createdAt: rec.createdAt,
    revokedAt: rec.revokedAt,
  };
}

export function listMemoryUserApiKeys(
  store: MemoryStore,
  userId: string,
): Promise<UserApiKeyItem[]> {
  const items = [...store.apiKeys.values()]
    .filter((k) => k.userId === userId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((k) => toPublicApiKey(store, k));
  return Promise.resolve(items);
}

export function createMemoryUserApiKey(
  store: MemoryStore,
  input: ApiKeyCreateInput,
): Promise<UserApiKeyItem> {
  const activeCount = [...store.apiKeys.values()].filter(
    (k) =>
      k.userId === input.userId &&
      k.status === 'active' &&
      (!k.expiresAt || Date.parse(k.expiresAt) > Date.now()),
  ).length;
  if (activeCount >= input.maxActiveKeys) {
    return Promise.reject(
      new RepositoryError(
        `每个账号最多同时持有 ${input.maxActiveKeys} 个有效 API 密钥，请先吊销旧密钥`,
        409,
        'API_KEY_LIMIT_EXCEEDED',
      ),
    );
  }
  const now = new Date().toISOString();
  const rec: StoredApiKeyRecord = {
    id: input.id,
    userId: input.userId,
    name: input.name,
    keyPrefix: input.keyPrefix,
    keyHash: input.keyHash,
    status: 'active',
    lastUsedAt: null,
    expiresAt: input.expiresAt,
    createdAt: now,
    revokedAt: null,
  };
  store.apiKeys.set(rec.id, rec);
  return Promise.resolve(toPublicApiKey(store, rec));
}

export function revokeMemoryUserApiKey(
  store: MemoryStore,
  keyId: string,
  ownerUserId?: string,
): Promise<boolean> {
  const rec = store.apiKeys.get(keyId);
  if (!rec) return Promise.resolve(false);
  if (ownerUserId && rec.userId !== ownerUserId) return Promise.resolve(false);
  if (rec.status === 'revoked') return Promise.resolve(true);
  rec.status = 'revoked';
  rec.revokedAt = new Date().toISOString();
  return Promise.resolve(true);
}

export function listMemoryAdminApiKeys(
  store: MemoryStore,
  filter: ApiKeyFilter = {},
): Promise<PagedResult<UserApiKeyItem>> {
  const q = filter.query?.trim().toLowerCase() ?? '';
  const filtered = [...store.apiKeys.values()]
    .filter((k) => {
      if (filter.userId?.trim() && k.userId !== filter.userId.trim()) return false;
      if (filter.status && k.status !== filter.status) return false;
      if (!q) return true;
      const user = store.users.get(k.userId);
      return [
        k.id,
        k.name,
        k.keyPrefix,
        k.userId,
        user?.name ?? '',
        user?.email ?? '',
        user?.username ?? '',
      ].some((v) => v.toLowerCase().includes(q));
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const { limit, offset } = clampPagination(filter.limit, filter.offset, 30);
  return Promise.resolve({
    total: filtered.length,
    items: filtered.slice(offset, offset + limit).map((k) => toPublicApiKey(store, k, true)),
  });
}

export function findMemoryActiveApiKeyByHash(
  store: MemoryStore,
  keyHash: string,
): Promise<ApiKeyAuthRecord | null> {
  const now = Date.now();
  for (const rec of store.apiKeys.values()) {
    if (rec.keyHash !== keyHash) continue;
    if (rec.status !== 'active') return Promise.resolve(null);
    if (rec.expiresAt && Date.parse(rec.expiresAt) <= now) return Promise.resolve(null);
    const user = store.users.get(rec.userId);
    if (!user) return Promise.resolve(null);
    return Promise.resolve({ apiKeyId: rec.id, user: { ...user } });
  }
  return Promise.resolve(null);
}

export function touchMemoryApiKeyLastUsed(store: MemoryStore, keyId: string): Promise<void> {
  const rec = store.apiKeys.get(keyId);
  if (rec) rec.lastUsedAt = new Date().toISOString();
  return Promise.resolve();
}
