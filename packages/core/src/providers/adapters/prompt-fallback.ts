import type { LlmMessage, LlmStreamEvent, LlmStreamRequest, LlmToolSpec } from '../types.js';
import { streamOpenAiChat } from './openai-chat.js';

const TOOL_BLOCK_RE = /(?<![`“「'])<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/gu;

export function escapeToolCallEnvelopes(text: string): string {
  return text.replace(/<(\/?)tool_call\s*>/giu, '<$1tool_call_escaped>');
}

function buildFallbackToolGuide(tools?: LlmToolSpec[]): string {
  if (!tools?.length) return '';
  const specs = tools
    .map(
      (t) => `- ${t.name}: ${t.description}\n  参数 JSON Schema: ${JSON.stringify(t.parameters)}`,
    )
    .join('\n');
  return [
    '【降级工具调用协议】当前模型未启用原生 Function Calling。当你需要调用工具时，请在回复末尾输出如下格式（可多个）：',
    '<tool_call>{"name":"工具名","arguments":{...}}</tool_call>',
    '可用工具清单：',
    specs,
  ].join('\n');
}

function flattenMessagesForFallback(messages: LlmMessage[], tools?: LlmToolSpec[]): LlmMessage[] {
  const guide = buildFallbackToolGuide(tools);
  const flattened: LlmMessage[] = [];
  let injectedGuide = false;

  for (const msg of messages) {
    if (msg.role === 'system') {
      flattened.push({
        role: 'system',
        content: !injectedGuide && guide ? `${msg.content}\n\n${guide}` : msg.content,
      });
      injectedGuide = true;
      continue;
    }
    if (msg.role === 'tool') {
      flattened.push({
        role: 'user',
        content: `[工具 ${msg.toolName ?? 'tool'} 执行结果]\n${escapeToolCallEnvelopes(msg.content)}`,
      });
      continue;
    }
    if (msg.role === 'assistant' && msg.toolCalls?.length) {
      const blocks = msg.toolCalls
        .map((c) => {
          let parsedArgs: unknown = {};
          try {
            parsedArgs = JSON.parse(c.argumentsJson || '{}');
          } catch {
            parsedArgs = { raw: c.argumentsJson };
          }
          return `<tool_call>${JSON.stringify({ name: c.name, arguments: parsedArgs })}</tool_call>`;
        })
        .join('\n');
      flattened.push({
        role: 'assistant',
        content: [msg.content, blocks].filter(Boolean).join('\n'),
      });
      continue;
    }
    flattened.push({ role: msg.role, content: msg.content });
  }

  if (!injectedGuide && guide) {
    flattened.unshift({ role: 'system', content: guide });
  }
  return flattened;
}

/**
 * Fallback adapter for OpenAI-compatible models that do not support native tool calling.
 * Streams prose normally and parses <tool_call>...</tool_call> envelopes at turn end.
 */
export async function* streamPromptFallback(req: LlmStreamRequest): AsyncGenerator<LlmStreamEvent> {
  const fallbackProfile = {
    ...req.profile,
    wireFormat: 'openai-chat' as const,
    supportsTools: false,
  };
  const fallbackMessages = flattenMessagesForFallback(req.messages, req.tools);
  let fullText = '';

  for await (const ev of streamOpenAiChat({
    profile: fallbackProfile,
    messages: fallbackMessages,
    signal: req.signal,
  })) {
    if (ev.type === 'text_delta') {
      fullText += ev.delta;
      yield ev;
    } else if (ev.type === 'reasoning_delta' || ev.type === 'usage') {
      yield ev;
    } else if (ev.type === 'done') {
      let seq = 0;
      for (const match of fullText.matchAll(TOOL_BLOCK_RE)) {
        const rawJson = match[1]?.trim();
        if (!rawJson) continue;
        try {
          const parsed = JSON.parse(rawJson) as { name?: string; arguments?: unknown };
          if (typeof parsed.name === 'string' && parsed.name.trim()) {
            seq += 1;
            yield {
              type: 'tool_call',
              call: {
                id: `fallback_call_${seq}_${Date.now()}`,
                name: parsed.name.trim(),
                argumentsJson: JSON.stringify(parsed.arguments ?? {}),
              },
            };
          }
        } catch {
          // Ignore malformed envelope
        }
      }
      yield ev;
    }
  }
}
