import type {
  AlignedParagraph,
  AlignedSpeakerHotspot,
  AlignedWindow,
  DefectSummary,
  ParagraphRange,
  RawScanResponse,
  ScanSummary,
  SentinelV25Summary,
} from '../schemas/inkwash.js';
import { parseParagraphs, type ParagraphBlock } from './paragraphs.js';
import { categoryLabel } from './presets.js';

export interface SpanAlignment {
  aligned: boolean;
  paragraphs: number[];
  range: ParagraphRange | null;
}

const SURROGATE_RE = /[\uD800-\uDFFF]/;

function buildCodePointToUtf16Table(body: string): Uint32Array | null {
  // Fast path: >99.9% of Chinese manuscripts are pure BMP (code-point offset === UTF-16 offset).
  if (!SURROGATE_RE.test(body)) return null;
  const offsets = new Uint32Array(body.length + 1);
  let cpIdx = 0;
  let utf16Pos = 0;
  while (utf16Pos < body.length) {
    offsets[cpIdx] = utf16Pos;
    const code = body.charCodeAt(utf16Pos);
    utf16Pos += code >= 0xd800 && code <= 0xdbff && utf16Pos + 1 < body.length ? 2 : 1;
    cpIdx += 1;
  }
  offsets[cpIdx] = utf16Pos;
  return offsets.subarray(0, cpIdx + 1);
}

/**
 * Align exact body character spans from detection responses back to 1-based paragraphs.
 * Converts Python Unicode code-point offsets (`start_char` / `end_char`) into JS UTF-16
 * offsets so supplementary characters (emojis, CJK Ext B–I) never shift paragraph spans.
 * Never guesses coordinates when offsets are absent or out of range.
 */
export function alignSpanToParagraphs(
  content: string,
  body: string,
  startChar: number | undefined,
  endChar: number | undefined,
): SpanAlignment {
  const normalized = content.includes('\r') ? content.replace(/\r\n/g, '\n') : content;
  const cpOffsets = buildCodePointToUtf16Table(body);
  return alignIndexedSpan(
    {
      codePointLength: cpOffsets ? cpOffsets.length - 1 : body.length,
      cpOffsets,
      leadingWs: normalized.length - normalized.trimStart().length,
      blocks: parseParagraphs(normalized),
    },
    startChar,
    endChar,
  );
}

interface ParagraphSpanIndex {
  codePointLength: number;
  cpOffsets: Uint32Array | null;
  leadingWs: number;
  blocks: ParagraphBlock[];
}

function alignIndexedSpan(
  index: ParagraphSpanIndex,
  startChar: number | undefined,
  endChar: number | undefined,
): SpanAlignment {
  if (
    startChar === undefined ||
    endChar === undefined ||
    !Number.isSafeInteger(startChar) ||
    !Number.isSafeInteger(endChar) ||
    startChar < 0 ||
    endChar <= startChar ||
    endChar > index.codePointLength
  ) {
    return { aligned: false, paragraphs: [], range: null };
  }

  const absStart = index.leadingWs + (index.cpOffsets ? index.cpOffsets[startChar]! : startChar);
  const absEnd = index.leadingWs + (index.cpOffsets ? index.cpOffsets[endChar]! : endChar);
  let lo = 0;
  let hi = index.blocks.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (index.blocks[mid]!.end <= absStart) lo = mid + 1;
    else hi = mid;
  }
  const numbers: number[] = [];
  for (let i = lo; i < index.blocks.length && index.blocks[i]!.start < absEnd; i += 1) {
    numbers.push(index.blocks[i]!.number);
  }
  if (!numbers.length) return { aligned: false, paragraphs: [], range: null };
  const from = numbers[0]!;
  const to = numbers[numbers.length - 1]!;
  return {
    aligned: true,
    paragraphs: numbers,
    range: from === to ? { from } : { from, to },
  };
}

export interface AlignedScanData {
  totalParagraphs: number;
  summary: ScanSummary;
  windows: AlignedWindow[];
  paragraphs: AlignedParagraph[];
  speakerHotspots: AlignedSpeakerHotspot[];
  defectSummary: DefectSummary | null;
  sentinelV25: SentinelV25Summary | null;
}

export function alignScanResponse(content: string, raw: RawScanResponse): AlignedScanData {
  const normalized = content.includes('\r') ? content.replace(/\r\n/g, '\n') : content;
  const body = normalized.trim();
  const blocks = parseParagraphs(normalized);
  const totalParagraphs = blocks.length;
  const cpOffsets = buildCodePointToUtf16Table(body);
  const index: ParagraphSpanIndex = {
    codePointLength: cpOffsets ? cpOffsets.length - 1 : body.length,
    cpOffsets,
    leadingWs: normalized.length - normalized.trimStart().length,
    blocks,
  };

  const windows: AlignedWindow[] = (raw.window_265?.windows ?? []).map((item) => {
    const mapped = alignIndexedSpan(index, item.start_char, item.end_char);
    return {
      index: item.index,
      chars: item.chars,
      aiProb: item.ai_prob,
      ...(item.zq_prob !== undefined ? { zqProb: item.zq_prob } : {}),
      ...(item.v24_ai_prob !== undefined ? { v24AiProb: item.v24_ai_prob } : {}),
      ...(item.start_char !== undefined && item.end_char !== undefined
        ? { startChar: item.start_char, endChar: item.end_char }
        : {}),
      aligned: mapped.aligned,
      paragraphs: mapped.paragraphs,
      range: mapped.range,
      preview: item.preview,
    };
  });

  const paragraphs: AlignedParagraph[] = (raw.paragraphs ?? []).map((item) => {
    const mapped = alignIndexedSpan(index, item.start_char, item.end_char);
    return {
      paraIndex: item.para_index,
      aiProb: item.ai_prob,
      topCategory: item.top_category,
      topCategoryLabel: item.top_category_label ?? categoryLabel(item.top_category),
      topCategoryProb: item.top_category_prob ?? null,
      ...(item.start_char !== undefined && item.end_char !== undefined
        ? { startChar: item.start_char, endChar: item.end_char }
        : {}),
      aligned: mapped.aligned,
      paragraphs: mapped.paragraphs,
      range: mapped.range,
      preview: item.preview,
    };
  });

  const speakerHotspots: AlignedSpeakerHotspot[] = (raw.speaker_hotspots ?? []).map((item) => {
    const mapped = alignIndexedSpan(index, item.start_char, item.end_char);
    return {
      index: item.index,
      chars: item.chars,
      speakerErrorProb: item.speaker_error_prob,
      ...(item.start_char !== undefined && item.end_char !== undefined
        ? { startChar: item.start_char, endChar: item.end_char }
        : {}),
      aligned: mapped.aligned,
      paragraphs: mapped.paragraphs,
      range: mapped.range,
      preview: item.preview,
    };
  });

  let defectSummary: DefectSummary | null = null;
  if (raw.defect_summary) {
    const ds = raw.defect_summary;
    const macroBloatSpans: AlignedParagraph[] = (ds.macro_bloat_spans ?? []).map((item) => {
      const mapped = alignIndexedSpan(index, item.start_char, item.end_char);
      return {
        paraIndex: item.para_index,
        aiProb: item.ai_prob,
        topCategory: item.top_category,
        topCategoryLabel: item.top_category_label ?? categoryLabel(item.top_category),
        topCategoryProb: item.top_category_prob ?? null,
        ...(item.start_char !== undefined && item.end_char !== undefined
          ? { startChar: item.start_char, endChar: item.end_char }
          : {}),
        aligned: mapped.aligned,
        paragraphs: mapped.paragraphs,
        range: mapped.range,
        preview: item.preview,
      };
    });
    defectSummary = {
      evaluatedParagraphs: ds.evaluated_paragraphs,
      flaggedParagraphs: ds.flagged_paragraphs,
      macroBloatParagraphs: ds.macro_bloat_paragraphs,
      styleAiParagraphs: ds.style_ai_paragraphs,
      macroBloatRatio: ds.macro_bloat_ratio,
      macroBloatShareOfFlagged: ds.macro_bloat_share_of_flagged,
      categoryCounts: ds.category_counts,
      macroBloatSpans,
    };
  }

  let sentinelV25: SentinelV25Summary | null = null;
  const rawS25 = raw.sentinel_v25;
  const rawZq = rawS25?.zq_v1 ?? raw.window_265?.zq_v1;
  const rawV24 = rawS25?.jev_v24 ?? raw.window_265?.jev_v24;
  if (rawS25 || rawZq || rawV24) {
    const falseGreenWindows = windows
      .filter((w) => w.aiProb < 0.5 && (w.zqProb ?? 0) >= 0.5)
      .sort((a, b) => (b.zqProb ?? 0) - (a.zqProb ?? 0));
    sentinelV25 = {
      mode: rawS25?.mode ?? 'observe_only',
      zqV1Enabled: rawS25?.zq_v1_enabled ?? Boolean(rawZq),
      jevV24Enabled: rawS25?.jev_v24_enabled ?? Boolean(rawV24),
      jevV24SpeakerHeadDisabled: rawS25?.jev_v24_speaker_head_disabled ?? true,
      ...(rawZq
        ? {
            zqV1: {
              avgProb: rawZq.avg_prob,
              maxProb: rawZq.max_prob,
              passRateLt002: rawZq.pass_rate_lt002,
              passRateLt050: rawZq.pass_rate_lt050,
            },
          }
        : {}),
      ...(rawV24
        ? {
            jevV24: {
              avgProb: rawV24.avg_prob,
              maxProb: rawV24.max_prob,
              passRateLt050: rawV24.pass_rate_lt050,
              passRateLt090: rawV24.pass_rate_lt090,
            },
          }
        : {}),
      falseGreenWindows,
    };
  }

  return {
    totalParagraphs,
    summary: {
      chars: raw.chars,
      segmentAiProb: raw.segment_ai_prob,
      segmentAiMax: raw.segment_ai_max ?? null,
      speakerErrorProb: raw.speaker_error_prob ?? null,
      sentLenMedian: raw.sent_len_median ?? null,
      sentLenStd: raw.sent_len_std ?? null,
      windowCount: raw.window_265?.count ?? 0,
      windowAvgAiProb: raw.window_265?.avg_ai_prob ?? null,
      windowMaxAiProb: raw.window_265?.max_ai_prob ?? null,
      windowPassRateLt05: raw.window_265?.pass_rate_lt05 ?? null,
    },
    windows,
    paragraphs,
    speakerHotspots,
    defectSummary,
    sentinelV25,
  };
}
