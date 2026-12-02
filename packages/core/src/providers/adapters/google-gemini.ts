import { iterateSseFrames } from '../sse.js';
import {
  applyCustomHeaders,
  collectProfileSecrets,
  mapHttpError,
  normalizeBaseUrl,
  ProviderError,
  redactSecret,
  type LlmMessage,
  type LlmStreamEvent,
  type LlmStreamRequest,
  type LlmToolSpec,
} from '../types.js';

function sanitizeGeminiSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(schema)) {
    if (k === 'additionalProperties' || k === '$schema') continue;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      out[k] = sanitizeGeminiSchema(v as Record<string, unknown>);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function toGeminiContents(messages: LlmMessage[]): {
  systemInstruction?: { parts: Array<{ text: string }> };
  contents: Array<{ role: 'user' | 'model'; parts: Array<Record<string, unknown>> }>;
} {
  const systemParts: string[] = [];
  const contents: Array<{ role: 'user' | 'model'; parts: Array<Record<string, unknown>> }> = [];

  for (const msg of messages) {
    if (msg.role === 'system') {
      systemParts.push(msg.content);
      continue;
    }
    if (msg.role === 'user') {
      contents.push({ role: 'user', parts: [{ text: msg.content }] });
      continue;
    }
    if (msg.role === 'assistant') {
      if (
        msg.providerContent?.wireFormat === 'google-gemini' &&
        msg.providerContent.blocks.length
      ) {
        contents.push({ role: 'model', parts: msg.providerContent.blocks });
        continue;
      }
      const parts: Array<Record<string, unknown>> = [];
      if (msg.content) parts.push({ text: msg.content });
      if (msg.toolCalls?.length) {
        for (const call of msg.toolCalls) {
          let argsObj: Record<string, unknown> = {};
          try {
            argsObj = JSON.parse(call.argumentsJson) as Record<string, unknown>;
          } catch {
            argsObj = {};
          }
          parts.push({ functionCall: { name: call.name, args: argsObj } });
        }
      }
      if (parts.length) {
        contents.push({ role: 'model', parts });
      }
      continue;
    }
    if (msg.role === 'tool') {
      let responseObj: Record<string, unknown>;
      try {
        const parsed = JSON.parse(msg.content) as unknown;
        responseObj =
          parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : { result: parsed };
      } catch {
        responseObj = { result: msg.content };
      }
      const part = {
        functionResponse: {
          name: msg.toolName ?? 'tool',
          response: responseObj,
        },
      };
      const prev = contents[contents.length - 1];
      if (prev && prev.role === 'user' && prev.parts.some((p) => 'functionResponse' in p)) {
        prev.parts.push(part);
      } else {
        contents.push({ role: 'user', parts: [part] });
      }
    }
  }

  return {
    ...(systemParts.length
      ? { systemInstruction: { parts: [{ text: systemParts.join('\n\n') }] } }
      : {}),
    contents,
  };
}

function toGeminiTools(tools?: LlmToolSpec[]): Array<Record<string, unknown>> | undefined {
  if (!tools?.length) return undefined;
  return [
    {
      functionDeclarations: tools.map((t) => ({
        name: t.name,
        description: t.description,
        parameters: sanitizeGeminiSchema(t.parameters),
      })),
    },
  ];
}

interface GeminiStreamChunk {
  error?: { message?: string };
  promptFeedback?: { blockReason?: string };
  candidates?: Array<{
    content?: {
      parts?: Array<{
        text?: string;
        thought?: boolean;
        thoughtSignature?: string;
        functionCall?: {
          name: string;
          args?: Record<string, unknown>;
        };
      }>;
    };
    finishReason?: string;
  }>;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
  };
}

export async function* streamGoogleGemini(req: LlmStreamRequest): AsyncGenerator<LlmStreamEvent> {
  const { profile, messages, tools, signal } = req;
  const extraSecrets = collectProfileSecrets(profile);
  const baseUrl = normalizeBaseUrl(profile.baseUrl);
  const rawModelId = profile.model.trim().replace(/^models\//, '');
  if (
    !rawModelId ||
    rawModelId === '.' ||
    rawModelId === '..' ||
    rawModelId.includes('..') ||
    /[/\\?#\r\n]/u.test(rawModelId)
  ) {
    throw new ProviderError('无效的 Gemini 模型名称', 'BAD_REQUEST');
  }
  const modelPath = `models/${encodeURIComponent(rawModelId)}`;
  const apiPrefix =
    baseUrl.endsWith('/v1beta') || baseUrl.endsWith('/v1') ? baseUrl : `${baseUrl}/v1beta`;
  const endpoint = `${apiPrefix}/${modelPath}:streamGenerateContent?alt=sse`;

  // Security: pass Gemini API key in header instead of URL query string so it never leaks into logs/referrers.
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
  };
  if (profile.apiKey.trim()) {
    headers['x-goog-api-key'] = profile.apiKey.trim();
  }
  applyCustomHeaders(headers, profile);

  const { systemInstruction, contents } = toGeminiContents(messages);
  const generationConfig: Record<string, unknown> = {
    temperature: profile.parameters.temperature,
    maxOutputTokens: profile.parameters.maxTokens,
  };
  if (profile.parameters.topP !== undefined) {
    generationConfig.topP = profile.parameters.topP;
  }
  if (profile.parameters.thinkingBudget !== undefined && profile.parameters.thinkingBudget > 0) {
    generationConfig.thinkingConfig = {
      thinkingBudget: profile.parameters.thinkingBudget,
      includeThoughts: true,
    };
  }

  const body: Record<string, unknown> = {
    contents,
    generationConfig,
  };
  if (systemInstruction) {
    body.systemInstruction = systemInstruction;
  }
  const formattedTools = profile.supportsTools ? toGeminiTools(tools) : undefined;
  if (formattedTools) {
    body.tools = formattedTools;
  }

  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if (signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
      throw new ProviderError('请求已取消', 'ABORTED');
    }
    const msg = err instanceof Error ? err.message : String(err);
    throw new ProviderError(
      `无法连接 Gemini API 端点（请检查网络与 CORS 配置）：${redactSecret(msg, profile.apiKey, extraSecrets)}`,
      'CORS_OR_NETWORK',
    );
  }

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw mapHttpError(response.status, errText, profile.apiKey, extraSecrets);
  }
  if (!response.body) {
    throw new ProviderError('Gemini 响应体为空', 'INVALID_RESPONSE');
  }

  let callSeq = 0;
  const pendingCalls: Array<{ id: string; name: string; argumentsJson: string }> = [];
  const rawParts: Array<Record<string, unknown>> = [];
  let hasOpaqueParts = false;
  let finishReason: string | undefined;

  for await (const frame of iterateSseFrames(response.body, signal)) {
    let chunk: GeminiStreamChunk;
    try {
      chunk = JSON.parse(frame.data) as GeminiStreamChunk;
    } catch {
      throw new ProviderError('Gemini 响应包含无效 JSON', 'INVALID_RESPONSE');
    }
    if (chunk.error || chunk.promptFeedback?.blockReason) {
      throw new ProviderError(
        redactSecret(
          chunk.error?.message ?? `Gemini 拒绝生成（${chunk.promptFeedback?.blockReason}）`,
          profile.apiKey,
          extraSecrets,
        ),
        'INVALID_RESPONSE',
      );
    }

    if (chunk.usageMetadata) {
      yield {
        type: 'usage',
        usage: {
          inputTokens: chunk.usageMetadata.promptTokenCount,
          outputTokens: chunk.usageMetadata.candidatesTokenCount,
        },
      };
    }

    const cand = chunk.candidates?.[0];
    if (!cand) continue;
    if (cand.finishReason) {
      finishReason = cand.finishReason;
    }

    for (const part of cand.content?.parts ?? []) {
      if (part.thoughtSignature || part.thought || part.functionCall) {
        hasOpaqueParts = true;
      }
      if (part.text !== undefined && !part.thoughtSignature && !part.functionCall) {
        const last = rawParts[rawParts.length - 1];
        if (
          last &&
          typeof last.text === 'string' &&
          Boolean(last.thought) === Boolean(part.thought) &&
          !('thoughtSignature' in last) &&
          !('functionCall' in last)
        ) {
          last.text += part.text;
        } else {
          rawParts.push({ ...part });
        }
      } else {
        rawParts.push({ ...part });
      }
      if (part.text) {
        if (part.thought) {
          yield { type: 'reasoning_delta', delta: part.text };
        } else {
          yield { type: 'text_delta', delta: part.text };
        }
      }
      if (part.functionCall?.name) {
        callSeq += 1;
        pendingCalls.push({
          id: `gemini_call_${callSeq}_${Date.now()}`,
          name: part.functionCall.name,
          argumentsJson: JSON.stringify(part.functionCall.args ?? {}),
        });
      }
    }
  }

  if (signal?.aborted) throw new ProviderError('请求已取消', 'ABORTED');
  if (finishReason !== 'STOP') {
    throw new ProviderError(
      `Gemini 响应未正常完成（${finishReason ?? '缺少 finishReason'}）`,
      'INVALID_RESPONSE',
    );
  }
  if (hasOpaqueParts && rawParts.length > 0) {
    yield {
      type: 'provider_content',
      content: { wireFormat: 'google-gemini', blocks: rawParts },
    };
  }
  for (const call of pendingCalls) yield { type: 'tool_call', call };
  yield { type: 'done', finishReason };
}
