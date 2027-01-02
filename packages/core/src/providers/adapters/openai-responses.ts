import { openAiParameters } from '../parameters.js';
import { openSseStream } from '../transport.js';
import { iterateSseFrames } from '../sse.js';
import {
  applyCustomHeaders,
  collectProfileSecrets,
  normalizeBaseUrl,
  ProviderError,
  redactSecret,
  type LlmMessage,
  type LlmStreamEvent,
  type LlmStreamRequest,
  type LlmToolSpec,
} from '../types.js';

function toResponsesInput(messages: LlmMessage[]): {
  instructions?: string;
  input: Array<Record<string, unknown>>;
} {
  const systemParts: string[] = [];
  const input: Array<Record<string, unknown>> = [];

  for (const msg of messages) {
    if (msg.role === 'system') {
      systemParts.push(msg.content);
      continue;
    }
    if (msg.role === 'user') {
      input.push({
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: msg.content }],
      });
      continue;
    }
    if (msg.role === 'assistant') {
      if (msg.content) {
        input.push({
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: msg.content }],
        });
      }
      if (msg.toolCalls?.length) {
        for (const call of msg.toolCalls) {
          input.push({
            type: 'function_call',
            call_id: call.id,
            name: call.name,
            arguments: call.argumentsJson,
          });
        }
      }
      continue;
    }
    if (msg.role === 'tool') {
      input.push({
        type: 'function_call_output',
        call_id: msg.toolCallId ?? 'call_unknown',
        output: msg.content,
      });
    }
  }

  return {
    ...(systemParts.length ? { instructions: systemParts.join('\n\n') } : {}),
    input,
  };
}

function toResponsesTools(tools?: LlmToolSpec[]): Array<Record<string, unknown>> | undefined {
  if (!tools?.length) return undefined;
  return tools.map((t) => ({
    type: 'function',
    name: t.name,
    description: t.description,
    parameters: t.parameters,
  }));
}

interface ResponsesEventPayload {
  type?: string;
  delta?: string;
  message?: string;
  error?: { message?: string };
  item_id?: string;
  output_index?: number;
  call_id?: string;
  name?: string;
  arguments?: string;
  item?: {
    id?: string;
    type?: string;
    call_id?: string;
    name?: string;
    arguments?: string;
  };
  response?: {
    status?: string;
    error?: { message?: string };
    usage?: {
      input_tokens?: number;
      output_tokens?: number;
      input_tokens_details?: {
        cached_tokens?: number;
      };
    };
  };
}

export async function* streamOpenAiResponses(
  req: LlmStreamRequest,
): AsyncGenerator<LlmStreamEvent> {
  const { profile, messages, tools, signal } = req;
  const extraSecrets = collectProfileSecrets(profile);
  const baseUrl = normalizeBaseUrl(profile.baseUrl);
  const endpoint = baseUrl.endsWith('/responses') ? baseUrl : `${baseUrl}/responses`;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
  };
  if (profile.apiKey.trim()) {
    headers.Authorization = `Bearer ${profile.apiKey.trim()}`;
  }
  applyCustomHeaders(headers, profile);

  const { instructions, input } = toResponsesInput(messages);
  const body: Record<string, unknown> = {
    ...(profile.parameters.extraBody ?? {}),
    model: profile.model,
    input,
    stream: true,
    ...openAiParameters(profile, 'responses'),
  };
  if (req.promptCacheKey && body.prompt_cache_key === undefined) {
    body.prompt_cache_key = req.promptCacheKey;
  }
  if (instructions) {
    body.instructions = instructions;
  }
  if (profile.parameters.reasoningEffort && profile.parameters.reasoningEffort !== 'none') {
    body.reasoning = { effort: profile.parameters.reasoningEffort, summary: 'auto' };
  }
  const formattedTools = profile.supportsTools ? toResponsesTools(tools) : undefined;
  if (formattedTools) {
    body.tools = formattedTools;
  }

  const streamBody = await openSseStream({
    endpoint,
    headers,
    body,
    profile,
    extraSecrets,
    signal,
    networkErrorPrefix: '无法连接 Responses API 端点（请检查网络与 CORS 配置）',
    emptyBodyMessage: 'Responses API 响应体为空',
  });

  const pendingCalls = new Map<string, { callId: string; name: string; args: string }>();
  const emittedCallIds = new Set<string>();
  const completedCalls: Array<{ id: string; name: string; argumentsJson: string }> = [];
  let completed = false;

  for await (const frame of iterateSseFrames(streamBody, signal)) {
    if (frame.data === '[DONE]') break;
    let payload: ResponsesEventPayload;
    try {
      payload = JSON.parse(frame.data) as ResponsesEventPayload;
    } catch {
      throw new ProviderError('Responses 流包含无效 JSON', 'INVALID_RESPONSE');
    }

    const evType = payload.type ?? frame.event;
    if (evType === 'error' || evType === 'response.failed' || evType === 'response.incomplete') {
      const message =
        payload.response?.error?.message ??
        payload.error?.message ??
        payload.message ??
        `Responses 响应失败（${evType}）`;
      throw new ProviderError(
        redactSecret(message, profile.apiKey, extraSecrets),
        'INVALID_RESPONSE',
      );
    }
    if (evType === 'response.output_text.delta' && payload.delta) {
      yield { type: 'text_delta', delta: payload.delta };
    } else if (
      (evType === 'response.reasoning_summary_text.delta' ||
        evType === 'response.reasoning_text.delta') &&
      payload.delta
    ) {
      yield { type: 'reasoning_delta', delta: payload.delta };
    } else if (evType === 'response.output_item.added' && payload.item?.type === 'function_call') {
      const key = payload.item.id ?? payload.item.call_id ?? String(payload.output_index ?? 0);
      pendingCalls.set(key, {
        callId: payload.item.call_id ?? key,
        name: payload.item.name ?? '',
        args: payload.item.arguments ?? '',
      });
    } else if (evType === 'response.function_call_arguments.delta' && payload.delta) {
      const key = payload.item_id ?? String(payload.output_index ?? 0);
      const entry = pendingCalls.get(key) ?? { callId: key, name: '', args: '' };
      entry.args += payload.delta;
      pendingCalls.set(key, entry);
    } else if (evType === 'response.output_item.done' && payload.item?.type === 'function_call') {
      const key = payload.item.id ?? payload.item.call_id ?? String(payload.output_index ?? 0);
      const prev = pendingCalls.get(key);
      const callId = payload.item.call_id ?? prev?.callId ?? key;
      const name = payload.item.name ?? prev?.name ?? '';
      const argumentsJson = payload.item.arguments ?? prev?.args ?? '{}';
      if (!name) throw new ProviderError('Responses 工具调用缺少名称', 'INVALID_RESPONSE');
      if (!emittedCallIds.has(callId)) {
        emittedCallIds.add(callId);
        completedCalls.push({ id: callId, name, argumentsJson });
      }
      pendingCalls.delete(key);
    } else if (evType === 'response.completed') {
      if (payload.response?.status && payload.response.status !== 'completed') {
        throw new ProviderError('Responses 返回非完成状态', 'INVALID_RESPONSE');
      }
      completed = true;
      if (payload.response?.usage) {
        const cachedInputTokens = payload.response.usage.input_tokens_details?.cached_tokens;
        yield {
          type: 'usage',
          usage: {
            inputTokens: payload.response.usage.input_tokens,
            outputTokens: payload.response.usage.output_tokens,
            ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
          },
        };
      }
      break;
    }
  }

  if (signal?.aborted) throw new ProviderError('请求已取消', 'ABORTED');
  if (!completed || pendingCalls.size > 0) {
    throw new ProviderError('Responses 响应被截断或工具调用尚未完成', 'INVALID_RESPONSE');
  }
  for (const call of completedCalls) yield { type: 'tool_call', call };

  yield { type: 'done' };
}
