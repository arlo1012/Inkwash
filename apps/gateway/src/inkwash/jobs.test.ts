import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GatewayRewriteJobRequest, RawRewriteResponse } from '@inkwash/core';
import { RewriteJobManager } from './jobs.js';
import { SerialTaskQueue, type QueueOptions } from './task-queue.js';
import type { InkwashUpstreamClient } from './upstream.js';

const payload = {
  text: '这是一段用于检验任务生命周期的中文正文内容。',
} as GatewayRewriteJobRequest;

function makeJobs() {
  const queue = new SerialTaskQueue(8, { actorMaxQueued: 8 });
  const releases: Array<() => void> = [];
  const rewrite = vi.fn(
    (
      id: string,
      _payload: GatewayRewriteJobRequest,
      signal?: AbortSignal,
      options: QueueOptions = {},
    ) =>
      queue.enqueue(
        id,
        () =>
          new Promise<{ data: RawRewriteResponse }>((resolve) => {
            releases.push(() => resolve({ data: { rewritten_text: '完成' } }));
          }),
        { ...options, signal },
      ),
  );
  const jobs = new RewriteJobManager({ rewrite } as unknown as InkwashUpstreamClient, queue);
  return { jobs, queue, rewrite, releases };
}

async function flushQueue(): Promise<void> {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
}

afterEach(() => vi.useRealTimers());

describe('rewrite job lifecycle', () => {
  it('keeps the finished duration stable when cancellation is retried', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-27T00:00:00Z'));
    const { jobs, releases } = makeJobs();
    const job = jobs.start(payload, 'alice', 'operation_cancel');
    vi.setSystemTime(new Date('2026-11-27T00:00:01Z'));
    expect(jobs.cancel(job.jobId, 'alice')).toBe(true);
    const finished = jobs.get(job.jobId, 'alice');
    expect(finished).toMatchObject({ status: 'cancelled', elapsedMs: 1000 });
    vi.setSystemTime(new Date('2026-11-27T00:01:00Z'));
    expect(jobs.cancel(job.jobId, 'alice')).toBe(true);
    jobs.cancelByOperation('operation_cancel', 'alice');
    expect(jobs.get(job.jobId, 'alice')).toEqual(finished);
    releases[0]!();
    await flushQueue();
    expect(jobs.get(job.jobId, 'alice')).toEqual(finished);
  });

  it('retains queued work beyond thirty minutes and records actual start without polling', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-26T00:00:00Z'));
    const { jobs, releases } = makeJobs();
    const first = jobs.start(payload, 'alice');
    const second = jobs.start(payload, 'bob');
    vi.setSystemTime(new Date('2026-11-26T00:31:00Z'));
    expect(jobs.get(second.jobId, 'bob')?.status).toBe('queued');
    releases[0]!();
    await flushQueue();
    expect(jobs.get(first.jobId, 'alice')?.status).toBe('completed');
    expect(jobs.get(second.jobId, 'bob')).toMatchObject({
      status: 'running',
      startedAt: '2026-11-26T00:31:00.000Z',
    });
    vi.setSystemTime(new Date('2026-11-26T00:32:00Z'));
    expect(jobs.get(first.jobId, 'alice')?.status).toBe('completed');
    releases[1]!();
    await flushQueue();
    vi.setSystemTime(new Date('2026-11-26T01:02:01Z'));
    expect(jobs.get(first.jobId, 'alice')).toBeNull();
    expect(jobs.get(second.jobId, 'bob')).toBeNull();
  });

  it('scopes immutable operation identity and result ownership to the actor', async () => {
    const { jobs, rewrite, releases } = makeJobs();
    const first = jobs.start(payload, 'alice', 'operation_123');
    expect(jobs.start(payload, 'alice', 'operation_123').jobId).toBe(first.jobId);
    expect(rewrite).toHaveBeenCalledTimes(1);
    expect(jobs.get(first.jobId, 'bob')).toBeNull();
    expect(jobs.cancel(first.jobId, 'bob')).toBe(false);
    expect(
      jobs.start({ ...payload, text: `${payload.text}变更` }, 'alice', 'operation_123').jobId,
    ).toBe(first.jobId);
    const other = jobs.start(payload, 'bob', 'operation_123');
    expect(other.jobId).not.toBe(first.jobId);
    releases[0]!();
    await flushQueue();
    releases[1]!();
    await flushQueue();
  });

  it('honors cancellation arriving before creation and immediately frees queued slots', async () => {
    const { jobs, rewrite, queue, releases } = makeJobs();
    jobs.cancelByOperation('operation_early', 'alice');
    const cancelled = jobs.start(payload, 'alice', 'operation_early');
    expect(cancelled.status).toBe('cancelled');
    expect(rewrite).not.toHaveBeenCalled();
    const first = jobs.start(payload, 'alice', 'operation_active');
    const second = jobs.start(payload, 'bob', 'operation_queued');
    expect(queue.pendingCount).toBe(2);
    jobs.cancelByOperation('operation_queued', 'bob');
    expect(queue.pendingCount).toBe(1);
    expect(jobs.get(second.jobId, 'bob')?.status).toBe('cancelled');
    releases[0]!();
    await flushQueue();
    expect(jobs.get(first.jobId, 'alice')?.status).toBe('completed');
  });
});
