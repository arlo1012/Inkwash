import {
  EditTraceDetailSchema,
  EditTraceSummaryItemSchema,
  EditTraceUploadResponseSchema,
  type EditTraceCreatePayload,
  type EditTraceDetail,
  type EditTraceSummaryItem,
  type EditTraceUploadResponse,
  type TraceVerdict,
} from '@inkwash/core';
import { z } from 'zod';
import { requestGateway } from './http';

export function uploadEditTrace(payload: EditTraceCreatePayload): Promise<EditTraceUploadResponse> {
  return requestGateway('/api/traces', EditTraceUploadResponseSchema, {
    method: 'POST',
    body: payload,
  });
}

export interface AdminTracesQueryParams {
  query?: string;
  verdict?: TraceVerdict;
  tag?: string;
  userId?: string;
  modelId?: string;
  limit?: number;
  offset?: number;
  signal?: AbortSignal;
}

export function fetchAdminTraces(
  params?: AdminTracesQueryParams,
): Promise<{ items: EditTraceSummaryItem[]; total: number }> {
  const qs = new URLSearchParams();
  if (params?.query) qs.set('query', params.query);
  if (params?.verdict) qs.set('verdict', params.verdict);
  if (params?.tag) qs.set('tag', params.tag);
  if (params?.userId) qs.set('userId', params.userId);
  if (params?.modelId) qs.set('modelId', params.modelId);
  if (params?.limit !== undefined) qs.set('limit', String(params.limit));
  if (params?.offset !== undefined) qs.set('offset', String(params.offset));
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return requestGateway(
    `/api/admin/traces${suffix}`,
    z.object({
      items: z.array(EditTraceSummaryItemSchema),
      total: z.number().int().min(0),
    }),
    { signal: params?.signal },
  );
}

export function fetchAdminTraceDetail(id: string): Promise<EditTraceDetail> {
  return requestGateway(`/api/admin/traces/${encodeURIComponent(id)}`, EditTraceDetailSchema);
}

export function deleteAdminTrace(id: string): Promise<{ ok: boolean }> {
  return requestGateway(
    `/api/admin/traces/${encodeURIComponent(id)}`,
    z.object({ ok: z.boolean() }),
    { method: 'DELETE' },
  );
}

export function getAdminTracesExportUrl(params?: {
  query?: string;
  verdict?: TraceVerdict;
  tag?: string;
  userId?: string;
  modelId?: string;
  limit?: number;
}): string {
  const qs = new URLSearchParams();
  if (params?.query) qs.set('query', params.query);
  if (params?.verdict) qs.set('verdict', params.verdict);
  if (params?.tag) qs.set('tag', params.tag);
  if (params?.userId) qs.set('userId', params.userId);
  if (params?.modelId) qs.set('modelId', params.modelId);
  if (params?.limit !== undefined) qs.set('limit', String(params.limit));
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return `/api/admin/traces/export${suffix}`;
}
