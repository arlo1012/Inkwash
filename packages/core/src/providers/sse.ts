import { ProviderError } from './types.js';

export interface SseFrame {
  event?: string;
  data: string;
}

/**
 * Spec-compliant incremental Server-Sent Events parser for Fetch ReadableStream.
 * Handles split UTF-8 characters, CR/CRLF/LF delimiters, multi-line data fields, and cancellation.
 */
export async function* iterateSseFrames(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): AsyncGenerator<SseFrame> {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let skipLf = false;
  let currentEvent: string | undefined;
  let dataLines: string[] = [];

  const flush = (): SseFrame | null => {
    if (dataLines.length === 0) {
      currentEvent = undefined;
      return null;
    }
    const frame: SseFrame = {
      ...(currentEvent ? { event: currentEvent } : {}),
      data: dataLines.join('\n'),
    };
    currentEvent = undefined;
    dataLines = [];
    return frame;
  };

  const onAbort = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    while (true) {
      if (signal?.aborted) throw new ProviderError('请求已取消', 'ABORTED');
      const { value, done } = await reader.read();
      if (signal?.aborted) throw new ProviderError('请求已取消', 'ABORTED');
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      while (buffer.length) {
        // A CR terminates the line immediately. Its optional LF may arrive in the next chunk.
        if (skipLf) {
          if (buffer.startsWith('\n')) buffer = buffer.slice(1);
          skipLf = false;
        }
        const newlineIdx = buffer.search(/[\r\n]/);
        if (newlineIdx === -1) break;
        const line = buffer.slice(0, newlineIdx);
        skipLf = buffer[newlineIdx] === '\r';
        buffer = buffer.slice(newlineIdx + 1);

        if (line === '') {
          const frame = flush();
          if (frame) yield frame;
          continue;
        }
        if (line.startsWith(':')) {
          continue; // SSE comment / heartbeat
        }
        const colonIdx = line.indexOf(':');
        const field = colonIdx === -1 ? line : line.slice(0, colonIdx);
        let fieldValue = colonIdx === -1 ? '' : line.slice(colonIdx + 1);
        if (fieldValue.startsWith(' ')) {
          fieldValue = fieldValue.slice(1);
        }

        if (field === 'event') {
          currentEvent = fieldValue;
        } else if (field === 'data') {
          dataLines.push(fieldValue);
        }
      }
    }

    buffer += decoder.decode();
    if (buffer.trim()) {
      const line = buffer.replace(/\r$/, '');
      if (line.startsWith('data:')) {
        const value = line.slice(5);
        dataLines.push(value.startsWith(' ') ? value.slice(1) : value);
      }
    }
    const last = flush();
    if (last) yield last;
  } catch (error) {
    if (signal?.aborted) throw new ProviderError('请求已取消', 'ABORTED');
    if (error instanceof ProviderError) throw error;
    throw new ProviderError('供应商响应流读取失败，响应未完成', 'INVALID_RESPONSE');
  } finally {
    signal?.removeEventListener('abort', onAbort);
    try {
      await reader.cancel();
    } catch {
      // Ignore cancellation errors on already-closed streams.
    }
    reader.releaseLock();
  }
}
