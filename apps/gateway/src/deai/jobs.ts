import { randomUUID } from 'node:crypto';
import type { GatewayRewriteJobRequest, RewriteJobState } from '@deai-studio/core';
import { TaskQueueFullError, type SerialTaskQueue } from './task-queue.js';
import { UpstreamError, type DeaiUpstreamClient } from './upstream.js';

interface InternalJob {
  state: RewriteJobState;
  ownerId: string | null;
  controller: AbortController;
  createdAtMs: number;
}

const JOB_TTL_MS = 30 * 60 * 1000;

export class RewriteJobManager {
  private readonly jobs = new Map<string, InternalJob>();

  constructor(
    private readonly upstream: DeaiUpstreamClient,
    private readonly queue: SerialTaskQueue,
  ) {}

  private gc(): void {
    const now = Date.now();
    for (const [id, job] of this.jobs) {
      if (now - job.createdAtMs > JOB_TTL_MS && job.state.status !== 'running') {
        this.jobs.delete(id);
      }
    }
  }

  start(payload: GatewayRewriteJobRequest, ownerId: string | null): RewriteJobState {
    this.gc();
    const jobId = `job_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const createdAtMs = Date.now();
    const controller = new AbortController();

    const state: RewriteJobState = {
      jobId,
      status: 'queued',
      queuePosition: this.queue.pendingCount,
      createdAt: new Date(createdAtMs).toISOString(),
      startedAt: null,
      finishedAt: null,
      elapsedMs: 0,
      error: null,
      errorCode: null,
      result: null,
    };

    const internal: InternalJob = { state, ownerId, controller, createdAtMs };
    this.jobs.set(jobId, internal);

    void this.upstream
      .rewrite(jobId, payload, controller.signal)
      .then(({ data }) => {
        if (internal.state.status === 'cancelled') return;
        internal.state.status = 'completed';
        internal.state.queuePosition = 0;
        internal.state.finishedAt = new Date().toISOString();
        internal.state.elapsedMs = Date.now() - createdAtMs;
        internal.state.result = data;
      })
      .catch((err: unknown) => {
        if (internal.state.status === 'cancelled') return;
        internal.state.status = 'failed';
        internal.state.queuePosition = 0;
        internal.state.finishedAt = new Date().toISOString();
        internal.state.elapsedMs = Date.now() - createdAtMs;
        if (err instanceof UpstreamError || err instanceof TaskQueueFullError) {
          internal.state.error = err.message;
          internal.state.errorCode = err.code;
        } else {
          internal.state.error = '去味任务处理失败，请稍后重试';
          internal.state.errorCode = 'JOB_FAILED';
        }
      });

    queueMicrotask(() => {
      if (internal.state.status === 'queued' && this.queue.positionOf(jobId) === 0) {
        internal.state.status = 'running';
        internal.state.startedAt = new Date().toISOString();
      }
    });

    return { ...state };
  }

  get(jobId: string, ownerId: string | null): RewriteJobState | null {
    this.gc();
    const job = this.jobs.get(jobId);
    if (!job) return null;
    if (job.ownerId && job.ownerId !== ownerId) return null;

    if (job.state.status === 'queued' || job.state.status === 'running') {
      const pos = this.queue.positionOf(jobId);
      job.state.queuePosition = pos;
      if (pos === 0 && job.state.status === 'queued') {
        job.state.status = 'running';
        job.state.startedAt = new Date().toISOString();
      }
      job.state.elapsedMs = Date.now() - job.createdAtMs;
    }

    return { ...job.state };
  }

  cancel(jobId: string, ownerId: string | null): boolean {
    const job = this.jobs.get(jobId);
    if (!job) return false;
    if (job.ownerId && job.ownerId !== ownerId) return false;
    if (job.state.status === 'completed' || job.state.status === 'failed') return false;
    job.state.status = 'cancelled';
    job.state.finishedAt = new Date().toISOString();
    job.state.elapsedMs = Date.now() - job.createdAtMs;
    job.controller.abort();
    return true;
  }
}
