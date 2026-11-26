import type { DocumentNote } from '../schemas/annotations.js';
import type { ParagraphBlock } from './paragraphs.js';
import { computeTextSimilarity } from './effectiveness.js';

export interface ResolvedNoteAnchor {
  note: DocumentNote;
  /** Current paragraph range, or null when the anchored paragraphs no longer exist. */
  from: number | null;
  to: number | null;
  /** exact: texts unchanged; fuzzy: matched by similarity (paragraph was edited); orphaned: not found. */
  status: 'exact' | 'fuzzy' | 'orphaned';
}

const FUZZY_MIN_SIMILARITY = 0.55;
const FUZZY_MIN_PART = 0.4;

/**
 * Re-anchors document notes onto the current paragraph list.
 * 1. Exact match of the whole anchored run (prefer the position nearest the hint).
 * 2. Fuzzy match of the whole anchored span (each paragraph must stay recognisable).
 * 3. Otherwise orphaned (shown in the side panel with the original quote).
 */
export function resolveNoteAnchors(
  notes: DocumentNote[],
  paragraphs: ParagraphBlock[],
): ResolvedNoteAnchor[] {
  const texts = paragraphs.map((p) => p.text.trim());
  const byText = new Map<string, number[]>();
  texts.forEach((t, i) => {
    const list = byText.get(t) ?? [];
    list.push(i);
    byText.set(t, list);
  });

  return notes.map((note) => {
    const anchors = note.anchorTexts.map((t) => t.trim());
    const span = anchors.length;
    const first = anchors[0] ?? '';
    const hintIdx = note.anchorFrom - 1;

    const candidates = (byText.get(first) ?? []).filter((start) => {
      for (let k = 1; k < span; k += 1) {
        if (texts[start + k] !== anchors[k]) return false;
      }
      return start + span <= texts.length;
    });
    if (candidates.length > 0) {
      const best = candidates.reduce((a, b) =>
        Math.abs(a - hintIdx) <= Math.abs(b - hintIdx) ? a : b,
      );
      return { note, from: best + 1, to: best + span, status: 'exact' as const };
    }

    // Fuzzy: compare the whole anchored span (same paragraph count) so a multi-paragraph
    // note never re-anchors onto unrelated text just because its first paragraph matches.
    const anchorJoined = anchors.join('\n');
    let bestIdx = -1;
    let bestScore = 0;
    for (let i = 0; i + span <= texts.length; i += 1) {
      const windowJoined = texts.slice(i, i + span).join('\n');
      const lenRatio =
        Math.min(windowJoined.length, anchorJoined.length) /
        Math.max(1, windowJoined.length, anchorJoined.length);
      if (lenRatio < 0.5) continue;
      let score = computeTextSimilarity(anchorJoined, windowJoined);
      // Every anchored paragraph must still be recognisable on its own.
      let minPart = 1;
      for (let k = 0; k < span; k += 1) {
        minPart = Math.min(minPart, computeTextSimilarity(anchors[k] ?? '', texts[i + k] ?? ''));
        if (minPart < FUZZY_MIN_PART) break;
      }
      if (minPart < FUZZY_MIN_PART) continue;
      score -= Math.min(0.05, Math.abs(i - hintIdx) * 0.002);
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    if (bestIdx >= 0 && bestScore >= FUZZY_MIN_SIMILARITY) {
      return { note, from: bestIdx + 1, to: bestIdx + span, status: 'fuzzy' as const };
    }
    return { note, from: null, to: null, status: 'orphaned' as const };
  });
}

/** Refresh anchor texts/hints after re-anchoring so future matches stay exact. */
export function rebaseNoteAnchors(
  resolved: ResolvedNoteAnchor[],
  paragraphs: ParagraphBlock[],
  revisionId: string,
): DocumentNote[] {
  return resolved.map(({ note, from, to }) => {
    if (from === null || to === null) return note;
    const anchorTexts = paragraphs.slice(from - 1, to).map((p) => p.text);
    if (
      anchorTexts.length === note.anchorTexts.length &&
      anchorTexts.every((t, i) => t === note.anchorTexts[i]) &&
      note.anchorFrom === from &&
      note.anchorTo === to
    ) {
      return note;
    }
    return { ...note, anchorTexts, anchorFrom: from, anchorTo: to, revisionId };
  });
}
