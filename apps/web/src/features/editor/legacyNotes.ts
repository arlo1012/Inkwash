import {
  createId,
  parseParagraphs,
  type DocumentNote,
  type WorkspaceProject,
} from '@inkwash/core';

const LEGACY_PREFIX = 'inkwash-studio:user-notes:v1:';

/**
 * Migrates v1 per-revision localStorage notes (`inkwash-studio:user-notes:v1:<docId>:<revId>`)
 * into document-level notes anchored on that revision's paragraphs (E04).
 * Returns null when there is nothing to migrate. Removes migrated keys.
 */
export function migrateLegacyNotes(doc: WorkspaceProject): DocumentNote[] | null {
  let keys: string[] = [];
  try {
    const prefix = `${LEGACY_PREFIX}${doc.id}:`;
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const k = window.localStorage.key(i);
      if (k && k.startsWith(prefix)) keys.push(k);
    }
  } catch {
    return null;
  }
  if (!keys.length) return null;

  const out: DocumentNote[] = [];
  const done: string[] = [];
  const existingBodies = new Set(doc.notes.map((n) => `${n.anchorFrom}|${n.body}`));
  keys = keys.sort();
  for (const key of keys) {
    const revId = key.slice(`${LEGACY_PREFIX}${doc.id}:`.length);
    const rev = doc.revisions[revId];
    let map: Record<string, unknown> = {};
    try {
      map = JSON.parse(window.localStorage.getItem(key) ?? '{}') as Record<string, unknown>;
    } catch {
      continue;
    }
    if (!rev) continue;
    done.push(key);
    const paras = parseParagraphs(rev.content);
    // Group adjacent paragraphs carrying the identical note text (v1 stored one copy per paragraph).
    const entries = Object.entries(map)
      .map(([k, v]) => [Number(k), typeof v === 'string' ? v.trim() : ''] as const)
      .filter(([n, v]) => Number.isInteger(n) && n >= 1 && n <= paras.length && v)
      .sort((a, b) => a[0] - b[0]);
    let i = 0;
    while (i < entries.length) {
      const [from, body] = entries[i]!;
      let to = from;
      while (
        i + 1 < entries.length &&
        entries[i + 1]![0] === to + 1 &&
        entries[i + 1]![1] === body
      ) {
        i += 1;
        to += 1;
      }
      i += 1;
      if (existingBodies.has(`${from}|${body}`)) continue;
      const now = rev.createdAt;
      out.push({
        id: createId('note'),
        body: body.slice(0, 4000),
        anchorTexts: paras.slice(from - 1, Math.min(to, from + 59)).map((p) => p.text),
        anchorFrom: from,
        anchorTo: Math.min(to, from + 59),
        revisionId: revId,
        resolved: false,
        createdAt: now,
        updatedAt: now,
      });
    }
  }
  try {
    for (const k of done) window.localStorage.removeItem(k);
  } catch {
    // ignore
  }
  return out;
}
