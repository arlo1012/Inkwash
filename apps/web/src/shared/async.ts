import { useCallback, useEffect, useRef, useState, type DependencyList } from 'react';
import { GatewayApiError } from '../infra/api/http';

export function isAbortError(err: unknown): boolean {
  return (
    (err instanceof GatewayApiError && err.code === 'ABORTED') ||
    (err instanceof DOMException && err.name === 'AbortError')
  );
}

export function useDebouncedValue<T>(value: T, delayMs = 300): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(timer);
  }, [delayMs, value]);
  return debounced;
}

export interface AbortableFetchOptions {
  enabled?: boolean;
  onError?: (err: unknown) => void;
}

export interface AbortableFetchResult<T> {
  data: T | null;
  loading: boolean;
  error: unknown;
  reload: () => Promise<void>;
}

export function useAbortableFetch<T>(
  fetcher: (signal: AbortSignal) => Promise<T>,
  deps: DependencyList,
  options?: AbortableFetchOptions,
): AbortableFetchResult<T> {
  const enabled = options?.enabled ?? true;
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;
  const onErrorRef = useRef(options?.onError);
  onErrorRef.current = options?.onError;
  const controllerRef = useRef<AbortController | null>(null);

  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const reload = useCallback(async () => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setLoading(true);
    setError(null);
    try {
      const result = await fetcherRef.current(controller.signal);
      if (controller.signal.aborted) return;
      setData(result);
    } catch (err) {
      if (isAbortError(err) || controller.signal.aborted) return;
      setError(err);
      onErrorRef.current?.(err);
    } finally {
      if (controllerRef.current === controller) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    void reload();
    return () => {
      controllerRef.current?.abort();
    };
  }, [enabled, reload, ...deps]);

  return { data, loading, error, reload };
}
