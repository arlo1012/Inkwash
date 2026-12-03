import {
  AccountOverviewSchema,
  CallLogItemSchema,
  CheckinResponseSchema,
  CreditLedgerItemSchema,
  CreditsSummarySchema,
  UserApiKeyCreatedResponseSchema,
  UserApiKeyItemSchema,
  type AccountOverview,
  type CallLogItem,
  type CheckinResponse,
  type CreditLedgerItem,
  type CreditLedgerKind,
  type CreditsSummary,
  type UserApiKeyCreate,
  type UserApiKeyCreatedResponse,
  type UserApiKeyItem,
} from '@inkwash/core';
import { z } from 'zod';
import { requestGateway } from './http';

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
