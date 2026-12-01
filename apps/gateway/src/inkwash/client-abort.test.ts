import { EventEmitter } from 'node:events';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { withClientSignal } from '../routes/inkwash.js';
import { SerialTaskQueue } from './task-queue.js';

function clientConnection() {
  const requestRaw = Object.assign(new EventEmitter(), { aborted: false });
  const replyRaw = Object.assign(new EventEmitter(), { writableFinished: false, destroyed: false });
  return {
    requestRaw,
    replyRaw,
    request: { raw: requestRaw } as unknown as FastifyRequest,
    reply: { raw: replyRaw } as unknown as FastifyReply,
  };
}

describe('synchronous route client cancellation', () => {
  it('forwards response disconnect to running upstream and detaches connection listeners', async () => {
    const client = clientConnection();
    const pending = withClientSignal(
      client.request,
      client.reply,
      (signal) =>
        new Promise<void>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
        }),
    );
    const rejected = expect(pending).rejects.toThrow('cancelled');
    client.replyRaw.emit('close');
    await rejected;
    expect(client.requestRaw.listenerCount('aborted')).toBe(0);
    expect(client.replyRaw.listenerCount('close')).toBe(0);
  });

  it('removes disconnected requests from the waiting queue before upstream dispatch', async () => {
    const queue = new SerialTaskQueue(1);
    let finish!: () => void;
    const active = queue.enqueue(
      'active',
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
      { actorId: 'alice' },
    );
    const client = clientConnection();
    const upstream = vi.fn(() => Promise.resolve('done'));
    const queued = withClientSignal(client.request, client.reply, (signal) =>
      queue.enqueue('queued', upstream, { signal, actorId: 'bob' }),
    );
    const rejected = expect(queued).rejects.toMatchObject({ code: 'REQUEST_CANCELLED' });
    client.requestRaw.emit('aborted');
    await rejected;
    expect(queue.pendingCount).toBe(1);
    expect(upstream).not.toHaveBeenCalled();
    finish();
    await active;
  });

  it('releases listeners after success and leaves a normally finished connection un-aborted', async () => {
    const client = clientConnection();
    let receivedSignal!: AbortSignal;
    expect(
      await withClientSignal(client.request, client.reply, (signal) => {
        receivedSignal = signal;
        return Promise.resolve('done');
      }),
    ).toBe('done');
    client.replyRaw.writableFinished = true;
    client.replyRaw.emit('close');
    expect(receivedSignal.aborted).toBe(false);
    expect(client.replyRaw.listenerCount('close')).toBe(0);
  });
});
