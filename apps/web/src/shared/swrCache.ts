import { useCallback, useEffect, useRef, useState, type DependencyList } from 'react';
import { isAbortError } from './async';

interface CacheEntry {
  data: unknown;
  updatedAt: number;
}

const MAX_CACHE_ENTRIES = 200;
const cacheStore = new Map<string, CacheEntry>();

export function getSwrCache<T>(key: string): T | undefined {
  const entry = cacheStore.get(key);
  if (!entry) return undefined;
  return entry.data as T;
}

export function hasSwrCache(key: string): boolean {
  return cacheStore.has(key);
}

export function setSwrCache<T>(key: string, data: T): void {
  if (cacheStore.has(key)) {
    cacheStore.delete(key);
  } else if (cacheStore.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = cacheStore.keys().next().value;
    if (oldestKey !== undefined) {
      cacheStore.delete(oldestKey);
    }
  }
  cacheStore.set(key, { data, updatedAt: Date.now() });
}

export function invalidateSwrCache(prefix?: string): void {
  if (!prefix) {
    cacheStore.clear();
    return;
  }
  for (const key of cacheStore.keys()) {
    if (key.startsWith(prefix)) {
      cacheStore.delete(key);
    }
  }
}

export interface UseSwrDataOptions {
  enabled?: boolean;
  onError?: (err: unknown) => void;
}

export interface UseSwrDataResult<T> {
  /** Cached data synchronously on mount (0ms), updated when revalidation resolves. */
  data: T | null;
  /** True ONLY when no cached data is available and the first load is still in flight. */
  isInitialLoading: boolean;
  /** True whenever a fetch (initial or background revalidation) is in flight. */
  isValidating: boolean;
  error: unknown;
  reload: () => Promise<void>;
  mutate: (next: T | ((prev: T | null) => T | null)) => void;
}

export function useSwrData<T>(
  key: string,
  fetcher: (signal: AbortSignal) => Promise<T>,
  deps: DependencyList = [],
  options?: UseSwrDataOptions,
): UseSwrDataResult<T> {
  const enabled = options?.enabled ?? true;
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;
  const onErrorRef = useRef(options?.onError);
  onErrorRef.current = options?.onError;
  const controllerRef = useRef<AbortController | null>(null);
  const keyRef = useRef(key);
  keyRef.current = key;

  const [state, setState] = useState<{ key: string; data: T | null; resolved: boolean }>(() => {
    const cached = getSwrCache<T>(key);
    return {
      key,
      data: cached ?? null,
      resolved: cached !== undefined,
    };
  });
  const [isValidating, setIsValidating] = useState<boolean>(() => enabled && !hasSwrCache(key));
  const [error, setError] = useState<unknown>(null);

  // Synchronously resolve cached value whenever key changes so tab switches render at 0ms.
  const cachedForKey = getSwrCache<T>(key);
  const effectiveData: T | null = state.key === key ? state.data : (cachedForKey ?? null);
  const hasResolvedData = state.key === key ? state.resolved : cachedForKey !== undefined;

  const reload = useCallback(async () => {
    const targetKey = keyRef.current;
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;

    setIsValidating(true);
    setError(null);
    try {
      const fresh = await fetcherRef.current(controller.signal);
      if (controller.signal.aborted) return;
      setSwrCache(targetKey, fresh);
      setState({ key: targetKey, data: fresh, resolved: true });
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted) return;
      setError(err);
      setState((prev) =>
        prev.key === targetKey
          ? { ...prev, resolved: true }
          : { key: targetKey, data: null, resolved: true },
      );
      onErrorRef.current?.(err);
    } finally {
      if (controllerRef.current === controller) {
        setIsValidating(false);
      }
    }
  }, []);

  const mutate = useCallback((next: T | ((prev: T | null) => T | null)) => {
    const targetKey = keyRef.current;
    setState((prev) => {
      const currentData = prev.key === targetKey ? prev.data : (getSwrCache<T>(targetKey) ?? null);
      const updated =
        typeof next === 'function' ? (next as (prev: T | null) => T | null)(currentData) : next;
      if (updated === null) {
        invalidateSwrCache(targetKey);
      } else {
        setSwrCache(targetKey, updated);
      }
      return { key: targetKey, data: updated, resolved: true };
    });
  }, []);

  useEffect(() => {
    const cached = getSwrCache<T>(key);
    setState({ key, data: cached ?? null, resolved: cached !== undefined });
    if (!enabled) {
      setIsValidating(false);
      return;
    }
    void reload();
    return () => {
      controllerRef.current?.abort();
    };
  }, [enabled, key, reload, ...deps]);

  return {
    data: effectiveData,
    isInitialLoading: enabled && !hasResolvedData && effectiveData === null,
    isValidating,
    error,
    reload,
    mutate,
  };
}
