import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createProfileFromPreset,
  redactSecret,
  streamLlmCompletion,
  type LlmStreamEvent,
  testProviderConnection,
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
    vi.unstubAllGlobals();
  });

  it('parses openai-chat reasoning, text, and incremental tool_calls', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          makeSseResponse([
            'data: {"choices":[{"delta":{"reasoning_content":"思考中"}}]}\n\n',
            'data: {"choices":[{"delta":{"content":"你好"}}]}\n\n',
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"scan_article","arguments":"{\\"att"}}]}}]}\n\n',
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"empt\\":1}"}}]}}]}\n\n',
            'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n',
            'data: [DONE]\n\n',
          ]),
        ),
    );

    const profile = {
      ...createProfileFromPreset('custom', 'p1'),
      model: 'test-chat-model',
      wireFormat: 'openai-chat' as const,
      apiKey: 'sk-test',
    };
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
      vi
        .fn()
        .mockResolvedValue(
          makeSseResponse([
            'event: response.reasoning_summary_text.delta\ndata: {"type":"response.reasoning_summary_text.delta","delta":"先分析"}\n\n',
            'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"完成"}\n\n',
            'event: response.output_item.done\ndata: {"type":"response.output_item.done","item":{"id":"fc_1","call_id":"call_r1","type":"function_call","name":"scan_article","arguments":"{}"}}\n\n',
            'data: {"type":"response.completed","response":{"status":"completed"}}\n\n',
          ]),
        ),
    );

    const profile = {
      ...createProfileFromPreset('openai', 'p2'),
      wireFormat: 'openai-responses' as const,
      apiKey: 'sk-test',
    };
    const events = await collect(
      streamLlmCompletion({ profile, messages: [{ role: 'user', content: 'go' }] }),
    );
    expect(events.some((e) => e.type === 'reasoning_delta' && e.delta === '先分析')).toBe(true);
    expect(events.some((e) => e.type === 'text_delta' && e.delta === '完成')).toBe(true);
    expect(events.some((e) => e.type === 'tool_call' && e.call.id === 'call_r1')).toBe(true);
  });

  it('parses anthropic-messages thinking + tool_use and sends direct browser header', async () => {
    const fetchSpy = vi
      .fn()
      .mockResolvedValue(
        makeSseResponse([
          'data: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":"","signature":""}}\n\n',
          'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"思路"}}\n\n',
          'data: {"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"sig-original"}}\n\n',
          'data: {"type":"content_block_stop","index":0}\n\n',
          'data: {"type":"content_block_start","index":1,"content_block":{"type":"text","text":""}}\n\n',
          'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"收到"}}\n\n',
          'data: {"type":"content_block_stop","index":1}\n\n',
          'event: content_block_start\ndata: {"type":"content_block_start","index":2,"content_block":{"type":"tool_use","id":"toolu_1","name":"scan_article"}}\n\n',
          'event: content_block_delta\ndata: {"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"{\\"attempt\\":0}"}}\n\n',
          'event: content_block_stop\ndata: {"type":"content_block_stop","index":2}\n\n',
          'data: {"type":"message_delta","delta":{"stop_reason":"tool_use"}}\n\n',
          'data: {"type":"message_stop"}\n\n',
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
    const fetchSpy = vi
      .fn()
      .mockResolvedValue(
        makeSseResponse([
          'data: {"candidates":[{"content":{"parts":[{"text":"思考","thought":true},{"text":"正文"},{"functionCall":{"name":"scan_article","args":{"attempt":2}}}]},"finishReason":"STOP"}]}\n\n',
        ]),
      );
    vi.stubGlobal('fetch', fetchSpy);

    const profile = {
      ...createProfileFromPreset('google-gemini', 'p4'),
      apiKey: 'AIzaSecretKey123',
    };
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
      vi
        .fn()
        .mockResolvedValue(
          makeSseResponse([
            'data: {"choices":[{"delta":{"content":"准备扫描\\n<tool_call>{\\"name\\":\\"scan_article\\",\\"arguments\\":{\\"attempt\\":0}}</tool_call>"}}]}\n\n',
            'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
            'data: [DONE]\n\n',
          ]),
        ),
    );
    const profile = {
      ...createProfileFromPreset('custom', 'p5'),
      model: 'test-model',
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

function requestBody(call: unknown[] | undefined): Record<string, unknown> {
  const init = call?.[1] as RequestInit;
  return JSON.parse(init.body as string) as Record<string, unknown>;
}

function sseEvents(events: unknown[]): Response {
  return makeSseResponse(events.map((event) => `data: ${JSON.stringify(event)}\n\n`));
}

describe('provider completion and parameter guards', () => {
  it('accepts legacy text-only DONE markers but rejects an unmarked EOF', async () => {
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(
        makeSseResponse(['data: {"choices":[{"delta":{"content":"OK"}}]}\n\n', 'data: [DONE]\n\n']),
      )
      .mockResolvedValueOnce(sseEvents([{ choices: [{ delta: { content: 'OK' } }] }]));
    vi.stubGlobal('fetch', fetchSpy);
    const profile = {
      ...createProfileFromPreset('custom', 'p'),
      model: 'test-model',
      wireFormat: 'openai-chat' as const,
    };
    expect((await testProviderConnection(profile)).sample).toBe('OK');
    await expect(testProviderConnection(profile)).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
    });
  });

  it('requires an explicit tool finish reason even when a native tool stream has a DONE marker', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          makeSseResponse([
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call","function":{"name":"scan_article","arguments":"{}"}}]}}]}\n\n',
            'data: [DONE]\n\n',
          ]),
        ),
    );
    const profile = {
      ...createProfileFromPreset('custom', 'p'),
      model: 'test-model',
      wireFormat: 'openai-chat' as const,
    };
    await expect(collect(streamLlmCompletion({ profile, messages: [] }))).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
    });
  });

  it('does not treat visible probe output followed by an upstream failure as a valid connection', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        sseEvents([
          {
            choices: [{ delta: { content: 'long enough visible output for old early return' } }],
          },
          { error: { message: 'upstream failed' } },
        ]),
      ),
    );
    const profile = {
      ...createProfileFromPreset('custom', 'p'),
      model: 'test-model',
      wireFormat: 'openai-chat' as const,
    };
    await expect(testProviderConnection(profile)).rejects.toMatchObject({ code: 'SERVER_ERROR' });
  });

  it('normalizes stream read cancellation and never releases a pending tool', async () => {
    const controller = new AbortController();
    let readStarted: (() => void) | undefined;
    const reading = new Promise<void>((resolve) => {
      readStarted = resolve;
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          new ReadableStream<Uint8Array>({
            pull() {
              readStarted?.();
            },
          }),
        ),
      ),
    );
    const profile = {
      ...createProfileFromPreset('custom', 'p'),
      model: 'test-model',
      wireFormat: 'openai-chat' as const,
    };
    const result = collect(
      streamLlmCompletion({ profile, messages: [], signal: controller.signal }),
    );
    await reading;
    controller.abort();
    await expect(result).rejects.toMatchObject({ code: 'ABORTED' });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each([
    [
      'openai-responses',
      [
        {
          type: 'response.output_item.done',
          item: {
            id: 'fc',
            call_id: 'call',
            type: 'function_call',
            name: 'replace_article',
            arguments: '{"content":"bad"}',
          },
        },
        { type: 'response.failed', response: { error: { message: 'failed' } } },
      ],
    ],
    [
      'openai-responses',
      [
        {
          type: 'response.output_item.added',
          item: {
            id: 'fc',
            call_id: 'call',
            type: 'function_call',
            name: 'replace_article',
            arguments: '{}',
          },
        },
      ],
    ],
    ['openai-responses', [{ type: 'response.incomplete' }]],
    [
      'openai-chat',
      [
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  { index: 0, id: 'call', function: { name: 'replace_article', arguments: '{}' } },
                ],
              },
            },
          ],
        },
        { choices: [{ finish_reason: 'length', delta: {} }] },
      ],
    ],
    [
      'anthropic-messages',
      [
        {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'tool_use', id: 'call', name: 'replace_article', input: {} },
        },
        { type: 'content_block_stop', index: 0 },
        { type: 'error', error: { message: 'overloaded' } },
      ],
    ],
    [
      'anthropic-messages',
      [{ type: 'message_delta', delta: { stop_reason: 'max_tokens' } }, { type: 'message_stop' }],
    ],
    [
      'google-gemini',
      [
        {
          candidates: [
            { content: { parts: [{ functionCall: { name: 'replace_article', args: {} } }] } },
          ],
        },
      ],
    ],
    ['google-gemini', [{ error: { message: 'failed' } }]],
  ] as const)(
    'rejects unfinished or failed %s streams before yielding tools',
    async (wireFormat, events) => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(sseEvents([...events])));
      const profile = {
        ...createProfileFromPreset('custom', 'p'),
        model: 'test-model',
        wireFormat,
      };
      const seen: LlmStreamEvent[] = [];
      await expect(
        (async () => {
          for await (const event of streamLlmCompletion({ profile, messages: [] }))
            seen.push(event);
        })(),
      ).rejects.toMatchObject({ name: 'ProviderError' });
      expect(seen.some((event) => event.type === 'tool_call' || event.type === 'done')).toBe(false);
    },
  );

  it('retains signed and redacted Claude thinking in original order for a tool continuation', async () => {
    const events = [
      { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
      {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'thinking_delta', thinking: 'thought' },
      },
      {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'signature_delta', signature: 'signed' },
      },
      { type: 'content_block_stop', index: 0 },
      {
        type: 'content_block_start',
        index: 1,
        content_block: { type: 'redacted_thinking', data: 'opaque' },
      },
      { type: 'content_block_stop', index: 1 },
      { type: 'content_block_start', index: 2, content_block: { type: 'text', text: 'hello' } },
      { type: 'content_block_stop', index: 2 },
      {
        type: 'content_block_start',
        index: 3,
        content_block: { type: 'tool_use', id: 'call', name: 'scan_article', input: {} },
      },
      {
        type: 'content_block_delta',
        index: 3,
        delta: { type: 'input_json_delta', partial_json: '{"attempt":0}' },
      },
      { type: 'content_block_stop', index: 3 },
      { type: 'message_delta', delta: { stop_reason: 'tool_use' } },
      { type: 'message_stop' },
    ];
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(sseEvents(events))
      .mockResolvedValueOnce(
        sseEvents([
          { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
          { type: 'message_stop' },
        ]),
      );
    vi.stubGlobal('fetch', fetchSpy);
    const profile = createProfileFromPreset('anthropic', 'p');
    const result = await collect(streamLlmCompletion({ profile, messages: [] }));
    const opaque = result.find((event) => event.type === 'provider_content');
    if (opaque?.type !== 'provider_content') throw new Error('missing provider content');
    expect(opaque.content.blocks).toEqual([
      { type: 'thinking', thinking: 'thought', signature: 'signed' },
      { type: 'redacted_thinking', data: 'opaque' },
      { type: 'text', text: 'hello' },
      { type: 'tool_use', id: 'call', name: 'scan_article', input: { attempt: 0 } },
    ]);
    await collect(
      streamLlmCompletion({
        profile,
        messages: [
          { role: 'assistant', content: 'hello', providerContent: opaque.content },
          { role: 'tool', content: 'done', toolCallId: 'call' },
        ],
      }),
    );
    const body = requestBody(fetchSpy.mock.calls[1]) as {
      messages: Array<{ content: Array<Record<string, unknown>> }>;
    };
    expect(body.messages[0]?.content).toEqual(opaque.content.blocks);
    expect(body.messages[1]?.content[0]?.tool_use_id).toBe('call');
  });

  it('rejects an empty successful response instead of inventing a connection sample', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(sseEvents([{ choices: [{ delta: {}, finish_reason: 'stop' }] }])),
    );
    const profile = {
      ...createProfileFromPreset('custom', 'p'),
      model: 'test-model',
      wireFormat: 'openai-chat' as const,
    };
    await expect(testProviderConnection(profile)).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
    });
  });

  it('uses a valid Claude probe budget and waits for the completed response', async () => {
    const fetchSpy = vi
      .fn()
      .mockResolvedValue(
        sseEvents([
          { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
          { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'OK' } },
          { type: 'content_block_stop', index: 0 },
          { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
          { type: 'message_stop' },
        ]),
      );
    vi.stubGlobal('fetch', fetchSpy);
    const original = createProfileFromPreset('anthropic', 'p');
    const profile = { ...original, parameters: { ...original.parameters, thinkingBudget: 4096 } };
    expect((await testProviderConnection(profile)).sample).toBe('OK');
    const body = requestBody(fetchSpy.mock.calls[0]);
    expect(body.thinking).toBeUndefined();
    expect(body.max_tokens).toBe(1024);
    expect(profile.parameters.thinkingBudget).toBe(4096);
  });

  it.each(['openai-chat', 'openai-responses'] as const)(
    'omits unsupported reasoning model sampling in %s',
    async (wireFormat) => {
      const fetchSpy = vi
        .fn()
        .mockResolvedValue(
          wireFormat === 'openai-chat'
            ? sseEvents([{ choices: [{ delta: { content: 'OK' }, finish_reason: 'stop' }] }])
            : sseEvents([{ type: 'response.completed' }]),
        );
      vi.stubGlobal('fetch', fetchSpy);
      const profile = { ...createProfileFromPreset('openai', 'p'), model: 'gpt-5', wireFormat };
      await collect(streamLlmCompletion({ profile, messages: [] }));
      const body = requestBody(fetchSpy.mock.calls[0]);
      expect(body.temperature).toBeUndefined();
      expect(body.top_p).toBeUndefined();
      expect(
        body[wireFormat === 'openai-chat' ? 'max_completion_tokens' : 'max_output_tokens'],
      ).toBe(profile.parameters.maxTokens);
      expect(body.max_tokens).toBeUndefined();
    },
  );

  it('preserves explicit parameter overrides for a compatible proxy', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(sseEvents([{ choices: [{ delta: {}, finish_reason: 'stop' }] }])),
    );
    const base = createProfileFromPreset('custom', 'p');
    const profile = {
      ...base,
      wireFormat: 'openai-chat' as const,
      model: 'o3',
      parameters: {
        ...base.parameters,
        sendSamplingParameters: true,
        maxTokensParameter: 'max_tokens' as const,
      },
    };
    await collect(streamLlmCompletion({ profile, messages: [] }));
    const fetchSpy = vi.mocked(fetch);
    const body = requestBody(fetchSpy.mock.calls[0]);
    expect(body.max_tokens).toBe(profile.parameters.maxTokens);
    expect(body.temperature).toBe(profile.parameters.temperature);
  });

  it('retains Gemini thoughtSignature parts across tool continuations', async () => {
    const events = [
      {
        candidates: [
          {
            content: {
              parts: [
                { thought: true, text: '思考一下' },
                { thoughtSignature: 'sig_abc_123', text: '' },
                {
                  thoughtSignature: 'sig_fc_456',
                  functionCall: { name: 'scan_article', args: { attempt: 0 } },
                },
              ],
            },
            finishReason: 'STOP',
          },
        ],
      },
    ];
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(sseEvents(events))
      .mockResolvedValueOnce(
        sseEvents([
          { candidates: [{ content: { parts: [{ text: 'done' }] }, finishReason: 'STOP' }] },
        ]),
      );
    vi.stubGlobal('fetch', fetchSpy);
    const profile = createProfileFromPreset('google-gemini', 'g');
    const result = await collect(streamLlmCompletion({ profile, messages: [] }));
    const opaque = result.find((event) => event.type === 'provider_content');
    if (opaque?.type !== 'provider_content') throw new Error('missing gemini provider content');
    expect(opaque.content.wireFormat).toBe('google-gemini');
    expect(opaque.content.blocks).toEqual([
      { thought: true, text: '思考一下' },
      { thoughtSignature: 'sig_abc_123', text: '' },
      {
        thoughtSignature: 'sig_fc_456',
        functionCall: { name: 'scan_article', args: { attempt: 0 } },
      },
    ]);
    await collect(
      streamLlmCompletion({
        profile,
        messages: [
          { role: 'assistant', content: '', providerContent: opaque.content },
          { role: 'tool', content: '{"ok":true}', toolCallId: 'c1', toolName: 'scan_article' },
        ],
      }),
    );
    const body = requestBody(fetchSpy.mock.calls[1]) as {
      contents: Array<{ role: string; parts: Array<Record<string, unknown>> }>;
    };
    expect(body.contents[0]).toEqual({ role: 'model', parts: opaque.content.blocks });
  });

  it('supports gpt-6 reasoning detection, explicit reasoning_effort none, and extraBody', async () => {
    const fetchSpy = vi
      .fn()
      .mockResolvedValue(
        sseEvents([{ choices: [{ delta: { content: 'OK' }, finish_reason: 'stop' }] }]),
      );
    vi.stubGlobal('fetch', fetchSpy);
    const base = createProfileFromPreset('custom', 'c');
    const profile = {
      ...base,
      wireFormat: 'openai-chat' as const,
      model: 'gpt-6-mini',
      parameters: {
        ...base.parameters,
        reasoningEffort: 'none' as const,
        extraBody: { metadata: { call_source: 'inkwash' } },
      },
    };
    await collect(streamLlmCompletion({ profile, messages: [] }));
    const body = requestBody(fetchSpy.mock.calls[0]);
    expect(body.max_completion_tokens).toBe(profile.parameters.maxTokens);
    expect(body.temperature).toBeUndefined();
    expect(body.reasoning_effort).toBe('none');
    expect(body.metadata).toEqual({ call_source: 'inkwash' });
  });

  it('applies standard prompt-caching markers and parses cached usage across Anthropic, OpenAI Responses/Chat, and Gemini', async () => {
    // 1. Anthropic: system + last tool + last user/tool_result cache_control + cached usage
    const anthropicSpy = vi.fn().mockResolvedValue(
      sseEvents([
        {
          type: 'message_start',
          message: {
            usage: {
              input_tokens: 120,
              cache_read_input_tokens: 4096,
              cache_creation_input_tokens: 512,
            },
          },
        },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'OK' } },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 12 } },
        { type: 'message_stop' },
      ]),
    );
    vi.stubGlobal('fetch', anthropicSpy);
    const antEvents = await collect(
      streamLlmCompletion({
        profile: createProfileFromPreset('anthropic', 'ant'),
        messages: [
          { role: 'system', content: 'STATIC_SYSTEM' },
          { role: 'user', content: 'hello' },
        ],
        tools: [
          { name: 't1', description: 'd1', parameters: { type: 'object' } },
          { name: 't2', description: 'd2', parameters: { type: 'object' } },
        ],
      }),
    );
    const antBody = requestBody(anthropicSpy.mock.calls[0]);
    expect(antBody.system).toEqual([
      { type: 'text', text: 'STATIC_SYSTEM', cache_control: { type: 'ephemeral' } },
    ]);
    expect((antBody.tools as Array<Record<string, unknown>>)[0]?.cache_control).toBeUndefined();
    expect((antBody.tools as Array<Record<string, unknown>>)[1]?.cache_control).toEqual({
      type: 'ephemeral',
    });
    expect(antBody.messages).toEqual([
      {
        role: 'user',
        content: [{ type: 'text', text: 'hello', cache_control: { type: 'ephemeral' } }],
      },
    ]);
    expect(antEvents.find((e) => e.type === 'usage')).toEqual({
      type: 'usage',
      usage: {
        inputTokens: 120,
        outputTokens: 12,
        cachedInputTokens: 4096,
        cacheCreationInputTokens: 512,
      },
    });

    // 2. OpenAI Responses: prompt_cache_key + input_tokens_details.cached_tokens
    const respSpy = vi.fn().mockResolvedValue(
      sseEvents([
        {
          type: 'response.completed',
          response: {
            status: 'completed',
            usage: {
              input_tokens: 5000,
              output_tokens: 80,
              input_tokens_details: { cached_tokens: 4096 },
            },
          },
        },
      ]),
    );
    vi.stubGlobal('fetch', respSpy);
    const respEvents = await collect(
      streamLlmCompletion({
        profile: createProfileFromPreset('openai', 'oai'),
        messages: [{ role: 'user', content: 'hi' }],
        promptCacheKey: 'inkwash:proj_1',
      }),
    );
    expect(requestBody(respSpy.mock.calls[0]).prompt_cache_key).toBe('inkwash:proj_1');
    expect(respEvents.find((e) => e.type === 'usage')).toEqual({
      type: 'usage',
      usage: { inputTokens: 5000, outputTokens: 80, cachedInputTokens: 4096 },
    });

    // 3. OpenAI Chat: prompt_cache_key omitted for third-party DeepSeek, parses prompt_cache_hit_tokens
    const dsSpy = vi.fn().mockResolvedValue(
      sseEvents([
        {
          choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 3000, completion_tokens: 20, prompt_cache_hit_tokens: 2816 },
        },
      ]),
    );
    vi.stubGlobal('fetch', dsSpy);
    const dsEvents = await collect(
      streamLlmCompletion({
        profile: createProfileFromPreset('deepseek', 'ds'),
        messages: [{ role: 'user', content: 'hi' }],
        promptCacheKey: 'inkwash:proj_1',
      }),
    );
    expect(requestBody(dsSpy.mock.calls[0]).prompt_cache_key).toBeUndefined();
    expect(dsEvents.find((e) => e.type === 'usage')).toEqual({
      type: 'usage',
      usage: { inputTokens: 3000, outputTokens: 20, cachedInputTokens: 2816 },
    });

    // 4. Google Gemini: parses cachedContentTokenCount
    const gemSpy = vi.fn().mockResolvedValue(
      sseEvents([
        {
          candidates: [{ content: { parts: [{ text: 'ok' }] }, finishReason: 'STOP' }],
          usageMetadata: {
            promptTokenCount: 4000,
            candidatesTokenCount: 30,
            cachedContentTokenCount: 3072,
          },
        },
      ]),
    );
    vi.stubGlobal('fetch', gemSpy);
    const gemEvents = await collect(
      streamLlmCompletion({
        profile: createProfileFromPreset('google-gemini', 'gem'),
        messages: [{ role: 'user', content: 'hi' }],
      }),
    );
    expect(gemEvents.find((e) => e.type === 'usage')).toEqual({
      type: 'usage',
      usage: { inputTokens: 4000, outputTokens: 30, cachedInputTokens: 3072 },
    });
  });
});
