import {
  SensitiveWordPolicySchema,
  type SensitiveWordCreate,
  type SensitiveWordImport,
  type SensitiveWordItem,
  type SensitiveWordPolicy,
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
  type MemoryStore,
  type StoredSensitiveWordRecord,
} from '../shared.js';

function toPublicWord(rec: StoredSensitiveWordRecord): SensitiveWordItem {
  return {
    id: rec.id,
    word: rec.word,
    category: rec.category,
    severity: rec.severity,
    source: rec.source,
    enabled: rec.enabled,
    note: rec.note,
    createdAt: rec.createdAt,
    updatedAt: rec.updatedAt,
  };
}

export function listMemorySensitiveWords(
  store: MemoryStore,
  filter: SensitiveWordFilter = {},
): Promise<PagedResult<SensitiveWordItem>> {
  const q = filter.query?.trim().toLowerCase() ?? '';
  const list = [...store.sensitiveWords.values()]
    .filter((w) => {
      if (q && !w.word.toLowerCase().includes(q) && !w.note.toLowerCase().includes(q)) {
        return false;
      }
      if (filter.category && w.category !== filter.category) return false;
      if (filter.severity && w.severity !== filter.severity) return false;
      if (filter.enabled !== undefined && w.enabled !== filter.enabled) return false;
      return true;
    })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id - a.id);

  const { limit, offset } = clampPagination(filter.limit, filter.offset, 30);
  return Promise.resolve({
    total: list.length,
    items: list.slice(offset, offset + limit).map(toPublicWord),
  });
}

export function getMemorySensitiveWordStats(
  store: MemoryStore,
): Promise<Omit<SensitiveWordStats, 'cache'>> {
  const byCat = new Map<string, { category: string; total: number; enabled: number }>();
  let enabledWords = 0;
  for (const w of store.sensitiveWords.values()) {
    if (w.enabled) enabledWords += 1;
    const entry = byCat.get(w.category) ?? { category: w.category, total: 0, enabled: 0 };
    entry.total += 1;
    if (w.enabled) entry.enabled += 1;
    byCat.set(w.category, entry);
  }
  return Promise.resolve({
    totalWords: store.sensitiveWords.size,
    enabledWords,
    byCategory: [...byCat.values()].sort((a, b) => b.total - a.total),
  });
}

export function listMemoryActiveSensitiveWords(
  store: MemoryStore,
): Promise<ActiveSensitiveWordEntry[]> {
  return Promise.resolve(
    [...store.sensitiveWords.values()]
      .filter((w) => w.enabled)
      .map((w) => ({
        word: w.word,
        wordNormalized: w.wordNormalized,
        category: w.category,
        severity: w.severity,
      })),
  );
}

export function getMemorySensitiveWordsFingerprint(
  store: MemoryStore,
): Promise<SensitiveWordsFingerprint> {
  let maxUpdatedAt: string | null = null;
  for (const w of store.sensitiveWords.values()) {
    if (!maxUpdatedAt || w.updatedAt > maxUpdatedAt) {
      maxUpdatedAt = w.updatedAt;
    }
  }
  return Promise.resolve({
    count: store.sensitiveWords.size,
    maxUpdatedAt,
  });
}

export function createMemorySensitiveWord(
  store: MemoryStore,
  input: SensitiveWordCreate & { source?: string },
): Promise<SensitiveWordItem> {
  const word = input.word.trim();
  const norm = normalizeSensitiveWord(word);
  if ([...norm].length < 2) {
    return Promise.reject(
      new RepositoryError('敏感词规范化后长度至少需要 2 个字符', 400, 'VALIDATION_ERROR'),
    );
  }
  for (const existing of store.sensitiveWords.values()) {
    if (existing.wordNormalized === norm) {
      return Promise.reject(new RepositoryError(`敏感词「${word}」已存在`, 409, 'DUPLICATE_WORD'));
    }
  }
  const id = store.wordSeq++;
  const now = new Date().toISOString();
  const rec: StoredSensitiveWordRecord = {
    id,
    word,
    wordNormalized: norm,
    category: input.category,
    severity: input.severity,
    source: input.source?.trim() || 'manual',
    enabled: input.enabled,
    note: input.note ?? '',
    createdAt: now,
    updatedAt: now,
  };
  store.sensitiveWords.set(id, rec);
  return Promise.resolve(toPublicWord(rec));
}

export function bulkImportMemorySensitiveWords(
  store: MemoryStore,
  input: SensitiveWordImport,
): Promise<{ inserted: number; skipped: number; total: number }> {
  const existingNorms = new Set([...store.sensitiveWords.values()].map((w) => w.wordNormalized));
  const deduped = dedupeImportSensitiveWords(input.words);
  let inserted = 0;
  const now = new Date().toISOString();
  for (const [norm, word] of deduped.entries()) {
    if (existingNorms.has(norm)) continue;
    existingNorms.add(norm);
    const id = store.wordSeq++;
    store.sensitiveWords.set(id, {
      id,
      word,
      wordNormalized: norm,
      category: input.category,
      severity: input.severity,
      source: input.source,
      enabled: true,
      note: '',
      createdAt: now,
      updatedAt: now,
    });
    inserted += 1;
  }
  return Promise.resolve({
    inserted,
    skipped: Math.max(0, input.words.length - inserted),
    total: input.words.length,
  });
}

export function updateMemorySensitiveWord(
  store: MemoryStore,
  id: number,
  patch: SensitiveWordUpdate,
): Promise<SensitiveWordItem> {
  const existing = store.sensitiveWords.get(id);
  if (!existing) {
    return Promise.reject(new RepositoryError('敏感词不存在', 404, 'WORD_NOT_FOUND'));
  }
  const nextWord = patch.word !== undefined ? patch.word.trim() : existing.word;
  const nextNorm =
    patch.word !== undefined ? normalizeSensitiveWord(nextWord) : existing.wordNormalized;
  if ([...nextNorm].length < 2) {
    return Promise.reject(
      new RepositoryError('敏感词规范化后长度至少需要 2 个字符', 400, 'VALIDATION_ERROR'),
    );
  }
  for (const other of store.sensitiveWords.values()) {
    if (other.id !== id && other.wordNormalized === nextNorm) {
      return Promise.reject(
        new RepositoryError(`敏感词「${nextWord}」已存在`, 409, 'DUPLICATE_WORD'),
      );
    }
  }
  const next: StoredSensitiveWordRecord = {
    ...existing,
    word: nextWord,
    wordNormalized: nextNorm,
    category: patch.category ?? existing.category,
    severity: patch.severity ?? existing.severity,
    enabled: patch.enabled ?? existing.enabled,
    note: patch.note ?? existing.note,
    updatedAt: new Date().toISOString(),
  };
  store.sensitiveWords.set(id, next);
  return Promise.resolve(toPublicWord(next));
}

export function deleteMemorySensitiveWord(store: MemoryStore, id: number): Promise<void> {
  if (!store.sensitiveWords.delete(id)) {
    return Promise.reject(new RepositoryError('敏感词不存在', 404, 'WORD_NOT_FOUND'));
  }
  return Promise.resolve();
}

export function getMemorySensitiveWordPolicy(store: MemoryStore): Promise<SensitiveWordPolicy> {
  return Promise.resolve({ ...store.sensitiveWordPolicy });
}

export function updateMemorySensitiveWordPolicy(
  store: MemoryStore,
  patch: Partial<SensitiveWordPolicy>,
): Promise<SensitiveWordPolicy> {
  store.sensitiveWordPolicy = SensitiveWordPolicySchema.parse({
    ...store.sensitiveWordPolicy,
    ...patch,
  });
  return Promise.resolve({ ...store.sensitiveWordPolicy });
}
