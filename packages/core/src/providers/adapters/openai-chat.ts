import { openAiParameters } from '../parameters.js';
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
  type LlmToolCall,
  type LlmToolSpec,
} from '../types.js';

function toOpenAiMessages(messages: LlmMessage[]): Array<Record<string, unknown>> {
  return messages.map((msg) => {
    if (msg.role === 'tool') {
      return {
        role: 'tool',
        tool_call_id: msg.toolCallId ?? 'call_unknown',
        content: msg.content,
      };
    }
    if (msg.role === 'assistant' && msg.toolCalls?.length) {
      return {
        role: 'assistant',
        content: msg.content || null,
        tool_calls: msg.toolCalls.map((call) => ({
          id: call.id,
          type: 'function',
          function: {
            name: call.name,
            arguments: call.argumentsJson,
          },
        })),
      };
    }
    return {
      role: msg.role,
      content: msg.content,
    };
  });
}

function toOpenAiTools(tools?: LlmToolSpec[]): Array<Record<string, unknown>> | undefined {
  if (!tools?.length) return undefined;
  return tools.map((t) => ({
    type: 'function',
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    },
  }));
}

interface OpenAiChatStreamChunk {
  error?: { message?: string };
  choices?: Array<{
    delta?: {
      content?: string | null;
      reasoning_content?: string | null;
      reasoning?: string | null;
      tool_calls?: Array<{
        index?: number;
        id?: string;
        function?: {
          name?: string;
          arguments?: string;
        };
      }>;
    };
    finish_reason?: string | null;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
  };
}

function arePendingCallsCompleteJson(
  calls: Map<number, { id: string; name: string; args: string }>,
): boolean {
  for (const call of calls.values()) {
    if (!call.name.trim()) return false;
    const raw = call.args.trim();
    if (!raw) continue;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return false;
      }
    } catch {
      return false;
    }
  }
  return true;
}

export async function* streamOpenAiChat(req: LlmStreamRequest): AsyncGenerator<LlmStreamEvent> {
  const { profile, messages, tools, signal } = req;
  const extraSecrets = collectProfileSecrets(profile);
  const baseUrl = normalizeBaseUrl(profile.baseUrl);
  const endpoint = baseUrl.endsWith('/chat/completions') ? baseUrl : `${baseUrl}/chat/completions`;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
  };
  if (profile.apiKey.trim()) {
    headers.Authorization = `Bearer ${profile.apiKey.trim()}`;
  }
  applyCustomHeaders(headers, profile);

  const body: Record<string, unknown> = {
    ...(profile.parameters.extraBody ?? {}),
    model: profile.model,
    messages: toOpenAiMessages(messages),
    stream: true,
    stream_options: { include_usage: true },
    ...openAiParameters(profile, 'chat'),
  };
  if (profile.parameters.reasoningEffort !== undefined) {
    body.reasoning_effort = profile.parameters.reasoningEffort;
  }
  const formattedTools = profile.supportsTools ? toOpenAiTools(tools) : undefined;
  if (formattedTools) {
    body.tools = formattedTools;
    body.tool_choice = 'auto';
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
      `无法连接模型端点（可能是网络不通或目标接口未开启浏览器 CORS）：${redactSecret(msg, profile.apiKey, extraSecrets)}`,
      'CORS_OR_NETWORK',
    );
  }

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw mapHttpError(response.status, errText, profile.apiKey, extraSecrets);
  }
  if (!response.body) {
    throw new ProviderError('模型响应体为空', 'INVALID_RESPONSE');
  }

  const pendingCalls = new Map<number, { id: string; name: string; args: string }>();
  let finishReason: string | undefined;
  let receivedDoneMarker = false;

  for await (const frame of iterateSseFrames(response.body, signal)) {
    if (frame.data === '[DONE]') {
      receivedDoneMarker = true;
      break;
    }
    let parsed: OpenAiChatStreamChunk;
    try {
      parsed = JSON.parse(frame.data) as OpenAiChatStreamChunk;
    } catch {
      throw new ProviderError('Chat 响应包含无效 JSON', 'INVALID_RESPONSE');
    }
    if (parsed.error) {
      throw new ProviderError(
        redactSecret(parsed.error.message ?? 'Chat 流内错误', profile.apiKey, extraSecrets),
        'SERVER_ERROR',
      );
    }

    if (parsed.usage) {
      yield {
        type: 'usage',
        usage: {
          inputTokens: parsed.usage.prompt_tokens,
          outputTokens: parsed.usage.completion_tokens,
        },
      };
    }

    const choice = parsed.choices?.[0];
    if (!choice) continue;
    if (choice.finish_reason) {
      finishReason = choice.finish_reason;
    }

    const delta = choice.delta;
    if (!delta) continue;

    const reasoning = delta.reasoning_content ?? delta.reasoning;
    if (reasoning) {
      yield { type: 'reasoning_delta', delta: reasoning };
    }
    if (delta.content) {
      yield { type: 'text_delta', delta: delta.content };
    }

    if (delta.tool_calls) {
      for (const tc of delta.tool_calls) {
        const idx = tc.index ?? 0;
        const existing = pendingCalls.get(idx) ?? {
          id: tc.id ?? `call_${idx}_${Date.now()}`,
          name: '',
          args: '',
        };
        if (tc.id) existing.id = tc.id;
        if (tc.function?.name) existing.name += tc.function.name;
        if (tc.function?.arguments) existing.args += tc.function.arguments;
        pendingCalls.set(idx, existing);
      }
    }
  }

  if (signal?.aborted) throw new ProviderError('请求已取消', 'ABORTED');
  const complete =
    pendingCalls.size > 0
      ? finishReason === 'tool_calls' ||
        finishReason === 'function_call' ||
        (finishReason === 'stop' && arePendingCallsCompleteJson(pendingCalls))
      : finishReason === 'stop' || (finishReason === undefined && receivedDoneMarker);
  if (!complete) {
    throw new ProviderError(
      `Chat 响应未正常完成（${finishReason ?? '缺少 finish_reason'}）`,
      'INVALID_RESPONSE',
    );
  }

  for (const [, call] of [...pendingCalls.entries()].sort((a, b) => a[0] - b[0])) {
    if (!call.name) continue;
    const finalized: LlmToolCall = {
      id: call.id,
      name: call.name,
      argumentsJson: call.args || '{}',
    };
    yield { type: 'tool_call', call: finalized };
  }

  yield { type: 'done', finishReason };
}
