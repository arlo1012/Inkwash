import { computeArticleDiff, type ArticleDiffResult, type RevisionNode } from '@inkwash/core/engine';

export interface DiffWorkerRequest {
  id: number;
  base: RevisionNode;
  target: RevisionNode;
  knownEntities: string[];
}

export interface DiffWorkerResponse {
  id: number;
  result?: ArticleDiffResult;
  error?: string;
}

self.onmessage = (event: MessageEvent<DiffWorkerRequest>) => {
  const { id, base, target, knownEntities } = event.data;
  try {
    const result = computeArticleDiff(base, target, knownEntities);
    const resp: DiffWorkerResponse = { id, result };
    self.postMessage(resp);
  } catch (err) {
    const resp: DiffWorkerResponse = {
      id,
      error: err instanceof Error ? err.message : String(err),
    };
    self.postMessage(resp);
  }
};
