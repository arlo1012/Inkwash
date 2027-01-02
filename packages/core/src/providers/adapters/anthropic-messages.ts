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
      if (msg.providerContent?.wireFormat === 'anthropic-messages') {
        out.push({ role: 'assistant', content: msg.providerContent.blocks });
        continue;
      }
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

const EPHEMERAL_CACHE_CONTROL = { type: 'ephemeral' } as const;

function applyAnthropicUserCacheBreakpoint(
  messages: Array<{ role: 'user' | 'assistant'; content: unknown }>,
): Array<{ role: 'user' | 'assistant'; content: unknown }> {
  // Claude Code standard: place a sliding ephemeral cache breakpoint on the latest user/tool_result
  // message without mutating assistant blocks (preserves signed thinking & append-only prefix).
  let targetIdx = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === 'user') {
      targetIdx = i;
      break;
    }
  }
  if (targetIdx < 0) return messages;

  const target = messages[targetIdx]!;
  if (typeof target.content === 'string') {
    if (!target.content) return messages;
    const next = [...messages];
    next[targetIdx] = {
      ...target,
      content: [{ type: 'text', text: target.content, cache_control: EPHEMERAL_CACHE_CONTROL }],
    };
    return next;
  }
  if (Array.isArray(target.content) && target.content.length > 0) {
    const blocks = [...(target.content as Array<Record<string, unknown>>)];
    const lastBlock = blocks[blocks.length - 1];
    if (lastBlock && typeof lastBlock === 'object') {
      blocks[blocks.length - 1] = { ...lastBlock, cache_control: EPHEMERAL_CACHE_CONTROL };
      const next = [...messages];
      next[targetIdx] = { ...target, content: blocks };
      return next;
    }
  }
  return messages;
}

function toAnthropicTools(tools?: LlmToolSpec[]): Array<Record<string, unknown>> | undefined {
  if (!tools?.length) return undefined;
  return tools.map((t, idx) => ({
    name: t.name,
    description: t.description,
    input_schema: t.parameters,
    ...(idx === tools.length - 1 ? { cache_control: EPHEMERAL_CACHE_CONTROL } : {}),
  }));
}

interface AnthropicEventPayload {
  type?: string;
  index?: number;
  error?: { message?: string };
  message?: {
    usage?: {
      input_tokens?: number;
      output_tokens?: number;
      cache_read_input_tokens?: number;
      cache_creation_input_tokens?: number;
    };
  };
  content_block?: Record<string, unknown> & { type?: string; id?: string; name?: string };
  delta?: {
    type?: string;
    text?: string;
    thinking?: string;
    signature?: string;
    partial_json?: string;
    stop_reason?: string;
  };
  usage?: { output_tokens?: number };
}

export async function* streamAnthropicMessages(
  req: LlmStreamRequest,
): AsyncGenerator<LlmStreamEvent> {
  const { profile, messages, tools, signal } = req;
  const extraSecrets = collectProfileSecrets(profile);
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

  const { system, messages: rawFormattedMessages } = toAnthropicPayload(messages);
  const formattedMessages = applyAnthropicUserCacheBreakpoint(rawFormattedMessages);
  const body: Record<string, unknown> = {
    model: profile.model,
    messages: formattedMessages,
    max_tokens: profile.parameters.maxTokens,
    stream: true,
  };
  if (system) {
    body.system = [{ type: 'text', text: system, cache_control: EPHEMERAL_CACHE_CONTROL }];
  }
  const thinkingBudget = profile.parameters.thinkingBudget ?? 0;
  if (thinkingBudget >= 1024) {
    if (thinkingBudget >= profile.parameters.maxTokens) {
      throw new ProviderError('Claude 思考预算必须小于最大输出 Token 数', 'BAD_REQUEST');
    }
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

  const streamBody = await openSseStream({
    endpoint,
    headers,
    body,
    profile,
    extraSecrets,
    signal,
    networkErrorPrefix: '无法连接 Anthropic Messages 端点（请检查网络与浏览器直连 CORS 权限）',
    emptyBodyMessage: 'Anthropic 响应体为空',
  });

  const blocks = new Map<number, Record<string, unknown>>();
  const activeBlocks = new Set<number>();
  const toolJson = new Map<number, string>();
  let inputTokens: number | undefined;
  let outputTokens: number | undefined;
  let cachedInputTokens: number | undefined;
  let cacheCreationInputTokens: number | undefined;
  let finishReason: string | undefined;
  let completed = false;

  for await (const frame of iterateSseFrames(streamBody, signal)) {
    let payload: AnthropicEventPayload;
    try {
      payload = JSON.parse(frame.data) as AnthropicEventPayload;
    } catch {
      throw new ProviderError('Claude 响应包含无效 JSON', 'INVALID_RESPONSE');
    }
    const evType = payload.type ?? frame.event;
    if (evType === 'error') {
      throw new ProviderError(
        redactSecret(payload.error?.message ?? 'Claude 流内错误', profile.apiKey, extraSecrets),
        'SERVER_ERROR',
      );
    }
    if (evType === 'message_start') {
      inputTokens = payload.message?.usage?.input_tokens;
      outputTokens = payload.message?.usage?.output_tokens;
      cachedInputTokens = payload.message?.usage?.cache_read_input_tokens;
      cacheCreationInputTokens = payload.message?.usage?.cache_creation_input_tokens;
    } else if (evType === 'content_block_start' && payload.content_block) {
      const index = payload.index ?? 0;
      if (blocks.has(index)) throw new ProviderError('Claude 内容块索引重复', 'INVALID_RESPONSE');
      blocks.set(index, { ...payload.content_block });
      activeBlocks.add(index);
      if (
        payload.content_block.type === 'text' &&
        typeof payload.content_block.text === 'string' &&
        payload.content_block.text
      ) {
        yield { type: 'text_delta', delta: payload.content_block.text };
      }
      if (
        payload.content_block.type === 'thinking' &&
        typeof payload.content_block.thinking === 'string' &&
        payload.content_block.thinking
      ) {
        yield { type: 'reasoning_delta', delta: payload.content_block.thinking };
      }
    } else if (evType === 'content_block_delta' && payload.delta) {
      const index = payload.index ?? 0;
      const block = blocks.get(index);
      if (!block || !activeBlocks.has(index))
        throw new ProviderError('Claude 内容块不完整', 'INVALID_RESPONSE');
      const delta = payload.delta;
      if (delta.type === 'text_delta' && delta.text) {
        block.text = (typeof block.text === 'string' ? block.text : '') + delta.text;
        yield { type: 'text_delta', delta: delta.text };
      } else if (delta.type === 'thinking_delta' && delta.thinking) {
        block.thinking =
          (typeof block.thinking === 'string' ? block.thinking : '') + delta.thinking;
        yield { type: 'reasoning_delta', delta: delta.thinking };
      } else if (delta.type === 'signature_delta' && delta.signature) {
        block.signature =
          (typeof block.signature === 'string' ? block.signature : '') + delta.signature;
      } else if (delta.type === 'input_json_delta') {
        toolJson.set(index, (toolJson.get(index) ?? '') + (delta.partial_json ?? ''));
      }
    } else if (evType === 'content_block_stop') {
      const index = payload.index ?? 0;
      const block = blocks.get(index);
      if (!block || !activeBlocks.delete(index))
        throw new ProviderError('Claude 内容块终止无效', 'INVALID_RESPONSE');
      if (block.type === 'tool_use' && toolJson.has(index)) {
        try {
          block.input = JSON.parse(toolJson.get(index)!);
        } catch {
          throw new ProviderError('Claude 工具参数 JSON 不完整', 'INVALID_RESPONSE');
        }
      }
    } else if (evType === 'message_delta') {
      if (payload.delta?.stop_reason) finishReason = payload.delta.stop_reason;
      if (payload.usage?.output_tokens !== undefined) outputTokens = payload.usage.output_tokens;
    } else if (evType === 'message_stop') {
      completed = true;
      break;
    }
  }

  if (signal?.aborted) throw new ProviderError('请求已取消', 'ABORTED');
  if (
    !completed ||
    activeBlocks.size ||
    !['end_turn', 'tool_use', 'stop_sequence'].includes(finishReason ?? '')
  ) {
    throw new ProviderError(
      `Claude 响应未正常完成（${finishReason ?? '缺少 message_stop 或 stop_reason'}）`,
      'INVALID_RESPONSE',
    );
  }
  const content = [...blocks.entries()].sort((a, b) => a[0] - b[0]).map(([, block]) => block);
  for (const block of content) {
    if (block.type === 'thinking' && !block.signature) {
      throw new ProviderError('Claude 思考块缺少签名，无法安全续轮', 'INVALID_RESPONSE');
    }
    if (
      block.type === 'tool_use' &&
      (typeof block.id !== 'string' ||
        typeof block.name !== 'string' ||
        !block.name ||
        !block.input ||
        typeof block.input !== 'object' ||
        Array.isArray(block.input))
    ) {
      throw new ProviderError('Claude 工具块不完整', 'INVALID_RESPONSE');
    }
  }
  yield {
    type: 'provider_content',
    content: { wireFormat: 'anthropic-messages', blocks: content },
  };
  for (const block of content) {
    if (block.type === 'tool_use') {
      yield {
        type: 'tool_call',
        call: {
          id: block.id as string,
          name: block.name as string,
          argumentsJson: JSON.stringify(block.input),
        },
      };
    }
  }
  if (
    inputTokens !== undefined ||
    outputTokens !== undefined ||
    cachedInputTokens !== undefined ||
    cacheCreationInputTokens !== undefined
  ) {
    yield {
      type: 'usage',
      usage: {
        inputTokens,
        outputTokens,
        ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
        ...(cacheCreationInputTokens !== undefined ? { cacheCreationInputTokens } : {}),
      },
    };
  }
  yield { type: 'done', finishReason };
}
