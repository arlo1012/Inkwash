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

/** Bounded process-local scheduling for the paid upstream service. */
export class SerialTaskQueue {
  private readonly active = new Map<string, QueueTask>();
  private readonly waiting: QueueTask[] = [];
  private starts: number[] = [];
  private readonly actorMaxConcurrent: number;
  private readonly actorMaxQueued: number;
  private readonly globalMaxConcurrent: number;
  private readonly globalRequestsPerMinute: number;

  constructor(
    private readonly maxDepth: number,
    limits: {
      actorMaxConcurrent?: number;
      actorMaxQueued?: number;
      globalMaxConcurrent?: number;
      globalRequestsPerMinute?: number;
    } = {},
  ) {
    this.actorMaxConcurrent = limits.actorMaxConcurrent ?? 1;
    this.actorMaxQueued = limits.actorMaxQueued ?? 1;
    this.globalMaxConcurrent = limits.globalMaxConcurrent ?? 1;
    this.globalRequestsPerMinute = limits.globalRequestsPerMinute ?? 30;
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
    const actorId = options.actorId ?? id;
    const actorWaiting = this.waiting.filter((task) => task.actorId === actorId).length;
    const canStart =
      this.active.size < this.globalMaxConcurrent &&
      this.actorActiveCount(actorId) < this.actorMaxConcurrent;
    if (!canStart && actorWaiting >= this.actorMaxQueued) {
      return Promise.reject(new TaskQueueFullError('当前会话已有等待或执行中的任务', 'ACTOR_BUSY'));
    }
    if (!canStart && this.waiting.length >= this.maxDepth) {
      return Promise.reject(new TaskQueueFullError());
    }

    const enqueuedAt = Date.now();
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => {
        const index = this.waiting.indexOf(task);
        if (index < 0) return;
        this.waiting.splice(index, 1);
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
      this.pump();
    });
  }

  private actorActiveCount(actorId: string): number {
    return Array.from(this.active.values()).filter((task) => task.actorId === actorId).length;
  }

  private pump(): void {
    if (this.active.size >= this.globalMaxConcurrent) return;
    const index = this.waiting.findIndex(
      (task) => this.actorActiveCount(task.actorId) < this.actorMaxConcurrent,
    );
    if (index < 0) return;
    const next = this.waiting.splice(index, 1)[0]!;
    next.detachAbort();
    const now = Date.now();
    this.starts = this.starts.filter((startedAt) => startedAt > now - 60_000);
    if (this.starts.length >= this.globalRequestsPerMinute) {
      next.reject(
        new TaskQueueFullError('服务本分钟计算额度已用完，请稍后重试', 'GLOBAL_BUDGET_EXCEEDED'),
      );
      this.pump();
      return;
    }
    this.starts.push(now);
    this.active.set(next.id, next);
    void next.run().finally(() => {
      this.active.delete(next.id);
      this.pump();
    });
    this.pump();
  }
}
