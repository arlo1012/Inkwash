import { diffArrays, diffChars } from 'diff';
import type { FidelityDiff, ScanReport } from '../schemas/inkwash.js';
import type { RevisionNode } from '../schemas/vcs.js';
import { parseParagraphs, type ParagraphBlock } from '../inkwash/paragraphs.js';
import { computeFidelityDiff, computeTextSimilarity } from '../inkwash/quality.js';

export interface InlineDiffToken {
  kind: 'equal' | 'insert' | 'delete';
  value: string;
}

export interface ParagraphDiffHunk {
  id: string;
  status: 'unchanged' | 'modified' | 'added' | 'removed';
  baseParagraphNumber: number | null;
  targetParagraphNumber: number | null;
  baseText: string;
  targetText: string;
  inlineTokens: InlineDiffToken[];
  similarity: number;
  aiProbBefore: number | null;
  aiProbAfter: number | null;
  categoriesBefore: string[];
  categoriesAfter: string[];
}

export interface ArticleDiffResult {
  baseRevisionId: string;
  targetRevisionId: string;
  /** Raw sources let hunk restores preserve every untouched character. */
  baseContent?: string;
  targetContent?: string;
  hunks: ParagraphDiffHunk[];
  stats: {
    totalHunks: number;
    changedHunks: number;
    addedHunks: number;
    removedHunks: number;
    modifiedHunks: number;
    unchangedHunks: number;
    baseChars: number;
    targetChars: number;
    charDelta: number;
    overallSimilarity: number;
    segAiBefore: number | null;
    segAiAfter: number | null;
    winMaxBefore: number | null;
    winMaxAfter: number | null;
  };
  fidelityDiff: FidelityDiff;
}

export const GREEN_PARAGRAPH_AI_THRESHOLD = 0.2;

export function getParagraphScoreMap(
  report: ScanReport | null,
): Map<number, { aiProb: number; categories: string[] }> {
  const map = new Map<number, { aiProb: number; categories: string[] }>();
  if (!report) return map;

  for (const win of report.windows) {
    for (const pNum of win.paragraphs) {
      const prev = map.get(pNum);
      if (!prev || win.aiProb > prev.aiProb) {
        map.set(pNum, { aiProb: win.aiProb, categories: prev?.categories ?? [] });
      }
    }
  }

  for (const para of report.paragraphs) {
    for (const pNum of para.paragraphs) {
      const prev = map.get(pNum) ?? { aiProb: para.aiProb, categories: [] };
      const maxProb = Math.max(prev.aiProb, para.aiProb);
      const cats = [...prev.categories];
      if (para.topCategory !== 'none' && !cats.includes(para.topCategoryLabel)) {
        cats.push(para.topCategoryLabel);
      }
      map.set(pNum, { aiProb: maxProb, categories: cats });
    }
  }
  return map;
}

/**
 * Returns true when an edited diff hunk caused a severe AI-score regression
 * (e.g. turning an already-green paragraph < 0.20 into yellow/red >= 0.35, or surging +0.35 to >= 0.45).
 */
export function isHunkJevRegressed(hunk: ParagraphDiffHunk): boolean {
  if (hunk.status === 'unchanged') return false;
  if (hunk.aiProbBefore === null || hunk.aiProbAfter === null) return false;
  if (hunk.aiProbBefore < GREEN_PARAGRAPH_AI_THRESHOLD && hunk.aiProbAfter >= 0.35) return true;
  if (hunk.aiProbAfter - hunk.aiProbBefore >= 0.35 && hunk.aiProbAfter >= 0.45) return true;
  return false;
}

export function findRegressedDiffHunks(diff: ArticleDiffResult): ParagraphDiffHunk[] {
  return diff.hunks.filter(isHunkJevRegressed);
}

function buildCharTokens(before: string, after: string): InlineDiffToken[] {
  if (before === after) {
    return [{ kind: 'equal', value: after }];
  }
  // A full paragraph rewrite can otherwise spend seconds finding the shortest character diff.
  const parts = diffChars(before, after, { maxEditLength: 512 });
  if (!parts) {
    return [
      { kind: 'delete', value: before },
      { kind: 'insert', value: after },
    ];
  }
  return parts.map((p) => ({
    kind: p.added ? 'insert' : p.removed ? 'delete' : 'equal',
    value: p.value,
  }));
}

export interface ComputeArticleDiffOptions {
  includeInlineDiff?: boolean;
  includeFidelity?: boolean;
  includeSimilarity?: boolean;
}

/**
 * Computes a paragraph-aligned + Chinese character-level Git diff between any two revisions,
 * overlaying per-paragraph AI scores and deterministic fidelity radar warnings.
 */
export function computeArticleDiff(
  base: RevisionNode,
  target: RevisionNode,
  knownEntities: string[] = [],
  options: ComputeArticleDiffOptions = {},
): ArticleDiffResult {
  const includeInlineDiff = options.includeInlineDiff ?? true;
  const includeFidelity = options.includeFidelity ?? true;
  const includeSimilarity = options.includeSimilarity ?? true;
  const baseParas = parseParagraphs(base.content);
  const targetParas = parseParagraphs(target.content);

  const baseScores = getParagraphScoreMap(base.scanReport);
  const targetScores = getParagraphScoreMap(target.scanReport);

  const rawChanges = diffArrays(
    baseParas.map((p) => p.text),
    targetParas.map((p) => p.text),
  );

  const hunks: ParagraphDiffHunk[] = [];
  let baseIdx = 0;
  let targetIdx = 0;
  let seq = 0;

  for (let i = 0; i < rawChanges.length; i += 1) {
    const change = rawChanges[i];
    if (!change) continue;
    const next = rawChanges[i + 1];

    // Pair adjacent removed + added blocks into `modified` hunks for readable side-by-side Chinese comparison
    if (change.removed && next?.added) {
      const removedList = change.value;
      const addedList = next.value;
      const pairedCount = Math.min(removedList.length, addedList.length);

      for (let j = 0; j < pairedCount; j += 1) {
        seq += 1;
        const bText = removedList[j] ?? '';
        const tText = addedList[j] ?? '';
        const bNum = baseParas[baseIdx]?.number ?? null;
        const tNum = targetParas[targetIdx]?.number ?? null;
        baseIdx += 1;
        targetIdx += 1;
        const bScore = bNum ? baseScores.get(bNum) : undefined;
        const tScore = tNum ? targetScores.get(tNum) : undefined;
        hunks.push({
          id: `hunk_${seq}`,
          status: 'modified',
          baseParagraphNumber: bNum,
          targetParagraphNumber: tNum,
          baseText: bText,
          targetText: tText,
          inlineTokens: includeInlineDiff
            ? buildCharTokens(bText, tText)
            : [
                { kind: 'delete', value: bText },
                { kind: 'insert', value: tText },
              ],
          similarity: includeSimilarity ? computeTextSimilarity(bText, tText) : 0,
          aiProbBefore: bScore?.aiProb ?? null,
          aiProbAfter: tScore?.aiProb ?? null,
          categoriesBefore: bScore?.categories ?? [],
          categoriesAfter: tScore?.categories ?? [],
        });
      }

      for (let j = pairedCount; j < removedList.length; j += 1) {
        seq += 1;
        const bText = removedList[j] ?? '';
        const bNum = baseParas[baseIdx]?.number ?? null;
        baseIdx += 1;
        const bScore = bNum ? baseScores.get(bNum) : undefined;
        hunks.push({
          id: `hunk_${seq}`,
          status: 'removed',
          baseParagraphNumber: bNum,
          targetParagraphNumber: null,
          baseText: bText,
          targetText: '',
          inlineTokens: [{ kind: 'delete', value: bText }],
          similarity: 0,
          aiProbBefore: bScore?.aiProb ?? null,
          aiProbAfter: null,
          categoriesBefore: bScore?.categories ?? [],
          categoriesAfter: [],
        });
      }

      for (let j = pairedCount; j < addedList.length; j += 1) {
        seq += 1;
        const tText = addedList[j] ?? '';
        const tNum = targetParas[targetIdx]?.number ?? null;
        targetIdx += 1;
        const tScore = tNum ? targetScores.get(tNum) : undefined;
        hunks.push({
          id: `hunk_${seq}`,
          status: 'added',
          baseParagraphNumber: null,
          targetParagraphNumber: tNum,
          baseText: '',
          targetText: tText,
          inlineTokens: [{ kind: 'insert', value: tText }],
          similarity: 0,
          aiProbBefore: null,
          aiProbAfter: tScore?.aiProb ?? null,
          categoriesBefore: [],
          categoriesAfter: tScore?.categories ?? [],
        });
      }

      i += 1; // consumed next
      continue;
    }

    if (change.removed) {
      for (const bText of change.value) {
        seq += 1;
        const bNum = baseParas[baseIdx]?.number ?? null;
        baseIdx += 1;
        const bScore = bNum ? baseScores.get(bNum) : undefined;
        hunks.push({
          id: `hunk_${seq}`,
          status: 'removed',
          baseParagraphNumber: bNum,
          targetParagraphNumber: null,
          baseText: bText,
          targetText: '',
          inlineTokens: [{ kind: 'delete', value: bText }],
          similarity: 0,
          aiProbBefore: bScore?.aiProb ?? null,
          aiProbAfter: null,
          categoriesBefore: bScore?.categories ?? [],
          categoriesAfter: [],
        });
      }
    } else if (change.added) {
      for (const tText of change.value) {
        seq += 1;
        const tNum = targetParas[targetIdx]?.number ?? null;
        targetIdx += 1;
        const tScore = tNum ? targetScores.get(tNum) : undefined;
        hunks.push({
          id: `hunk_${seq}`,
          status: 'added',
          baseParagraphNumber: null,
          targetParagraphNumber: tNum,
          baseText: '',
          targetText: tText,
          inlineTokens: [{ kind: 'insert', value: tText }],
          similarity: 0,
          aiProbBefore: null,
          aiProbAfter: tScore?.aiProb ?? null,
          categoriesBefore: [],
          categoriesAfter: tScore?.categories ?? [],
        });
      }
    } else {
      for (const eqText of change.value) {
        seq += 1;
        const bNum = baseParas[baseIdx]?.number ?? null;
        const tNum = targetParas[targetIdx]?.number ?? null;
        baseIdx += 1;
        targetIdx += 1;
        const bScore = bNum ? baseScores.get(bNum) : undefined;
        const tScore = tNum ? targetScores.get(tNum) : undefined;
        hunks.push({
          id: `hunk_${seq}`,
          status: 'unchanged',
          baseParagraphNumber: bNum,
          targetParagraphNumber: tNum,
          baseText: eqText,
          targetText: eqText,
          inlineTokens: [{ kind: 'equal', value: eqText }],
          similarity: 1,
          aiProbBefore: bScore?.aiProb ?? null,
          aiProbAfter: tScore?.aiProb ?? null,
          categoriesBefore: bScore?.categories ?? [],
          categoriesAfter: tScore?.categories ?? [],
        });
      }
    }
  }

  let addedHunks = 0;
  let removedHunks = 0;
  let modifiedHunks = 0;
  let unchangedHunks = 0;
  for (const h of hunks) {
    if (h.status === 'added') addedHunks += 1;
    else if (h.status === 'removed') removedHunks += 1;
    else if (h.status === 'modified') modifiedHunks += 1;
    else unchangedHunks += 1;
  }

  const persistedModelAudit = target.fidelityDiff?.modelFidelityIssues?.length
    ? {
        enabled: true,
        checked_sentences: target.fidelityDiff.modelFidelityIssues.length,
        supported_rate: 0,
        fabricated_count: target.fidelityDiff.modelFidelityIssues.filter(
          (i) => i.label === 'fabricated_or_flipped',
        ).length,
        altered_count: target.fidelityDiff.modelFidelityIssues.filter(
          (i) => i.label === 'dropped_or_altered',
        ).length,
        issues: target.fidelityDiff.modelFidelityIssues.map((i) => ({
          label: i.label,
          ...(i.paragraph !== undefined ? { paragraph: i.paragraph } : {}),
          sentence: i.sentence,
          ...(i.pFabricated !== undefined ? { p_fabricated_or_flipped: i.pFabricated } : {}),
          ...(i.pAltered !== undefined ? { p_dropped_or_altered: i.pAltered } : {}),
        })),
      }
    : null;
  const fidelityDiff: FidelityDiff = includeFidelity
    ? computeFidelityDiff(base.content, target.content, knownEntities, persistedModelAudit)
    : {
        missingEntities: [],
        droppedEntities: [],
        missingNumbers: [],
        timeShift: null,
        pronounLeak: null,
        injectedCoarse: [],
        paragraphCollapse: null,
        dialogueShift: null,
        summaryLines: [],
      };

  return {
    baseRevisionId: base.id,
    targetRevisionId: target.id,
    baseContent: base.content,
    targetContent: target.content,
    hunks,
    stats: {
      totalHunks: hunks.length,
      changedHunks: addedHunks + removedHunks + modifiedHunks,
      addedHunks,
      removedHunks,
      modifiedHunks,
      unchangedHunks,
      baseChars: base.content.length,
      targetChars: target.content.length,
      charDelta: target.content.length - base.content.length,
      overallSimilarity: includeSimilarity ? computeTextSimilarity(base.content, target.content) : 0,
      segAiBefore: base.scanReport?.summary.segmentAiProb ?? null,
      segAiAfter: target.scanReport?.summary.segmentAiProb ?? null,
      winMaxBefore: base.scanReport?.summary.windowMaxAiProb ?? null,
      winMaxAfter: target.scanReport?.summary.windowMaxAiProb ?? null,
    },
    fidelityDiff,
  };
}

/**
 * Reverts one or more specific hunks back to `baseText` on top of `target`,
 * returning the newly stitched text suitable for committing as a `hunk-revert` revision.
 */
export function applyHunkRevert(diff: ArticleDiffResult, revertHunkIds: string[]): string {
  const revertSet = new Set(revertHunkIds);
  if (diff.baseContent === undefined || diff.targetContent === undefined) {
    // Compatibility with previously serialized diffs that have no raw sources.
    return diff.hunks
      .map((hunk) => (revertSet.has(hunk.id) ? hunk.baseText : hunk.targetText))
      .filter((text) => text.trim())
      .join('\n\n');
  }

  const base = diff.baseContent;
  const target = diff.targetContent;
  const baseBlocks = parseParagraphs(base);
  const targetBlocks = parseParagraphs(target);
  const baseRanges = baseBlocks.map((block) => paragraphSourceRange(base, block));
  const targetRanges = targetBlocks.map((block) => paragraphSourceRange(target, block));
  const newline = target.match(/\r\n|\n/u)?.[0] ?? '\n';
  const separator = /\n[ \t\r]*\n/u.test(target) ? newline + newline : newline;
  const edits: Array<{ start: number; end: number; text: string }> = [];
  const removedTargets = new Set<number>();
  for (const hunk of diff.hunks) {
    if (!revertSet.has(hunk.id)) continue;
    if (hunk.status === 'added' && hunk.targetParagraphNumber !== null) {
      removedTargets.add(hunk.targetParagraphNumber);
    } else if (
      hunk.status === 'modified' &&
      hunk.targetParagraphNumber !== null &&
      hunk.baseParagraphNumber !== null
    ) {
      const range = targetRanges[hunk.targetParagraphNumber - 1]!;
      const old = baseRanges[hunk.baseParagraphNumber - 1]!;
      edits.push({ ...range, text: base.slice(old.start, old.end) });
    }
  }

  const deleted = [...removedTargets].sort((a, b) => a - b);
  for (let i = 0; i < deleted.length; i += 1) {
    const first = deleted[i]!;
    let last = first;
    while (deleted[i + 1] === last + 1) {
      i += 1;
      last += 1;
    }
    const start = first === 1 ? targetRanges[0]!.start : targetRanges[first - 2]!.lineEnd;
    const end =
      first === 1 ? (targetRanges[last]?.start ?? target.length) : targetRanges[last - 1]!.lineEnd;
    edits.push({ start, end, text: '' });
  }

  const previousTargets: Array<number | null> = [];
  const followingTargets: Array<number | null> = [];
  let previousTarget: number | null = null;
  let followingTarget: number | null = null;
  for (let i = 0; i < diff.hunks.length; i += 1) {
    previousTargets[i] = previousTarget;
    const number = diff.hunks[i]!.targetParagraphNumber;
    if (number !== null && !removedTargets.has(number)) previousTarget = number;
  }
  for (let i = diff.hunks.length - 1; i >= 0; i -= 1) {
    followingTargets[i] = followingTarget;
    const number = diff.hunks[i]!.targetParagraphNumber;
    if (number !== null && !removedTargets.has(number)) followingTarget = number;
  }

  for (let i = 0; i < diff.hunks.length; i += 1) {
    const hunk = diff.hunks[i]!;
    if (!revertSet.has(hunk.id) || hunk.status !== 'removed' || hunk.baseParagraphNumber === null)
      continue;
    const baseIndex = hunk.baseParagraphNumber - 1;
    const old = baseRanges[baseIndex]!;
    const rawText = base.slice(old.start, old.lineEnd);
    const next = followingTargets[i];
    if (next !== null && next !== undefined) {
      const position = targetRanges[next - 1]!.start;
      const gap = baseRanges[baseIndex + 1]
        ? base.slice(old.lineEnd, baseRanges[baseIndex + 1]!.start)
        : separator;
      edits.push({ start: position, end: position, text: rawText + gap });
      continue;
    }
    const previous = previousTargets[i];
    const position = previous ? targetRanges[previous - 1]!.lineEnd : 0;
    const gap =
      baseIndex > 0
        ? base.slice(baseRanges[baseIndex - 1]!.lineEnd, old.start)
        : previous
          ? separator
          : base.slice(0, old.start);
    const suffix =
      target === '' && baseIndex === baseBlocks.length - 1 ? base.slice(old.lineEnd) : '';
    edits.push({ start: position, end: position, text: gap + rawText + suffix });
  }

  edits.sort((a, b) => a.start - b.start || a.end - b.end);
  const chunks: string[] = [];
  let cursor = 0;
  for (const edit of edits) {
    if (edit.start < cursor) throw new Error('恢复区间重叠，无法安全应用差异');
    chunks.push(target.slice(cursor, edit.start), edit.text);
    cursor = edit.end;
  }
  chunks.push(target.slice(cursor));
  return chunks.join('');
}

/**
 * Reverts the requested 1-based paragraph numbers in `target` back to their exact text in `base`,
 * keeping every other paragraph in `target` byte-for-byte untouched.
 */
export function revertParagraphsFromRevision(
  base: RevisionNode,
  target: RevisionNode,
  targetParagraphs: readonly number[],
): { content: string; revertedNumbers: number[]; matchedHunkIds: string[] } {
  const targetSet = new Set(targetParagraphs.filter((n) => Number.isSafeInteger(n) && n >= 1));
  if (targetSet.size === 0) {
    return { content: target.content, revertedNumbers: [], matchedHunkIds: [] };
  }
  const diff = computeArticleDiff(base, target, [], {
    includeInlineDiff: false,
    includeFidelity: false,
    includeSimilarity: false,
  });
  const matchedHunkIds: string[] = [];
  const revertedNumbers: number[] = [];
  for (const hunk of diff.hunks) {
    if (
      hunk.status !== 'unchanged' &&
      hunk.targetParagraphNumber !== null &&
      targetSet.has(hunk.targetParagraphNumber)
    ) {
      matchedHunkIds.push(hunk.id);
      revertedNumbers.push(hunk.targetParagraphNumber);
    }
  }
  if (matchedHunkIds.length === 0) {
    return { content: target.content, revertedNumbers: [], matchedHunkIds: [] };
  }
  return {
    content: applyHunkRevert(diff, matchedHunkIds),
    revertedNumbers: [...new Set(revertedNumbers)].sort((a, b) => a - b),
    matchedHunkIds,
  };
}

function paragraphSourceRange(
  content: string,
  block: ParagraphBlock,
): { start: number; end: number; lineEnd: number } {
  const textStart = block.sourceStart ?? block.start;
  const lineStart = content.lastIndexOf('\n', textStart - 1) + 1;
  const end = block.sourceEnd ?? block.end;
  const newline = content.indexOf('\n', end);
  // Whole-paragraph edits own trailing spaces, while text replacements retain the target's spacing.
  const endOfLine = newline < 0 ? content.length : newline;
  const lineEnd = newline > 0 && content[newline - 1] === '\r' ? newline - 1 : endOfLine;
  return { start: lineStart, end, lineEnd };
}
