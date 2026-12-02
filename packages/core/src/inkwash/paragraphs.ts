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
      throw new Error(`第${pNum}段替换后正文为空；如确需删除整段请使用 patch_paragraphs 或核对内容。`);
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
