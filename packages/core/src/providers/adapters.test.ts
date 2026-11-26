import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createProfileFromPreset,
  redactSecret,
  streamLlmCompletion,
  type LlmStreamEvent,
} from '../index.js';

function makeSseResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) {
        controller.enqueue(encoder.encode(c));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

async function collect(gen: AsyncGenerator<LlmStreamEvent>): Promise<LlmStreamEvent[]> {
  const out: LlmStreamEvent[] = [];
  for await (const ev of gen) out.push(ev);
  return out;
}

describe('multi-protocol LLM streaming adapters', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('parses openai-chat reasoning, text, and incremental tool_calls', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        makeSseResponse([
          'data: {"choices":[{"delta":{"reasoning_content":"思考中"}}]}\n\n',
          'data: {"choices":[{"delta":{"content":"你好"}}]}\n\n',
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"scan_article","arguments":"{\\"att"}}]}}]}\n\n',
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"empt\\":1}"}}]}}]}\n\n',
          'data: [DONE]\n\n',
        ]),
      ),
    );

    const profile = { ...createProfileFromPreset('custom-proxy', 'p1'), wireFormat: 'openai-chat' as const, apiKey: 'sk-test' };
    const events = await collect(
      streamLlmCompletion({ profile, messages: [{ role: 'user', content: 'hi' }] }),
    );
    expect(events.some((e) => e.type === 'reasoning_delta' && e.delta === '思考中')).toBe(true);
    expect(events.some((e) => e.type === 'text_delta' && e.delta === '你好')).toBe(true);
    expect(
      events.some(
        (e) =>
          e.type === 'tool_call' &&
          e.call.name === 'scan_article' &&
          e.call.argumentsJson === '{"attempt":1}',
      ),
    ).toBe(true);
  });

  it('parses openai-responses SSE events', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        makeSseResponse([
          'event: response.reasoning_summary_text.delta\ndata: {"type":"response.reasoning_summary_text.delta","delta":"先分析"}\n\n',
          'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"完成"}\n\n',
          'event: response.output_item.done\ndata: {"type":"response.output_item.done","item":{"id":"fc_1","call_id":"call_r1","type":"function_call","name":"scan_article","arguments":"{}"}}\n\n',
        ]),
      ),
    );

    const profile = { ...createProfileFromPreset('openai', 'p2'), wireFormat: 'openai-responses' as const, apiKey: 'sk-test' };
    const events = await collect(
      streamLlmCompletion({ profile, messages: [{ role: 'user', content: 'go' }] }),
    );
    expect(events.some((e) => e.type === 'reasoning_delta' && e.delta === '先分析')).toBe(true);
    expect(events.some((e) => e.type === 'text_delta' && e.delta === '完成')).toBe(true);
    expect(events.some((e) => e.type === 'tool_call' && e.call.id === 'call_r1')).toBe(true);
  });

  it('parses anthropic-messages thinking + tool_use and sends direct browser header', async () => {
    const fetchSpy = vi.fn().mockResolvedValue(
      makeSseResponse([
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"思路"}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"收到"}}\n\n',
        'event: content_block_start\ndata: {"type":"content_block_start","index":2,"content_block":{"type":"tool_use","id":"toolu_1","name":"scan_article"}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"{\\"attempt\\":0}"}}\n\n',
        'event: content_block_stop\ndata: {"type":"content_block_stop","index":2}\n\n',
      ]),
    );
    vi.stubGlobal('fetch', fetchSpy);

    const profile = { ...createProfileFromPreset('anthropic', 'p3'), apiKey: 'sk-ant-secret' };
    const events = await collect(
      streamLlmCompletion({ profile, messages: [{ role: 'user', content: 'hi' }] }),
    );
    const [, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers['anthropic-dangerous-direct-browser-access']).toBe('true');
    expect(headers['x-api-key']).toBe('sk-ant-secret');
    expect(events.some((e) => e.type === 'tool_call' && e.call.id === 'toolu_1')).toBe(true);
  });

  it('parses google-gemini SSE and sends API key strictly in x-goog-api-key header (never query)', async () => {
    const fetchSpy = vi.fn().mockResolvedValue(
      makeSseResponse([
        'data: {"candidates":[{"content":{"parts":[{"text":"思考","thought":true},{"text":"正文"},{"functionCall":{"name":"scan_article","args":{"attempt":2}}}]}}]}\n\n',
      ]),
    );
    vi.stubGlobal('fetch', fetchSpy);

    const profile = { ...createProfileFromPreset('google-gemini', 'p4'), apiKey: 'AIzaSecretKey123' };
    const events = await collect(
      streamLlmCompletion({ profile, messages: [{ role: 'user', content: 'hi' }] }),
    );
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).not.toContain('AIzaSecretKey123');
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe('AIzaSecretKey123');
    expect(events.some((e) => e.type === 'reasoning_delta' && e.delta === '思考')).toBe(true);
    expect(events.some((e) => e.type === 'tool_call' && e.call.name === 'scan_article')).toBe(true);
  });

  it('parses prompt-fallback <tool_call> envelopes and redacts secrets', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        makeSseResponse([
          'data: {"choices":[{"delta":{"content":"准备扫描\\n<tool_call>{\\"name\\":\\"scan_article\\",\\"arguments\\":{\\"attempt\\":0}}</tool_call>"}}]}\n\n',
          'data: [DONE]\n\n',
        ]),
      ),
    );
    const profile = {
      ...createProfileFromPreset('custom', 'p5'),
      wireFormat: 'prompt-fallback' as const,
      apiKey: 'secret-token-xyz',
    };
    const events = await collect(
      streamLlmCompletion({ profile, messages: [{ role: 'user', content: 'go' }] }),
    );
    expect(events.some((e) => e.type === 'tool_call' && e.call.name === 'scan_article')).toBe(true);
    expect(redactSecret('error using secret-token-xyz failed', 'secret-token-xyz')).toBe(
      'error using [REDACTED] failed',
    );
  });
});
