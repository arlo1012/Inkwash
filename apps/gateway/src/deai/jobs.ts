import { randomUUID } from 'node:crypto';
import type { GatewayRewriteJobRequest, RewriteJobState } from '@deai-studio/core';
import { TaskCancelledError, TaskQueueFullError, type SerialTaskQueue } from './task-queue.js';
import { UpstreamError, type DeaiUpstreamClient } from './upstream.js';

interface InternalJob {
  state: RewriteJobState;
  ownerId: string | null;
  controller: AbortController;
  createdAtMs: number;
  operationKey: string | null;
}

interface OperationEntry {
  jobId: string | null;
  cancelledAtMs: number | null;
}

const JOB_TTL_MS = 30 * 60 * 1000;

export class RewriteJobManager {
  private readonly jobs = new Map<string, InternalJob>();
  private readonly operations = new Map<string, OperationEntry>();

  constructor(
    private readonly upstream: DeaiUpstreamClient,
    private readonly queue: SerialTaskQueue,
  ) {}

  private gc(): void {
    const now = Date.now();
    for (const [id, job] of this.jobs) {
      const finishedAt = job.state.finishedAt;
      if (finishedAt && now - Date.parse(finishedAt) > JOB_TTL_MS) {
        this.jobs.delete(id);
        if (job.operationKey) this.operations.delete(job.operationKey);
      }
    }
    for (const [key, operation] of this.operations) {
      if (
        operation.jobId === null &&
        operation.cancelledAtMs !== null &&
        now - operation.cancelledAtMs > JOB_TTL_MS
      ) {
        this.operations.delete(key);
      }
    }
  }

  private operationKey(ownerId: string | null, operationId: string): string {
    return JSON.stringify([ownerId, operationId]);
  }

  start(
    payload: GatewayRewriteJobRequest,
    ownerId: string | null,
    operationId?: string,
  ): RewriteJobState {
    this.gc();
    const operationKey = operationId ? this.operationKey(ownerId, operationId) : null;
    const previousOperation = operationKey ? this.operations.get(operationKey) : undefined;
    if (previousOperation?.jobId) {
      return this.get(previousOperation.jobId, ownerId)!;
    }

    const jobId = `job_${randomUUID().replace(/-/g, '')}`;
    const createdAtMs = Date.now();
    const controller = new AbortController();
    const preCancelled = previousOperation?.cancelledAtMs != null;
    const state: RewriteJobState = {
      jobId,
      status: preCancelled ? 'cancelled' : 'queued',
      queuePosition: preCancelled ? 0 : this.queue.pendingCount,
      createdAt: new Date(createdAtMs).toISOString(),
      startedAt: null,
      finishedAt: preCancelled ? new Date(createdAtMs).toISOString() : null,
      elapsedMs: 0,
      error: null,
      errorCode: null,
      result: null,
    };
    const internal: InternalJob = { state, ownerId, controller, createdAtMs, operationKey };
    this.jobs.set(jobId, internal);
    if (operationKey) {
      this.operations.set(operationKey, {
        jobId,
        cancelledAtMs: preCancelled ? createdAtMs : null,
      });
    }
    if (preCancelled) return { ...state };

    void this.upstream
      .rewrite(jobId, payload, controller.signal, {
        actorId: ownerId ?? 'legacy-anonymous',
        onStart: () => {
          internal.state.status = 'running';
          internal.state.queuePosition = 0;
          internal.state.startedAt = new Date().toISOString();
        },
      })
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
        if (
          err instanceof UpstreamError ||
          err instanceof TaskQueueFullError ||
          err instanceof TaskCancelledError
        ) {
          internal.state.error = err.message;
          internal.state.errorCode = err.code;
        } else {
          internal.state.error = '去味任务处理失败，请稍后重试';
          internal.state.errorCode = 'JOB_FAILED';
        }
      });
    return { ...state };
  }

  getByOperation(operationId: string, ownerId: string): RewriteJobState | null {
    this.gc();
    const operation = this.operations.get(this.operationKey(ownerId, operationId));
    return operation?.jobId ? this.get(operation.jobId, ownerId) : null;
  }

  get(jobId: string, ownerId: string | null): RewriteJobState | null {
    this.gc();
    const job = this.jobs.get(jobId);
    if (!job || job.ownerId !== ownerId) return null;
    if (job.state.status === 'queued' || job.state.status === 'running') {
      job.state.queuePosition = this.queue.positionOf(jobId);
      job.state.elapsedMs = Date.now() - job.createdAtMs;
    }
    return { ...job.state };
  }

  cancel(jobId: string, ownerId: string | null): boolean {
    this.gc();
    const job = this.jobs.get(jobId);
    if (!job || job.ownerId !== ownerId) return false;
    if (job.state.status === 'completed' || job.state.status === 'failed') return false;
    if (job.state.status === 'cancelled') return true;
    job.state.status = 'cancelled';
    job.state.queuePosition = 0;
    job.state.finishedAt ??= new Date().toISOString();
    job.state.elapsedMs = Date.now() - job.createdAtMs;
    job.controller.abort();
    return true;
  }

  /** Keep a short-lived tombstone when cancellation arrives before creation. */
  cancelByOperation(operationId: string, ownerId: string): void {
    this.gc();
    const key = this.operationKey(ownerId, operationId);
    const existing = this.operations.get(key);
    if (existing?.jobId) {
      this.cancel(existing.jobId, ownerId);
      return;
    }
    this.operations.set(key, { jobId: null, cancelledAtMs: Date.now() });
  }
}
