import { z } from 'zod';
export { CURRENT_POLICY_VERSION } from '../inkwash/constants.js';

export const TargetLevelSchema = z.enum(['all-green', 'balanced', 'relaxed', 'off']);
export type TargetLevel = z.infer<typeof TargetLevelSchema>;

export const InkwashModeSchema = z.enum(['engine-auto', 'llm-first', 'llm-only']);
export type InkwashMode = z.infer<typeof InkwashModeSchema>;

export const RoutingRouteSchema = z.enum([
  'keep',
  'llm_self_fix',
  'surgical_only',
  'llm_trim_then_engine',
  'engine_direct',
]);
export type RoutingRoute = z.infer<typeof RoutingRouteSchema>;

export const DefectCategorySchema = z.enum([
  'none',
  'formal_register',
  'stiff_dialogue',
  'flat_narrator',
  'overembellishment',
  'scene_padding',
  'redundant_explanation',
  'formulaic_summary',
  'generic_lyricism',
  'mechanical_pacing',
  'semantic_repetition',
]);
export type DefectCategory = z.infer<typeof DefectCategorySchema>;

export const ParagraphRangeSchema = z
  .object({
    from: z.number().int().min(1),
    to: z.number().int().min(1).optional(),
  })
  .refine((v) => v.to === undefined || v.to >= v.from, {
    message: 'to must be >= from',
  });
export type ParagraphRange = z.infer<typeof ParagraphRangeSchema>;

export const InkwashPolicyConfigSchema = z.preprocess(
  (raw) => {
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const obj = raw as Record<string, unknown>;
      if (obj.inkwashMode === undefined && obj.deaiMode !== undefined) {
        return { ...obj, inkwashMode: obj.deaiMode };
      }
    }
    return raw;
  },
  z.object({
    policyVersion: z.number().int().min(1).optional(),
    targetLevel: TargetLevelSchema.default('all-green'),
    inkwashMode: InkwashModeSchema.default('engine-auto'),
    maxLlmAttempts: z.number().int().min(1).max(5).default(2),
    skipThresholdSegment: z.number().min(0).max(1).default(0.08),
    skipThresholdWindowMax: z.number().min(0).max(1).default(0.18),
    targetWindowPassRate: z.number().min(0).max(1).default(1.0),
    chunkChars: z.number().int().min(400).max(2200).default(650),
    temperature: z.number().min(0).max(1.2).default(0.78),
    topP: z.number().min(0.1).max(1.0).default(0.92),
    minP: z.number().min(0).max(0.5).default(0.01),
    repetitionPenalty: z.number().min(1.0).max(1.3).default(1.04),
    pass1BestOf: z.number().int().min(1).max(4).default(3),
    fidelityMode: z.enum(['preserve', 'reconstruct']).default('preserve'),
    lora2GateMode: z.enum(['audit_only', 'soft', 'hard']).default('soft'),
    surgicalSecondPass: z.boolean().default(true),
    surgicalThreshold: z.number().min(0.05).max(0.95).default(0.35),
    surgicalTemperature: z.number().min(0).max(1.2).default(0.78),
    surgicalMaxRounds: z.number().int().min(1).max(5).default(4),
    surgicalBestOf: z.number().int().min(1).max(4).default(4),
    surgicalMaxBlocks: z.number().int().min(1).max(30).default(16),
    maxElapsedSec: z.number().int().min(30).max(540).default(300),
    coalesceMicroParagraphs: z.boolean().default(false),
    rejectIneffectiveRewrite: z.boolean().default(true),
    prevContextChars: z.number().int().min(0).max(1000).default(180),
    maxLengthDriftRatio: z.number().min(0.05).max(1.0).default(0.35),
  }),
);
export type InkwashPolicyConfig = z.infer<typeof InkwashPolicyConfigSchema>;
