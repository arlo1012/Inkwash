import {
  SensitiveWordPolicySchema,
  type SensitiveWordCategory,
  type SensitiveWordCreate,
  type SensitiveWordImport,
  type SensitiveWordItem,
  type SensitiveWordPolicy,
  type SensitiveWordSeverity,
  type SensitiveWordStats,
  type SensitiveWordUpdate,
} from '@inkwash/core';
import {
  normalizeSensitiveWord,
  RepositoryError,
  type ActiveSensitiveWordEntry,
  type PagedResult,
  type SensitiveWordFilter,
  type SensitiveWordsFingerprint,
} from '../repository.js';
import {
  clampPagination,
  dedupeImportSensitiveWords,
  mapPgSensitiveWordRow,
  toIso,
  type PgContext,
  type PgSensitiveWordRow,
} from '../shared.js';

export async function listPgSensitiveWords(
  ctx: PgContext,
  filter: SensitiveWordFilter = {},
): Promise<PagedResult<SensitiveWordItem>> {
  const conditions: string[] = [];
  const params: unknown[] = [];
  let idx = 1;

  if (filter.query?.trim()) {
    const q = `%${filter.query.trim().toLowerCase()}%`;
    conditions.push(`(LOWER(word) LIKE $${idx} OR LOWER(note) LIKE $${idx})`);
    params.push(q);
    idx += 1;
  }
  if (filter.category) {
    conditions.push(`category = $${idx}`);
    params.push(filter.category);
    idx += 1;
  }
  if (filter.severity) {
    conditions.push(`severity = $${idx}`);
    params.push(filter.severity);
    idx += 1;
  }
  if (filter.enabled !== undefined) {
    conditions.push(`enabled = $${idx}`);
    params.push(filter.enabled);
    idx += 1;
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const { limit, offset } = clampPagination(filter.limit, filter.offset, 30);

  const [countRes, rowsRes] = await Promise.all([
    ctx.pool.query<{ total: string }>(
      `SELECT COUNT(*) AS total FROM sensitive_words ${whereClause}`,
      params,
    ),
    ctx.pool.query<PgSensitiveWordRow>(
      `SELECT id, word, category, severity, source, enabled, note, created_at, updated_at
       FROM sensitive_words
       ${whereClause}
       ORDER BY updated_at DESC, id DESC
       LIMIT $${idx} OFFSET $${idx + 1}`,
      [...params, limit, offset],
    ),
  ]);

  return {
    total: Number(countRes.rows[0]?.total ?? '0'),
    items: rowsRes.rows.map(mapPgSensitiveWordRow),
  };
}

export async function getPgSensitiveWordStats(
  ctx: PgContext,
): Promise<Omit<SensitiveWordStats, 'cache'>> {
  const [aggRes, catRes] = await Promise.all([
    ctx.pool.query<{ total: string; enabled: string }>(
      `SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE enabled) AS enabled FROM sensitive_words`,
    ),
    ctx.pool.query<{ category: string; total: string; enabled: string }>(
      `SELECT category, COUNT(*) AS total, COUNT(*) FILTER (WHERE enabled) AS enabled
       FROM sensitive_words
       GROUP BY category
       ORDER BY total DESC`,
    ),
  ]);

  return {
    totalWords: Number(aggRes.rows[0]?.total ?? '0'),
    enabledWords: Number(aggRes.rows[0]?.enabled ?? '0'),
    byCategory: catRes.rows.map((r) => ({
      category: r.category,
      total: Number(r.total),
      enabled: Number(r.enabled),
    })),
  };
}

export async function listPgActiveSensitiveWords(
  ctx: PgContext,
): Promise<ActiveSensitiveWordEntry[]> {
  const res = await ctx.pool.query<{
    word: string;
    word_normalized: string;
    category: string;
    severity: string;
  }>(
    `SELECT word, word_normalized, category, severity
     FROM sensitive_words
     WHERE enabled = true`,
  );
  return res.rows.map((r) => ({
    word: r.word,
    wordNormalized: r.word_normalized,
    category: r.category as SensitiveWordCategory,
    severity: r.severity as SensitiveWordSeverity,
  }));
}

export async function getPgSensitiveWordsFingerprint(
  ctx: PgContext,
): Promise<SensitiveWordsFingerprint> {
  const res = await ctx.pool.query<{ count: string; max_updated: Date | string | null }>(
    `SELECT COUNT(*) AS count, MAX(updated_at) AS max_updated FROM sensitive_words`,
  );
  const row = res.rows[0];
  return {
    count: Number(row?.count ?? '0'),
    maxUpdatedAt: row?.max_updated ? toIso(row.max_updated) : null,
  };
}

export async function createPgSensitiveWord(
  ctx: PgContext,
  input: SensitiveWordCreate & { source?: string },
): Promise<SensitiveWordItem> {
  const word = input.word.trim();
  const normalized = normalizeSensitiveWord(word);
  if ([...normalized].length < 2) {
    throw new RepositoryError('敏感词规范化后长度至少需要 2 个字符', 400, 'VALIDATION_ERROR');
  }
  try {
    const res = await ctx.pool.query<PgSensitiveWordRow>(
      `INSERT INTO sensitive_words (word, word_normalized, category, severity, source, enabled, note)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, word, category, severity, source, enabled, note, created_at, updated_at`,
      [
        word,
        normalized,
        input.category,
        input.severity,
        input.source?.trim() || 'manual',
        input.enabled,
        input.note ?? '',
      ],
    );
    return mapPgSensitiveWordRow(res.rows[0]!);
  } catch (err) {
    if ((err as { code?: string })?.code === '23505') {
      throw new RepositoryError(`敏感词「${word}」已存在`, 409, 'DUPLICATE_WORD');
    }
    throw err;
  }
}

export async function bulkImportPgSensitiveWords(
  ctx: PgContext,
  input: SensitiveWordImport,
): Promise<{ inserted: number; skipped: number; total: number }> {
  const deduped = dedupeImportSensitiveWords(input.words);
  const entries = [...deduped.entries()];
  if (entries.length === 0) {
    return { inserted: 0, skipped: input.words.length, total: input.words.length };
  }

  let inserted = 0;
  const chunkSize = 500;
  await ctx.withTx(async (client) => {
    for (let i = 0; i < entries.length; i += chunkSize) {
      const chunk = entries.slice(i, i + chunkSize);
      const valuesSql: string[] = [];
      const params: unknown[] = [];
      let p = 1;
      for (const [norm, word] of chunk) {
        valuesSql.push(`($${p}, $${p + 1}, $${p + 2}, $${p + 3}, $${p + 4}, true, '')`);
        params.push(word, norm, input.category, input.severity, input.source);
        p += 5;
      }
      const res = await client.query(
        `INSERT INTO sensitive_words (word, word_normalized, category, severity, source, enabled, note)
         VALUES ${valuesSql.join(', ')}
         ON CONFLICT (word_normalized) DO NOTHING`,
        params,
      );
      inserted += res.rowCount ?? 0;
    }
  });

  return {
    inserted,
    skipped: Math.max(0, input.words.length - inserted),
    total: input.words.length,
  };
}

export async function updatePgSensitiveWord(
  ctx: PgContext,
  id: number,
  patch: SensitiveWordUpdate,
): Promise<SensitiveWordItem> {
  const existingRes = await ctx.pool.query<PgSensitiveWordRow & { word_normalized: string }>(
    `SELECT * FROM sensitive_words WHERE id = $1`,
    [id],
  );
  const existing = existingRes.rows[0];
  if (!existing) {
    throw new RepositoryError('敏感词不存在', 404, 'WORD_NOT_FOUND');
  }

  const nextWord = patch.word !== undefined ? patch.word.trim() : existing.word;
  const nextNorm =
    patch.word !== undefined ? normalizeSensitiveWord(nextWord) : existing.word_normalized;
  if ([...nextNorm].length < 2) {
    throw new RepositoryError('敏感词规范化后长度至少需要 2 个字符', 400, 'VALIDATION_ERROR');
  }

  try {
    const res = await ctx.pool.query<PgSensitiveWordRow>(
      `UPDATE sensitive_words SET
         word = $2,
         word_normalized = $3,
         category = $4,
         severity = $5,
         enabled = $6,
         note = $7,
         updated_at = NOW()
       WHERE id = $1
       RETURNING id, word, category, severity, source, enabled, note, created_at, updated_at`,
      [
        id,
        nextWord,
        nextNorm,
        patch.category ?? existing.category,
        patch.severity ?? existing.severity,
        patch.enabled ?? existing.enabled,
        patch.note ?? existing.note,
      ],
    );
    return mapPgSensitiveWordRow(res.rows[0]!);
  } catch (err) {
    if ((err as { code?: string })?.code === '23505') {
      throw new RepositoryError(`敏感词「${nextWord}」已存在`, 409, 'DUPLICATE_WORD');
    }
    throw err;
  }
}

export async function deletePgSensitiveWord(ctx: PgContext, id: number): Promise<void> {
  const res = await ctx.pool.query(`DELETE FROM sensitive_words WHERE id = $1`, [id]);
  if ((res.rowCount ?? 0) === 0) {
    throw new RepositoryError('敏感词不存在', 404, 'WORD_NOT_FOUND');
  }
}

export async function getPgSensitiveWordPolicy(ctx: PgContext): Promise<SensitiveWordPolicy> {
  const res = await ctx.pool.query<{ value: unknown }>(
    `SELECT value FROM system_settings WHERE key = 'sensitive_words_policy'`,
  );
  const raw = res.rows[0]?.value;
  if (!raw || typeof raw !== 'object') {
    return SensitiveWordPolicySchema.parse({});
  }
  return SensitiveWordPolicySchema.parse(raw);
}

export async function updatePgSensitiveWordPolicy(
  ctx: PgContext,
  patch: Partial<SensitiveWordPolicy>,
): Promise<SensitiveWordPolicy> {
  return ctx.withTx(async (client) => {
    const curRes = await client.query<{ value: unknown }>(
      `SELECT value FROM system_settings WHERE key = 'sensitive_words_policy'`,
    );
    const curRaw = curRes.rows[0]?.value;
    const cur =
      curRaw && typeof curRaw === 'object'
        ? SensitiveWordPolicySchema.parse(curRaw)
        : SensitiveWordPolicySchema.parse({});
    const next = SensitiveWordPolicySchema.parse({ ...cur, ...patch });
    await client.query(
      `INSERT INTO system_settings (key, value, updated_at)
       VALUES ('sensitive_words_policy', $1::jsonb, NOW())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
      [JSON.stringify(next)],
    );
    return next;
  });
}
