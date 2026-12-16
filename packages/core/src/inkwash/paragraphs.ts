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
  preParsedBlocks?: readonly ParagraphBlock[],
): { content: string; patchedRanges: Array<{ from: number; to: number }> } {
  const blocks = preParsedBlocks ?? parseParagraphs(originalContent);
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
    const nextLf = originalContent.indexOf('\n', start);
    const lineEnding =
      nextLf === -1
        ? precedingEnding
        : nextLf > 0 && originalContent.charCodeAt(nextLf - 1) === 13
          ? '\r\n'
          : '\n';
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

export interface SnippetRelocation {
  index: number;
  from: number;
  to: number;
}

export interface ResolvedSnippetEdit {
  index: number;
  hintParagraph: number;
  paragraph: number;
  start: number;
  end: number;
  oldText: string;
  newText: string;
  relocated: boolean;
}

export interface ResolveSnippetEditFailure {
  index: number;
  hintParagraph: number;
  outOfScope?: boolean;
  reason: string;
}

export interface ResolveSnippetEditsResult {
  ok: boolean;
  resolved: ResolvedSnippetEdit[];
  failures: ResolveSnippetEditFailure[];
  relocations: SnippetRelocation[];
  errorMessage: string | null;
}

export interface SnippetEditOptions {
  /** When set, relocation and exact lookup are strictly restricted to these 1-based paragraphs. */
  allowedParagraphs?: readonly number[] | null;
  /** Optional previous chapter paragraph count for proportional proximity check after rewrites. */
  prevTotalParagraphs?: number | null;
}

export interface SnippetEditResult {
  content: string;
  touchedParagraphs: number[];
  editedRanges: Array<{ from: number; to: number }>;
  appliedCount: number;
  /** Fraction of characters changed in the most-heavily edited paragraph (0..1+). */
  maxParagraphChangeRatio: number;
  /** Cross-paragraph auto-relocations performed when a shifted hint paragraph missed. */
  relocations: SnippetRelocation[];
}

function countNonPunctChars(text: string): number {
  return text.replace(/[\s\p{P}\p{S}]/gu, '').length;
}

function snippetPreview(text: string, maxLen = 36): string {
  return text.length > maxLen ? `${text.slice(0, maxLen)}…` : text;
}

function findBestFuzzySnippet(paraText: string, query: string): { score: number; snippet: string } {
  const cleanQ = query.replace(/\s+/gu, '');
  const cleanP = paraText.replace(/\s+/gu, '');
  if (!cleanQ || !cleanP) return { score: 0, snippet: snippetPreview(paraText, 44) };
  if (cleanP.length <= cleanQ.length + 12) {
    return {
      score: paragraphBigramSimilarity(cleanP, cleanQ),
      snippet: snippetPreview(paraText, 48),
    };
  }
  const winLen = Math.min(paraText.length, Math.max(query.length + 12, 24));
  const step = Math.max(4, Math.floor(winLen / 4));
  let bestScore = -1;
  let bestStart = 0;
  for (let start = 0; start < paraText.length; start += step) {
    const slice = paraText.slice(start, start + winLen);
    const score = paragraphBigramSimilarity(slice, query);
    if (score > bestScore) {
      bestScore = score;
      bestStart = start;
    }
    if (start + winLen >= paraText.length) break;
  }
  const lead = bestStart > 0 ? '…' : '';
  const tail = bestStart + winLen < paraText.length ? '…' : '';
  return {
    score: Math.max(0, bestScore),
    snippet: `${lead}${paraText
      .slice(bestStart, bestStart + winLen)
      .replace(/\s+/gu, ' ')
      .trim()}${tail}`,
  };
}

/**
 * Resolves all snippet edits against a single immutable paragraph snapshot.
 * Treats `edit.paragraph` as a hint: when missed (including out-of-range hints after chapter
 * shrinkage), safely auto-relocates iff `oldText` uniquely matches inside `allowedParagraphs`
 * and satisfies semantic length/proximity gates.
 */
export function resolveSnippetEditLocations(
  originalContent: string,
  edits: readonly SnippetEditItem[],
  options: SnippetEditOptions & { preParsedBlocks?: readonly ParagraphBlock[] } = {},
): ResolveSnippetEditsResult {
  const blocks = options.preParsedBlocks ?? parseParagraphs(originalContent);
  if (!blocks.length) {
    return {
      ok: false,
      resolved: [],
      failures: [{ index: 0, hintParagraph: 1, reason: '原文为空，无法执行局部子串替换' }],
      relocations: [],
      errorMessage: '原文为空，无法执行局部子串替换',
    };
  }
  if (!edits.length) {
    return {
      ok: false,
      resolved: [],
      failures: [{ index: 0, hintParagraph: 1, reason: '替换清单 edits 不能为空' }],
      relocations: [],
      errorMessage: '替换清单 edits 不能为空',
    };
  }

  const scoped = options.allowedParagraphs !== undefined && options.allowedParagraphs !== null;
  const allowedSet = new Set<number>(
    scoped
      ? options.allowedParagraphs!.filter(
          (n) => Number.isSafeInteger(n) && n >= 1 && n <= blocks.length,
        )
      : blocks.map((b) => b.number),
  );
  const allowedBlocks = blocks.filter((b) => allowedSet.has(b.number));

  const resolved: ResolvedSnippetEdit[] = [];
  const failures: ResolveSnippetEditFailure[] = [];
  const relocations: SnippetRelocation[] = [];

  for (let i = 0; i < edits.length; i += 1) {
    const edit = edits[i]!;
    const hint = edit.paragraph;
    if (!edit.oldText) {
      failures.push({ index: i, hintParagraph: hint, reason: `第${hint}段 oldText 不能为空` });
      continue;
    }

    const preview = snippetPreview(edit.oldText);
    const hintInBounds = Number.isSafeInteger(hint) && hint >= 1 && hint <= blocks.length;
    const hintAllowed = hintInBounds && allowedSet.has(hint);

    // 1. Direct lookup in hinted paragraph when valid and allowed.
    if (hintAllowed) {
      const text = blocks[hint - 1]!.text;
      const firstIdx = text.indexOf(edit.oldText);
      if (firstIdx >= 0) {
        const secondIdx = text.indexOf(edit.oldText, firstIdx + 1);
        if (secondIdx >= 0) {
          failures.push({
            index: i,
            hintParagraph: hint,
            reason: `第${hint}段存在多处相同片段「${preview}」，请多带前后 2–4 个字以唯一精确定位`,
          });
          continue;
        }
        resolved.push({
          index: i,
          hintParagraph: hint,
          paragraph: hint,
          start: firstIdx,
          end: firstIdx + edit.oldText.length,
          oldText: edit.oldText,
          newText: edit.newText,
          relocated: false,
        });
        continue;
      }
    }

    // 2. Cross-paragraph text-anchored resolution strictly within allowedBlocks.
    const nonPunctLen = countNonPunctChars(edit.oldText);
    const hits: Array<{ paragraph: number; start: number; multiple: boolean }> = [];
    for (const block of allowedBlocks) {
      const idx = block.text.indexOf(edit.oldText);
      if (idx >= 0) {
        const second = block.text.indexOf(edit.oldText, idx + 1);
        hits.push({ paragraph: block.number, start: idx, multiple: second >= 0 });
      }
    }

    if (hits.length === 1 && !hits[0]!.multiple) {
      const hit = hits[0]!;
      if (nonPunctLen < 4) {
        failures.push({
          index: i,
          hintParagraph: hint,
          reason: `第${hint}段未找到精确匹配「${preview}」；虽然 P${hit.paragraph} 存在该短词，但有效字符不足 4 字，为防误改未自动跨段定位，请直接指定 paragraph=${hit.paragraph} 并补充上下文`,
        });
        continue;
      }
      const prevTotal = options.prevTotalParagraphs;
      const scaledHint = prevTotal && prevTotal > 0 ? (hint * blocks.length) / prevTotal : hint;
      const maxDist = Math.max(3, Math.ceil(blocks.length * 0.08));
      const closeEnough = Math.abs(hit.paragraph - scaledHint) <= maxDist;
      if (nonPunctLen >= 8 || closeEnough) {
        resolved.push({
          index: i,
          hintParagraph: hint,
          paragraph: hit.paragraph,
          start: hit.start,
          end: hit.start + edit.oldText.length,
          oldText: edit.oldText,
          newText: edit.newText,
          relocated: true,
        });
        relocations.push({ index: i, from: hint, to: hit.paragraph });
        continue;
      }
      failures.push({
        index: i,
        hintParagraph: hint,
        reason: `第${hint}段未找到精确匹配「${preview}」；仅在 P${hit.paragraph} 出现，但有效字符(${nonPunctLen})<8 且距原指 P${hint} 较远，为防误改未自动对齐，请核对后直接传 paragraph=${hit.paragraph} 或补充至 8 字以上`,
      });
      continue;
    }

    if (hits.length > 0) {
      const hitList = hits
        .slice(0, 6)
        .map((h) => `P${h.paragraph}${h.multiple ? '(多处)' : ''}`)
        .join('、');
      failures.push({
        index: i,
        hintParagraph: hint,
        reason: `第${hint}段未找到精确匹配「${preview}」，但在 ${hitList} 命中多处，请补充前后 2–6 字上下文并指定准确段号`,
      });
      continue;
    }

    // 3. No exact match in allowed set: check if hint itself was out-of-scope or text lives outside scope.
    if (scoped) {
      if (!hintAllowed) {
        failures.push({
          index: i,
          hintParagraph: hint,
          outOfScope: true,
          reason: `第 ${hint} 段不在本轮允许修改的选区内，且选区内未命中片段「${preview}」`,
        });
        continue;
      }
      const hitsOutsideScope = blocks.some(
        (b) => !allowedSet.has(b.number) && b.text.includes(edit.oldText),
      );
      if (hitsOutsideScope) {
        failures.push({
          index: i,
          hintParagraph: hint,
          outOfScope: true,
          reason: `片段「${preview}」不在本轮允许修改的选区内（仅出现在选区外段落），已拒绝跨选区修改`,
        });
        continue;
      }
    }

    // 4. Fuzzy top-2 candidate paragraphs within allowedBlocks so model does not re-read full chapter.
    const scored = allowedBlocks
      .map((block) => {
        const best = findBestFuzzySnippet(block.text, edit.oldText);
        return { paragraph: block.number, score: best.score, snippet: best.snippet };
      })
      .filter((c) => c.score >= 0.15)
      .sort((a, b) => b.score - a.score)
      .slice(0, 2);

    const candSuffix = scored.length
      ? `；最相近候选：${scored.map((c) => `P${c.paragraph}「${c.snippet}」`).join(' / ')}`
      : '';
    failures.push({
      index: i,
      hintParagraph: hint,
      reason: `第${hint}段未找到精确匹配片段「${preview}」（当前全文共 ${blocks.length} 段）${candSuffix}`,
    });
  }

  // Validate non-overlapping spans within each resolved paragraph on the shared snapshot.
  const byPara = new Map<number, ResolvedSnippetEdit[]>();
  for (const item of resolved) {
    const list = byPara.get(item.paragraph) ?? [];
    list.push(item);
    byPara.set(item.paragraph, list);
  }
  for (const [pNum, list] of byPara.entries()) {
    list.sort((a, b) => a.start - b.start || a.end - b.end);
    for (let k = 1; k < list.length; k += 1) {
      const prev = list[k - 1]!;
      const curr = list[k]!;
      if (curr.start < prev.end) {
        failures.push({
          index: curr.index,
          hintParagraph: curr.hintParagraph,
          reason: `第${pNum}段 edits[${prev.index}] 与 edits[${curr.index}] 替换区间重叠，请合并为单条替换`,
        });
      }
    }
  }

  if (failures.length > 0) {
    if (edits.length === 1) {
      return {
        ok: false,
        resolved,
        failures,
        relocations,
        errorMessage: failures[0]!.reason,
      };
    }
    const statusByIndex = new Map<number, string>();
    for (const r of resolved) {
      statusByIndex.set(
        r.index,
        r.relocated
          ? `edits[${r.index}] 可自动对齐→P${r.paragraph}（原指 P${r.hintParagraph}）`
          : `edits[${r.index}] 已定位→P${r.paragraph}`,
      );
    }
    for (const f of failures) {
      statusByIndex.set(f.index, `edits[${f.index}] 失败：${f.reason}`);
    }
    const perEditLines: string[] = [];
    for (let idx = 0; idx < edits.length; idx += 1) {
      const line = statusByIndex.get(idx);
      if (line) perEditLines.push(line);
    }
    return {
      ok: false,
      resolved,
      failures,
      relocations,
      errorMessage: perEditLines.join('；'),
    };
  }

  return {
    ok: true,
    resolved,
    failures: [],
    relocations,
    errorMessage: null,
  };
}

/**
 * Apply exact substring replacements against a single immutable paragraph snapshot,
 * keeping every untouched character and untouched paragraph byte-for-byte identical.
 * Supports safe cross-paragraph text-anchored auto-relocation when paragraph numbers shifted.
 */
export function applySnippetEdits(
  originalContent: string,
  edits: SnippetEditItem[],
  options: SnippetEditOptions = {},
): SnippetEditResult {
  const blocks = parseParagraphs(originalContent);
  const resolution = resolveSnippetEditLocations(originalContent, edits, {
    ...options,
    preParsedBlocks: blocks,
  });
  if (!resolution.ok) {
    throw new Error(resolution.errorMessage ?? '局部子串替换定位失败');
  }

  const byPara = new Map<number, ResolvedSnippetEdit[]>();
  for (const item of resolution.resolved) {
    const list = byPara.get(item.paragraph) ?? [];
    list.push(item);
    byPara.set(item.paragraph, list);
  }

  const touchedParagraphs = [...byPara.keys()].sort((a, b) => a - b);
  const patches: ParagraphPatchItem[] = [];
  let maxParagraphChangeRatio = 0;

  for (const pNum of touchedParagraphs) {
    const origText = blocks[pNum - 1]!.text;
    const paraEdits = byPara.get(pNum)!.sort((a, b) => b.start - a.start);
    let updated = origText;
    let deltaWeight = 0;
    for (const edit of paraEdits) {
      updated = updated.slice(0, edit.start) + edit.newText + updated.slice(edit.end);
      deltaWeight += Math.max(edit.oldText.length, edit.newText.length);
    }
    if (!updated.trim()) {
      throw new Error(
        `第${pNum}段替换后正文为空；如确需删除整段请使用 patch_paragraphs 或核对内容。`,
      );
    }
    patches.push({ from: pNum, to: pNum, newText: updated });
    const ratio = deltaWeight / Math.max(1, origText.length);
    if (ratio > maxParagraphChangeRatio) maxParagraphChangeRatio = ratio;
  }

  const spliced = spliceParagraphPatches(originalContent, patches, blocks);
  return {
    content: spliced.content,
    touchedParagraphs,
    editedRanges: spliced.patchedRanges,
    appliedCount: edits.length,
    maxParagraphChangeRatio: Math.round(maxParagraphChangeRatio * 1000) / 1000,
    relocations: resolution.relocations,
  };
}

export interface DecorativeRevertHit {
  paragraph: number;
  phrases: string[];
}

export interface AiRevertWarningResult {
  revertedParagraphs: number[];
  warnings: string[];
  decorativeReverts?: DecorativeRevertHit[];
}

const DECORATIVE_AI_REVERT_PHRASES = [
  '猩红小字',
  '血红的小字',
  '眼皮都没眨',
  '眼皮都没眨一下',
  '不动声色',
  '双眸一阵刺痛',
  '眉心一跳',
  '眉心跳了跳',
  '指节捏得发白',
  '指节泛白',
  '瞳孔骤缩',
  '瞳孔猛地一缩',
  '针扎似的刺痛',
  '青筋暴起',
  '像极了一幅油画',
  '廉价荧光绿漆与发霉混合的味道',
  '铁锈与腐臭的味道',
  '海盐的味道和潮湿水泥的味道',
] as const;

const COMPOUND_SMELL_REVERT_RE =
  /(?:廉价)?[\u4e00-\u9fff]{1,10}(?:与|和)[\u4e00-\u9fff]{1,8}(?:混合的味道|味道和[\u4e00-\u9fff]{1,8}的味道)/gu;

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

  // Build O(N) shingle sets once when checking multiple/long touched paragraphs to avoid O(touched * doc).
  let totalCandidateShingles = 0;
  const paraNorms: Array<{ pNum: number; norm: string }> = [];
  for (const pNum of touchedParagraphs) {
    const nextNorm = (nextBlocks[pNum - 1]?.text ?? '').replace(/\s+/gu, '');
    if (nextNorm.length < minSpanChars) continue;
    paraNorms.push({ pNum, norm: nextNorm });
    totalCandidateShingles += Math.floor((nextNorm.length - minSpanChars) / 2) + 1;
  }

  const useSet = totalCandidateShingles > 16;
  let origShingles: Set<string> | null = null;
  let curShingles: Set<string> | null = null;
  if (useSet) {
    origShingles = new Set<string>();
    for (let i = 0; i <= origNorm.length - minSpanChars; i += 1) {
      origShingles.add(origNorm.slice(i, i + minSpanChars));
    }
    curShingles = new Set<string>();
    for (let i = 0; i <= curDocNorm.length - minSpanChars; i += 1) {
      curShingles.add(curDocNorm.slice(i, i + minSpanChars));
    }
  }

  for (const { pNum, norm: nextNorm } of paraNorms) {
    let found = false;
    for (let i = 0; i <= nextNorm.length - minSpanChars; i += 2) {
      const span = nextNorm.slice(i, i + minSpanChars);
      const inOrig = origShingles ? origShingles.has(span) : origNorm.includes(span);
      if (inOrig) {
        const inCur = curShingles ? curShingles.has(span) : curDocNorm.includes(span);
        if (!inCur) {
          found = true;
          break;
        }
      }
    }
    if (found) revertedParagraphs.push(pNum);
  }

  const curBlocks = parseParagraphs(currentContent);
  const decorativeReverts: DecorativeRevertHit[] = [];
  for (const pNum of touchedParagraphs) {
    const curPara = curBlocks[pNum - 1]?.text ?? '';
    const nextPara = nextBlocks[pNum - 1]?.text ?? '';
    if (!nextPara) continue;
    const hitSet = new Set<string>();
    for (const phrase of DECORATIVE_AI_REVERT_PHRASES) {
      if (preEngineContent.includes(phrase) && !curPara.includes(phrase) && nextPara.includes(phrase)) {
        hitSet.add(phrase);
      }
    }
    for (const m of nextPara.matchAll(COMPOUND_SMELL_REVERT_RE)) {
      const phrase = m[0];
      if (preEngineContent.includes(phrase) && !curPara.includes(phrase)) {
        hitSet.add(phrase);
      }
    }
    if (hitSet.size > 0) {
      decorativeReverts.push({ paragraph: pNum, phrases: [...hitSet] });
    }
  }

  const warnings: string[] = [];
  if (revertedParagraphs.length) {
    const list = revertedParagraphs.map((n) => `第${n}段`).join('、');
    warnings.push(
      `软提醒：${list} 引入了与引擎改写前原稿连续一致的片段（可能带回高 AI 味）。若属于缺失整句事实/因果的大修，建议紧接着仅对这 ${revertedParagraphs.length} 个已修对事实的段落调用 1 次 run_inkwash_patch 洗回全绿（将自动附带 source_reference 保真锁死）。`,
    );
  }
  if (decorativeReverts.length) {
    const desc = decorativeReverts
      .map((item) => `第${item.paragraph}段[${item.phrases.join('、')}]`)
      .join('；');
    warnings.push(
      `装饰套话回填拦截提醒：检测到将引擎已洗淡的原稿 L3 装饰/微动作套话填回（${desc}）。请仅补回 L1 硬事实（数字/专名/动作因果），勿还原 AI 装饰词。`,
    );
  }
  return {
    revertedParagraphs,
    warnings,
    ...(decorativeReverts.length ? { decorativeReverts } : {}),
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

/**
 * Formats discrete 1-based paragraphs (optionally expanded by `contextParagraphs` neighbors)
 * with gap ellipses (`...`) between non-adjacent sections.
 */
export function formatDiscreteParagraphs(
  content: string,
  paragraphNums: readonly number[],
  contextParagraphs = 0,
): { formatted: string; totalParagraphs: number; shownNumbers: number[] } {
  const blocks = parseParagraphs(content);
  if (!blocks.length) return { formatted: '', totalParagraphs: 0, shownNumbers: [] };
  const ctx = Math.max(0, Math.min(2, Math.floor(contextParagraphs)));
  const wanted = new Set<number>();
  for (const raw of paragraphNums) {
    if (!Number.isSafeInteger(raw) || raw < 1 || raw > blocks.length) continue;
    for (let n = Math.max(1, raw - ctx); n <= Math.min(blocks.length, raw + ctx); n += 1) {
      wanted.add(n);
    }
  }
  const shownNumbers = [...wanted].sort((a, b) => a - b);
  const parts: string[] = [];
  let prev = 0;
  for (const n of shownNumbers) {
    if (prev > 0 && n > prev + 1) parts.push('…');
    parts.push(`[P${n}] ${blocks[n - 1]!.text}`);
    prev = n;
  }
  return {
    formatted: parts.join('\n\n'),
    totalParagraphs: blocks.length,
    shownNumbers,
  };
}

/**
 * Searches paragraphs by substring (with whitespace-insensitive fallback) and returns matching
 * paragraphs plus optional neighbor context.
 */
export function searchParagraphs(
  content: string,
  queries: readonly string[],
  contextParagraphs = 1,
  maxHitParagraphs = 18,
): {
  formatted: string;
  totalParagraphs: number;
  hitNumbers: number[];
  shownNumbers: number[];
  unmatchedQueries: string[];
} {
  const blocks = parseParagraphs(content);
  if (!blocks.length) {
    return {
      formatted: '',
      totalParagraphs: 0,
      hitNumbers: [],
      shownNumbers: [],
      unmatchedQueries: [...queries],
    };
  }
  const hitSet = new Set<number>();
  const unmatchedQueries: string[] = [];
  for (const rawQ of queries) {
    const q = rawQ.trim();
    if (!q) continue;
    const normQ = q.replace(/\s+/gu, '');
    let matchedAny = false;
    for (const block of blocks) {
      if (block.text.includes(q) || (normQ && block.text.replace(/\s+/gu, '').includes(normQ))) {
        matchedAny = true;
        if (hitSet.size < maxHitParagraphs) hitSet.add(block.number);
      }
    }
    if (!matchedAny) unmatchedQueries.push(q);
  }
  const hitNumbers = [...hitSet].sort((a, b) => a - b);
  if (!hitNumbers.length) {
    return {
      formatted: '',
      totalParagraphs: blocks.length,
      hitNumbers: [],
      shownNumbers: [],
      unmatchedQueries,
    };
  }
  const expanded = formatDiscreteParagraphs(content, hitNumbers, contextParagraphs);
  return {
    formatted: expanded.formatted,
    totalParagraphs: blocks.length,
    hitNumbers,
    shownNumbers: expanded.shownNumbers,
    unmatchedQueries,
  };
}

/**
 * Builds a compact Table of Contents for long chapters (>30 paragraphs) when get_article_state is
 * called without explicit selectors, preventing accidental full-chapter token dumps.
 */
export function formatParagraphToc(
  content: string,
  scoreMap?: ReadonlyMap<number, { aiProb: number; categories: string[] }>,
  previewChars = 14,
): { formatted: string; totalParagraphs: number } {
  const blocks = parseParagraphs(content);
  if (!blocks.length) return { formatted: '', totalParagraphs: 0 };
  const lines = blocks.map((b) => {
    const score = scoreMap?.get(b.number);
    const statusTag = score
      ? score.aiProb < 0.2
        ? `[绿 ${score.aiProb.toFixed(2)}]`
        : score.aiProb < 0.5
          ? `[黄 ${score.aiProb.toFixed(2)}]`
          : `[红 ${score.aiProb.toFixed(2)}]`
      : '';
    const head = b.text.length > previewChars ? `${b.text.slice(0, previewChars)}…` : b.text;
    return `[P${b.number}]${statusTag} (${b.text.length}字) ${head}`;
  });
  return {
    formatted: lines.join('\n'),
    totalParagraphs: blocks.length,
  };
}

export function paragraphBigramSimilarity(a: string, b: string): number {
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
