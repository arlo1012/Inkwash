import type { ParagraphRange } from '../schemas/inkwash.js';
import type { ParagraphPatchItem, SnippetEditItem } from '../schemas/agent.js';

export interface ParagraphBlock {
  number: number; // 1-based paragraph number
  text: string;
  start: number; // character offset in normalized content
  end: number;
  /** Offsets in the original, unnormalized source (including CRLF code units). */
  sourceStart?: number;
  sourceEnd?: number;
}

const ZERO_WIDTH_RE = /[\u200B-\u200D\u2060\uFEFF]/gu;
const EDGE_WS_RE = /^[ \t\u00A0\u3000]+|[ \t\u00A0\u3000]+$/gu;
const TRAILING_WS_RE = /[ \t\u00A0\u3000]+$/gu;
const INDENTED_LIST_ITEM_RE = /^[ \t]+(?:[-*+]|\d+[.)])\s+/u;
const FENCE_RE = /^(`{3,}|~{3,})/u;
const TABLE_LINE_RE = /^\|.*\|$/u;

/**
 * Normalize raw prose / Markdown text into clean blank-line-separated paragraphs:
 * - Removes UTF-8 BOM and zero-width characters, normalizes CRLF/CR to LF and NBSP to space.
 * - Preserves fenced code blocks and Markdown tables intact.
 * - Strips leading/trailing spaces, tabs, and full-width indentation (`\u3000`) on prose lines
 *   (keeping nested Markdown list indentation) and joins blocks with `\n\n`.
 * - Strictly idempotent: `formatArticleText(formatArticleText(x)) === formatArticleText(x)`.
 */
export function formatArticleText(rawContent: string): string {
  if (!rawContent) return '';
  const normalized = rawContent
    .replace(ZERO_WIDTH_RE, '')
    .replace(/\r\n?/gu, '\n')
    .replace(/\u00A0/gu, ' ');

  const lines = normalized.split('\n');
  const blocks: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const rawLine = lines[i]!;
    const trimmed = rawLine.replace(EDGE_WS_RE, '');
    if (!trimmed) {
      i += 1;
      continue;
    }

    const fenceMatch = FENCE_RE.exec(trimmed);
    if (fenceMatch) {
      const fenceChar = fenceMatch[1]![0]!;
      const fenceLen = fenceMatch[1]!.length;
      const codeLines: string[] = [rawLine.replace(TRAILING_WS_RE, '')];
      i += 1;
      while (i < lines.length) {
        const inner = lines[i]!.replace(TRAILING_WS_RE, '');
        codeLines.push(inner);
        const innerTrimmed = inner.replace(EDGE_WS_RE, '');
        i += 1;
        if (
          innerTrimmed.startsWith(fenceChar.repeat(fenceLen)) &&
          innerTrimmed.replace(new RegExp(`^${fenceChar}+`), '').trim() === ''
        ) {
          break;
        }
      }
      blocks.push(codeLines.join('\n'));
      continue;
    }

    if (TABLE_LINE_RE.test(trimmed)) {
      const tableLines: string[] = [trimmed];
      i += 1;
      while (i < lines.length) {
        const nextTrimmed = lines[i]!.replace(EDGE_WS_RE, '');
        if (!nextTrimmed || !TABLE_LINE_RE.test(nextTrimmed)) break;
        tableLines.push(nextTrimmed);
        i += 1;
      }
      blocks.push(tableLines.join('\n'));
      continue;
    }

    if (INDENTED_LIST_ITEM_RE.test(rawLine)) {
      blocks.push(rawLine.replace(TRAILING_WS_RE, ''));
    } else {
      blocks.push(trimmed);
    }
    i += 1;
  }

  return blocks.join('\n\n');
}

/**
 * Split normalized text into 1-based blank-line-separated paragraphs (or non-empty line blocks
 * when the text uses single newlines without blank lines), preserving exact character offsets
 * matching LME's paragraph alignment contract.
 */
export function parseParagraphs(rawContent: string): ParagraphBlock[] {
  const normalized = rawContent.replace(/\r\n/g, '\n');
  const sourceOffsets: number[] | undefined = rawContent.includes('\r\n') ? [] : undefined;
  if (sourceOffsets) {
    for (let i = 0; i < rawContent.length; i += 1) {
      sourceOffsets.push(i);
      if (rawContent[i] === '\r' && rawContent[i + 1] === '\n') i += 1;
    }
    sourceOffsets.push(rawContent.length);
  }
  const trimmed = normalized.trim();
  if (!trimmed) return [];

  const usesDoubleNewline = /\n[ \t]*\n/.test(trimmed);
  const blocks: ParagraphBlock[] = [];
  const pattern = usesDoubleNewline ? /[^\n]+(?:\n(?![ \t]*\n)[^\n]+)*/gu : /[^\n]+/gu;

  let index = 0;
  for (const match of normalized.matchAll(pattern)) {
    const rawText = match[0];
    const start = match.index ?? 0;
    const text = rawText.trim();
    if (!text) continue;
    const leadingOffset = rawText.indexOf(text);
    const exactStart = start + leadingOffset;
    index += 1;
    blocks.push({
      number: index,
      text,
      start: exactStart,
      end: exactStart + text.length,
      sourceStart: sourceOffsets?.[exactStart] ?? exactStart,
      sourceEnd: sourceOffsets?.[exactStart + text.length] ?? exactStart + text.length,
    });
  }

  return blocks;
}

export function normalizeNonOverlappingRanges(
  ranges: ParagraphRange[],
  totalParagraphs: number,
): Array<{ from: number; to: number }> {
  if (totalParagraphs <= 0) {
    throw new Error('正文为空，无法定位段落范围');
  }
  const normalized = ranges
    .map((r) => {
      const from = r.from;
      const to = r.to ?? r.from;
      if (
        !Number.isSafeInteger(from) ||
        !Number.isSafeInteger(to) ||
        from < 1 ||
        to > totalParagraphs ||
        to < from
      ) {
        throw new Error(`段落范围越界：第${from}-${to}段（当前全文共 ${totalParagraphs} 段）`);
      }
      return { from, to };
    })
    .sort((a, b) => a.from - b.from || a.to - b.to);

  for (let i = 1; i < normalized.length; i += 1) {
    const prev = normalized[i - 1];
    const curr = normalized[i];
    if (prev && curr && curr.from <= prev.to) {
      throw new Error(`段落范围重叠：第${prev.from}-${prev.to}段 与 第${curr.from}-${curr.to}段`);
    }
  }
  return normalized;
}

/**
 * Splice targeted paragraph patches back into the full article while keeping every
 * untouched ("green") paragraph byte-for-byte identical.
 */
export function spliceParagraphPatches(
  originalContent: string,
  patches: ParagraphPatchItem[],
): { content: string; patchedRanges: Array<{ from: number; to: number }> } {
  const blocks = parseParagraphs(originalContent);
  if (!blocks.length) {
    throw new Error('原文为空，无法执行按段局部修改');
  }

  const normalized = patches
    .map((p) => {
      const from = p.from;
      const to = p.to ?? p.from;
      if (
        !Number.isSafeInteger(from) ||
        !Number.isSafeInteger(to) ||
        from < 1 ||
        to > blocks.length ||
        to < from
      ) {
        throw new Error(`局部修补段落越界：第${from}-${to}段（全文共 ${blocks.length} 段）`);
      }
      if (!p.newText.trim()) {
        throw new Error('局部修改内容不能为空或仅包含空白');
      }
      return { from, to, newText: p.newText };
    })
    .sort((a, b) => a.from - b.from || a.to - b.to);

  for (let i = 1; i < normalized.length; i += 1) {
    const prev = normalized[i - 1];
    const curr = normalized[i];
    if (prev && curr && curr.from <= prev.to) {
      throw new Error(
        `局部修补存在重叠段落：第${prev.from}-${prev.to}段 与 第${curr.from}-${curr.to}段`,
      );
    }
  }

  const out: string[] = [];
  let cursor = 0;
  for (const patch of normalized) {
    const first = blocks[patch.from - 1]!;
    const last = blocks[patch.to - 1]!;
    const textStart = first.sourceStart ?? first.start;
    const lineStart = originalContent.lastIndexOf('\n', textStart - 1) + 1;
    const indent = originalContent.slice(lineStart, textStart);
    const start = /^\s*$/u.test(indent) ? lineStart : textStart;
    const end = last.sourceEnd ?? last.end;
    const previousNewline = originalContent.lastIndexOf('\n', start - 1);
    const precedingEnding =
      previousNewline > 0 && originalContent[previousNewline - 1] === '\r' ? '\r\n' : '\n';
    const lineEnding = originalContent.slice(start).match(/\r\n|\n/u)?.[0] ?? precedingEnding;
    let replacement = patch.newText.replace(/\r\n|\n/gu, lineEnding);
    if (start < textStart && !/^\s/u.test(replacement)) {
      replacement = indent + replacement;
    }
    out.push(originalContent.slice(cursor, start), replacement);
    cursor = end;
  }
  out.push(originalContent.slice(cursor));

  return {
    content: out.join(''),
    patchedRanges: normalized.map(({ from, to }) => ({ from, to })),
  };
}

export interface SnippetEditResult {
  content: string;
  touchedParagraphs: number[];
  editedRanges: Array<{ from: number; to: number }>;
  appliedCount: number;
  /** Fraction of characters changed in the most-heavily edited paragraph (0..1+). */
  maxParagraphChangeRatio: number;
}

/**
 * Apply exact substring replacements inside specific 1-based paragraphs while keeping
 * every untouched character and every untouched paragraph byte-for-byte identical.
 * Intentionally imposes NO hard character cap so genuine multi-clause factual repairs
 * are never blocked; use `detectAiOriginalRevert` for soft guidance.
 */
export function applySnippetEdits(
  originalContent: string,
  edits: SnippetEditItem[],
): SnippetEditResult {
  const blocks = parseParagraphs(originalContent);
  if (!blocks.length) {
    throw new Error('原文为空，无法执行局部子串替换');
  }
  if (!edits.length) {
    throw new Error('替换清单 edits 不能为空');
  }

  const working = new Map<number, string>();
  const origLenByPara = new Map<number, number>();
  const deltaByPara = new Map<number, number>();

  for (const edit of edits) {
    const pNum = edit.paragraph;
    if (!Number.isSafeInteger(pNum) || pNum < 1 || pNum > blocks.length) {
      throw new Error(`局部替换段号越界：第${pNum}段（全文共 ${blocks.length} 段）`);
    }
    if (!edit.oldText) {
      throw new Error(`第${pNum}段 oldText 不能为空`);
    }
    const baseText = working.get(pNum) ?? blocks[pNum - 1]!.text;
    if (!origLenByPara.has(pNum)) {
      origLenByPara.set(pNum, baseText.length);
    }
    const firstIdx = baseText.indexOf(edit.oldText);
    if (firstIdx < 0) {
      const preview = edit.oldText.length > 36 ? `${edit.oldText.slice(0, 36)}…` : edit.oldText;
      throw new Error(
        `第${pNum}段未找到精确匹配片段「${preview}」，请先调用 get_article_state 核对当前最新正文。`,
      );
    }
    const secondIdx = baseText.indexOf(edit.oldText, firstIdx + 1);
    if (secondIdx >= 0) {
      const preview = edit.oldText.length > 36 ? `${edit.oldText.slice(0, 36)}…` : edit.oldText;
      throw new Error(
        `第${pNum}段存在多处相同片段「${preview}」，请多带前后 2–4 个字以唯一精确定位。`,
      );
    }
    const nextText =
      baseText.slice(0, firstIdx) + edit.newText + baseText.slice(firstIdx + edit.oldText.length);
    working.set(pNum, nextText);
    const editWeight = Math.max(edit.oldText.length, edit.newText.length);
    deltaByPara.set(pNum, (deltaByPara.get(pNum) ?? 0) + editWeight);
  }

  const touchedParagraphs = [...working.keys()].sort((a, b) => a - b);
  const patches: ParagraphPatchItem[] = [];
  let maxParagraphChangeRatio = 0;

  for (const pNum of touchedParagraphs) {
    const updated = working.get(pNum)!;
    if (!updated.trim()) {
      throw new Error(
        `第${pNum}段替换后正文为空；如确需删除整段请使用 patch_paragraphs 或核对内容。`,
      );
    }
    patches.push({ from: pNum, to: pNum, newText: updated });
    const ratio = (deltaByPara.get(pNum) ?? 0) / Math.max(1, origLenByPara.get(pNum) ?? 1);
    if (ratio > maxParagraphChangeRatio) maxParagraphChangeRatio = ratio;
  }

  const spliced = spliceParagraphPatches(originalContent, patches);
  return {
    content: spliced.content,
    touchedParagraphs,
    editedRanges: spliced.patchedRanges,
    appliedCount: edits.length,
    maxParagraphChangeRatio: Math.round(maxParagraphChangeRatio * 1000) / 1000,
  };
}

export interface AiRevertWarningResult {
  revertedParagraphs: number[];
  warnings: string[];
}

/**
 * Soft anti-revert detector (NEVER hard-rejects): checks whether newly edited paragraphs
 * pasted long contiguous spans (>= 14 non-whitespace chars) verbatim from a pre-engine AI
 * original revision that were not present in the post-engine draft.
 */
export function detectAiOriginalRevert(params: {
  currentContent: string;
  nextContent: string;
  preEngineContent: string | null | undefined;
  touchedParagraphs: number[];
  minSpanChars?: number;
}): AiRevertWarningResult {
  const {
    currentContent,
    nextContent,
    preEngineContent,
    touchedParagraphs,
    minSpanChars = 14,
  } = params;
  if (!preEngineContent || !touchedParagraphs.length) {
    return { revertedParagraphs: [], warnings: [] };
  }
  const origNorm = preEngineContent.replace(/\s+/gu, '');
  if (origNorm.length < minSpanChars) {
    return { revertedParagraphs: [], warnings: [] };
  }

  const curDocNorm = currentContent.replace(/\s+/gu, '');
  const nextBlocks = parseParagraphs(nextContent);
  const revertedParagraphs: number[] = [];

  for (const pNum of touchedParagraphs) {
    const nextNorm = (nextBlocks[pNum - 1]?.text ?? '').replace(/\s+/gu, '');
    if (nextNorm.length < minSpanChars) continue;

    // Slide minSpanChars shingles over nextNorm; flag if present verbatim in pre-engine AI orig
    // AND absent from the post-engine draft we started from.
    let found = false;
    for (let i = 0; i <= nextNorm.length - minSpanChars; i += 2) {
      const span = nextNorm.slice(i, i + minSpanChars);
      if (origNorm.includes(span) && !curDocNorm.includes(span)) {
        found = true;
        break;
      }
    }
    if (found) revertedParagraphs.push(pNum);
  }

  if (!revertedParagraphs.length) {
    return { revertedParagraphs: [], warnings: [] };
  }
  const list = revertedParagraphs.map((n) => `第${n}段`).join('、');
  return {
    revertedParagraphs,
    warnings: [
      `软提醒：${list} 引入了与引擎改写前原稿连续一致的片段（可能带回高 AI 味）。若属于缺失整句事实/因果的大修，建议紧接着仅对这 ${revertedParagraphs.length} 个已修对事实的段落调用 1 次 run_inkwash_patch 洗回全绿（将自动附带 source_reference 保真锁死）。`,
    ],
  };
}

export function formatNumberedParagraphs(
  content: string,
  fromParagraph?: number,
  toParagraph?: number,
): { formatted: string; totalParagraphs: number; shownRange: { from: number; to: number } | null } {
  const blocks = parseParagraphs(content);
  if (!blocks.length) {
    return { formatted: '', totalParagraphs: 0, shownRange: null };
  }
  const from = Math.max(1, fromParagraph ?? 1);
  const to = Math.min(blocks.length, toParagraph ?? blocks.length);
  const slice = blocks.filter((b) => b.number >= from && b.number <= to);
  return {
    formatted: slice.map((b) => `[P${b.number}] ${b.text}`).join('\n\n'),
    totalParagraphs: blocks.length,
    shownRange: slice.length
      ? { from: slice[0]!.number, to: slice[slice.length - 1]!.number }
      : null,
  };
}

function paragraphBigramSimilarity(a: string, b: string): number {
  const sa = a.replace(/\s+/gu, '');
  const sb = b.replace(/\s+/gu, '');
  if (!sa || !sb) return 0;
  if (sa === sb) return 1;
  if (sa.length < 2 || sb.length < 2) {
    return sa === sb ? 1 : 0;
  }
  const counts = new Map<string, number>();
  for (let i = 0; i < sa.length - 1; i += 1) {
    const bg = sa.slice(i, i + 2);
    counts.set(bg, (counts.get(bg) ?? 0) + 1);
  }
  let inter = 0;
  for (let i = 0; i < sb.length - 1; i += 1) {
    const bg = sb.slice(i, i + 2);
    const left = counts.get(bg) ?? 0;
    if (left > 0) {
      inter += 1;
      counts.set(bg, left - 1);
    }
  }
  return (2 * inter) / (sa.length - 1 + sb.length - 1);
}

function patienceUniqueAnchors(
  a: readonly string[],
  b: readonly string[],
): Array<[number, number]> {
  const countA = new Map<string, number>();
  const indexA = new Map<string, number>();
  for (let i = 0; i < a.length; i += 1) {
    const s = a[i]!;
    countA.set(s, (countA.get(s) ?? 0) + 1);
    indexA.set(s, i);
  }
  const countB = new Map<string, number>();
  const indexB = new Map<string, number>();
  for (let j = 0; j < b.length; j += 1) {
    const s = b[j]!;
    countB.set(s, (countB.get(s) ?? 0) + 1);
    indexB.set(s, j);
  }
  const pairs: Array<[number, number]> = [];
  for (let i = 0; i < a.length; i += 1) {
    const s = a[i]!;
    if (countA.get(s) === 1 && countB.get(s) === 1) {
      pairs.push([indexA.get(s)!, indexB.get(s)!]);
    }
  }
  if (pairs.length <= 1) return pairs;
  // Longest increasing subsequence on b-index.
  const tails: number[] = [];
  const prevIdx = new Int32Array(pairs.length).fill(-1);
  for (let k = 0; k < pairs.length; k += 1) {
    const bj = pairs[k]![1];
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pairs[tails[mid]!]![1] < bj) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prevIdx[k] = tails[lo - 1]!;
    tails[lo] = k;
  }
  const out: Array<[number, number]> = [];
  let cur = tails[tails.length - 1] ?? -1;
  while (cur >= 0) {
    out.push(pairs[cur]!);
    cur = prevIdx[cur]!;
  }
  out.reverse();
  return out;
}

function lcsExactMatches(a: readonly string[], b: readonly string[]): Array<[number, number]> {
  const m = a.length;
  const n = b.length;
  if (m === 0 || n === 0) return [];
  if (m * n > 400_000) {
    return patienceUniqueAnchors(a, b);
  }
  const cols = n + 1;
  const dp = new Int32Array((m + 1) * cols);
  for (let i = m - 1; i >= 0; i -= 1) {
    const ai = a[i]!;
    const row = i * cols;
    const nextRow = (i + 1) * cols;
    for (let j = n - 1; j >= 0; j -= 1) {
      if (ai === b[j]) {
        dp[row + j] = dp[nextRow + j + 1]! + 1;
      } else {
        const down = dp[nextRow + j]!;
        const right = dp[row + j + 1]!;
        dp[row + j] = down >= right ? down : right;
      }
    }
  }
  const pairs: Array<[number, number]> = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      pairs.push([i, j]);
      i += 1;
      j += 1;
    } else if (dp[(i + 1) * cols + j]! >= dp[i * cols + j + 1]!) {
      i += 1;
    } else {
      j += 1;
    }
  }
  return pairs;
}

/**
 * Remaps 1-based paragraph numbers from `prevParagraphs` onto `nextParagraphs` across any edit
 * (splits, merges, insertions, deletions, rewrites) so selections and agent scope track content
 * rather than drifting onto adjacent unselected paragraphs.
 */
export function remapParagraphNumbersAfterDiff(
  prevParagraphs: readonly string[],
  nextParagraphs: readonly string[],
  selectedNums: readonly number[],
): number[] {
  const prevLen = prevParagraphs.length;
  const nextLen = nextParagraphs.length;
  if (prevLen === 0 || nextLen === 0 || selectedNums.length === 0) return [];

  const validSelected = [
    ...new Set(selectedNums.filter((n) => Number.isSafeInteger(n) && n >= 1 && n <= prevLen)),
  ].sort((a, b) => a - b);
  if (validSelected.length === 0) return [];

  const prevNorm = prevParagraphs.map((t) => t.trim());
  const nextNorm = nextParagraphs.map((t) => t.trim());

  // Common exact prefix.
  let prefix = 0;
  const minLen = Math.min(prevLen, nextLen);
  while (prefix < minLen && prevNorm[prefix] === nextNorm[prefix]) {
    prefix += 1;
  }
  if (prefix === prevLen && prefix === nextLen) {
    return validSelected;
  }

  // Common exact suffix (disjoint from prefix).
  let suffix = 0;
  while (
    suffix < prevLen - prefix &&
    suffix < nextLen - prefix &&
    prevNorm[prevLen - 1 - suffix] === nextNorm[nextLen - 1 - suffix]
  ) {
    suffix += 1;
  }

  const anchors: Array<[number, number]> = [[-1, -1]];
  for (let i = 0; i < prefix; i += 1) {
    anchors.push([i, i]);
  }
  const prevMid = prevNorm.slice(prefix, prevLen - suffix);
  const nextMid = nextNorm.slice(prefix, nextLen - suffix);
  for (const [mi, mj] of lcsExactMatches(prevMid, nextMid)) {
    anchors.push([prefix + mi, prefix + mj]);
  }
  for (let k = 0; k < suffix; k += 1) {
    anchors.push([prevLen - suffix + k, nextLen - suffix + k]);
  }
  anchors.push([prevLen, nextLen]);

  const selectedSet = new Set(validSelected);
  const remapped = new Set<number>();

  for (let idx = 0; idx < anchors.length - 1; idx += 1) {
    const [p0, n0] = anchors[idx]!;
    const [p1, n1] = anchors[idx + 1]!;

    // Preserve exact unchanged anchor membership 1-to-1.
    if (p0 >= 0 && selectedSet.has(p0 + 1)) {
      remapped.add(n0 + 1);
    }

    const oldStart = p0 + 1;
    const oldEnd = p1; // exclusive
    const newStart = n0 + 1;
    const newEnd = n1; // exclusive
    const oldCount = oldEnd - oldStart;
    const newCount = newEnd - newStart;
    if (newCount <= 0) continue;

    if (oldCount <= 0) {
      // Pure insertion: only include if strictly enclosed by two selected anchors.
      if (p0 >= 0 && p1 < prevLen && selectedSet.has(p0 + 1) && selectedSet.has(p1 + 1)) {
        for (let j = newStart; j < newEnd; j += 1) remapped.add(j + 1);
      }
      continue;
    }

    const selectedOffsets: number[] = [];
    for (let k = 0; k < oldCount; k += 1) {
      if (selectedSet.has(oldStart + k + 1)) selectedOffsets.push(k);
    }
    if (selectedOffsets.length === 0) continue;

    if (selectedOffsets.length === oldCount) {
      // Entire changed hunk was selected -> every replacement paragraph stays selected.
      for (let j = newStart; j < newEnd; j += 1) remapped.add(j + 1);
      continue;
    }

    if (oldCount === newCount) {
      for (const k of selectedOffsets) {
        remapped.add(newStart + k + 1);
      }
      continue;
    }

    // Partial selection inside a multi-paragraph changed hunk with length change:
    // match each new paragraph to its closest old paragraph by bigram similarity (proportional tie-break).
    for (let j = 0; j < newCount; j += 1) {
      const nextText = nextNorm[newStart + j]!;
      const proportionalIdx =
        newCount === 1
          ? Math.floor((oldCount - 1) / 2)
          : Math.round((j * (oldCount - 1)) / (newCount - 1));
      let bestOld = proportionalIdx;
      let bestScore = -1;
      for (let k = 0; k < oldCount; k += 1) {
        const sim = paragraphBigramSimilarity(prevNorm[oldStart + k]!, nextText);
        // Tiny positional bonus breaks ties cleanly toward monotonic alignment.
        const posBonus = (1 - Math.abs(k - proportionalIdx) / Math.max(1, oldCount)) * 0.02;
        const score = sim + posBonus;
        if (score > bestScore) {
          bestScore = score;
          bestOld = k;
        }
      }
      if (selectedSet.has(oldStart + bestOld + 1)) {
        remapped.add(newStart + j + 1);
      }
    }
  }

  return [...remapped].sort((a, b) => a - b);
}

/**
 * Exact deterministic remapper when non-overlapping patch spans and their replacement paragraph
 * counts are known directly.
 */
export function remapParagraphNumbersAfterPatches(
  selectedNums: readonly number[],
  edits: ReadonlyArray<{ from: number; to: number; newCount: number }>,
): number[] {
  const validSelected = [
    ...new Set(selectedNums.filter((n) => Number.isSafeInteger(n) && n >= 1)),
  ].sort((a, b) => a - b);
  if (validSelected.length === 0 || edits.length === 0) return validSelected;

  const sortedEdits = [...edits].sort((a, b) => a.from - b.from || a.to - b.to);
  const remapped = new Set<number>();
  let selCursor = 0;
  let delta = 0;

  for (const edit of sortedEdits) {
    const oldSpan = edit.to - edit.from + 1;
    const newCount = Math.max(0, Math.floor(edit.newCount));
    while (selCursor < validSelected.length && validSelected[selCursor]! < edit.from) {
      remapped.add(validSelected[selCursor]! + delta);
      selCursor += 1;
    }
    const inRange: number[] = [];
    while (selCursor < validSelected.length && validSelected[selCursor]! <= edit.to) {
      inRange.push(validSelected[selCursor]!);
      selCursor += 1;
    }
    if (inRange.length > 0 && newCount > 0) {
      if (inRange.length === oldSpan) {
        for (let k = 0; k < newCount; k += 1) {
          remapped.add(edit.from + delta + k);
        }
      } else if (oldSpan === newCount) {
        for (const n of inRange) {
          remapped.add(n + delta);
        }
      } else {
        const selectedOffsets = new Set(inRange.map((n) => n - edit.from));
        for (let j = 0; j < newCount; j += 1) {
          const approxOld =
            newCount === 1
              ? Math.floor((oldSpan - 1) / 2)
              : Math.round((j * (oldSpan - 1)) / (newCount - 1));
          if (selectedOffsets.has(approxOld)) {
            remapped.add(edit.from + delta + j);
          }
        }
      }
    }
    delta += newCount - oldSpan;
  }

  while (selCursor < validSelected.length) {
    remapped.add(validSelected[selCursor]! + delta);
    selCursor += 1;
  }

  return [...remapped].sort((a, b) => a - b);
}
