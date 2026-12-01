import type { ProviderProfile } from '../schemas/provider.js';

/** Model defaults may be overridden for OpenAI-compatible proxies with different capabilities. */
export function openAiParameters(
  profile: ProviderProfile,
  format: 'chat' | 'responses',
): Record<string, unknown> {
  const reasoningModel = /^(?:o[1345](?:-|$)|gpt-[5-9](?:[.-]|$))/i.test(
    profile.model.split('/').pop() ?? profile.model,
  );
  const params = profile.parameters;
  const body: Record<string, unknown> = {};
  const tokenKey =
    format === 'responses'
      ? 'max_output_tokens'
      : (params.maxTokensParameter ?? (reasoningModel ? 'max_completion_tokens' : 'max_tokens'));
  body[tokenKey] = params.maxTokens;
  if (params.sendSamplingParameters ?? !reasoningModel) {
    body.temperature = params.temperature;
    if (params.topP !== undefined) body.top_p = params.topP;
  }
  return body;
}
