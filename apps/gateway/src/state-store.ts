/**
 * Pluggable horizontal state & bounded TTL/LRU cache primitives for Gateway replicas.
 * Supports single-instance zero-dep operation by default and horizontal scale-out via
 * registered external stores (Redis / PostgreSQL LISTEN-NOTIFY).
 */

export interface StateStore {
  get<T = unknown>(key: string): Promise<T | null>;
  set(key: string, value: unknown, ttlMs: number): Promise<void>;
  del(key: string): Promise<void>;
  tryAcquireLease(key: string, ttlMs: number, ownerId: string): Promise<boolean>;
  releaseLease(key: string, ownerId: string): Promise<void>;
  publish(channel: string, payload: string): Promise<void>;
  subscribe(channel: string, handler: (payload: string) => void): () => void;
  close(): Promise<void>;
}

/** Bounded O(1) LRU + TTL cache (re-inserts on hit for recency). */
export class TtlCache<K, V> {
  private readonly store = new Map<K, { value: V; expiresAt: number }>();

  constructor(
    private readonly maxEntries: number,
    private readonly defaultTtlMs: number,
  ) {}

  get(key: K): V | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= Date.now()) {
      this.store.delete(key);
      return undefined;
    }
    // Refresh LRU order
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }

  set(key: K, value: V, ttlMs = this.defaultTtlMs): void {
    if (this.store.has(key)) this.store.delete(key);
    else if (this.store.size >= this.maxEntries) {
      const oldest = this.store.keys().next().value;
      if (oldest !== undefined) this.store.delete(oldest);
    }
    this.store.set(key, { value, expiresAt: Date.now() + ttlMs });
  }

  delete(key: K): void {
    this.store.delete(key);
  }

  clear(): void {
    this.store.clear();
  }

  get size(): number {
    return this.store.size;
  }
}

export class MemoryStateStore implements StateStore {
  private readonly kv = new TtlCache<string, unknown>(10_000, 60_000);
  private readonly leases = new Map<string, { owner: string; expiresAt: number }>();
  private readonly channels = new Map<string, Set<(payload: string) => void>>();

  async get<T = unknown>(key: string): Promise<T | null> {
    const v = this.kv.get(key);
    return v === undefined ? null : (v as T);
  }

  async set(key: string, value: unknown, ttlMs: number): Promise<void> {
    this.kv.set(key, value, ttlMs);
  }

  async del(key: string): Promise<void> {
    this.kv.delete(key);
  }

  async tryAcquireLease(key: string, ttlMs: number, ownerId: string): Promise<boolean> {
    const now = Date.now();
    const cur = this.leases.get(key);
    if (cur && cur.expiresAt > now && cur.owner !== ownerId) return false;
    this.leases.set(key, { owner: ownerId, expiresAt: now + ttlMs });
    return true;
  }

  async releaseLease(key: string, ownerId: string): Promise<void> {
    const cur = this.leases.get(key);
    if (cur && cur.owner === ownerId) this.leases.delete(key);
  }

  async publish(channel: string, payload: string): Promise<void> {
    const subs = this.channels.get(channel);
    if (!subs) return;
    for (const fn of subs) {
      try {
        fn(payload);
      } catch {
        // isolate subscriber errors
      }
    }
  }

  subscribe(channel: string, handler: (payload: string) => void): () => void {
    let set = this.channels.get(channel);
    if (!set) {
      set = new Set();
      this.channels.set(channel, set);
    }
    set.add(handler);
    return () => {
      set?.delete(handler);
    };
  }

  async close(): Promise<void> {
    this.kv.clear();
    this.leases.clear();
    this.channels.clear();
  }
}

export type StateStoreFactory = (options: { redisUrl?: string; databaseUrl?: string }) => StateStore;

let customFactory: StateStoreFactory | null = null;

/** Register an external StateStore factory (e.g. Redis cluster) for multi-replica deployments. */
export function registerStateStoreFactory(factory: StateStoreFactory): void {
  customFactory = factory;
}

export function createStateStore(options: { redisUrl?: string; databaseUrl?: string } = {}): StateStore {
  if (customFactory) return customFactory(options);
  return new MemoryStateStore();
}
