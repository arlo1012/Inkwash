import {
  AdminColabStatusSchema,
  AdminModelConfigSchema,
  AdminModelHealthTestResultSchema,
  AdminOverviewSchema,
  AdminSystemConfigSchema,
  AdminUserItemSchema,
  CallLogItemSchema,
  CreditsPolicySettingsSchema,
  GatewayHealthResponseSchema,
  SensitiveWordCacheStatusSchema,
  SensitiveWordCheckResultSchema,
  SensitiveWordItemSchema,
  SensitiveWordPolicySchema,
  SensitiveWordStatsSchema,
  UserApiKeyItemSchema,
  type AdminColabStartBody,
  type AdminColabStatus,
  type AdminColabStopBody,
  type AdminModelConfig,
  type AdminModelHealthTestResult,
  type AdminModelUpsert,
  type AdminOverview,
  type AdminSystemConfig,
  type AdminSystemConfigUpdate,
  type AdminUserItem,
  type CallLogItem,
  type CreditsPolicySettings,
  type GatewayHealthResponse,
  type SensitiveWordCacheStatus,
  type SensitiveWordCheckResult,
  type SensitiveWordCreate,
  type SensitiveWordImport,
  type SensitiveWordItem,
  type SensitiveWordPolicy,
  type SensitiveWordStats,
  type SensitiveWordUpdate,
  type UserApiKeyItem,
  type UserRole,
  type UserStatus,
} from '@inkwash/core';
import { z } from 'zod';
import { requestGateway } from './http';

export function fetchAdminOverview(): Promise<AdminOverview> {
  return requestGateway('/api/admin/overview', AdminOverviewSchema);
}

export function fetchAdminModels(): Promise<{ items: AdminModelConfig[] }> {
  return requestGateway('/api/admin/models', z.object({ items: z.array(AdminModelConfigSchema) }));
}

export function createAdminModel(payload: AdminModelUpsert): Promise<AdminModelConfig> {
  return requestGateway('/api/admin/models', AdminModelConfigSchema, {
    method: 'POST',
    body: payload,
  });
}

export function updateAdminModel(id: string, payload: AdminModelUpsert): Promise<AdminModelConfig> {
  return requestGateway(`/api/admin/models/${encodeURIComponent(id)}`, AdminModelConfigSchema, {
    method: 'PUT',
    body: payload,
  });
}

export function deleteAdminModel(id: string): Promise<{ ok: boolean }> {
  return requestGateway(
    `/api/admin/models/${encodeURIComponent(id)}`,
    z.object({ ok: z.boolean() }),
    { method: 'DELETE' },
  );
}

export function testAdminModel(id: string): Promise<GatewayHealthResponse> {
  return requestGateway(
    `/api/admin/models/${encodeURIComponent(id)}/test`,
    GatewayHealthResponseSchema,
    { method: 'POST' },
  );
}

export function healthTestAdminModel(id: string): Promise<AdminModelHealthTestResult> {
  return requestGateway(
    `/api/admin/models/${encodeURIComponent(id)}/health-test`,
    AdminModelHealthTestResultSchema,
    { method: 'POST' },
  );
}

export function fetchAdminApiKeys(params?: {
  query?: string;
  userId?: string;
  status?: string;
  limit?: number;
  offset?: number;
  signal?: AbortSignal;
}): Promise<{ items: UserApiKeyItem[]; total: number }> {
  const qs = new URLSearchParams();
  if (params?.query) qs.set('query', params.query);
  if (params?.userId) qs.set('userId', params.userId);
  if (params?.status && params.status !== 'all') qs.set('status', params.status);
  if (params?.limit !== undefined) qs.set('limit', String(params.limit));
  if (params?.offset !== undefined) qs.set('offset', String(params.offset));
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return requestGateway(
    `/api/admin/api-keys${suffix}`,
    z.object({ items: z.array(UserApiKeyItemSchema), total: z.number().int() }),
    { signal: params?.signal },
  );
}

export function revokeAdminApiKey(id: string): Promise<{ ok: boolean }> {
  return requestGateway(
    `/api/admin/api-keys/${encodeURIComponent(id)}`,
    z.object({ ok: z.boolean() }),
    { method: 'DELETE' },
  );
}

export function fetchAdminUsers(params?: {
  query?: string;
  limit?: number;
  offset?: number;
  signal?: AbortSignal;
}): Promise<{ items: AdminUserItem[]; total: number }> {
  const qs = new URLSearchParams();
  if (params?.query) qs.set('query', params.query);
  if (params?.limit !== undefined) qs.set('limit', String(params.limit));
  if (params?.offset !== undefined) qs.set('offset', String(params.offset));
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return requestGateway(
    `/api/admin/users${suffix}`,
    z.object({ items: z.array(AdminUserItemSchema), total: z.number().int() }),
    { signal: params?.signal },
  );
}

export function adjustAdminUserCredits(
  userId: string,
  delta: number,
  note: string,
): Promise<{ ok: boolean; balanceAfter: number }> {
  return requestGateway(
    `/api/admin/users/${encodeURIComponent(userId)}/credits`,
    z.object({ ok: z.boolean(), balanceAfter: z.number().int() }),
    { method: 'POST', body: { delta, note } },
  );
}

export function updateAdminUser(
  userId: string,
  patch: { role?: UserRole; status?: UserStatus },
): Promise<AdminUserItem> {
  return requestGateway(
    `/api/admin/users/${encodeURIComponent(userId)}`,
    AdminUserItemSchema.extend({ callCount: z.number().int().default(0) }),
    { method: 'PATCH', body: patch },
  );
}

export function fetchAdminLogs(params?: {
  userId?: string;
  modelId?: string;
  operation?: string;
  status?: string;
  limit?: number;
  offset?: number;
  signal?: AbortSignal;
}): Promise<{ items: CallLogItem[]; total: number }> {
  const qs = new URLSearchParams();
  if (params?.userId) qs.set('userId', params.userId);
  if (params?.modelId) qs.set('modelId', params.modelId);
  if (params?.operation) qs.set('operation', params.operation);
  if (params?.status) qs.set('status', params.status);
  if (params?.limit !== undefined) qs.set('limit', String(params.limit));
  if (params?.offset !== undefined) qs.set('offset', String(params.offset));
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return requestGateway(
    `/api/admin/logs${suffix}`,
    z.object({ items: z.array(CallLogItemSchema), total: z.number().int() }),
    { signal: params?.signal },
  );
}

export function fetchAdminSettings(): Promise<CreditsPolicySettings> {
  return requestGateway('/api/admin/settings', CreditsPolicySettingsSchema);
}

export function updateAdminSettings(
  patch: Partial<CreditsPolicySettings>,
): Promise<CreditsPolicySettings> {
  return requestGateway('/api/admin/settings', CreditsPolicySettingsSchema, {
    method: 'PUT',
    body: patch,
  });
}

export function fetchAdminSystemConfig(): Promise<AdminSystemConfig> {
  return requestGateway('/api/admin/system-config', AdminSystemConfigSchema);
}

export function updateAdminSystemConfig(
  payload: AdminSystemConfigUpdate,
): Promise<AdminSystemConfig> {
  return requestGateway('/api/admin/system-config', AdminSystemConfigSchema, {
    method: 'PUT',
    body: payload,
  });
}

export function fetchAdminSensitiveWords(params?: {
  query?: string;
  category?: string;
  severity?: string;
  enabled?: 'all' | 'true' | 'false';
  limit?: number;
  offset?: number;
  signal?: AbortSignal;
}): Promise<{
  items: SensitiveWordItem[];
  total: number;
  stats: SensitiveWordStats;
  policy: SensitiveWordPolicy;
}> {
  const qs = new URLSearchParams();
  if (params?.query) qs.set('query', params.query);
  if (params?.category && params.category !== 'all') qs.set('category', params.category);
  if (params?.severity && params.severity !== 'all') qs.set('severity', params.severity);
  if (params?.enabled && params.enabled !== 'all') qs.set('enabled', params.enabled);
  if (params?.limit !== undefined) qs.set('limit', String(params.limit));
  if (params?.offset !== undefined) qs.set('offset', String(params.offset));
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return requestGateway(
    `/api/admin/sensitive-words${suffix}`,
    z.object({
      items: z.array(SensitiveWordItemSchema),
      total: z.number().int(),
      stats: SensitiveWordStatsSchema,
      policy: SensitiveWordPolicySchema,
    }),
    { signal: params?.signal },
  );
}

export function createAdminSensitiveWord(payload: SensitiveWordCreate): Promise<SensitiveWordItem> {
  return requestGateway('/api/admin/sensitive-words', SensitiveWordItemSchema, {
    method: 'POST',
    body: payload,
  });
}

export function importAdminSensitiveWords(payload: SensitiveWordImport): Promise<{
  inserted: number;
  skipped: number;
  total: number;
  cache: SensitiveWordCacheStatus;
}> {
  return requestGateway(
    '/api/admin/sensitive-words/import',
    z.object({
      inserted: z.number().int(),
      skipped: z.number().int(),
      total: z.number().int(),
      cache: SensitiveWordCacheStatusSchema,
    }),
    { method: 'POST', body: payload },
  );
}

export function updateAdminSensitiveWord(
  id: number,
  patch: SensitiveWordUpdate,
): Promise<SensitiveWordItem> {
  return requestGateway(`/api/admin/sensitive-words/${id}`, SensitiveWordItemSchema, {
    method: 'PATCH',
    body: patch,
  });
}

export function deleteAdminSensitiveWord(id: number): Promise<{ ok: boolean }> {
  return requestGateway(`/api/admin/sensitive-words/${id}`, z.object({ ok: z.boolean() }), {
    method: 'DELETE',
  });
}

export function updateAdminSensitiveWordPolicy(
  patch: Partial<SensitiveWordPolicy>,
): Promise<SensitiveWordPolicy> {
  return requestGateway('/api/admin/sensitive-words/policy', SensitiveWordPolicySchema, {
    method: 'PUT',
    body: patch,
  });
}

export function reloadAdminSensitiveWords(): Promise<{ cache: SensitiveWordCacheStatus }> {
  return requestGateway(
    '/api/admin/sensitive-words/reload',
    z.object({ cache: SensitiveWordCacheStatusSchema }),
    { method: 'POST' },
  );
}

export function testAdminSensitiveWords(text: string): Promise<SensitiveWordCheckResult> {
  return requestGateway('/api/admin/sensitive-words/test', SensitiveWordCheckResultSchema, {
    method: 'POST',
    body: { text },
  });
}

export function fetchAdminColabStatus(refresh = false): Promise<AdminColabStatus> {
  return requestGateway(
    `/api/admin/colab/status${refresh ? '?refresh=1' : ''}`,
    AdminColabStatusSchema,
    { timeoutMs: 45_000 },
  );
}

export function startAdminColab(payload: AdminColabStartBody): Promise<AdminColabStatus> {
  return requestGateway('/api/admin/colab/start', AdminColabStatusSchema, {
    method: 'POST',
    body: payload,
    timeoutMs: 25_000,
  });
}

export function stopAdminColab(payload: AdminColabStopBody = {}): Promise<AdminColabStatus> {
  return requestGateway('/api/admin/colab/stop', AdminColabStatusSchema, {
    method: 'POST',
    body: payload,
    timeoutMs: 45_000,
  });
}
