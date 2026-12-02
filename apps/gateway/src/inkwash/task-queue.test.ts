import { afterEach, describe, expect, it, vi } from 'vitest';
import { SerialTaskQueue } from './task-queue.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

async function flushQueue(): Promise<void> {
  for (let index = 0; index < 6; index += 1) await Promise.resolve();
}

afterEach(() => vi.useRealTimers());

describe('paid task scheduling', () => {
  it('removes cancelled waiting work immediately and never dispatches it', async () => {
    const queue = new SerialTaskQueue(1);
    const gate = deferred<number>();
    const first = queue.enqueue('first', () => gate.promise, { actorId: 'alice' });
    const controller = new AbortController();
    const cancelledRun = vi.fn(() => Promise.resolve(2));
    const cancelled = queue.enqueue('cancelled', cancelledRun, {
      actorId: 'bob',
      signal: controller.signal,
    });
    const rejected = expect(cancelled).rejects.toMatchObject({ code: 'REQUEST_CANCELLED' });
    controller.abort();
    await rejected;
    expect(queue.pendingCount).toBe(1);
    const replacement = queue.enqueue('replacement', () => Promise.resolve(3), { actorId: 'bob' });
    gate.resolve(1);
    expect(await first).toBe(1);
    expect(await replacement).toBe(3);
    expect(cancelledRun).not.toHaveBeenCalled();
  });

  it('enforces independent actor running and waiting limits while allowing other actors', async () => {
    const queue = new SerialTaskQueue(8, {
      globalMaxConcurrent: 2,
      actorMaxConcurrent: 1,
      actorMaxQueued: 1,
    });
    const gate = deferred<number>();
    const active = queue.enqueue('a1', () => gate.promise, { actorId: 'alice' });
    const queued = queue.enqueue('a2', () => Promise.resolve(2), { actorId: 'alice' });
    await expect(
      queue.enqueue('a3', () => Promise.resolve(3), { actorId: 'alice' }),
    ).rejects.toMatchObject({
      code: 'ACTOR_BUSY',
    });
    expect(await queue.enqueue('b1', () => Promise.resolve(4), { actorId: 'bob' })).toBe(4);
    expect(queue.positionOf('a2')).toBe(1);
    gate.resolve(1);
    await active;
    expect(await queued).toBe(2);
  });

  it('limits actual starts globally and lets the minute window expire', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-26T00:00:00Z'));
    const queue = new SerialTaskQueue(8, { globalRequestsPerMinute: 1 });
    const run = vi.fn(() => Promise.resolve(1));
    await queue.enqueue('first', run, { actorId: 'alice' });
    await flushQueue();
    await expect(queue.enqueue('second', run, { actorId: 'bob' })).rejects.toMatchObject({
      code: 'GLOBAL_BUDGET_EXCEEDED',
    });
    expect(run).toHaveBeenCalledTimes(1);
    vi.setSystemTime(new Date('2026-11-26T00:01:01Z'));
    expect(await queue.enqueue('third', run, { actorId: 'bob' })).toBe(1);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('keeps already-queued tasks waiting across the minute window instead of mass-rejecting them (BUG-01)', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-26T00:00:00Z'));
    const queue = new SerialTaskQueue(8, {
      globalMaxConcurrent: 1,
      actorMaxConcurrent: 1,
      actorMaxQueued: 4,
      globalRequestsPerMinute: 1,
    });
    const gate = deferred<string>();
    const first = queue.enqueue('t1', () => gate.promise, { actorId: 'alice' });
    const secondRun = vi.fn(() => Promise.resolve('second-ok'));
    const thirdRun = vi.fn(() => Promise.resolve('third-ok'));
    const second = queue.enqueue('t2', secondRun, { actorId: 'bob' });
    const third = queue.enqueue('t3', thirdRun, { actorId: 'charlie' });

    // Finish t1 at 10s; RPM budget (1/min) is temporarily full, so t2 and t3 must stay queued
    vi.setSystemTime(new Date('2026-11-26T00:00:10Z'));
    gate.resolve('first-ok');
    expect(await first).toBe('first-ok');
    await flushQueue();
    expect(secondRun).not.toHaveBeenCalled();
    expect(queue.positionOf('t2')).toBe(1);
    expect(queue.positionOf('t3')).toBe(2);

    // Advance past first minute window -> t2 starts and completes; t3 waits for next window
    await vi.advanceTimersByTimeAsync(50_005);
    expect(await second).toBe('second-ok');
    expect(thirdRun).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(60_005);
    expect(await third).toBe('third-ok');
    queue.dispose();
  });
});
