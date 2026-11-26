import { diffArrays, diffChars } from 'diff';
import type { FidelityDiff, ScanReport } from '../schemas/deai.js';
import type { RevisionNode } from '../schemas/vcs.js';
import { parseParagraphs } from '../deai/paragraphs.js';
import { computeFidelityDiff, computeTextSimilarity } from '../deai/quality.js';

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

function paragraphScoreMap(report: ScanReport | null): Map<number, { aiProb: number; categories: string[] }> {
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

function buildCharTokens(before: string, after: string): InlineDiffToken[] {
  if (before === after) {
    return [{ kind: 'equal', value: after }];
  }
  const parts = diffChars(before, after);
  return parts.map((p) => ({
    kind: p.added ? 'insert' : p.removed ? 'delete' : 'equal',
    value: p.value,
  }));
}

/**
 * Computes a paragraph-aligned + Chinese character-level Git diff between any two revisions,
 * overlaying per-paragraph AI scores and deterministic fidelity radar warnings.
 */
export function computeArticleDiff(
  base: RevisionNode,
  target: RevisionNode,
  knownEntities: string[] = [],
): ArticleDiffResult {
  const baseParas = parseParagraphs(base.content);
  const targetParas = parseParagraphs(target.content);

  const baseScores = paragraphScoreMap(base.scanReport);
  const targetScores = paragraphScoreMap(target.scanReport);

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
          inlineTokens: buildCharTokens(bText, tText),
          similarity: computeTextSimilarity(bText, tText),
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

  const fidelityDiff = computeFidelityDiff(base.content, target.content, knownEntities);

  return {
    baseRevisionId: base.id,
    targetRevisionId: target.id,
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
      overallSimilarity: computeTextSimilarity(base.content, target.content),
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
  const paragraphs: string[] = [];

  for (const hunk of diff.hunks) {
    if (revertSet.has(hunk.id)) {
      if (hunk.baseText.trim()) {
        paragraphs.push(hunk.baseText.trim());
      }
    } else if (hunk.targetText.trim()) {
      paragraphs.push(hunk.targetText.trim());
    }
  }

  return paragraphs.join('\n\n').trim();
}
