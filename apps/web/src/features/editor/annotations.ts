import type {
  DocumentNote,
  ParagraphBlock,
  ParagraphRange,
  ResolvedNoteAnchor,
  ScanReport,
} from '@deai-studio/core';
import { computeParagraphMeta, type ParagraphHeatMeta } from './highlight';

export type ReviewSeverity = 'warn' | 'hot';

export interface AiReviewItem {
  kind: 'ai';
  id: string;
  from: number;
  to: number;
  nums: number[];
  severity: ReviewSeverity;
  maxAiProb: number | null;
  labels: string[];
  speakerRiskMax: number | null;
}

export interface NoteReviewItem {
  kind: 'note';
  id: string;
  from: number;
  to: number;
  nums: number[];
  note: DocumentNote;
  anchor: 'exact' | 'fuzzy';
}

export type ReviewItem = AiReviewItem | NoteReviewItem;

export interface BuiltReview {
  /** Items in document order (by `from`, AI before notes on ties). */
  items: ReviewItem[];
  aiItems: AiReviewItem[];
  noteItems: NoteReviewItem[];
  resolvedNotes: NoteReviewItem[];
  orphanedNotes: DocumentNote[];
  /** Per-paragraph heat / defect info, index = paragraph number - 1. */
  paraMeta: ParagraphHeatMeta[];
  /** Paragraph numbers having any open issue or note. */
  problemNums: number[];
}

function rangeNums(from: number, to: number): number[] {
  const out: number[] = [];
  for (let i = from; i <= to; i += 1) out.push(i);
  return out;
}

function aiSignature(meta: ParagraphHeatMeta, threshold: number) {
  const labels = [
    ...new Set(
      meta.defects
        .filter((d) => d.topCategory !== 'none' && d.topCategoryLabel)
        .map((d) => d.topCategoryLabel),
    ),
  ].slice(0, 3);
  const elevated = meta.maxAi !== null && meta.maxAi >= threshold;
  const hasSpeaker = meta.speakerRisk !== null;
  if (!elevated && labels.length === 0 && !hasSpeaker) return null;
  const severity: ReviewSeverity =
    meta.heat === 'hot' || (meta.speakerRisk !== null && meta.speakerRisk >= 0.65) ? 'hot' : 'warn';
  const key = `${severity}|${[...labels].sort().join('+') || (elevated ? 'ai' : 'sp')}|${hasSpeaker ? 'sp' : ''}`;
  return { severity, labels, key };
}

/**
 * Builds the unified review model for the current head revision:
 * - AI issues come from the head scan report (adjacent paragraphs with identical
 *   evaluation merge into one item).
 * - Author notes are document-level and re-anchored via `resolveNoteAnchors`.
 */
export function buildReview(
  blocks: ParagraphBlock[],
  scan: ScanReport | null,
  windowThreshold: number,
  resolvedNotes: ResolvedNoteAnchor[],
): BuiltReview {
  const paraMeta = blocks.map((b) => computeParagraphMeta(b.number, scan, windowThreshold));

  const aiItems: AiReviewItem[] = [];
  let prevKey: string | null = null;
  for (const blk of blocks) {
    const meta = paraMeta[blk.number - 1]!;
    const sig = aiSignature(meta, windowThreshold);
    if (!sig) {
      prevKey = null;
      continue;
    }
    const last = aiItems[aiItems.length - 1];
    if (last && prevKey === sig.key && last.to + 1 === blk.number) {
      last.to = blk.number;
      last.nums.push(blk.number);
      if (meta.maxAi !== null) {
        last.maxAiProb =
          last.maxAiProb === null ? meta.maxAi : Math.max(last.maxAiProb, meta.maxAi);
      }
      if (meta.speakerRisk !== null) {
        last.speakerRiskMax =
          last.speakerRiskMax === null
            ? meta.speakerRisk
            : Math.max(last.speakerRiskMax, meta.speakerRisk);
      }
    } else {
      aiItems.push({
        kind: 'ai',
        id: `ai-${blk.number}`,
        from: blk.number,
        to: blk.number,
        nums: [blk.number],
        severity: sig.severity,
        maxAiProb: meta.maxAi,
        labels: sig.labels,
        speakerRiskMax: meta.speakerRisk,
      });
    }
    prevKey = sig.key;
  }

  const noteItems: NoteReviewItem[] = [];
  const resolvedNoteItems: NoteReviewItem[] = [];
  const orphanedNotes: DocumentNote[] = [];
  for (const r of resolvedNotes) {
    if (r.status === 'orphaned' || r.from === null || r.to === null) {
      if (!r.note.resolved) orphanedNotes.push(r.note);
      continue;
    }
    const item: NoteReviewItem = {
      kind: 'note',
      id: `note-${r.note.id}`,
      from: r.from,
      to: r.to,
      nums: rangeNums(r.from, r.to),
      note: r.note,
      anchor: r.status,
    };
    if (r.note.resolved) resolvedNoteItems.push(item);
    else noteItems.push(item);
  }
  noteItems.sort((a, b) => a.from - b.from || a.note.createdAt.localeCompare(b.note.createdAt));

  const items: ReviewItem[] = [...aiItems, ...noteItems].sort(
    (a, b) => a.from - b.from || (a.kind === b.kind ? 0 : a.kind === 'ai' ? -1 : 1),
  );

  const problemSet = new Set<number>();
  for (const it of items) for (const n of it.nums) problemSet.add(n);

  return {
    items,
    aiItems,
    noteItems,
    resolvedNotes: resolvedNoteItems,
    orphanedNotes,
    paraMeta,
    problemNums: [...problemSet].sort((a, b) => a - b),
  };
}

export function formatRangeLabel(from: number, to: number): string {
  return from === to ? `第 ${from} 段` : `第 ${from}–${to} 段`;
}

export function formatShortRange(from: number, to: number): string {
  return from === to ? `P${from}` : `P${from}–${to}`;
}

export function describeAiItem(item: AiReviewItem): string {
  const parts: string[] = [];
  if (item.labels.length > 0) parts.push(item.labels.join(' / '));
  else if (item.maxAiProb !== null)
    parts.push(item.severity === 'hot' ? 'AI 痕迹明显' : '局部表达偏机器感');
  if (item.speakerRiskMax !== null) parts.push(`说话人归属风险 ${item.speakerRiskMax.toFixed(2)}`);
  return parts.join(' · ');
}

export function itemToRange(item: ReviewItem): ParagraphRange {
  return { from: item.from, to: item.to };
}
