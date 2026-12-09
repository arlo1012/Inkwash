import type { AlignedParagraph, AlignedWindow, ScanReport } from '@inkwash/core';

export interface ParagraphHeatMeta {
  maxAi: number | null;
  heat: 'none' | 'green' | 'warn' | 'hot';
  defects: AlignedParagraph[];
  speakerRisk: number | null;
}

export interface PaintSlice {
  text: string;
  heat: 'none' | 'warn' | 'hot';
  aiProb?: number;
  note: boolean;
}

export interface ScanParagraphIndex {
  windowsByPara: Map<number, AlignedWindow[]>;
  defectsByPara: Map<number, AlignedParagraph[]>;
  speakerByPara: Map<number, number>;
  maxAiByPara: Map<number, number>;
}

const EMPTY_DEFECTS: AlignedParagraph[] = [];
const scanIndexCache = new WeakMap<ScanReport, ScanParagraphIndex>();

/**
 * Builds an O(W + P + S) lookup index once per ScanReport (cached via WeakMap),
 * replacing O(N * (W + P + S)) quadratic scans on long manuscripts.
 */
export function getScanParagraphIndex(scan: ScanReport | null): ScanParagraphIndex | null {
  if (!scan) return null;
  const cached = scanIndexCache.get(scan);
  if (cached) return cached;

  const windowsByPara = new Map<number, AlignedWindow[]>();
  const defectsByPara = new Map<number, AlignedParagraph[]>();
  const speakerByPara = new Map<number, number>();
  const maxAiByPara = new Map<number, number>();

  for (const win of scan.windows) {
    for (const pNum of win.paragraphs) {
      let list = windowsByPara.get(pNum);
      if (!list) {
        list = [];
        windowsByPara.set(pNum, list);
      }
      list.push(win);
      const prev = maxAiByPara.get(pNum);
      if (prev === undefined || win.aiProb > prev) maxAiByPara.set(pNum, win.aiProb);
    }
  }
  for (const d of scan.paragraphs) {
    for (const pNum of d.paragraphs) {
      let list = defectsByPara.get(pNum);
      if (!list) {
        list = [];
        defectsByPara.set(pNum, list);
      }
      list.push(d);
      const prev = maxAiByPara.get(pNum);
      if (prev === undefined || d.aiProb > prev) maxAiByPara.set(pNum, d.aiProb);
    }
  }
  for (const sp of scan.speakerHotspots) {
    for (const pNum of sp.paragraphs) {
      const prev = speakerByPara.get(pNum);
      if (prev === undefined || sp.speakerErrorProb > prev) {
        speakerByPara.set(pNum, sp.speakerErrorProb);
      }
    }
  }

  const index: ScanParagraphIndex = { windowsByPara, defectsByPara, speakerByPara, maxAiByPara };
  scanIndexCache.set(scan, index);
  return index;
}

/**
 * Paints a paragraph into slices combining sliding-window AI heat (char offsets from the scan)
 * and author-note quote highlights. Zero-cost when nothing applies.
 */
export function paintParagraph(
  paraText: string,
  paraStart: number,
  bodyLeadingWs: number,
  windows: AlignedWindow[] | null,
  threshold: number,
  quotes: string[],
): PaintSlice[] {
  const len = paraText.length;
  if (!len) return [{ text: paraText, heat: 'none', note: false }];

  let perChar: Float32Array | null = null;
  if (windows && windows.length) {
    for (const win of windows) {
      if (win.startChar === undefined || win.endChar === undefined || win.aiProb < threshold)
        continue;
      const relStart = Math.max(0, bodyLeadingWs + win.startChar - paraStart);
      const relEnd = Math.min(len, bodyLeadingWs + win.endChar - paraStart);
      if (relEnd <= relStart) continue;
      if (!perChar) {
        perChar = new Float32Array(len);
        perChar.fill(-1);
      }
      for (let i = relStart; i < relEnd; i += 1) {
        if (win.aiProb > perChar[i]!) perChar[i] = win.aiProb;
      }
    }
  }

  let noteMask: Uint8Array | null = null;
  for (const q of quotes) {
    const needle = q.trim();
    if (needle.length < 2) continue;
    const idx = paraText.indexOf(needle);
    if (idx === -1) continue;
    noteMask ??= new Uint8Array(len);
    noteMask.fill(1, idx, idx + needle.length);
  }

  if (!perChar && !noteMask) return [{ text: paraText, heat: 'none', note: false }];

  const sevOf = (p: number): PaintSlice['heat'] =>
    p < threshold ? 'none' : p >= 0.65 ? 'hot' : 'warn';
  const slices: PaintSlice[] = [];
  let start = 0;
  let curHeat = sevOf(perChar ? perChar[0]! : -1);
  let curNote = noteMask ? noteMask[0] === 1 : false;
  let curMax = perChar ? perChar[0]! : -1;

  for (let i = 1; i <= len; i += 1) {
    const p = i < len && perChar ? perChar[i]! : -1;
    const heat = i < len ? sevOf(p) : 'none';
    const note = i < len && noteMask ? noteMask[i] === 1 : false;
    if (i === len || heat !== curHeat || note !== curNote) {
      slices.push({
        text: paraText.slice(start, i),
        heat: curHeat,
        note: curNote,
        ...(curHeat !== 'none' ? { aiProb: curMax } : {}),
      });
      start = i;
      curHeat = heat;
      curNote = note;
      curMax = p;
    } else if (p > curMax) {
      curMax = p;
    }
  }
  return slices;
}

export function computeParagraphMeta(
  pNum: number,
  scan: ScanReport | null,
  threshold: number,
): ParagraphHeatMeta {
  const index = getScanParagraphIndex(scan);
  if (!index) {
    return { maxAi: null, heat: 'none', defects: EMPTY_DEFECTS, speakerRisk: null };
  }
  const maxAi = index.maxAiByPara.get(pNum) ?? null;
  const defects = index.defectsByPara.get(pNum) ?? EMPTY_DEFECTS;
  const speakerRisk = index.speakerByPara.get(pNum) ?? null;
  const heat: ParagraphHeatMeta['heat'] =
    maxAi === null ? 'none' : maxAi >= 0.65 ? 'hot' : maxAi >= threshold ? 'warn' : 'green';
  return { maxAi, heat, defects, speakerRisk };
}
