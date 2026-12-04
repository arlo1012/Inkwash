import type { EditTraceDetail, EditTraceSummaryItem } from '@inkwash/core';
import type { EditTraceCreateInput, EditTraceFilter, PagedResult } from '../repository.js';
import { clampPagination, type MemoryStore } from '../shared.js';

function toSummary(item: EditTraceDetail): EditTraceSummaryItem {
  const { payload: _payload, ...summary } = item;
  return summary;
}

function matchesFilter(
  item: EditTraceDetail,
  filter: Omit<EditTraceFilter, 'limit' | 'offset'>,
): boolean {
  if (filter.verdict && item.verdict !== filter.verdict) return false;
  if (filter.userId?.trim() && item.userId !== filter.userId.trim()) return false;
  if (filter.tag?.trim() && !item.tags.includes(filter.tag.trim())) return false;
  if (filter.query?.trim()) {
    const q = filter.query.trim().toLowerCase();
    const hit =
      item.projectTitle.toLowerCase().includes(q) ||
      item.note.toLowerCase().includes(q) ||
      item.zhuqueResult.toLowerCase().includes(q) ||
      item.id.toLowerCase().includes(q);
    if (!hit) return false;
  }
  return true;
}

export function createMemoryEditTrace(
  store: MemoryStore,
  input: EditTraceCreateInput,
): Promise<EditTraceSummaryItem> {
  const user = input.userId ? store.users.get(input.userId) : undefined;
  const { payload } = input;
  const detail: EditTraceDetail = {
    id: input.id,
    userId: input.userId,
    userName: user?.name ?? null,
    userEmail: user?.email ?? null,
    projectTitle: payload.projectTitle,
    modelId: payload.modelId,
    verdict: payload.verdict,
    zhuqueResult: payload.zhuqueResult,
    tags: [...payload.tags],
    note: payload.note,
    revisionCount: payload.stats.revisionCount,
    turnCount: payload.stats.turnCount,
    durationSec: payload.stats.durationSec,
    initialSegAi: payload.stats.initialSegAi,
    finalSegAi: payload.stats.finalSegAi,
    initialWinMax: payload.stats.initialWinMax,
    finalWinMax: payload.stats.finalWinMax,
    payloadBytes: input.payloadBytes,
    createdAt: new Date().toISOString(),
    payload,
  };
  store.traces.unshift(detail);
  return Promise.resolve(toSummary(detail));
}

export function listMemoryEditTraces(
  store: MemoryStore,
  filter: EditTraceFilter = {},
): Promise<PagedResult<EditTraceSummaryItem>> {
  const matched = store.traces.filter((item) => matchesFilter(item, filter));
  const { limit, offset } = clampPagination(filter.limit, filter.offset, 30, 100);
  return Promise.resolve({
    total: matched.length,
    items: matched.slice(offset, offset + limit).map(toSummary),
  });
}

export function getMemoryEditTraceById(
  store: MemoryStore,
  id: string,
): Promise<EditTraceDetail | null> {
  return Promise.resolve(store.traces.find((item) => item.id === id) ?? null);
}

export function deleteMemoryEditTrace(store: MemoryStore, id: string): Promise<boolean> {
  const idx = store.traces.findIndex((item) => item.id === id);
  if (idx < 0) return Promise.resolve(false);
  store.traces.splice(idx, 1);
  return Promise.resolve(true);
}

export function exportMemoryEditTraces(
  store: MemoryStore,
  filter: Omit<EditTraceFilter, 'limit' | 'offset'> = {},
): Promise<EditTraceDetail[]> {
  return Promise.resolve(store.traces.filter((item) => matchesFilter(item, filter)).slice(0, 500));
}
