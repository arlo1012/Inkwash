import type { AdminUserItem, AuthUser, UserRole, UserStatus } from '@inkwash/core';
import { matchesUserAllowEntry } from '../../config.js';
import {
  RepositoryError,
  type PagedResult,
  type UserFilter,
  type UserRecord,
} from '../repository.js';
import { clampPagination, type MemoryStore } from '../shared.js';

export function ensureMemoryUser(
  store: MemoryStore,
  user: AuthUser,
  _isEnvAdmin: boolean,
): Promise<UserRecord> {
  const now = new Date().toISOString();
  const existing = store.users.get(user.id);
  if (!existing) {
    const initial = store.policy.signupBonusCredits;
    const created: UserRecord = {
      id: user.id,
      provider: user.provider,
      name: user.name,
      username: user.username ?? null,
      email: user.email ?? null,
      avatarUrl: user.avatarUrl ?? null,
      role: 'user',
      status: 'active',
      creditBalance: initial,
      totalCreditsEarned: initial,
      totalCreditsSpent: 0,
      lastLoginAt: now,
      createdAt: now,
      updatedAt: now,
    };
    store.users.set(user.id, created);
    if (initial > 0) {
      store.ledger.unshift({
        id: store.ledgerSeq++,
        userId: user.id,
        delta: initial,
        balanceAfter: initial,
        kind: 'signup_bonus',
        refType: 'user',
        refId: user.id,
        note: '首次登录赠送体验积分',
        actorUserId: null,
        createdAt: now,
      });
    }
    return Promise.resolve({ ...created });
  }

  const updated: UserRecord = {
    ...existing,
    provider: user.provider,
    name: user.name,
    username: user.username ?? existing.username,
    email: user.email ?? existing.email,
    avatarUrl: user.avatarUrl ?? existing.avatarUrl,
    role: existing.role,
    lastLoginAt: now,
    updatedAt: now,
  };
  store.users.set(user.id, updated);
  return Promise.resolve({ ...updated });
}

export function getMemoryUserById(store: MemoryStore, userId: string): Promise<UserRecord | null> {
  const u = store.users.get(userId);
  return Promise.resolve(u ? { ...u } : null);
}

export function listMemoryUsers(
  store: MemoryStore,
  filter: UserFilter = {},
): Promise<PagedResult<AdminUserItem>> {
  const q = filter.query?.trim().toLowerCase() ?? '';
  const filtered = [...store.users.values()]
    .filter((u) => {
      if (filter.role && u.role !== filter.role) return false;
      if (filter.status && u.status !== filter.status) return false;
      if (!q) return true;
      return [u.id, u.name, u.email ?? '', u.username ?? ''].some((v) =>
        v.toLowerCase().includes(q),
      );
    })
    .sort((a, b) => b.lastLoginAt.localeCompare(a.lastLoginAt));
  const { limit, offset } = clampPagination(filter.limit, filter.offset, 20);
  const callCounts = new Map<string, number>();
  for (const log of store.logs) {
    if (log.userId) callCounts.set(log.userId, (callCounts.get(log.userId) ?? 0) + 1);
  }
  return Promise.resolve({
    total: filtered.length,
    items: filtered.slice(offset, offset + limit).map((u) => ({
      id: u.id,
      provider: u.provider,
      name: u.name,
      username: u.username,
      email: u.email,
      avatarUrl: u.avatarUrl,
      role: u.role,
      status: u.status,
      creditBalance: u.creditBalance,
      totalCreditsEarned: u.totalCreditsEarned,
      totalCreditsSpent: u.totalCreditsSpent,
      callCount: callCounts.get(u.id) ?? 0,
      lastLoginAt: u.lastLoginAt,
      createdAt: u.createdAt,
    })),
  });
}

export function updateMemoryUser(
  store: MemoryStore,
  userId: string,
  patch: { role?: UserRole; status?: UserStatus },
): Promise<UserRecord> {
  const existing = store.users.get(userId);
  if (!existing) {
    return Promise.reject(new RepositoryError('用户不存在', 404, 'USER_NOT_FOUND'));
  }
  const updated: UserRecord = {
    ...existing,
    ...(patch.role ? { role: patch.role } : {}),
    ...(patch.status ? { status: patch.status } : {}),
    updatedAt: new Date().toISOString(),
  };
  store.users.set(userId, updated);
  return Promise.resolve({ ...updated });
}

export function hasMemoryActiveAdminForProviders(
  store: MemoryStore,
  providers: readonly string[],
  adminAllowSet?: ReadonlySet<string>,
): Promise<boolean> {
  const providerSet = new Set(providers);
  if (providerSet.size === 0) return Promise.resolve(false);
  for (const u of store.users.values()) {
    if (u.status !== 'active' || !providerSet.has(u.provider)) continue;
    if (u.role === 'admin') return Promise.resolve(true);
    if (
      adminAllowSet &&
      matchesUserAllowEntry(
        {
          id: u.id,
          provider: u.provider,
          name: u.name,
          username: u.username ?? undefined,
          email: u.email ?? undefined,
        },
        adminAllowSet,
      )
    ) {
      return Promise.resolve(true);
    }
  }
  return Promise.resolve(false);
}
