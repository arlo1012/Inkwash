import { useMemo, useRef } from 'react';

type AnyFn = (...args: never[]) => unknown;

/**
 * Returns the same function props on every render; each call goes to the latest version.
 * Lets a memoized child skip re-renders even when the parent passes inline handlers.
 * The set of function keys must stay the same between renders.
 */
export function useStableCallbacks<T extends object>(props: T): T {
  const latest = useRef(props);
  latest.current = props;
  const keys = Object.keys(props).filter(
    (k) => typeof (props as Record<string, unknown>)[k] === 'function',
  );
  const keySig = keys.join('|');
  const stable = useMemo(() => {
    const out: Record<string, AnyFn> = {};
    for (const k of keySig ? keySig.split('|') : []) {
      out[k] = (...args: never[]) =>
        ((latest.current as Record<string, unknown>)[k] as AnyFn)(...args);
    }
    return out;
  }, [keySig]);
  return { ...props, ...stable };
}
