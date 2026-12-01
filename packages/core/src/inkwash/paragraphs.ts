import type { ParagraphRange } from '../schemas/inkwash.js';
import type { ParagraphPatchItem } from '../schemas/agent.js';

export interface ParagraphBlock {
  number: number; // 1-based paragraph number
  text: string;
  start: number; // character offset in normalized content
  end: number;
  /** Offsets in the original, unnormalized source (including CRLF code units). */
  sourceStart?: number;
  sourceEnd?: number;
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
