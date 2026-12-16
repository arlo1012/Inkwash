import type {
  ParagraphRange,
  RawSurgicalBatchResponse,
  SurgicalProbeScores,
} from '../schemas/inkwash.js';
import { normalizeNonOverlappingRanges, type ParagraphBlock } from './paragraphs.js';
import { computeTextSimilarity, detectDegeneration } from './effectiveness.js';

export type RawSurgicalBatchItemResult = RawSurgicalBatchResponse['results'][number];

export const ADJACENT_AUTO_MERGE_MAX_CHARS = 440;
export const SECTION_REWRITE_MIN_RECOMMENDED_CHARS = 380;

export interface SurgicalSegmentInput extends ParagraphRange {
  repairNotes?: string;
  advisoryNotes?: string;
  sourceReference?: string;
}

export interface MergedSurgicalRange {
  from: number;
  to: number;
  repairNotes?: string;
  advisoryNotes?: string;
  sourceReference?: string;
}

/**
 * Normalizes non-overlapping ranges and auto-merges directly adjacent ranges (prev.to + 1 === curr.from)
 * when their combined text stays within the 440-char surgical training sweet spot, preserving
 * both `repairNotes` and `sourceReference` metadata without dropping anything.
 */
export function mergeAdjacentSurgicalRanges(
  ranges: readonly SurgicalSegmentInput[],
  blocks: readonly ParagraphBlock[],
  maxChars = ADJACENT_AUTO_MERGE_MAX_CHARS,
): MergedSurgicalRange[] {
  const metaByKey = new Map<
    string,
    { repairNotes?: string; advisoryNotes?: string; sourceReference?: string }
  >();
  for (const r of ranges) {
    const key = `${r.from}:${r.to ?? r.from}`;
    if (!metaByKey.has(key)) {
      metaByKey.set(key, {
        ...(r.repairNotes?.trim() ? { repairNotes: r.repairNotes.trim() } : {}),
        ...(r.advisoryNotes?.trim() ? { advisoryNotes: r.advisoryNotes.trim() } : {}),
        ...(r.sourceReference?.trim() ? { sourceReference: r.sourceReference.trim() } : {}),
      });
    }
  }
  const normalized = normalizeNonOverlappingRanges([...ranges], blocks.length);
  const merged: MergedSurgicalRange[] = [];
  for (const range of normalized) {
    const meta = metaByKey.get(`${range.from}:${range.to}`);
    const prev = merged[merged.length - 1];
    if (prev && prev.to + 1 === range.from) {
      const combinedText = blocks
        .slice(prev.from - 1, range.to)
        .map((b) => b.text)
        .join('\n\n');
      const bothHaveSourceRef = Boolean(prev.sourceReference && meta?.sourceReference);
      const neitherHasSourceRef = !prev.sourceReference && !meta?.sourceReference;
      if (combinedText.length <= maxChars && (bothHaveSourceRef || neitherHasSourceRef)) {
        prev.to = range.to;
        if (meta?.repairNotes) {
          prev.repairNotes = prev.repairNotes
            ? `${prev.repairNotes}；${meta.repairNotes}`.slice(0, 800)
            : meta.repairNotes;
        }
        if (meta?.advisoryNotes) {
          prev.advisoryNotes = prev.advisoryNotes
            ? `${prev.advisoryNotes}；${meta.advisoryNotes}`.slice(0, 1200)
            : meta.advisoryNotes;
        }
        if (bothHaveSourceRef && prev.sourceReference && meta?.sourceReference) {
          prev.sourceReference = `${prev.sourceReference}\n\n${meta.sourceReference}`.slice(
            0,
            4000,
          );
        }
        continue;
      }
    }
    merged.push({
      from: range.from,
      to: range.to,
      ...(meta?.repairNotes ? { repairNotes: meta.repairNotes } : {}),
      ...(meta?.advisoryNotes ? { advisoryNotes: meta.advisoryNotes } : {}),
      ...(meta?.sourceReference ? { sourceReference: meta.sourceReference } : {}),
    });
  }
  return merged;
}

export function formatProbeSummary(
  before?: SurgicalProbeScores | null,
  after?: SurgicalProbeScores | null,
): string {
  if (!before || !after || typeof before.core !== 'number' || typeof after.core !== 'number') {
    return '';
  }
  const parts = [`core ${before.core.toFixed(2)}→${after.core.toFixed(2)}`];
  if (typeof before.front === 'number' && typeof after.front === 'number') {
    parts.push(`front ${before.front.toFixed(2)}→${after.front.toFixed(2)}`);
  }
  if (typeof before.back === 'number' && typeof after.back === 'number') {
    parts.push(`back ${before.back.toFixed(2)}→${after.back.toFixed(2)}`);
  }
  return parts.join(', ');
}

export interface EvaluatedSurgicalBatch {
  patches: Array<{ from: number; to: number; newText: string }>;
  skippedReasons: string[];
  stalledRanges: string[];
  regressedRanges: string[];
  probeNotes: string[];
}

/**
 * Evaluates raw surgical-batch results against 3-probe contextual verdicts, legacy isolated
 * regression guards, degeneration checks, and no-op/stalled detection.
 * Shared verbatim between Web UI and Skill CLI.
 */
export function evaluateSurgicalBatchResults(params: {
  ranges: ReadonlyArray<{ from: number; to: number }>;
  sourceTexts: readonly string[];
  results: readonly RawSurgicalBatchItemResult[];
  skipGuards?: boolean;
}): EvaluatedSurgicalBatch {
  const { ranges, sourceTexts, results, skipGuards = false } = params;

  const hasExplicitIndex = results.some((r) => typeof r.index === 'number');
  const byIndex = new Map<number, RawSurgicalBatchItemResult>();
  if (hasExplicitIndex) {
    for (const r of results) {
      if (
        Number.isInteger(r.index) &&
        r.index >= 0 &&
        r.index < ranges.length &&
        !byIndex.has(r.index)
      ) {
        byIndex.set(r.index, r);
      }
    }
  } else {
    results.forEach((r, idx) => {
      if (idx < ranges.length) byIndex.set(idx, r);
    });
  }

  const patches: Array<{ from: number; to: number; newText: string }> = [];
  const skippedReasons: string[] = [];
  const stalledRanges: string[] = [];
  const regressedRanges: string[] = [];
  const probeNotes: string[] = [];

  ranges.forEach((range, i) => {
    const origSeg = (sourceTexts[i] ?? '').trim();
    const entry = byIndex.get(i);
    const candText = entry?.rewritten_text?.trim() ?? '';
    const label =
      range.to !== range.from ? `第${range.from}-${range.to}段` : `第${range.from}段`;
    const degen = detectDegeneration(origSeg, candText);
    if (!candText || (degen.severe && !skipGuards)) {
      skippedReasons.push(
        `${label}(${degen.issues.map((x) => x.message).join('；') || '无结果'})`,
      );
      return;
    }

    const hasProbeVerdict = Boolean(entry?.probe_decision);
    const probeSummary = formatProbeSummary(entry?.probe_before, entry?.probe_after);
    const beforeAi = entry?.jev_before_ai;
    const afterAi = entry?.jev_after_ai;

    if (!hasProbeVerdict && !skipGuards) {
      const legacyRegressed =
        typeof beforeAi === 'number' &&
        typeof afterAi === 'number' &&
        ((beforeAi < 0.2 && afterAi >= 0.25) || (afterAi > beforeAi + 0.03 && afterAi >= 0.2));
      if (legacyRegressed) {
        regressedRanges.push(`${label}(${beforeAi.toFixed(2)}→${afterAi.toFixed(2)})`);
        return;
      }
    }

    const sim = entry?.char_similarity ?? computeTextSimilarity(origSeg, candText);
    const unchanged =
      entry?.changed === false ||
      candText.replace(/\s+/gu, '') === origSeg.replace(/\s+/gu, '') ||
      (!hasProbeVerdict &&
        sim >= 0.97 &&
        typeof beforeAi === 'number' &&
        typeof afterAi === 'number' &&
        afterAi >= beforeAi - 0.02);
    if (unchanged) {
      const reasonTag =
        entry?.probe_decision && entry.probe_decision !== 'accepted'
          ? `[${entry.probe_decision}${probeSummary ? `: ${probeSummary}` : ''}]`
          : '';
      stalledRanges.push(`${label}${reasonTag}`);
      return;
    }

    if (probeSummary) {
      probeNotes.push(`${label}(${probeSummary})`);
    }
    patches.push({ from: range.from, to: range.to, newText: candText });
  });

  return { patches, skippedReasons, stalledRanges, regressedRanges, probeNotes };
}
