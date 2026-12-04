import { randomUUID } from 'node:crypto';
import type { GatewayRewriteJobRequest, RewriteJobState } from '@inkwash/core';
import { TaskCancelledError, TaskQueueFullError, type SerialTaskQueue } from './task-queue.js';
import { UpstreamError, type InkwashUpstreamClient, type UpstreamUsage } from './upstream.js';

interface InternalJob {
  state: RewriteJobState;
  ownerId: string | null;
  controller: AbortController;
  createdAtMs: number;
  operationKey: string | null;
  queue: SerialTaskQueue;
  settled: boolean;
  onSettled?: (outcome: RewriteJobOutcome) => Promise<void> | void;
}

export interface RewriteJobOutcome {
  jobId: string;
  status: 'completed' | 'failed' | 'cancelled';
  elapsedMs: number;
  queueWaitMs: number;
  httpStatus: number;
  errorCode: string | null;
  rewrittenText?: string;
  upstreamUsage?: UpstreamUsage;
}

export interface RewriteJobExecutionOptions {
  upstream?: InkwashUpstreamClient;
  queue?: SerialTaskQueue;
  modelId?: string;
  onSettled?: (outcome: RewriteJobOutcome) => Promise<void> | void;
}

interface OperationEntry {
  jobId: string | null;
  cancelledAtMs: number | null;
}

const JOB_TTL_MS = 30 * 60 * 1000;
const MAX_SETTLED_JOBS = 500;
const MAX_OPERATION_TOMBSTONES = 2000;

export class RewriteJobManager {
  private readonly jobs = new Map<string, InternalJob>();
  private readonly operations = new Map<string, OperationEntry>();
  private readonly pendingSettlements = new Set<Promise<void>>();
  private closing = false;

  constructor(
    private readonly upstream: InkwashUpstreamClient,
    private readonly queue: SerialTaskQueue,
  ) {}

  private triggerSettlement(
    onSettled: ((outcome: RewriteJobOutcome) => Promise<void> | void) | undefined,
    outcome: RewriteJobOutcome,
  ): Promise<void> {
    if (!onSettled) return Promise.resolve();
    const task = Promise.resolve()
      .then(() => onSettled(outcome))
      .catch(() => {
        // Never leak unhandledRejection from async billing/log settlement callbacks
      });
    this.pendingSettlements.add(task);
    void task.finally(() => {
      this.pendingSettlements.delete(task);
    });
    return task;
  }

  private gc(): void {
    const now = Date.now();
    let settledCount = 0;
    for (const [id, job] of this.jobs) {
      const finishedAt = job.state.finishedAt;
      if (finishedAt && now - Date.parse(finishedAt) > JOB_TTL_MS) {
        this.jobs.delete(id);
        if (job.operationKey) this.operations.delete(job.operationKey);
      } else if (job.settled) {
        settledCount += 1;
      }
    }
    if (settledCount > MAX_SETTLED_JOBS) {
      let excess = settledCount - MAX_SETTLED_JOBS;
      for (const [id, job] of this.jobs) {
        if (excess <= 0) break;
        if (!job.settled) continue;
        this.jobs.delete(id);
        if (job.operationKey) this.operations.delete(job.operationKey);
        excess -= 1;
      }
    }

    let tombstones = 0;
    for (const [key, operation] of this.operations) {
      if (operation.jobId === null) {
        if (operation.cancelledAtMs !== null && now - operation.cancelledAtMs > JOB_TTL_MS) {
          this.operations.delete(key);
        } else {
          tombstones += 1;
        }
      }
    }
    if (tombstones > MAX_OPERATION_TOMBSTONES) {
      let excess = tombstones - MAX_OPERATION_TOMBSTONES;
      for (const [key, operation] of this.operations) {
        if (excess <= 0) break;
        if (operation.jobId !== null) continue;
        this.operations.delete(key);
        excess -= 1;
      }
    }
  }

  async close(timeoutMs = 5_000): Promise<void> {
    this.closing = true;
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    for (const [jobId, job] of this.jobs) {
      if (job.settled) continue;
      job.settled = true;
      const elapsedMs = Math.max(0, nowMs - job.createdAtMs);
      job.state.status = 'cancelled';
      job.state.queuePosition = 0;
      job.state.finishedAt ??= nowIso;
      job.state.elapsedMs = elapsedMs;
      job.state.error = '服务正在关闭或重启，任务已取消并退回预占积分';
      job.state.errorCode = 'SERVER_SHUTDOWN';
      job.controller.abort();
      void this.triggerSettlement(job.onSettled, {
        jobId,
        status: 'cancelled',
        elapsedMs,
        queueWaitMs: 0,
        httpStatus: 503,
        errorCode: 'SERVER_SHUTDOWN',
      });
    }
    if (this.pendingSettlements.size === 0) return;
    const waitAll = Promise.allSettled([...this.pendingSettlements]);
    if (timeoutMs <= 0) {
      await waitAll;
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        waitAll,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeoutMs);
          timer.unref?.();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private operationKey(ownerId: string | null, operationId: string): string {
    return JSON.stringify([ownerId, operationId]);
  }

  start(
    payload: GatewayRewriteJobRequest,
    ownerId: string | null,
    operationId?: string,
    exec?: RewriteJobExecutionOptions,
  ): RewriteJobState {
    if (this.closing) {
      throw new UpstreamError('服务正在关闭或重启，请稍后重试', 503, 'SERVER_SHUTDOWN');
    }
    this.gc();
    const operationKey = operationId ? this.operationKey(ownerId, operationId) : null;
    const previousOperation = operationKey ? this.operations.get(operationKey) : undefined;
    if (previousOperation?.jobId) {
      const prev = this.get(previousOperation.jobId, ownerId);
      if (prev) return prev;
    }

    const upstreamClient = exec?.upstream ?? this.upstream;
    const targetQueue = exec?.queue ?? this.queue;
    const jobId = `job_${randomUUID().replace(/-/g, '')}`;
    const createdAtMs = Date.now();
    const controller = new AbortController();
    const preCancelled = previousOperation?.cancelledAtMs != null;
    const state: RewriteJobState = {
      jobId,
      status: preCancelled ? 'cancelled' : 'queued',
      queuePosition: preCancelled ? 0 : targetQueue.pendingCount,
      createdAt: new Date(createdAtMs).toISOString(),
      startedAt: null,
      finishedAt: preCancelled ? new Date(createdAtMs).toISOString() : null,
      elapsedMs: 0,
      error: null,
      errorCode: null,
      result: null,
      ...(exec?.modelId ? { modelId: exec.modelId } : {}),
    };
    const internal: InternalJob = {
      state,
      ownerId,
      controller,
      createdAtMs,
      operationKey,
      queue: targetQueue,
      settled: preCancelled,
      onSettled: exec?.onSettled,
    };
    this.jobs.set(jobId, internal);
    if (operationKey) {
      this.operations.set(operationKey, {
        jobId,
        cancelledAtMs: preCancelled ? createdAtMs : null,
      });
    }
    if (preCancelled) {
      void this.triggerSettlement(exec?.onSettled, {
        jobId,
        status: 'cancelled',
        elapsedMs: 0,
        queueWaitMs: 0,
        httpStatus: 499,
        errorCode: 'REQUEST_CANCELLED',
      });
      return { ...state };
    }

    const upstreamPayload: GatewayRewriteJobRequest = { ...payload };
    delete upstreamPayload.modelId;

    void upstreamClient
      .rewrite(jobId, upstreamPayload, controller.signal, {
        actorId: ownerId ?? 'legacy-anonymous',
        onStart: () => {
          internal.state.status = 'running';
          internal.state.queuePosition = 0;
          internal.state.startedAt = new Date().toISOString();
        },
      })
      .then(async ({ data, queueWaitMs, upstreamUsage }) => {
        if (internal.state.status === 'cancelled' || internal.settled) return;
        internal.settled = true;
        const elapsedMs = Date.now() - createdAtMs;
        await this.triggerSettlement(exec?.onSettled, {
          jobId,
          status: 'completed',
          elapsedMs,
          queueWaitMs,
          httpStatus: 200,
          errorCode: null,
          rewrittenText: data.rewritten_text,
          upstreamUsage,
        });
        internal.state.status = 'completed';
        internal.state.queuePosition = 0;
        internal.state.finishedAt = new Date().toISOString();
        internal.state.elapsedMs = elapsedMs;
        internal.state.result = data;
      })
      .catch(async (err: unknown) => {
        if (internal.state.status === 'cancelled' || internal.settled) return;
        internal.settled = true;
        const elapsedMs = Date.now() - createdAtMs;
        let httpStatus = 500;
        let errorCode = 'JOB_FAILED';
        let errorMessage = '去味任务处理失败，请稍后重试';
        if (
          err instanceof UpstreamError ||
          err instanceof TaskQueueFullError ||
          err instanceof TaskCancelledError
        ) {
          errorMessage = err.message;
          errorCode = err.code;
          httpStatus = err.status;
        }
        await this.triggerSettlement(exec?.onSettled, {
          jobId,
          status: 'failed',
          elapsedMs,
          queueWaitMs: 0,
          httpStatus,
          errorCode,
        });
        internal.state.status = 'failed';
        internal.state.queuePosition = 0;
        internal.state.finishedAt = new Date().toISOString();
        internal.state.elapsedMs = elapsedMs;
        internal.state.error = errorMessage;
        internal.state.errorCode = errorCode;
      });
    return { ...state };
  }

  updateJobBilling(
    jobId: string,
    billing: {
      creditsCharged: number;
      inputTokens: number;
      outputTokens: number;
      tokenSource: 'upstream' | 'estimated';
    },
  ): void {
    const job = this.jobs.get(jobId);
    if (!job) return;
    job.state.creditsCharged = billing.creditsCharged;
    job.state.inputTokens = billing.inputTokens;
    job.state.outputTokens = billing.outputTokens;
    job.state.tokenSource = billing.tokenSource;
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
      job.state.queuePosition = job.queue.positionOf(jobId);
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
    const elapsedMs = Date.now() - job.createdAtMs;
    job.state.status = 'cancelled';
    job.state.queuePosition = 0;
    job.state.finishedAt ??= new Date().toISOString();
    job.state.elapsedMs = elapsedMs;
    job.controller.abort();
    if (!job.settled) {
      job.settled = true;
      void this.triggerSettlement(job.onSettled, {
        jobId,
        status: 'cancelled',
        elapsedMs,
        queueWaitMs: 0,
        httpStatus: 499,
        errorCode: 'REQUEST_CANCELLED',
      });
    }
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
    this.gc();
  }
}
