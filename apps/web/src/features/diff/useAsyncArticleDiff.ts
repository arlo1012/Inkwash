import { useEffect, useMemo, useState } from 'react';
import { computeArticleDiff, type ArticleDiffResult, type RevisionNode } from '@inkwash/core';
import type { DiffWorkerRequest, DiffWorkerResponse } from '../../workers/diff.worker';

const WORKER_CHAR_THRESHOLD = 12_000;

let sharedWorker: Worker | null = null;
let reqSeq = 0;
const pending = new Map<number, (resp: DiffWorkerResponse) => void>();

function getDiffWorker(): Worker | null {
  if (typeof Worker === 'undefined') return null;
  if (!sharedWorker) {
    try {
      sharedWorker = new Worker(new URL('../../workers/diff.worker.ts', import.meta.url), {
        type: 'module',
      });
      sharedWorker.onmessage = (ev: MessageEvent<DiffWorkerResponse>) => {
        const cb = pending.get(ev.data.id);
        if (cb) {
          pending.delete(ev.data.id);
          cb(ev.data);
        }
      };
    } catch {
      return null;
    }
  }
  return sharedWorker;
}

/**
 * Computes article diff synchronously for short drafts (<12k chars) and offloads heavy
 * multi-ten-thousand-char diffs to a dedicated Web Worker so the main thread stays 60fps.
 */
export function useAsyncArticleDiff(
  base: RevisionNode | null | undefined,
  target: RevisionNode | null | undefined,
  knownEntities: string[],
): ArticleDiffResult | null {
  const shouldOffload =
    Boolean(base && target) &&
    typeof Worker !== 'undefined' &&
    Math.max(base!.content.length, target!.content.length) >= WORKER_CHAR_THRESHOLD;

  const syncResult = useMemo(() => {
    if (!base || !target || shouldOffload) return null;
    return computeArticleDiff(base, target, knownEntities);
  }, [base, target, knownEntities, shouldOffload]);

  const [workerResult, setWorkerResult] = useState<{
    key: string;
    diff: ArticleDiffResult;
  } | null>(null);

  const pairKey = base && target ? `${base.id}::${target.id}::${knownEntities.length}` : '';

  useEffect(() => {
    if (!shouldOffload || !base || !target) return;
    const worker = getDiffWorker();
    if (!worker) {
      setWorkerResult({ key: pairKey, diff: computeArticleDiff(base, target, knownEntities) });
      return;
    }
    let cancelled = false;
    const id = ++reqSeq;
    pending.set(id, (resp) => {
      if (cancelled) return;
      if (resp.result) {
        setWorkerResult({ key: pairKey, diff: resp.result });
      } else {
        setWorkerResult({ key: pairKey, diff: computeArticleDiff(base, target, knownEntities) });
      }
    });
    const req: DiffWorkerRequest = { id, base, target, knownEntities };
    worker.postMessage(req);
    return () => {
      cancelled = true;
      pending.delete(id);
    };
  }, [base, target, knownEntities, pairKey, shouldOffload]);

  if (!base || !target) return null;
  if (!shouldOffload) return syncResult;
  return workerResult && workerResult.key === pairKey ? workerResult.diff : null;
}
