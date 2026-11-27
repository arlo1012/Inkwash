import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchProviderModels, streamLlmCompletion } from './client.js';
import { createProfileFromPreset } from './registry.js';
import { iterateSseFrames } from './sse.js';
import { redactSecret } from './types.js';

function streamChunks(chunks: string[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
      controller.close();
    },
  });
}

describe('provider transport regressions', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('parses CR-only frames and CRLF split across chunks without creating extra frames', async () => {
    const frames = [];
    for await (const frame of iterateSseFrames(
      streamChunks(['event: message\rdata: first\r', '\ndata: second\r\r', '\ndata: third\r\r']),
    )) {
      frames.push(frame);
    }
    expect(frames).toEqual([{ event: 'message', data: 'first\nsecond' }, { data: 'third' }]);
  });

  it('accepts a complete Chat response with CR-only event separators', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          new Response(
            streamChunks([
              'data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\r\r',
              'data: [DONE]\r\r',
            ]),
          ),
        ),
    );
    const events = [];
    for await (const event of streamLlmCompletion({
      profile: createProfileFromPreset('deepseek', 'p'),
      messages: [],
    })) {
      events.push(event);
    }
    expect(events).toEqual([
      { type: 'text_delta', delta: 'OK' },
      { type: 'done', finishReason: 'stop' },
    ]);
  });

  it('preserves leading data whitespace in a final line without a delimiter', async () => {
    const frames = [];
    for await (const frame of iterateSseFrames(streamChunks(['data:   indented']))) {
      frames.push(frame);
    }
    expect(frames).toEqual([{ data: '  indented' }]);
  });

  it('redacts the trimmed credential that was actually sent in an authorization header', async () => {
    const fetchSpy = vi
      .fn()
      .mockResolvedValue(new Response('invalid key sk-live-secret', { status: 401 }));
    vi.stubGlobal('fetch', fetchSpy);
    const profile = { ...createProfileFromPreset('deepseek', 'p'), apiKey: '  sk-live-secret\n' };
    const request = streamLlmCompletion({ profile, messages: [] });
    const failure = request.next();
    await expect(failure).rejects.toMatchObject({ code: 'AUTH' });
    await expect(failure).rejects.toThrow('invalid key [REDACTED]');
    expect((fetchSpy.mock.calls[0]?.[1] as RequestInit).headers).toMatchObject({
      Authorization: 'Bearer sk-live-secret',
    });
    expect(redactSecret('key abc', ' abc ')).toBe('key [REDACTED]');
  });

  it('reports a cancelled model catalog request as ABORTED', async () => {
    const controller = new AbortController();
    controller.abort();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new DOMException('cancelled', 'AbortError')));
    await expect(
      fetchProviderModels(createProfileFromPreset('deepseek', 'p'), controller.signal),
    ).rejects.toMatchObject({ code: 'ABORTED' });
  });

  it.each([200, 401])('normalizes cancellation while reading a %i catalog body', async (status) => {
    const controller = new AbortController();
    let markReading: (() => void) | undefined;
    const reading = new Promise<void>((resolve) => {
      markReading = resolve;
    });
    const body = new ReadableStream<Uint8Array>({
      start(streamController) {
        controller.signal.addEventListener(
          'abort',
          () => {
            streamController.error(new DOMException('cancelled', 'AbortError'));
          },
          { once: true },
        );
      },
      pull() {
        markReading?.();
      },
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(body, { status })));
    const result = fetchProviderModels(createProfileFromPreset('deepseek', 'p'), controller.signal);
    await reading;
    controller.abort();
    await expect(result).rejects.toMatchObject({ code: 'ABORTED' });
  });
});
