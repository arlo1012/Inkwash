import { iterateSseFrames } from '../sse.js';
import {
  applyCustomHeaders,
  mapHttpError,
  normalizeBaseUrl,
  ProviderError,
  redactSecret,
  type LlmMessage,
  type LlmStreamEvent,
  type LlmStreamRequest,
  type LlmToolSpec,
} from '../types.js';

function toAnthropicPayload(messages: LlmMessage[]): {
  system?: string;
  messages: Array<{ role: 'user' | 'assistant'; content: unknown }>;
} {
  const systemParts: string[] = [];
  const out: Array<{ role: 'user' | 'assistant'; content: unknown }> = [];

  for (const msg of messages) {
    if (msg.role === 'system') {
      systemParts.push(msg.content);
      continue;
    }
    if (msg.role === 'user') {
      out.push({ role: 'user', content: msg.content });
      continue;
    }
    if (msg.role === 'assistant') {
      const blocks: Array<Record<string, unknown>> = [];
      if (msg.content) {
        blocks.push({ type: 'text', text: msg.content });
      }
      if (msg.toolCalls?.length) {
        for (const call of msg.toolCalls) {
          let inputObj: Record<string, unknown> = {};
          try {
            inputObj = JSON.parse(call.argumentsJson) as Record<string, unknown>;
          } catch {
            inputObj = { raw: call.argumentsJson };
          }
          blocks.push({
            type: 'tool_use',
            id: call.id,
            name: call.name,
            input: inputObj,
          });
        }
      }
      out.push({ role: 'assistant', content: blocks.length ? blocks : msg.content });
      continue;
    }
    if (msg.role === 'tool') {
      const toolResultBlock = {
        type: 'tool_result',
        tool_use_id: msg.toolCallId ?? 'call_unknown',
        content: msg.content,
      };
      const prev = out[out.length - 1];
      if (prev && prev.role === 'user' && Array.isArray(prev.content)) {
        prev.content.push(toolResultBlock);
      } else {
        out.push({ role: 'user', content: [toolResultBlock] });
      }
    }
  }

  return {
    ...(systemParts.length ? { system: systemParts.join('\n\n') } : {}),
    messages: out,
  };
}

function toAnthropicTools(tools?: LlmToolSpec[]): Array<Record<string, unknown>> | undefined {
  if (!tools?.length) return undefined;
  return tools.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: t.parameters,
  }));
}

interface AnthropicEventPayload {
  type?: string;
  index?: number;
  message?: {
    usage?: { input_tokens?: number; output_tokens?: number };
  };
  content_block?: {
    type?: string;
    id?: string;
    name?: string;
  };
  delta?: {
    type?: string;
    text?: string;
    thinking?: string;
    partial_json?: string;
    stop_reason?: string;
  };
  usage?: {
    output_tokens?: number;
  };
}

export async function* streamAnthropicMessages(
  req: LlmStreamRequest,
): AsyncGenerator<LlmStreamEvent> {
  const { profile, messages, tools, signal } = req;
  const baseUrl = normalizeBaseUrl(profile.baseUrl);
  const endpoint = baseUrl.endsWith('/messages')
    ? baseUrl
    : baseUrl.endsWith('/v1')
      ? `${baseUrl}/messages`
      : `${baseUrl}/v1/messages`;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
    'anthropic-version': '2023-06-01',
  };
  if (profile.apiKey.trim()) {
    headers['x-api-key'] = profile.apiKey.trim();
  }
  if (profile.anthropicDirectBrowserAccess) {
    headers['anthropic-dangerous-direct-browser-access'] = 'true';
  }
  applyCustomHeaders(headers, profile);

  const { system, messages: formattedMessages } = toAnthropicPayload(messages);
  const body: Record<string, unknown> = {
    model: profile.model,
    messages: formattedMessages,
    max_tokens: profile.parameters.maxTokens,
    stream: true,
  };
  if (system) {
    body.system = system;
  }
  const thinkingBudget = profile.parameters.thinkingBudget ?? 0;
  if (thinkingBudget >= 1024) {
    body.thinking = { type: 'enabled', budget_tokens: thinkingBudget };
    // Anthropic requires temperature=1 when thinking is enabled
    body.temperature = 1;
  } else {
    body.temperature = profile.parameters.temperature;
    if (profile.parameters.topP !== undefined) {
      body.top_p = profile.parameters.topP;
    }
  }

  const formattedTools = profile.supportsTools ? toAnthropicTools(tools) : undefined;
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
      `无法连接 Anthropic Messages 端点（请检查网络与浏览器直连 CORS 权限）：${redactSecret(msg, profile.apiKey)}`,
      'CORS_OR_NETWORK',
    );
  }

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw mapHttpError(response.status, errText, profile.apiKey);
  }
  if (!response.body) {
    throw new ProviderError('Anthropic 响应体为空', 'INVALID_RESPONSE');
  }

  const toolBlocks = new Map<number, { id: string; name: string; jsonBuf: string }>();
  let inputTokens: number | undefined;
  let outputTokens: number | undefined;
  let finishReason: string | undefined;

  for await (const frame of iterateSseFrames(response.body, signal)) {
    let payload: AnthropicEventPayload;
    try {
      payload = JSON.parse(frame.data) as AnthropicEventPayload;
    } catch {
      continue;
    }

    const evType = payload.type ?? frame.event;
    if (evType === 'message_start' && payload.message?.usage) {
      inputTokens = payload.message.usage.input_tokens;
      outputTokens = payload.message.usage.output_tokens;
    } else if (evType === 'content_block_start' && payload.content_block?.type === 'tool_use') {
      const idx = payload.index ?? 0;
      toolBlocks.set(idx, {
        id: payload.content_block.id ?? `toolu_${idx}_${Date.now()}`,
        name: payload.content_block.name ?? '',
        jsonBuf: '',
      });
    } else if (evType === 'content_block_delta' && payload.delta) {
      if (payload.delta.type === 'text_delta' && payload.delta.text) {
        yield { type: 'text_delta', delta: payload.delta.text };
      } else if (payload.delta.type === 'thinking_delta' && payload.delta.thinking) {
        yield { type: 'reasoning_delta', delta: payload.delta.thinking };
      } else if (payload.delta.type === 'input_json_delta' && payload.delta.partial_json) {
        const idx = payload.index ?? 0;
        const block = toolBlocks.get(idx);
        if (block) {
          block.jsonBuf += payload.delta.partial_json;
        }
      }
    } else if (evType === 'content_block_stop') {
      const idx = payload.index ?? 0;
      const block = toolBlocks.get(idx);
      if (block && block.name) {
        yield {
          type: 'tool_call',
          call: {
            id: block.id,
            name: block.name,
            argumentsJson: block.jsonBuf || '{}',
          },
        };
        toolBlocks.delete(idx);
      }
    } else if (evType === 'message_delta') {
      if (payload.delta?.stop_reason) {
        finishReason = payload.delta.stop_reason;
      }
      if (payload.usage?.output_tokens !== undefined) {
        outputTokens = payload.usage.output_tokens;
      }
    }
  }

  if (inputTokens !== undefined || outputTokens !== undefined) {
    yield { type: 'usage', usage: { inputTokens, outputTokens } };
  }
  yield { type: 'done', finishReason };
}
