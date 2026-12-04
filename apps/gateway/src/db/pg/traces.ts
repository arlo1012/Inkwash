import type {
  EditTraceCreatePayload,
  EditTraceDetail,
  EditTraceSummaryItem,
  TraceVerdict,
} from '@inkwash/core';
import type { EditTraceCreateInput, EditTraceFilter, PagedResult } from '../repository.js';
import { clampPagination, toIso, type PgContext } from '../shared.js';

interface PgEditTraceRow {
  id: string;
  user_id: string | null;
  user_name?: string | null;
  user_email?: string | null;
  project_title: string;
  model_id: string | null;
  verdict: string;
  zhuque_result: string;
  tags: unknown;
  note: string;
  revision_count: number;
  turn_count: number;
  duration_sec: number;
  initial_seg_ai: number | null;
  final_seg_ai: number | null;
  initial_win_max: number | null;
  final_win_max: number | null;
  payload_bytes: number;
  payload?: unknown;
  created_at: Date | string;
}

function normalizeTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is string => typeof item === 'string');
}

function mapSummaryRow(r: PgEditTraceRow): EditTraceSummaryItem {
  return {
    id: r.id,
    userId: r.user_id,
    userName: r.user_name ?? null,
    userEmail: r.user_email ?? null,
    projectTitle: r.project_title,
    modelId: r.model_id,
    verdict: r.verdict as TraceVerdict,
    zhuqueResult: r.zhuque_result ?? '',
    tags: normalizeTags(r.tags),
    note: r.note ?? '',
    revisionCount: Number(r.revision_count),
    turnCount: Number(r.turn_count),
    durationSec: Number(r.duration_sec),
    initialSegAi: r.initial_seg_ai !== null ? Number(r.initial_seg_ai) : null,
    finalSegAi: r.final_seg_ai !== null ? Number(r.final_seg_ai) : null,
    initialWinMax: r.initial_win_max !== null ? Number(r.initial_win_max) : null,
    finalWinMax: r.final_win_max !== null ? Number(r.final_win_max) : null,
    payloadBytes: Number(r.payload_bytes),
    createdAt: toIso(r.created_at),
  };
}

function buildFilterWhere(filter: Omit<EditTraceFilter, 'limit' | 'offset'>): {
  whereClause: string;
  params: unknown[];
} {
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (filter.verdict) {
    params.push(filter.verdict);
    conditions.push(`t.verdict = $${params.length}`);
  }
  if (filter.userId?.trim()) {
    params.push(filter.userId.trim());
    conditions.push(`t.user_id = $${params.length}`);
  }
  if (filter.tag?.trim()) {
    params.push(JSON.stringify([filter.tag.trim()]));
    conditions.push(`t.tags @> $${params.length}::jsonb`);
  }
  if (filter.query?.trim()) {
    params.push(`%${filter.query.trim()}%`);
    const idx = params.length;
    conditions.push(
      `(t.project_title ILIKE $${idx} OR t.note ILIKE $${idx} OR t.zhuque_result ILIKE $${idx} OR t.id ILIKE $${idx})`,
    );
  }
  return {
    whereClause: conditions.length ? `WHERE ${conditions.join(' AND ')}` : '',
    params,
  };
}

export async function createPgEditTrace(
  ctx: PgContext,
  input: EditTraceCreateInput,
): Promise<EditTraceSummaryItem> {
  const { payload } = input;
  const res = await ctx.pool.query<PgEditTraceRow>(
    `INSERT INTO edit_traces (
      id, user_id, project_title, model_id, verdict, zhuque_result, tags, note,
      revision_count, turn_count, duration_sec,
      initial_seg_ai, final_seg_ai, initial_win_max, final_win_max,
      payload_bytes, payload
    ) VALUES (
      $1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::jsonb
    )
    RETURNING
      id, user_id, project_title, model_id, verdict, zhuque_result, tags, note,
      revision_count, turn_count, duration_sec,
      initial_seg_ai, final_seg_ai, initial_win_max, final_win_max,
      payload_bytes, created_at`,
    [
      input.id,
      input.userId,
      payload.projectTitle,
      payload.modelId,
      payload.verdict,
      payload.zhuqueResult,
      JSON.stringify(payload.tags),
      payload.note,
      payload.stats.revisionCount,
      payload.stats.turnCount,
      payload.stats.durationSec,
      payload.stats.initialSegAi,
      payload.stats.finalSegAi,
      payload.stats.initialWinMax,
      payload.stats.finalWinMax,
      input.payloadBytes,
      JSON.stringify(payload),
    ],
  );
  return mapSummaryRow(res.rows[0]!);
}

export async function listPgEditTraces(
  ctx: PgContext,
  filter: EditTraceFilter = {},
): Promise<PagedResult<EditTraceSummaryItem>> {
  const { limit, offset } = clampPagination(filter.limit, filter.offset, 30, 100);
  const { whereClause, params } = buildFilterWhere(filter);

  const countRes = await ctx.pool.query<{ count: string }>(
    `SELECT COUNT(*) AS count FROM edit_traces t ${whereClause}`,
    params,
  );
  params.push(limit, offset);
  const rowsRes = await ctx.pool.query<PgEditTraceRow>(
    `SELECT
       t.id, t.user_id, u.name AS user_name, u.email AS user_email,
       t.project_title, t.model_id, t.verdict, t.zhuque_result, t.tags, t.note,
       t.revision_count, t.turn_count, t.duration_sec,
       t.initial_seg_ai, t.final_seg_ai, t.initial_win_max, t.final_win_max,
       t.payload_bytes, t.created_at
     FROM edit_traces t
     LEFT JOIN users u ON u.id = t.user_id
     ${whereClause}
     ORDER BY t.created_at DESC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );

  return {
    total: Number(countRes.rows[0]?.count ?? '0'),
    items: rowsRes.rows.map(mapSummaryRow),
  };
}

export async function getPgEditTraceById(
  ctx: PgContext,
  id: string,
): Promise<EditTraceDetail | null> {
  const res = await ctx.pool.query<PgEditTraceRow>(
    `SELECT t.*, u.name AS user_name, u.email AS user_email
     FROM edit_traces t
     LEFT JOIN users u ON u.id = t.user_id
     WHERE t.id = $1`,
    [id],
  );
  const row = res.rows[0];
  if (!row) return null;
  return {
    ...mapSummaryRow(row),
    payload: row.payload as EditTraceCreatePayload,
  };
}

export async function deletePgEditTrace(ctx: PgContext, id: string): Promise<boolean> {
  const res = await ctx.pool.query('DELETE FROM edit_traces WHERE id = $1', [id]);
  return Boolean(res.rowCount && res.rowCount > 0);
}

export async function exportPgEditTraces(
  ctx: PgContext,
  filter: Omit<EditTraceFilter, 'limit' | 'offset'> = {},
): Promise<EditTraceDetail[]> {
  const { whereClause, params } = buildFilterWhere(filter);
  const res = await ctx.pool.query<PgEditTraceRow>(
    `SELECT t.*, u.name AS user_name, u.email AS user_email
     FROM edit_traces t
     LEFT JOIN users u ON u.id = t.user_id
     ${whereClause}
     ORDER BY t.created_at DESC
     LIMIT 500`,
    params,
  );
  return res.rows.map((row) => ({
    ...mapSummaryRow(row),
    payload: row.payload as EditTraceCreatePayload,
  }));
}
