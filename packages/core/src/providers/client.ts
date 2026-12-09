import type { ModelDescriptor, ProviderProfile } from '../schemas/provider.js';
import { streamAnthropicMessages } from './adapters/anthropic-messages.js';
import { streamGoogleGemini } from './adapters/google-gemini.js';
import { streamOpenAiChat } from './adapters/openai-chat.js';
import { streamOpenAiResponses } from './adapters/openai-responses.js';
import { streamPromptFallback } from './adapters/prompt-fallback.js';
import {
  applyCustomHeaders,
  collectProfileSecrets,
  mapHttpError,
  normalizeBaseUrl,
  ProviderError,
  redactSecret,
  type LlmStreamEvent,
  type LlmStreamRequest,
} from './types.js';

async function* rejectedStream(err: ProviderError): AsyncGenerator<LlmStreamEvent> {
  await Promise.reject(err);
  yield* [];
}

export type WireAdapterFn = (req: LlmStreamRequest) => AsyncGenerator<LlmStreamEvent>;

const wireAdapters = new Map<string, WireAdapterFn>([
  ['openai-chat', streamOpenAiChat],
  ['openai-responses', streamOpenAiResponses],
  ['anthropic-messages', streamAnthropicMessages],
  ['google-gemini', streamGoogleGemini],
  ['prompt-fallback', streamPromptFallback],
]);

/** Register or override a wire-format adapter horizontally without modifying core client code. */
export function registerWireAdapter(wireFormat: string, adapter: WireAdapterFn): void {
  wireAdapters.set(wireFormat, adapter);
}

export function getWireAdapter(wireFormat: string): WireAdapterFn | undefined {
  return wireAdapters.get(wireFormat);
}

export function streamLlmCompletion(req: LlmStreamRequest): AsyncGenerator<LlmStreamEvent> {
  if (!req.profile.model.trim()) {
    return rejectedStream(new ProviderError('请先填写模型名称', 'BAD_REQUEST'));
  }
  const adapter = wireAdapters.get(req.profile.wireFormat);
  if (!adapter) {
    return rejectedStream(
      new ProviderError(`不支持的协议格式：${req.profile.wireFormat}`, 'BAD_REQUEST'),
    );
  }
  return adapter(req);
}

interface RawModelsListResponse {
  data?: Array<{ id?: string; name?: string }>;
  models?: Array<{ name?: string; displayName?: string }>;
}

/**
 * Fetches live model catalog from the user's configured provider endpoint (OpenAI,
 * OpenRouter, Gemini, DeepSeek, Ollama, or custom OpenAI-compatible proxy) directly from the browser.
 */
export async function fetchProviderModels(
  profile: ProviderProfile,
  signal?: AbortSignal,
): Promise<ModelDescriptor[]> {
  const baseUrl = normalizeBaseUrl(profile.baseUrl);
  const headers: Record<string, string> = { Accept: 'application/json' };
  let endpoint: string;

  if (profile.wireFormat === 'google-gemini') {
    const apiPrefix =
      baseUrl.endsWith('/v1beta') || baseUrl.endsWith('/v1') ? baseUrl : `${baseUrl}/v1beta`;
    endpoint = `${apiPrefix}/models`;
    if (profile.apiKey.trim()) {
      headers['x-goog-api-key'] = profile.apiKey.trim();
    }
  } else if (profile.wireFormat === 'anthropic-messages') {
    const apiPrefix = baseUrl.endsWith('/v1') ? baseUrl : `${baseUrl}/v1`;
    endpoint = `${apiPrefix}/models`;
    if (profile.apiKey.trim()) {
      headers['x-api-key'] = profile.apiKey.trim();
    }
    headers['anthropic-version'] = '2023-06-01';
    if (profile.anthropicDirectBrowserAccess) {
      headers['anthropic-dangerous-direct-browser-access'] = 'true';
    }
  } else {
    endpoint = baseUrl.endsWith('/models') ? baseUrl : `${baseUrl}/models`;
    if (profile.apiKey.trim()) {
      headers.Authorization = `Bearer ${profile.apiKey.trim()}`;
    }
  }
  applyCustomHeaders(headers, profile);

  const extraSecrets = collectProfileSecrets(profile);
  let response: Response;
  try {
    response = await fetch(endpoint, { method: 'GET', headers, signal });
  } catch (err) {
    if (signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
      throw new ProviderError('请求已取消', 'ABORTED');
    }
    const msg = err instanceof Error ? err.message : String(err);
    throw new ProviderError(
      `拉取模型列表失败（网络或 CORS 拦截）：${redactSecret(msg, profile.apiKey, extraSecrets)}`,
      'CORS_OR_NETWORK',
    );
  }

  let responseText: string;
  try {
    responseText = await response.text();
  } catch (err) {
    if (signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
      throw new ProviderError('请求已取消', 'ABORTED');
    }
    if (response.ok) throw err;
    responseText = '';
  }
  if (signal?.aborted) throw new ProviderError('请求已取消', 'ABORTED');
  if (!response.ok) {
    throw mapHttpError(response.status, responseText, profile.apiKey, extraSecrets);
  }

  let json: RawModelsListResponse;
  try {
    json = JSON.parse(responseText) as RawModelsListResponse;
  } catch {
    throw new ProviderError(
      '模型列表响应不是合法 JSON，请检查 Base URL 是否指向正确的 API 端点',
      'INVALID_RESPONSE',
      response.status,
    );
  }
  const list: ModelDescriptor[] = [];
  const seen = new Set<string>();

  for (const item of json.data ?? []) {
    const id = item.id?.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    list.push({
      id,
      label: item.name?.trim() || id,
      supportsTools: profile.wireFormat !== 'prompt-fallback',
      supportsReasoning:
        /reasoner|o[1345]|r1|thinking|opus|sonnet-4|gemini-(?:2\.5|3)|gpt-[5-9]|glm-[45]|kimi-k2/i.test(
          id,
        ),
      supportsStreaming: true,
    });
  }

  for (const item of json.models ?? []) {
    const rawId = item.name?.trim().replace(/^models\//, '');
    if (!rawId || seen.has(rawId)) continue;
    seen.add(rawId);
    list.push({
      id: rawId,
      label: item.displayName?.trim() || rawId,
      supportsTools: true,
      supportsReasoning: /(?:2\.5|3\.|thinking|pro)/i.test(rawId),
      supportsStreaming: true,
    });
  }

  return list.sort((a, b) => a.id.localeCompare(b.id));
}

export async function testProviderConnection(
  profile: ProviderProfile,
  signal?: AbortSignal,
): Promise<{ ok: boolean; latencyMs: number; sample: string }> {
  const t0 = performance.now();
  let sample = '';
  for await (const ev of streamLlmCompletion({
    profile: {
      ...profile,
      supportsTools: false,
      parameters: { ...profile.parameters, maxTokens: 1024, temperature: 0, thinkingBudget: 0 },
    },
    messages: [{ role: 'user', content: 'Reply with OK only.' }],
    signal,
  })) {
    if (ev.type === 'text_delta') {
      sample += ev.delta;
    }
  }
  if (!sample.trim()) {
    throw new ProviderError(
      '供应商已结束响应，但没有返回可见文本，连接测试未通过',
      'INVALID_RESPONSE',
    );
  }
  return {
    ok: true,
    latencyMs: Math.round(performance.now() - t0),
    sample: sample.trim().slice(0, 120),
  };
}
