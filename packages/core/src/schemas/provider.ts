import { z } from 'zod';
import { HttpUrlWithoutCredsSchema } from './billing.js';

export const WireFormatSchema = z.enum([
  'openai-chat',
  'openai-responses',
  'anthropic-messages',
  'google-gemini',
  'prompt-fallback',
]);
export type WireFormat = z.infer<typeof WireFormatSchema>;

export const KeyStorageModeSchema = z.enum(['session', 'local']);
export type KeyStorageMode = z.infer<typeof KeyStorageModeSchema>;

export const CustomHeaderSchema = z.object({
  name: z.string().trim().min(1).max(64),
  value: z.string().max(512),
});
export type CustomHeader = z.infer<typeof CustomHeaderSchema>;

export const DEFAULT_MAX_TOKENS = 65536;
export const MAX_TOKENS_LIMIT = 1000000;

export const ModelParametersSchema = z.object({
  temperature: z.number().min(0).max(2).default(0.7),
  topP: z.number().min(0.05).max(1).optional(),
  maxTokens: z.number().int().min(256).max(MAX_TOKENS_LIMIT).default(DEFAULT_MAX_TOKENS),
  reasoningEffort: z.enum(['none', 'low', 'medium', 'high']).optional(),
  thinkingBudget: z.number().int().min(0).max(32768).optional(),
  sendSamplingParameters: z.boolean().optional(),
  maxTokensParameter: z.enum(['max_tokens', 'max_completion_tokens']).optional(),
  extraBody: z.record(z.string(), z.unknown()).optional(),
});
export type ModelParameters = z.infer<typeof ModelParametersSchema>;

export const ModelDescriptorSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  contextWindow: z.number().int().positive().optional(),
  supportsTools: z.boolean().default(true),
  supportsReasoning: z.boolean().default(false),
  supportsStreaming: z.boolean().default(true),
});
export type ModelDescriptor = z.infer<typeof ModelDescriptorSchema>;

export const ProviderProfileSchema = z.object({
  id: z.string().min(1),
  presetId: z.string().min(1),
  name: z.string().min(1).max(80),
  wireFormat: WireFormatSchema,
  baseUrl: HttpUrlWithoutCredsSchema,
  apiKey: z.string().default(''),
  keyStorage: KeyStorageModeSchema.default('session'),
  model: z.string().default(''),
  availableModels: z.array(ModelDescriptorSchema).default([]),
  customHeaders: z.array(CustomHeaderSchema).default([]),
  anthropicDirectBrowserAccess: z.boolean().default(true),
  supportsTools: z.boolean().default(true),
  parameters: ModelParametersSchema.default({
    temperature: 0.7,
    maxTokens: DEFAULT_MAX_TOKENS,
  }),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ProviderProfile = z.infer<typeof ProviderProfileSchema>;

/** Redacted version safe for export/logs (never includes API keys or sensitive headers) */
export const RedactedProviderProfileSchema = ProviderProfileSchema.omit({
  apiKey: true,
  customHeaders: true,
});
export type RedactedProviderProfile = z.infer<typeof RedactedProviderProfileSchema>;

export interface ProviderPreset {
  id: string;
  name: string;
  category: 'proxy' | 'global' | 'china' | 'local' | 'custom';
  description: string;
  defaultWireFormat: WireFormat;
  supportedWireFormats: WireFormat[];
  defaultBaseUrl: string;
  modelsPath?: string;
  defaultModels: ModelDescriptor[];
  corsHint?: string;
}
