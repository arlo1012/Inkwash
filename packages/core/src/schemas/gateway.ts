import { z } from 'zod';
import { AuthProviderIdSchema } from './auth.js';
import {
  CreditsSummarySchema,
  ModelHealthLockStateSchema,
  ModelIdSchema,
  PublicModelInfoSchema,
  TokenSourceSchema,
} from './billing.js';
import { RawFidelityAuditSchema, RawScanResponseSchema } from './scan.js';

export const GatewayScanRequestSchema = z.object({
  text: z.string().min(10).max(30000),
  include_windows: z.boolean().default(true),
  include_paragraphs: z.boolean().default(true),
  window_chars: z.number().int().min(120).max(600).default(265),
  top_k_paragraphs: z.number().int().min(1).max(30).default(12),
  temp: z.number().min(0.1).max(2.0).default(0.9),
  modelId: ModelIdSchema.optional(),
});
export type GatewayScanRequest = z.infer<typeof GatewayScanRequestSchema>;

export const GatewayRewriteJobRequestSchema = z.object({
  text: z.string().min(10).max(30000),
  prev_context: z.string().max(1000).default(''),
  chunk_chars: z.number().int().min(400).max(2200).default(650),
  temperature: z.number().min(0).max(1.2).default(0.78),
  top_p: z.number().min(0.1).max(1.0).default(0.92),
  min_p: z.number().min(0).max(0.5).default(0.01),
  repetition_penalty: z.number().min(1.0).max(1.3).default(1.04),
  pass1_best_of: z.number().int().min(1).max(4).default(3),
  pass2_mode: z.enum(['sliding', 'prefix_lock']).default('sliding'),
  fidelity_mode: z.enum(['preserve', 'reconstruct']).default('preserve'),
  lora2_gate_mode: z.enum(['audit_only', 'soft', 'hard']).default('soft'),
  locked_facts: z.array(z.string().min(1).max(32)).max(32).optional(),
  register_hint: z.string().max(200).optional(),
  advisory_notes: z.string().max(1200).optional(),
  surgical_second_pass: z.boolean().default(true),
  surgical_threshold: z.number().min(0.05).max(0.95).default(0.35),
  surgical_temperature: z.number().min(0).max(1.2).default(0.78),
  surgical_max_rounds: z.number().int().min(1).max(5).default(4),
  surgical_best_of: z.number().int().min(1).max(4).default(4),
  surgical_max_blocks: z.number().int().min(1).max(30).default(16),
  surgical_sliding_window: z.boolean().default(true),
  max_elapsed_sec: z.number().int().min(30).max(540).default(300),
  coalesce_micro_paragraphs: z.boolean().default(false),
  return_jev_scores: z.boolean().default(true),
  preserve_frontmatter: z.boolean().default(false),
  modelId: ModelIdSchema.optional(),
});
export type GatewayRewriteJobRequest = z.infer<typeof GatewayRewriteJobRequestSchema>;

export const RawRewriteResponseSchema = z.object({
  rewritten_text: z.string(),
  n_chunks: z.number().int().optional(),
  pass1_retried_chunks: z.number().int().optional(),
  surgical_patched_blocks: z.number().int().optional(),
  surgical_total_blocks: z.number().int().optional(),
  surgical_rounds_used: z.number().int().optional(),
  surgical_sliding_window: z.boolean().optional(),
  surgical_structural_patches: z.number().int().optional(),
  surgical_budget_stopped: z.boolean().optional(),
  char_similarity: z.number().optional(),
  elapsed_sec: z.number().optional(),
  jev_before: RawScanResponseSchema.nullable().optional(),
  jev_after: RawScanResponseSchema.nullable().optional(),
  fidelity_audit: RawFidelityAuditSchema.nullable().optional(),
});
export type RawRewriteResponse = z.infer<typeof RawRewriteResponseSchema>;

export const GatewaySurgicalRequestSchema = z.object({
  text: z.string().min(10).max(4000),
  prev_context: z.string().max(1000).default(''),
  next_context: z.string().max(1000).optional(),
  repair_notes: z.string().max(800).optional(),
  advisory_notes: z.string().max(1200).optional(),
  source_reference: z.string().max(4000).optional(),
  temperature: z.number().min(0).max(1.2).default(0.78),
  top_p: z.number().min(0.1).max(1.0).default(0.92),
  min_p: z.number().min(0).max(0.5).default(0.01),
  repetition_penalty: z.number().min(1.0).max(1.3).default(1.04),
  best_of: z.number().int().min(1).max(4).default(4),
  aggressive: z.boolean().default(true),
  return_jev_scores: z.boolean().default(true),
  modelId: ModelIdSchema.optional(),
});
export type GatewaySurgicalRequest = z.infer<typeof GatewaySurgicalRequestSchema>;

export const GatewaySurgicalBatchRequestSchema = z.object({
  items: z
    .array(
      z.object({
        text: z.string().min(10).max(4000),
        prev_context: z.string().max(1000).default(''),
        next_context: z.string().max(1000).optional(),
        repair_notes: z.string().max(800).optional(),
        advisory_notes: z.string().max(1200).optional(),
        source_reference: z.string().max(4000).optional(),
      }),
    )
    .min(1)
    .max(12),
  temperature: z.number().min(0).max(1.2).default(0.78),
  top_p: z.number().min(0.1).max(1.0).default(0.92),
  min_p: z.number().min(0).max(0.5).default(0.01),
  repetition_penalty: z.number().min(1.0).max(1.3).default(1.04),
  best_of: z.number().int().min(1).max(4).default(4),
  aggressive: z.boolean().default(true),
  return_jev_scores: z.boolean().default(true),
  modelId: ModelIdSchema.optional(),
});
export type GatewaySurgicalBatchRequest = z.infer<typeof GatewaySurgicalBatchRequestSchema>;

export const SurgicalProbeScoresSchema = z.object({
  core: z.number().nullable().optional(),
  front: z.number().nullable().optional(),
  back: z.number().nullable().optional(),
});
export type SurgicalProbeScores = z.infer<typeof SurgicalProbeScoresSchema>;

export const RawSurgicalBatchResponseSchema = z.object({
  results: z.array(
    z.object({
      index: z.number().int(),
      rewritten_text: z.string(),
      char_similarity: z.number().nullable().optional(),
      jev_before_ai: z.number().nullable().optional(),
      jev_after_ai: z.number().nullable().optional(),
      jev_before_sp: z.number().nullable().optional(),
      jev_after_sp: z.number().nullable().optional(),
      probe_before: SurgicalProbeScoresSchema.nullable().optional(),
      probe_after: SurgicalProbeScoresSchema.nullable().optional(),
      probe_decision: z.string().nullable().optional(),
      changed: z.boolean().optional(),
    }),
  ),
  count: z.number().int(),
  elapsed_sec: z.number().optional(),
});
export type RawSurgicalBatchResponse = z.infer<typeof RawSurgicalBatchResponseSchema>;

export const RewriteJobStateSchema = z.object({
  jobId: z.string(),
  status: z.enum(['queued', 'running', 'completed', 'failed', 'cancelled']),
  queuePosition: z.number().int().min(0).default(0),
  createdAt: z.string(),
  startedAt: z.string().nullable().default(null),
  finishedAt: z.string().nullable().default(null),
  elapsedMs: z.number().int().default(0),
  error: z.string().nullable().default(null),
  errorCode: z.string().nullable().default(null),
  result: RawRewriteResponseSchema.nullable().default(null),
  modelId: z.string().optional(),
  creditsCharged: z.number().int().min(0).optional(),
  inputTokens: z.number().int().min(0).optional(),
  outputTokens: z.number().int().min(0).optional(),
  tokenSource: TokenSourceSchema.optional(),
});
export type RewriteJobState = z.infer<typeof RewriteJobStateSchema>;

export const GatewayHealthServiceMetaSchema = z.object({
  version: z.string().optional(),
  runName: z.string().optional(),
  rewriter: z.string().optional(),
  detector: z.string().optional(),
  dpoAdapterMounted: z.boolean().optional(),
  dpoAdapterName: z.string().optional(),
});
export type GatewayHealthServiceMeta = z.infer<typeof GatewayHealthServiceMetaSchema>;

export const GatewayHealthResponseSchema = z.object({
  ok: z.boolean(),
  status: z.enum(['ready', 'initializing']).default('ready'),
  configured: z.boolean().default(false),
  state: ModelHealthLockStateSchema.optional(),
  retryAfterMs: z.number().int().min(0).optional(),
  warmExpiresAt: z.string().nullable().optional(),
  cached: z.boolean().optional(),
  service: GatewayHealthServiceMetaSchema.optional(),
});
export type GatewayHealthResponse = z.infer<typeof GatewayHealthResponseSchema>;

export const OAuthProviderDescriptorSchema = z.object({
  id: AuthProviderIdSchema,
  label: z.string(),
  buttonLabel: z.string(),
  icon: z.string().default('oauth'),
  enabled: z.boolean(),
  badge: z.string().optional(),
});
export type OAuthProviderDescriptor = z.infer<typeof OAuthProviderDescriptorSchema>;

export const AuthUserSchema = z.object({
  id: z.string(),
  provider: AuthProviderIdSchema,
  name: z.string(),
  username: z.string().optional(),
  email: z.string().optional(),
  avatarUrl: z.string().optional(),
  trustLevel: z.number().int().optional(),
});
export type AuthUser = z.infer<typeof AuthUserSchema>;

export const PublicTurnstileConfigSchema = z.object({
  enabled: z.boolean().default(false),
  siteKey: z.string().default(''),
  protectLogin: z.boolean().default(true),
  protectCheckin: z.boolean().default(true),
});
export type PublicTurnstileConfig = z.infer<typeof PublicTurnstileConfigSchema>;

export const GatewayCapabilitiesSchema = z.object({
  authRequired: z.boolean(),
  allowRegistration: z.boolean().default(true),
  showLandingPage: z.boolean().default(true),
  passcodeEnabled: z.boolean().default(false),
  oauthProviders: z.array(OAuthProviderDescriptorSchema),
  engineConfigured: z.boolean(),
  user: AuthUserSchema.nullable(),
  isAdmin: z.boolean().default(false),
  canUploadTraces: z.boolean().default(false),
  credits: CreditsSummarySchema.nullable().default(null),
  models: z.array(PublicModelInfoSchema).default([]),
  turnstile: PublicTurnstileConfigSchema.default({
    enabled: false,
    siteKey: '',
    protectLogin: true,
    protectCheckin: true,
  }),
});
export type GatewayCapabilities = z.infer<typeof GatewayCapabilitiesSchema>;
