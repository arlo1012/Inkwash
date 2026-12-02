export class TaskQueueFullError extends Error {
  readonly status = 429;

  constructor(
    message = '当前请求较多，系统繁忙，请稍后再试',
    readonly code = 'SERVICE_BUSY',
  ) {
    super(message);
    this.name = 'TaskQueueFullError';
  }
}

export class TaskCancelledError extends Error {
  readonly status = 499;
  readonly code = 'REQUEST_CANCELLED';

  constructor() {
    super('请求已取消');
    this.name = 'TaskCancelledError';
  }
}

export interface QueueOptions {
  actorId?: string;
  signal?: AbortSignal;
  onStart?: () => void;
}

interface QueueTask {
  id: string;
  actorId: string;
  run: () => Promise<void>;
  reject: (error: Error) => void;
  detachAbort: () => void;
}

/**
 * Shared cross-queue per-actor active & waiting counters so users cannot multiply
 * concurrency/queue quotas by spreading requests across multiple configured models.
 */
export class ActorConcurrencyTracker {
  private readonly activeCounts = new Map<string, number>();
  private readonly waitingCounts = new Map<string, number>();
  private readonly listeners = new Set<() => void>();

  activeCount(actorId: string): number {
    return this.activeCounts.get(actorId) ?? 0;
  }

  waitingCount(actorId: string): number {
    return this.waitingCounts.get(actorId) ?? 0;
  }

  incrementWaiting(actorId: string): void {
    this.waitingCounts.set(actorId, this.waitingCount(actorId) + 1);
  }

  decrementWaiting(actorId: string): void {
    const next = this.waitingCount(actorId) - 1;
    if (next <= 0) this.waitingCounts.delete(actorId);
    else this.waitingCounts.set(actorId, next);
  }

  incrementActive(actorId: string): void {
    this.activeCounts.set(actorId, this.activeCount(actorId) + 1);
  }

  decrementActive(actorId: string): void {
    const next = this.activeCount(actorId) - 1;
    if (next <= 0) this.activeCounts.delete(actorId);
    else this.activeCounts.set(actorId, next);
    for (const listener of this.listeners) {
      listener();
    }
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

/** Bounded process-local scheduling for the paid upstream service. */
export class SerialTaskQueue {
  private readonly active = new Map<string, QueueTask>();
  private readonly waiting: QueueTask[] = [];
  private starts: number[] = [];
  private actorMaxConcurrent: number;
  private actorMaxQueued: number;
  private globalMaxConcurrent: number;
  private globalRequestsPerMinute: number;
  private budgetTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly actorTracker: ActorConcurrencyTracker;
  private readonly unsubscribeTracker: () => void;

  constructor(
    private maxDepth: number,
    limits: {
      actorMaxConcurrent?: number;
      actorMaxQueued?: number;
      globalMaxConcurrent?: number;
      globalRequestsPerMinute?: number;
      actorTracker?: ActorConcurrencyTracker;
    } = {},
  ) {
    this.actorMaxConcurrent = limits.actorMaxConcurrent ?? 1;
    this.actorMaxQueued = limits.actorMaxQueued ?? 1;
    this.globalMaxConcurrent = limits.globalMaxConcurrent ?? 1;
    this.globalRequestsPerMinute = limits.globalRequestsPerMinute ?? 30;
    this.actorTracker = limits.actorTracker ?? new ActorConcurrencyTracker();
    this.unsubscribeTracker = this.actorTracker.subscribe(() => {
      if (this.waiting.length > 0) this.pump();
    });
  }

  dispose(): void {
    if (this.budgetTimer) {
      clearTimeout(this.budgetTimer);
      this.budgetTimer = null;
    }
    this.unsubscribeTracker();
  }

  updateLimits(next: {
    maxDepth?: number;
    actorMaxConcurrent?: number;
    actorMaxQueued?: number;
    globalMaxConcurrent?: number;
    globalRequestsPerMinute?: number;
  }): void {
    if (next.maxDepth !== undefined) this.maxDepth = next.maxDepth;
    if (next.actorMaxConcurrent !== undefined) this.actorMaxConcurrent = next.actorMaxConcurrent;
    if (next.actorMaxQueued !== undefined) this.actorMaxQueued = next.actorMaxQueued;
    if (next.globalMaxConcurrent !== undefined) this.globalMaxConcurrent = next.globalMaxConcurrent;
    if (next.globalRequestsPerMinute !== undefined) {
      this.globalRequestsPerMinute = next.globalRequestsPerMinute;
    }
    this.pump();
  }

  get pendingCount(): number {
    return this.waiting.length + this.active.size;
  }

  positionOf(id: string): number {
    if (this.active.has(id)) return 0;
    const idx = this.waiting.findIndex((task) => task.id === id);
    return idx === -1 ? 0 : idx + 1;
  }

  enqueue<T>(
    id: string,
    fn: (meta: { queueWaitMs: number }) => Promise<T>,
    options: QueueOptions = {},
  ): Promise<T> {
    if (options.signal?.aborted) return Promise.reject(new TaskCancelledError());
    const now = Date.now();
    this.starts = this.starts.filter((startedAt) => startedAt > now - 60_000);

    const actorId = options.actorId ?? id;
    const actorWaiting = this.actorTracker.waitingCount(actorId);
    const canStartImmediately =
      this.active.size < this.globalMaxConcurrent &&
      this.actorTracker.activeCount(actorId) < this.actorMaxConcurrent &&
      this.waiting.length === 0;

    if (canStartImmediately && this.starts.length >= this.globalRequestsPerMinute) {
      return Promise.reject(
        new TaskQueueFullError('服务本分钟计算额度已用完，请稍后重试', 'GLOBAL_BUDGET_EXCEEDED'),
      );
    }

    if (!canStartImmediately && actorWaiting >= this.actorMaxQueued) {
      return Promise.reject(new TaskQueueFullError('当前会话已有等待或执行中的任务', 'ACTOR_BUSY'));
    }
    if (!canStartImmediately && this.waiting.length >= this.maxDepth) {
      return Promise.reject(new TaskQueueFullError());
    }

    const enqueuedAt = Date.now();
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => {
        const index = this.waiting.indexOf(task);
        if (index < 0) return;
        this.waiting.splice(index, 1);
        this.actorTracker.decrementWaiting(actorId);
        task.detachAbort();
        reject(new TaskCancelledError());
      };
      const task: QueueTask = {
        id,
        actorId,
        reject,
        detachAbort: () => options.signal?.removeEventListener('abort', onAbort),
        run: async () => {
          try {
            options.onStart?.();
            resolve(await fn({ queueWaitMs: Date.now() - enqueuedAt }));
          } catch (err) {
            reject(err instanceof Error ? err : new Error(String(err)));
          }
        },
      };
      options.signal?.addEventListener('abort', onAbort, { once: true });
      this.waiting.push(task);
      this.actorTracker.incrementWaiting(actorId);
      this.pump();
    });
  }

  private scheduleBudgetWakeup(now: number): void {
    if (this.budgetTimer || this.waiting.length === 0 || this.starts.length === 0) return;
    const oldest = this.starts[0] ?? now;
    const delayMs = Math.max(1, oldest + 60_000 - now);
    this.budgetTimer = setTimeout(() => {
      this.budgetTimer = null;
      this.pump();
    }, delayMs);
    this.budgetTimer.unref?.();
  }

  private pump(): void {
    if (this.active.size >= this.globalMaxConcurrent) return;
    const index = this.waiting.findIndex(
      (task) => this.actorTracker.activeCount(task.actorId) < this.actorMaxConcurrent,
    );
    if (index < 0) return;

    const now = Date.now();
    this.starts = this.starts.filter((startedAt) => startedAt > now - 60_000);
    if (this.starts.length >= this.globalRequestsPerMinute) {
      // Keep already-admitted tasks safely queued (with abort listeners attached) until the RPM window slides.
      this.scheduleBudgetWakeup(now);
      return;
    }

    if (this.budgetTimer) {
      clearTimeout(this.budgetTimer);
      this.budgetTimer = null;
    }

    const next = this.waiting.splice(index, 1)[0]!;
    this.actorTracker.decrementWaiting(next.actorId);
    next.detachAbort();
    this.starts.push(now);
    this.active.set(next.id, next);
    this.actorTracker.incrementActive(next.actorId);
    void next.run().finally(() => {
      this.active.delete(next.id);
      this.actorTracker.decrementActive(next.actorId);
      this.pump();
    });
    this.pump();
  }
}
