import { z } from 'zod';
import {
  InkwashModeSchema,
  ParagraphRangeSchema,
  RoutingRouteSchema,
  TargetLevelSchema,
} from './policy.js';

const ProbabilitySchema = z.number().min(0).max(1);
const CountSchema = z.number().int().nonnegative();

export const RawWindowItemSchema = z.object({
  index: z.number().int(),
  chars: CountSchema,
  start_char: z.number().int().optional(),
  end_char: z.number().int().optional(),
  ai_prob: ProbabilitySchema,
  zq_prob: ProbabilitySchema.optional(),
  v24_ai_prob: ProbabilitySchema.optional(),
  preview: z.string().default(''),
});

export const RawParagraphItemSchema = z.object({
  para_index: z.number().int(),
  start_char: z.number().int().optional(),
  end_char: z.number().int().optional(),
  ai_prob: ProbabilitySchema,
  top_category: z.string(),
  top_category_label: z.string().optional(),
  top_category_prob: ProbabilitySchema.optional(),
  preview: z.string().default(''),
});

export const RawSpeakerHotspotSchema = z.object({
  index: z.number().int(),
  chars: CountSchema,
  start_char: z.number().int().optional(),
  end_char: z.number().int().optional(),
  speaker_error_prob: ProbabilitySchema,
  preview: z.string().default(''),
});

export const RawDefectSummarySchema = z.object({
  evaluated_paragraphs: CountSchema.default(0),
  flagged_paragraphs: CountSchema.default(0),
  macro_bloat_paragraphs: CountSchema.default(0),
  style_ai_paragraphs: CountSchema.default(0),
  macro_bloat_ratio: ProbabilitySchema.default(0),
  macro_bloat_share_of_flagged: ProbabilitySchema.default(0),
  category_counts: z.record(z.string(), CountSchema).default({}),
  macro_bloat_spans: z.array(RawParagraphItemSchema).default([]),
});

export const RawZqV1SummarySchema = z.object({
  avg_prob: ProbabilitySchema,
  max_prob: ProbabilitySchema,
  pass_rate_lt002: ProbabilitySchema,
  pass_rate_lt050: ProbabilitySchema,
});

export const RawJevV24SummarySchema = z.object({
  avg_prob: ProbabilitySchema,
  max_prob: ProbabilitySchema,
  pass_rate_lt050: ProbabilitySchema,
  pass_rate_lt090: ProbabilitySchema,
});

export const RawSentinelV25Schema = z.object({
  mode: z.string().default('observe_only'),
  zq_v1_enabled: z.boolean().default(false),
  jev_v24_enabled: z.boolean().default(false),
  jev_v24_speaker_head_disabled: z.boolean().default(true),
  zq_v1: RawZqV1SummarySchema.optional(),
  jev_v24: RawJevV24SummarySchema.optional(),
});

export const RawScanResponseSchema = z.object({
  chars: CountSchema,
  segment_ai_prob: ProbabilitySchema,
  segment_ai_max: ProbabilitySchema.optional(),
  speaker_error_prob: ProbabilitySchema.optional(),
  speaker_hotspots: z.array(RawSpeakerHotspotSchema).optional(),
  sent_len_median: z.number().nonnegative().optional(),
  sent_len_std: z.number().nonnegative().optional(),
  elapsed_sec: z.number().nonnegative().optional(),
  window_265: z
    .object({
      count: CountSchema,
      avg_ai_prob: ProbabilitySchema.nullable().optional(),
      max_ai_prob: ProbabilitySchema.nullable().optional(),
      pass_rate_lt05: ProbabilitySchema.nullable().optional(),
      pass_rate_lt035: ProbabilitySchema.nullable().optional(),
      zq_v1: RawZqV1SummarySchema.optional(),
      jev_v24: RawJevV24SummarySchema.optional(),
      windows: z.array(RawWindowItemSchema).default([]),
    })
    .optional(),
  sentinel_v25: RawSentinelV25Schema.optional(),
  paragraphs: z.array(RawParagraphItemSchema).optional(),
  defect_summary: RawDefectSummarySchema.optional(),
});
export type RawScanResponse = z.infer<typeof RawScanResponseSchema>;

export const AlignedWindowSchema = z.object({
  index: z.number().int(),
  chars: z.number().int(),
  aiProb: z.number(),
  zqProb: z.number().optional(),
  v24AiProb: z.number().optional(),
  startChar: z.number().int().optional(),
  endChar: z.number().int().optional(),
  aligned: z.boolean(),
  paragraphs: z.array(z.number().int()),
  range: ParagraphRangeSchema.nullable(),
  preview: z.string(),
});
export type AlignedWindow = z.infer<typeof AlignedWindowSchema>;

export const SentinelV25SummarySchema = z.object({
  mode: z.string(),
  zqV1Enabled: z.boolean(),
  jevV24Enabled: z.boolean(),
  jevV24SpeakerHeadDisabled: z.boolean(),
  zqV1: z
    .object({
      avgProb: z.number(),
      maxProb: z.number(),
      passRateLt002: z.number(),
      passRateLt050: z.number(),
    })
    .optional(),
  jevV24: z
    .object({
      avgProb: z.number(),
      maxProb: z.number(),
      passRateLt050: z.number(),
      passRateLt090: z.number(),
    })
    .optional(),
  falseGreenWindows: z.array(AlignedWindowSchema).default([]),
});
export type SentinelV25Summary = z.infer<typeof SentinelV25SummarySchema>;

export const AlignedParagraphSchema = z.object({
  paraIndex: z.number().int(),
  aiProb: z.number(),
  topCategory: z.string(),
  topCategoryLabel: z.string(),
  topCategoryProb: z.number().nullable(),
  startChar: z.number().int().optional(),
  endChar: z.number().int().optional(),
  aligned: z.boolean(),
  paragraphs: z.array(z.number().int()),
  range: ParagraphRangeSchema.nullable(),
  preview: z.string(),
});
export type AlignedParagraph = z.infer<typeof AlignedParagraphSchema>;

export const AlignedSpeakerHotspotSchema = z.object({
  index: z.number().int(),
  chars: z.number().int(),
  speakerErrorProb: z.number(),
  startChar: z.number().int().optional(),
  endChar: z.number().int().optional(),
  aligned: z.boolean(),
  paragraphs: z.array(z.number().int()),
  range: ParagraphRangeSchema.nullable(),
  preview: z.string(),
});
export type AlignedSpeakerHotspot = z.infer<typeof AlignedSpeakerHotspotSchema>;

export const DefectSummarySchema = z.object({
  evaluatedParagraphs: z.number().int(),
  flaggedParagraphs: z.number().int(),
  macroBloatParagraphs: z.number().int(),
  styleAiParagraphs: z.number().int(),
  macroBloatRatio: z.number(),
  macroBloatShareOfFlagged: z.number(),
  categoryCounts: z.record(z.string(), z.number()),
  macroBloatSpans: z.array(AlignedParagraphSchema),
});
export type DefectSummary = z.infer<typeof DefectSummarySchema>;

export const ScanSummarySchema = z.object({
  chars: z.number().int(),
  segmentAiProb: z.number(),
  segmentAiMax: z.number().nullable(),
  speakerErrorProb: z.number().nullable(),
  sentLenMedian: z.number().nullable(),
  sentLenStd: z.number().nullable(),
  windowCount: z.number().int(),
  windowAvgAiProb: z.number().nullable(),
  windowMaxAiProb: z.number().nullable(),
  windowPassRateLt05: z.number().nullable(),
});
export type ScanSummary = z.infer<typeof ScanSummarySchema>;

export const ProblemSpotSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('window'),
    windowIndex: z.number().int(),
    range: ParagraphRangeSchema.nullable(),
    aiProb: z.number(),
    label: z.string(),
    preview: z.string(),
  }),
  z.object({
    kind: z.literal('paragraph'),
    paraIndex: z.number().int(),
    range: ParagraphRangeSchema.nullable(),
    aiProb: z.number(),
    category: z.string(),
    label: z.string(),
    categoryProb: z.number().nullable(),
    preview: z.string(),
  }),
]);
export type ProblemSpot = z.infer<typeof ProblemSpotSchema>;

export const RoutingRecommendationSchema = z.object({
  route: RoutingRouteSchema,
  targetMet: z.boolean(),
  policy: z.preprocess(
    (raw) => {
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        const obj = raw as Record<string, unknown>;
        const patched: Record<string, unknown> = { ...obj };
        if (patched.inkwashMode === undefined && obj.deaiMode !== undefined) {
          patched.inkwashMode = obj.deaiMode;
        }
        if (patched.inkwashModeLabel === undefined && obj.deaiModeLabel !== undefined) {
          patched.inkwashModeLabel = obj.deaiModeLabel;
        }
        return patched;
      }
      return raw;
    },
    z.object({
      targetLevel: TargetLevelSchema,
      targetLevelLabel: z.string(),
      inkwashMode: InkwashModeSchema,
      inkwashModeLabel: z.string(),
      maxLlmAttempts: z.number().int(),
      attempt: z.number().int(),
      thresholds: z.object({
        skipThresholdSegment: z.number(),
        skipThresholdWindowMax: z.number(),
        targetWindowPassRate: z.number(),
      }),
    }),
  ),
  problemSpots: z.array(ProblemSpotSchema),
  suggestedParagraphs: z.array(ParagraphRangeSchema).optional(),
  macroBloatParagraphs: z.array(ParagraphRangeSchema).optional(),
  nextAttempt: z.number().int().optional(),
  remainingLlmAttempts: z.number().int().optional(),
  label: z.string(),
  reason: z.string(),
  nextStep: z.string(),
  metrics: z.object({
    segProb: z.number(),
    winMax: z.number(),
    hotWindowCount: z.number().int(),
    windowPassRateAtTarget: z.number().nullable(),
    macroBloatRatio: z.number(),
    macroBloatParagraphs: z.number().int(),
  }),
});
export type RoutingRecommendation = z.infer<typeof RoutingRecommendationSchema>;

export const ScanReportSchema = z.object({
  scannedAt: z.string(),
  elapsedMs: z.number().optional(),
  serviceElapsedSec: z.number().nullable().optional(),
  totalParagraphs: z.number().int(),
  summary: ScanSummarySchema,
  windows: z.array(AlignedWindowSchema),
  paragraphs: z.array(AlignedParagraphSchema),
  speakerHotspots: z.array(AlignedSpeakerHotspotSchema),
  defectSummary: DefectSummarySchema.nullable().optional(),
  sentinelV25: SentinelV25SummarySchema.nullable().optional(),
  routing: RoutingRecommendationSchema,
});
export type ScanReport = z.infer<typeof ScanReportSchema>;

export const RawFidelityAuditIssueSchema = z.object({
  label: z.enum(['fabricated_or_flipped', 'dropped_or_altered']),
  paragraph: z.number().int().min(1).optional(),
  sentence: z.string(),
  p_supported: z.number().optional(),
  p_dropped_or_altered: z.number().optional(),
  p_fabricated_or_flipped: z.number().optional(),
});
export type RawFidelityAuditIssue = z.infer<typeof RawFidelityAuditIssueSchema>;

export const RawFidelityAuditSchema = z.object({
  enabled: z.boolean().default(true),
  checked_sentences: z.number().int().min(0).default(0),
  supported_rate: z.number().min(0).max(1).default(1),
  fabricated_count: z.number().int().min(0).default(0),
  altered_count: z.number().int().min(0).default(0),
  issues: z.array(RawFidelityAuditIssueSchema).default([]),
});
export type RawFidelityAudit = z.infer<typeof RawFidelityAuditSchema>;

export const FidelityIssueSchema = z.object({
  code: z.string(),
  severity: z.enum(['hard', 'warn', 'info']),
  paragraph: z.number().int().optional(),
  snippet: z.string().optional(),
  message: z.string(),
  autoFixable: z.boolean().optional(),
});
export type FidelityIssue = z.infer<typeof FidelityIssueSchema>;

export const FidelityDiffSchema = z.object({
  missingEntities: z.array(
    z.object({
      name: z.string(),
      before: z.number(),
      after: z.number(),
      origParagraph: z.number().int().optional(),
      origSnippet: z.string().optional(),
    }),
  ),
  droppedEntities: z.array(z.object({ name: z.string(), before: z.number(), after: z.number() })),
  missingNumbers: z.array(
    z.object({
      token: z.string(),
      before: z.number(),
      origParagraph: z.number().int().optional(),
      origSnippet: z.string().optional(),
    }),
  ),
  timeShift: z
    .object({
      dropped: z.array(z.string()),
      added: z.array(z.string()),
      droppedDetails: z
        .array(z.object({ token: z.string(), origParagraph: z.number().int() }))
        .optional(),
      addedDetails: z
        .array(z.object({ token: z.string(), paragraph: z.number().int() }))
        .optional(),
    })
    .nullable(),
  pronounLeak: z
    .object({
      count: z.number().int(),
      snippets: z.array(z.string()),
      locations: z.array(z.object({ paragraph: z.number().int(), snippet: z.string() })).optional(),
    })
    .nullable(),
  injectedCoarse: z.array(z.string()),
  injectedCoarseLocations: z
    .array(z.object({ term: z.string(), paragraph: z.number().int(), snippet: z.string() }))
    .optional(),
  paragraphCollapse: z
    .object({
      origLines: z.number().int(),
      outLines: z.number().int(),
      maxOrigLine: z.number().int(),
      maxOutLine: z.number().int(),
      maxOutCommas: z.number().int(),
      paragraphs: z.array(z.number().int()).optional(),
    })
    .nullable(),
  dialogueShift: z
    .object({
      before: z.number().int(),
      after: z.number().int(),
    })
    .nullable(),
  firstPersonDrop: z
    .object({
      before: z.number().int(),
      after: z.number().int(),
    })
    .nullable()
    .optional(),
  quoteStructureBreak: z
    .object({
      reason: z.string(),
      issues: z
        .array(
          z.object({
            paragraph: z.number().int(),
            reason: z.string(),
            snippet: z.string(),
          }),
        )
        .optional(),
    })
    .nullable()
    .optional(),
  pauseTicSpike: z
    .object({
      before: z.number().int(),
      after: z.number().int(),
      terms: z.array(z.string()),
      paragraphs: z.array(z.number().int()).optional(),
    })
    .nullable()
    .optional(),
  locativeShift: z
    .array(
      z.object({
        noun: z.string(),
        before: z.string(),
        after: z.string(),
        paragraph: z.number().int().optional(),
        snippet: z.string().optional(),
      }),
    )
    .optional(),
  injectedMarkdownBold: z
    .array(z.object({ paragraph: z.number().int(), snippet: z.string() }))
    .optional(),
  scriptDialogueInjected: z
    .object({
      before: z.number().int(),
      after: z.number().int(),
      paragraphs: z.array(z.number().int()).optional(),
    })
    .nullable()
    .optional(),
  modelFidelityIssues: z
    .array(
      z.object({
        label: z.enum(['fabricated_or_flipped', 'dropped_or_altered']),
        paragraph: z.number().int().optional(),
        sentence: z.string(),
        pFabricated: z.number().optional(),
        pAltered: z.number().optional(),
      }),
    )
    .optional(),
  negationFlips: z
    .array(
      z.object({
        paragraph: z.number().int(),
        direction: z.enum(['dropped', 'added']),
        snippet: z.string(),
      }),
    )
    .optional(),
  issues: z.array(FidelityIssueSchema).optional(),
  summaryLines: z.array(z.string()),
});
export type FidelityDiff = z.infer<typeof FidelityDiffSchema>;

export const DegenerationIssueSchema = z.object({
  code: z.string(),
  severe: z.boolean().optional(),
  message: z.string(),
});

export const DegenerationResultSchema = z.object({
  severe: z.boolean(),
  issues: z.array(DegenerationIssueSchema),
});
export type DegenerationResult = z.infer<typeof DegenerationResultSchema>;

export const RewriteEffectivenessSchema = z.object({
  effective: z.boolean(),
  grade: z.enum([
    'clean_pass',
    'improved_with_fidelity_warnings',
    'improved',
    'ineffective',
    'fidelity_degraded',
    'unscored',
  ]),
  segBefore: z.number().nullable(),
  segAfter: z.number().nullable(),
  segDrop: z.number().nullable(),
  winPassBefore: z.number().nullable(),
  winPassAfter: z.number().nullable(),
  winPassGain: z.number().nullable(),
  similarity: z.number().nullable(),
  reason: z.string(),
});
export type RewriteEffectiveness = z.infer<typeof RewriteEffectivenessSchema>;
