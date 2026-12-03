import {
  AccountOverviewSchema,
  AdminModelConfigSchema,
  AdminModelHealthTestResultSchema,
  AdminOverviewSchema,
  AdminSystemConfigSchema,
  AdminUserItemSchema,
  AuthUserSchema,
  CallLogItemSchema,
  CheckinResponseSchema,
  CreditLedgerItemSchema,
  CreditsPolicySettingsSchema,
  CreditsSummarySchema,
  GatewayCapabilitiesSchema,
  GatewayHealthResponseSchema,
  RawScanResponseSchema,
  RawSurgicalBatchResponseSchema,
  RewriteJobStateSchema,
  SensitiveWordCacheStatusSchema,
  SensitiveWordCheckResultSchema,
  SensitiveWordItemSchema,
  SensitiveWordPolicySchema,
  SensitiveWordStatsSchema,
  UsageBillingSummarySchema,
  UserApiKeyCreatedResponseSchema,
  UserApiKeyItemSchema,
  type AccountOverview,
  type AdminModelConfig,
  type AdminModelHealthTestResult,
  type AdminModelUpsert,
  type AdminOverview,
  type AdminSystemConfig,
  type AdminSystemConfigUpdate,
  type AdminUserItem,
  type AuthUser,
  type CallLogItem,
  type CheckinResponse,
  type CreditLedgerItem,
  type CreditLedgerKind,
  type CreditsPolicySettings,
  type CreditsSummary,
  type GatewayCapabilities,
  type GatewayHealthResponse,
  type GatewayRewriteJobRequest,
  type GatewayScanRequest,
  type GatewaySurgicalBatchRequest,
  type RawScanResponse,
  type RawSurgicalBatchResponse,
  type RewriteJobState,
  type SensitiveWordCacheStatus,
  type SensitiveWordCheckResult,
  type SensitiveWordCreate,
  type SensitiveWordImport,
  type SensitiveWordItem,
  type SensitiveWordPolicy,
  type SensitiveWordStats,
  type SensitiveWordUpdate,
  type UsageBillingSummary,
  type UserApiKeyCreate,
  type UserApiKeyCreatedResponse,
  type UserApiKeyItem,
  type UserRole,
  type UserStatus,
} from '@inkwash/core';
import { z } from 'zod';

export class GatewayApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfterMs?: number;
  readonly state?: string;

  constructor(
    message: string,
    status: number,
    code: string,
    meta?: { retryAfterMs?: number; state?: string },
  ) {
    super(message);
    this.name = 'GatewayApiError';
    this.status = status;
    this.code = code;
    this.retryAfterMs = meta?.retryAfterMs;
    this.state = meta?.state;
  }
}

async function requestGateway<T>(
  path: string,
  schema: z.ZodType<T>,
  options?: {
    method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    body?: unknown;
    signal?: AbortSignal;
    headers?: Record<string, string>;
  },
  retried = false,
): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(options?.headers ?? {}),
  };
  if (options?.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  let res: Response;
  try {
    res = await fetch(path, {
      method: options?.method ?? 'GET',
      credentials: 'include',
      headers,
      ...(options?.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
      signal: options?.signal,
    });
  } catch {
    if (options?.signal?.aborted) {
      throw new GatewayApiError('请求已取消', 499, 'ABORTED');
    }
    throw new GatewayApiError('无法连接服务，请检查网络或稍后重试', 503, 'SERVICE_UNREACHABLE');
  }

  const rawText = await res.text().catch(() => '');
  let parsedJson: unknown = null;
  try {
    parsedJson = rawText ? JSON.parse(rawText) : null;
  } catch {
    parsedJson = null;
  }

  if (!res.ok) {
    const errObj =
      parsedJson && typeof parsedJson === 'object'
        ? (parsedJson as {
            error?: string;
            code?: string;
            retryAfterMs?: number;
            state?: string;
          })
        : {};
    // The gateway issues an anonymous caller cookie on first use; retry once with it.
    if (res.status === 428 && errObj.code === 'ANONYMOUS_SESSION_REQUIRED' && !retried) {
      return requestGateway(path, schema, options, true);
    }
    throw new GatewayApiError(
      errObj.error ?? `服务响应异常 (${res.status})`,
      res.status,
      errObj.code ?? `HTTP_${res.status}`,
      {
        retryAfterMs: typeof errObj.retryAfterMs === 'number' ? errObj.retryAfterMs : undefined,
        state: typeof errObj.state === 'string' ? errObj.state : undefined,
      },
    );
  }

  const validated = schema.safeParse(parsedJson);
  if (!validated.success) {
    throw new GatewayApiError('服务响应格式异常，请稍后重试', 502, 'INVALID_RESPONSE');
  }
  return validated.data;
}

export function fetchCapabilities(signal?: AbortSignal): Promise<GatewayCapabilities> {
  return requestGateway('/api/capabilities', GatewayCapabilitiesSchema, { signal });
}

export function logoutSession(): Promise<{ ok: boolean }> {
  return requestGateway('/api/auth/logout', z.object({ ok: z.boolean() }), { method: 'POST' });
}

export function verifyLoginTurnstile(token: string): Promise<{ ok: boolean }> {
  return requestGateway('/api/auth/turnstile/verify', z.object({ ok: z.boolean() }), {
    method: 'POST',
    body: { token },
  });
}

export function submitPasscodeLogin(
  passcode: string,
  turnstileToken?: string,
): Promise<{ ok: boolean; user: AuthUser }> {
  return requestGateway('/api/auth/passcode', z.object({ ok: z.boolean(), user: AuthUserSchema }), {
    method: 'POST',
    body: turnstileToken ? { passcode, turnstileToken } : { passcode },
  });
}

export function fetchInkwashHealth(
  asyncPrewarm = false,
  signal?: AbortSignal,
  modelId?: string,
): Promise<GatewayHealthResponse> {
  const params = new URLSearchParams();
  if (asyncPrewarm) params.set('async', 'true');
  if (modelId) params.set('modelId', modelId);
  const qs = params.toString();
  return requestGateway(`/api/inkwash/health${qs ? `?${qs}` : ''}`, GatewayHealthResponseSchema, {
    signal,
  });
}

/**
 * Polls `/api/inkwash/health?async=true` until the target model transitions to `ready`
 * or a bounded timeout / abort / cooldown error occurs.
 */
export async function waitForEngineReady(options?: {
  modelId?: string;
  signal?: AbortSignal;
  initialDelayMs?: number;
  maxWaitMs?: number;
}): Promise<GatewayHealthResponse> {
  const signal = options?.signal;
  const maxWaitMs = Math.max(5_000, options?.maxWaitMs ?? 180_000);
  const startedAt = Date.now();
  let nextDelayMs = Math.max(500, Math.min(10_000, options?.initialDelayMs ?? 3000));

  while (Date.now() - startedAt < maxWaitMs) {
    await delay(nextDelayMs, signal);
    const res = await fetchInkwashHealth(true, signal, options?.modelId);
    if (res.ok && res.status === 'ready') {
      return res;
    }
    nextDelayMs = Math.max(1000, Math.min(10_000, res.retryAfterMs ?? 3000));
  }

  throw new GatewayApiError(
    '引擎唤醒等待超时，请稍后再试或联系管理员检查节点状态',
    503,
    'ENGINE_WARMING_TIMEOUT',
  );
}

const ScanEnvelopeSchema = z.object({
  data: RawScanResponseSchema,
  elapsedMs: z.number(),
  queueWaitMs: z.number().default(0),
  billing: UsageBillingSummarySchema.optional(),
});

export function requestInkwashScan(
  payload: GatewayScanRequest,
  signal?: AbortSignal,
): Promise<{
  data: RawScanResponse;
  elapsedMs: number;
  queueWaitMs: number;
  billing?: UsageBillingSummary;
}> {
  return requestGateway('/api/inkwash/scan', ScanEnvelopeSchema, {
    method: 'POST',
    body: payload,
    signal,
  });
}

export function startInkwashRewriteJob(
  payload: GatewayRewriteJobRequest,
  signal?: AbortSignal,
  clientOpId?: string,
): Promise<RewriteJobState> {
  return requestGateway('/api/inkwash/jobs/rewrite', RewriteJobStateSchema, {
    method: 'POST',
    body: payload,
    signal,
    ...(clientOpId ? { headers: { 'X-Client-Op-Id': clientOpId } } : {}),
  });
}

export function getInkwashRewriteJob(
  jobId: string,
  signal?: AbortSignal,
): Promise<RewriteJobState> {
  return requestGateway(`/api/inkwash/jobs/${encodeURIComponent(jobId)}`, RewriteJobStateSchema, {
    signal,
  });
}

export function cancelInkwashRewriteJobByOp(clientOpId: string): Promise<{ ok: boolean }> {
  return requestGateway(
    `/api/inkwash/jobs/by-op/${encodeURIComponent(clientOpId)}`,
    z.object({ ok: z.boolean() }),
    { method: 'DELETE' },
  );
}

export function cancelInkwashRewriteJob(jobId: string): Promise<{ ok: boolean }> {
  return requestGateway(
    `/api/inkwash/jobs/${encodeURIComponent(jobId)}`,
    z.object({ ok: z.boolean() }),
    {
      method: 'DELETE',
    },
  );
}

const SurgicalBatchEnvelopeSchema = z.object({
  data: RawSurgicalBatchResponseSchema,
  elapsedMs: z.number(),
  queueWaitMs: z.number().default(0),
  billing: UsageBillingSummarySchema.optional(),
});

export function requestInkwashSurgicalBatch(
  payload: GatewaySurgicalBatchRequest,
  signal?: AbortSignal,
): Promise<{
  data: RawSurgicalBatchResponse;
  elapsedMs: number;
  queueWaitMs: number;
  billing?: UsageBillingSummary;
}> {
  return requestGateway('/api/inkwash/surgical-batch', SurgicalBatchEnvelopeSchema, {
    method: 'POST',
    body: payload,
    signal,
  });
}

function newClientOpId(): string {
  const raw =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '')
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
  return `op_${raw.slice(0, 24)}`;
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new GatewayApiError('已中止整章精修任务', 499, 'ABORTED'));
      return;
    }
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new GatewayApiError('已中止整章精修任务', 499, 'ABORTED'));
    };
    const timer = window.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Starts a rewrite job and polls it to completion (G11):
 * - a client operation id lets the job be cancelled even if the start response is lost;
 * - every wait removes its own abort listener;
 * - transient polling failures are retried with backoff instead of abandoning the job.
 */
export async function runAndPollInkwashRewriteJob(
  payload: GatewayRewriteJobRequest,
  options?: {
    signal?: AbortSignal;
    onProgress?: (state: RewriteJobState) => void;
  },
): Promise<RewriteJobState> {
  const signal = options?.signal;
  const opId = newClientOpId();
  let jobId: string | null = null;

  const onAbort = () => {
    const cancel = jobId ? cancelInkwashRewriteJob(jobId) : cancelInkwashRewriteJobByOp(opId);
    void cancel.catch(() => undefined);
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    let state = await startInkwashRewriteJob(payload, signal, opId);
    jobId = state.jobId;
    options?.onProgress?.(state);

    let failures = 0;
    while (state.status === 'queued' || state.status === 'running') {
      await delay(failures === 0 ? 1800 : Math.min(15000, 1800 * 2 ** failures), signal);
      try {
        state = await getInkwashRewriteJob(jobId, signal);
        failures = 0;
        options?.onProgress?.(state);
      } catch (err) {
        if (signal?.aborted) throw err;
        if (err instanceof GatewayApiError && (err.status === 404 || err.status === 401)) throw err;
        failures += 1;
        if (failures > 6) {
          void cancelInkwashRewriteJob(jobId).catch(() => undefined);
          throw new GatewayApiError(
            '多次无法获取任务进度，已取消该任务，请稍后重试',
            503,
            'POLL_FAILED',
          );
        }
      }
    }
    return state;
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}

export function fetchAccountSummary(signal?: AbortSignal): Promise<CreditsSummary> {
  return requestGateway('/api/account/summary', CreditsSummarySchema, { signal });
}

export function fetchAccountOverview(signal?: AbortSignal): Promise<AccountOverview> {
  return requestGateway('/api/account/overview', AccountOverviewSchema, { signal });
}

export function performDailyCheckin(turnstileToken?: string): Promise<CheckinResponse> {
  return requestGateway('/api/account/checkin', CheckinResponseSchema, {
    method: 'POST',
    body: turnstileToken ? { turnstileToken } : {},
  });
}

export function fetchAccountLedger(
  limitOrParams?:
    | number
    | {
        kind?: CreditLedgerKind;
        limit?: number;
        offset?: number;
        signal?: AbortSignal;
      },
  offsetArg?: number,
  signalArg?: AbortSignal,
): Promise<{ items: CreditLedgerItem[]; total: number }> {
  const qs = new URLSearchParams();
  let signal: AbortSignal | undefined = signalArg;
  if (typeof limitOrParams === 'number' || limitOrParams === undefined) {
    qs.set('limit', String(limitOrParams ?? 30));
    qs.set('offset', String(offsetArg ?? 0));
  } else {
    if (limitOrParams.kind) qs.set('kind', limitOrParams.kind);
    qs.set('limit', String(limitOrParams.limit ?? 30));
    qs.set('offset', String(limitOrParams.offset ?? 0));
    signal = limitOrParams.signal;
  }
  return requestGateway(
    `/api/account/ledger?${qs.toString()}`,
    z.object({ items: z.array(CreditLedgerItemSchema), total: z.number().int() }),
    { signal },
  );
}

export function fetchAccountLogs(
  limitOrParams?:
    | number
    | {
        modelId?: string;
        operation?: string;
        status?: string;
        limit?: number;
        offset?: number;
        signal?: AbortSignal;
      },
  offsetArg?: number,
): Promise<{ items: CallLogItem[]; total: number }> {
  const qs = new URLSearchParams();
  let signal: AbortSignal | undefined;
  if (typeof limitOrParams === 'number' || limitOrParams === undefined) {
    qs.set('limit', String(limitOrParams ?? 30));
    qs.set('offset', String(offsetArg ?? 0));
  } else {
    if (limitOrParams.modelId) qs.set('modelId', limitOrParams.modelId);
    if (limitOrParams.operation) qs.set('operation', limitOrParams.operation);
    if (limitOrParams.status) qs.set('status', limitOrParams.status);
    qs.set('limit', String(limitOrParams.limit ?? 30));
    qs.set('offset', String(limitOrParams.offset ?? 0));
    signal = limitOrParams.signal;
  }
  return requestGateway(
    `/api/account/logs?${qs.toString()}`,
    z.object({ items: z.array(CallLogItemSchema), total: z.number().int() }),
    { signal },
  );
}

export function checkSensitiveWords(text: string): Promise<SensitiveWordCheckResult> {
  return requestGateway('/api/inkwash/sensitive-check', SensitiveWordCheckResultSchema, {
    method: 'POST',
    body: { text },
  });
}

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

export function fetchAccountApiKeys(signal?: AbortSignal): Promise<{ items: UserApiKeyItem[] }> {
  return requestGateway(
    '/api/account/api-keys',
    z.object({ items: z.array(UserApiKeyItemSchema) }),
    { signal },
  );
}

export function createAccountApiKey(payload: UserApiKeyCreate): Promise<UserApiKeyCreatedResponse> {
  return requestGateway('/api/account/api-keys', UserApiKeyCreatedResponseSchema, {
    method: 'POST',
    body: payload,
  });
}

export function revokeAccountApiKey(id: string): Promise<{ ok: boolean }> {
  return requestGateway(
    `/api/account/api-keys/${encodeURIComponent(id)}`,
    z.object({ ok: z.boolean() }),
    { method: 'DELETE' },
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
