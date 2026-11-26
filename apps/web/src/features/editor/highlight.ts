import type { AlignedParagraph, AlignedWindow, ScanReport } from '@deai-studio/core';

export interface HighlightSlice {
  text: string;
  severity: 'none' | 'warn' | 'hot';
  aiProb?: number;
}

export interface ParagraphHeatMeta {
  maxAi: number | null;
  heat: 'none' | 'green' | 'warn' | 'hot';
  defects: AlignedParagraph[];
  speakerRisk: number | null;
}

export function sliceParagraphHighlights(
  paraText: string,
  paraStart: number,
  bodyLeadingWs: number,
  windows: AlignedWindow[],
  threshold: number,
): HighlightSlice[] {
  const len = paraText.length;
  if (!len || !windows.length) {
    return [{ text: paraText, severity: 'none' }];
  }

  const perChar = new Array<number>(len).fill(-1);
  for (const win of windows) {
    if (win.startChar === undefined || win.endChar === undefined || win.aiProb < threshold) {
      continue;
    }
    const relStart = Math.max(0, bodyLeadingWs + win.startChar - paraStart);
    const relEnd = Math.min(len, bodyLeadingWs + win.endChar - paraStart);
    for (let i = relStart; i < relEnd; i += 1) {
      if (win.aiProb > (perChar[i] ?? -1)) {
        perChar[i] = win.aiProb;
      }
    }
  }

  const slices: HighlightSlice[] = [];
  const toSeverity = (prob: number): 'none' | 'warn' | 'hot' => {
    if (prob < threshold) return 'none';
    return prob >= 0.65 ? 'hot' : 'warn';
  };

  let curStart = 0;
  let curSev = toSeverity(perChar[0] ?? -1);
  let curMax = perChar[0] ?? -1;

  for (let i = 1; i <= len; i += 1) {
    const p = i < len ? (perChar[i] ?? -1) : -2;
    const sev = i < len ? toSeverity(p) : 'none';
    if (i === len || sev !== curSev) {
      slices.push({
        text: paraText.slice(curStart, i),
        severity: curSev,
        ...(curSev !== 'none' ? { aiProb: curMax } : {}),
      });
      curStart = i;
      curSev = sev;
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
    maxAi === null
      ? 'none'
      : maxAi >= 0.65
        ? 'hot'
        : maxAi >= threshold
          ? 'warn'
          : 'green';
  return { maxAi, heat, defects, speakerRisk };
}
