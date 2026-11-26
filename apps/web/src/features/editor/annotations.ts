import type { ParagraphBlock, ParagraphRange, ScanReport } from '@deai-studio/core';
import { computeParagraphMeta } from './highlight';

export interface MarginAnnotation {
  id: string;
  fromParagraph: number;
  toParagraph: number;
  paragraphNumbers: number[];
  severity: 'note' | 'warn' | 'hot';
  maxAiProb: number | null;
  labels: string[];
  speakerRiskMax: number | null;
  userNote: string;
  hasAiIssue: boolean;
  signature: string;
}

export type DocumentRun =
  | {
      kind: 'clean';
      id: string;
      blocks: ParagraphBlock[];
    }
  | {
      kind: 'annotated';
      id: string;
      blocks: ParagraphBlock[];
      annotation: MarginAnnotation;
    };

export interface BuiltDocumentAnnotations {
  runs: DocumentRun[];
  annotations: MarginAnnotation[];
  annotatedParagraphCount: number;
}

function evaluateParagraphIssue(
  pNum: number,
  scan: ScanReport | null,
  windowThreshold: number,
  rawUserNote: string,
): {
  hasIssue: boolean;
  hasAiIssue: boolean;
  severity: 'note' | 'warn' | 'hot';
  maxAiProb: number | null;
  labels: string[];
  speakerRisk: number | null;
  userNote: string;
  signature: string;
} {
  const userNote = rawUserNote.trim();
  const meta = computeParagraphMeta(pNum, scan, windowThreshold);
  const labels = [
    ...new Set(
      meta.defects
        .filter((d) => d.topCategory !== 'none' && d.topCategoryLabel)
        .map((d) => d.topCategoryLabel),
    ),
  ].slice(0, 2);

  const isElevatedAi = meta.heat === 'hot' || meta.heat === 'warn';
  const hasSpeakerRisk = meta.speakerRisk !== null;
  const hasAiIssue = isElevatedAi || labels.length > 0 || hasSpeakerRisk;
  const hasIssue = hasAiIssue || userNote.length > 0;

  if (!hasIssue) {
    return {
      hasIssue: false,
      hasAiIssue: false,
      severity: 'note',
      maxAiProb: null,
      labels: [],
      speakerRisk: null,
      userNote: '',
      signature: '',
    };
  }

  const severity: 'note' | 'warn' | 'hot' = !hasAiIssue
    ? 'note'
    : meta.heat === 'hot' || (meta.speakerRisk !== null && meta.speakerRisk >= 0.65)
      ? 'hot'
      : 'warn';

  const labelKey =
    labels.length > 0
      ? [...labels].sort().join('+')
      : isElevatedAi
        ? 'ai-elevated'
        : hasSpeakerRisk
          ? 'speaker-risk'
          : 'user-note';
  const signature = `${severity}|${labelKey}|${hasSpeakerRisk ? 'sp' : ''}|note:${userNote}`;

  return {
    hasIssue: true,
    hasAiIssue,
    severity,
    maxAiProb: hasAiIssue ? meta.maxAi : null,
    labels,
    speakerRisk: meta.speakerRisk,
    userNote,
    signature,
  };
}

/**
 * Groups flowing paragraphs into clean prose runs and Word-style right-margin annotations.
 * - Clean paragraphs (e.g. AI 0.00 with no defects and no user note) produce ZERO annotations.
 * - Adjacent paragraphs sharing the exact same evaluation signature merge into one annotation.
 */
export function buildDocumentAnnotations(
  blocks: ParagraphBlock[],
  scan: ScanReport | null,
  windowThreshold: number,
  userNotes: Record<number, string> = {},
): BuiltDocumentAnnotations {
  const runs: DocumentRun[] = [];
  const annotations: MarginAnnotation[] = [];
  let annotatedParagraphCount = 0;

  for (const blk of blocks) {
    const issue = evaluateParagraphIssue(
      blk.number,
      scan,
      windowThreshold,
      userNotes[blk.number] ?? '',
    );
    const prevRun = runs[runs.length - 1];

    if (!issue.hasIssue) {
      if (prevRun && prevRun.kind === 'clean') {
        prevRun.blocks.push(blk);
      } else {
        runs.push({ kind: 'clean', id: `clean-${blk.number}`, blocks: [blk] });
      }
      continue;
    }

    annotatedParagraphCount += 1;

    if (
      prevRun &&
      prevRun.kind === 'annotated' &&
      prevRun.annotation.signature === issue.signature &&
      prevRun.annotation.toParagraph + 1 === blk.number
    ) {
      prevRun.blocks.push(blk);
      const ann = prevRun.annotation;
      ann.toParagraph = blk.number;
      ann.paragraphNumbers.push(blk.number);
      if (issue.maxAiProb !== null) {
        ann.maxAiProb =
          ann.maxAiProb === null ? issue.maxAiProb : Math.max(ann.maxAiProb, issue.maxAiProb);
      }
      if (issue.speakerRisk !== null) {
        ann.speakerRiskMax =
          ann.speakerRiskMax === null
            ? issue.speakerRisk
            : Math.max(ann.speakerRiskMax, issue.speakerRisk);
      }
    } else {
      const annotation: MarginAnnotation = {
        id: `ann-${blk.number}`,
        fromParagraph: blk.number,
        toParagraph: blk.number,
        paragraphNumbers: [blk.number],
        severity: issue.severity,
        maxAiProb: issue.maxAiProb,
        labels: issue.labels,
        speakerRiskMax: issue.speakerRisk,
        userNote: issue.userNote,
        hasAiIssue: issue.hasAiIssue,
        signature: issue.signature,
      };
      annotations.push(annotation);
      runs.push({
        kind: 'annotated',
        id: `run-${blk.number}`,
        blocks: [blk],
        annotation,
      });
    }
  }

  return { runs, annotations, annotatedParagraphCount };
}

export function formatAnnotationRange(ann: MarginAnnotation): string {
  if (ann.fromParagraph === ann.toParagraph) {
    return `第 ${ann.fromParagraph} 段`;
  }
  return `第 ${ann.fromParagraph}–${ann.toParagraph} 段`;
}

export function formatAnnotationSummaryText(ann: MarginAnnotation): string {
  const parts: string[] = [];
  if (ann.labels.length > 0) {
    parts.push(ann.labels.join(' / '));
  } else if (ann.hasAiIssue && ann.maxAiProb !== null) {
    parts.push(ann.severity === 'hot' ? 'AI 痕迹偏高' : '局部表达偏机器感');
  }
  if (ann.speakerRiskMax !== null) {
    parts.push(`说话人归属风险 ${ann.speakerRiskMax.toFixed(2)}`);
  }
  return parts.join(' · ');
}

export function annotationToRange(ann: MarginAnnotation): ParagraphRange {
  return { from: ann.fromParagraph, to: ann.toParagraph };
}
