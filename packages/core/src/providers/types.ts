import type { ProviderProfile } from '../schemas/provider.js';

export interface LlmToolCall {
  id: string;
  name: string;
  argumentsJson: string;
}

export interface LlmProviderContent {
  wireFormat: 'anthropic-messages' | 'google-gemini';
  blocks: Array<Record<string, unknown>>;
}

export interface LlmMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  reasoning?: string;
  providerContent?: LlmProviderContent;
  toolCalls?: LlmToolCall[];
  toolCallId?: string;
  toolName?: string;
}

export interface LlmToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface LlmUsage {
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
  cacheCreationInputTokens?: number;
}

export type LlmStreamEvent =
  | { type: 'text_delta'; delta: string }
  | { type: 'reasoning_delta'; delta: string }
  | { type: 'tool_call'; call: LlmToolCall }
  | { type: 'provider_content'; content: LlmProviderContent }
  | { type: 'usage'; usage: LlmUsage }
  | { type: 'done'; finishReason?: string };

export interface LlmStreamRequest {
  profile: ProviderProfile;
  messages: LlmMessage[];
  tools?: LlmToolSpec[];
  /** Stable session-scoped prompt cache routing key (e.g. OpenAI Responses prompt_cache_key). */
  promptCacheKey?: string;
  signal?: AbortSignal;
}

export type ProviderErrorCode =
  | 'AUTH'
  | 'RATE_LIMIT'
  | 'CORS_OR_NETWORK'
  | 'BAD_REQUEST'
  | 'SERVER_ERROR'
  | 'ABORTED'
  | 'INVALID_RESPONSE';

export class ProviderError extends Error {
  readonly code: ProviderErrorCode;
  readonly status?: number;

  constructor(message: string, code: ProviderErrorCode, status?: number) {
    super(message);
    this.name = 'ProviderError';
    this.code = code;
    this.status = status;
  }
}

const SENSITIVE_HEADER_NAME_RE =
  /authorization|api[-_]?key|token|secret|cookie|credential|passwd|password|bearer|session|signature|^x-goog-api-key$|^x-api-key$/i;

export function isSensitiveCustomHeaderName(name: string): boolean {
  return SENSITIVE_HEADER_NAME_RE.test(name.trim());
}

export function collectProfileSecrets(
  profile: Pick<ProviderProfile, 'apiKey' | 'customHeaders'>,
): string[] {
  const out: string[] = [];
  const apiKey = profile.apiKey.trim();
  if (apiKey) out.push(apiKey);
  for (const h of profile.customHeaders) {
    const val = h.value.trim();
    if (!val) continue;
    if (isSensitiveCustomHeaderName(h.name)) {
      out.push(val);
      const strippedBearer = val.replace(/^Bearer\s+/i, '').trim();
      if (strippedBearer && strippedBearer !== val) {
        out.push(strippedBearer);
      }
    }
  }
  return out;
}

export function redactSecret(
  text: string,
  secret?: string,
  extraSecrets?: readonly string[],
): string {
  let result = text;
  const candidates = [secret, ...(extraSecrets ?? [])];
  for (const item of candidates) {
    const normalizedSecret = item?.trim();
    if (!normalizedSecret) continue;
    result = result.split(normalizedSecret).join('[REDACTED]');
  }
  return result;
}

export function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

const FORBIDDEN_HEADER_NAMES = new Set(['host', 'origin', 'referer', 'cookie', 'content-length']);

export function applyCustomHeaders(
  target: Record<string, string>,
  profile: ProviderProfile,
): Record<string, string> {
  for (const h of profile.customHeaders) {
    const key = h.name.trim();
    if (!key || FORBIDDEN_HEADER_NAMES.has(key.toLowerCase())) continue;
    target[key] = h.value;
  }
  return target;
}

export function mapHttpError(
  status: number,
  body: string,
  secret?: string,
  extraSecrets?: readonly string[],
): ProviderError {
  const safeBody = redactSecret(body, secret, extraSecrets).slice(0, 400);
  if (status === 401 || status === 403) {
    return new ProviderError(
      `模型供应商鉴权失败 (HTTP ${status})：请检查 API Key 或权限设置。${safeBody}`,
      'AUTH',
      status,
    );
  }
  if (status === 429) {
    return new ProviderError(
      `触发供应商限流或配额不足 (HTTP 429)：请稍后重试或切换模型。${safeBody}`,
      'RATE_LIMIT',
      status,
    );
  }
  if (status >= 500) {
    return new ProviderError(
      `供应商服务端异常 (HTTP ${status})：${safeBody}`,
      'SERVER_ERROR',
      status,
    );
  }
  return new ProviderError(`模型请求被拒绝 (HTTP ${status})：${safeBody}`, 'BAD_REQUEST', status);
}
