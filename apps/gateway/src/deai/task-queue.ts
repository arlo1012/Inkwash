export class TaskQueueFullError extends Error {
  readonly status = 429;
  readonly code = 'SERVICE_BUSY';

  constructor() {
    super('当前请求较多，系统繁忙，请稍后再试');
    this.name = 'TaskQueueFullError';
  }
}

interface QueueTask {
  id: string;
  run: () => Promise<void>;
}

/**
 * In-process FIFO serializer to prevent upstream overload and request stampedes.
 */
export class SerialTaskQueue {
  private activeId: string | null = null;
  private readonly waiting: QueueTask[] = [];

  constructor(private readonly maxDepth: number) {}

  get pendingCount(): number {
    return this.waiting.length + (this.activeId ? 1 : 0);
  }

  positionOf(id: string): number {
    if (this.activeId === id) return 0;
    const idx = this.waiting.findIndex((t) => t.id === id);
    return idx === -1 ? 0 : idx + 1;
  }

  enqueue<T>(id: string, fn: (meta: { queueWaitMs: number }) => Promise<T>): Promise<T> {
    if (this.waiting.length >= this.maxDepth) {
      return Promise.reject(new TaskQueueFullError());
    }

    const enqueuedAt = Date.now();
    return new Promise<T>((resolve, reject) => {
      const task: QueueTask = {
        id,
        run: async () => {
          const queueWaitMs = Date.now() - enqueuedAt;
          try {
            const result = await fn({ queueWaitMs });
            resolve(result);
          } catch (err) {
            reject(err instanceof Error ? err : new Error(String(err)));
          }
        },
      };
      this.waiting.push(task);
      this.pump();
    });
  }

  private pump(): void {
    if (this.activeId) return;
    const next = this.waiting.shift();
    if (!next) return;
    this.activeId = next.id;
    void next.run().finally(() => {
      this.activeId = null;
      this.pump();
    });
  }
}
