import type { AlignedParagraph, AlignedWindow, ScanReport } from '@deai-studio/core';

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

  let perChar: number[] | null = null;
  if (windows && windows.length) {
    for (const win of windows) {
      if (win.startChar === undefined || win.endChar === undefined || win.aiProb < threshold)
        continue;
      const relStart = Math.max(0, bodyLeadingWs + win.startChar - paraStart);
      const relEnd = Math.min(len, bodyLeadingWs + win.endChar - paraStart);
      if (relEnd <= relStart) continue;
      perChar ??= new Array<number>(len).fill(-1);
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
  if (!scan) {
    return { maxAi: null, heat: 'none', defects: [], speakerRisk: null };
  }
  let maxAi: number | null = null;
  for (const win of scan.windows) {
    if (win.paragraphs.includes(pNum)) {
      maxAi = maxAi === null ? win.aiProb : Math.max(maxAi, win.aiProb);
    }
  }
  const defects = scan.paragraphs.filter((p) => p.paragraphs.includes(pNum));
  for (const d of defects) {
    maxAi = maxAi === null ? d.aiProb : Math.max(maxAi, d.aiProb);
  }
  let speakerRisk: number | null = null;
  for (const sp of scan.speakerHotspots) {
    if (sp.paragraphs.includes(pNum)) {
      speakerRisk =
        speakerRisk === null ? sp.speakerErrorProb : Math.max(speakerRisk, sp.speakerErrorProb);
    }
  }
  const heat: ParagraphHeatMeta['heat'] =
    maxAi === null ? 'none' : maxAi >= 0.65 ? 'hot' : maxAi >= threshold ? 'warn' : 'green';
  return { maxAi, heat, defects, speakerRisk };
}
