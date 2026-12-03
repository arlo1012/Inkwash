import {
  formatParagraphRanges,
  getHeadRevision,
  mergeParagraphNumbers,
  parseParagraphs,
  resolveScopeToHead,
  type ChatTurn,
  type RevisionNode,
  type WorkspaceProject,
} from '@inkwash/core';
import type { ActiveScope, AgentSendOptions } from './types';

/**
 * Maps paragraph ranges expressed against `baseRevisionId` onto the current head by exact
 * text identity. Returns null when any range can no longer be located.
 */
export function mapRangesToHead(
  project: WorkspaceProject,
  baseRevisionId: string | undefined,
  ranges: Array<{ from: number; to?: number }>,
): Array<{ from: number; to: number }> | null {
  const head = getHeadRevision(project);
  const norm = ranges.map((r) => ({ from: r.from, to: r.to ?? r.from }));
  if (!baseRevisionId || baseRevisionId === head.id) {
    const headParasCount = parseParagraphs(head.content).length;
    return norm.every((r) => r.from >= 1 && r.to >= r.from && r.to <= headParasCount) ? norm : null;
  }
  const base = project.revisions[baseRevisionId];
  if (!base) return null;
  const baseParas = parseParagraphs(base.content).map((p) => p.text);
  const headParas = parseParagraphs(head.content).map((p) => p.text);
  const out: Array<{ from: number; to: number }> = [];
  for (const r of norm) {
    const span = baseParas.slice(r.from - 1, r.to);
    if (span.length !== r.to - r.from + 1) return null;
    const hits: number[] = [];
    for (let i = 0; i + span.length <= headParas.length; i += 1) {
      if (span.every((t, k) => headParas[i + k] === t)) hits.push(i);
    }
    if (hits.length === 0) return null;
    const best = hits.reduce((a, b) =>
      Math.abs(a - (r.from - 1)) <= Math.abs(b - (r.from - 1)) ? a : b,
    );
    out.push({ from: best + 1, to: best + span.length });
  }
  return out;
}

/**
 * Walks the DAG parent chain from `head` to locate the manuscript content immediately
 * prior to the most recent engine rewrite/patch, used for soft AI-revert warnings.
 */
export function findPreEngineContent(project: WorkspaceProject, head: RevisionNode): string | null {
  const visited = new Set<string>();
  let cur: RevisionNode | undefined = head;
  for (let depth = 0; depth < 32 && cur; depth += 1) {
    if (visited.has(cur.id)) break;
    visited.add(cur.id);
    if (cur.actor === 'engine-rewrite' || cur.actor === 'engine-patch') {
      const parent = cur.parentId ? project.revisions[cur.parentId] : undefined;
      return parent ? parent.content : null;
    }
    cur = cur.parentId ? project.revisions[cur.parentId] : undefined;
  }
  return null;
}

export function buildScopedTurnInput(
  headRevisionId: string,
  text: string,
  opts?: AgentSendOptions,
): {
  initialScope: ActiveScope;
  modelMessage: string;
  userTurn: ChatTurn;
} {
  const contextNums = [...new Set(opts?.contextNums ?? [])].sort((a, b) => a - b);
  const initialScope: ActiveScope =
    contextNums.length > 0
      ? { allowedParagraphs: contextNums, baseRevisionId: headRevisionId }
      : null;

  let modelMessage = text;
  if (contextNums.length > 0) {
    const label = formatParagraphRanges(mergeParagraphNumbers(contextNums));
    modelMessage = [
      text,
      '',
      `【本轮限定范围】用户选中了 ${label}（基于当前版本的段号）。只允许修改这些段落；若修改中发生拆段/并段，系统会自动同步更新最新选区段号，请始终以最新段号为准；如需改动选区外段落，请先说明理由并征得同意。`,
      ...(opts?.contextNotes?.length
        ? ['【作者对这些段落的批注】', ...opts.contextNotes.map((n) => `- ${n}`)]
        : []),
    ].join('\n');
  }

  const userTurn: ChatTurn = {
    id: `user_${Date.now().toString(36)}`,
    role: 'user',
    content: contextNums.length
      ? `${text}\n\n〔附带所选 ${formatParagraphRanges(mergeParagraphNumbers(contextNums))}〕`
      : text,
    toolCalls: [],
    linkedRevisionIds: [],
    createdAt: new Date().toISOString(),
  };

  return { initialScope, modelMessage, userTurn };
}

/** Tracks and remaps a turn's paragraph scope across document edits. */
export function createScopeTracker(initialScope: ActiveScope) {
  let latestScope: ActiveScope = initialScope
    ? { ...initialScope, allowedParagraphs: [...initialScope.allowedParagraphs] }
    : null;

  const syncScopeToDoc = (doc: WorkspaceProject): ActiveScope => {
    latestScope = resolveScopeToHead(doc, latestScope);
    return latestScope;
  };

  const formatCurrentScopeLabel = (doc?: WorkspaceProject): string => {
    const active = doc ? syncScopeToDoc(doc) : latestScope;
    if (!active || active.allowedParagraphs.length === 0) return '（无剩余选区段落）';
    return formatParagraphRanges(mergeParagraphNumbers(active.allowedParagraphs));
  };

  const inScope = (doc: WorkspaceProject, ranges: Array<{ from: number; to: number }>): boolean => {
    const active = syncScopeToDoc(doc);
    if (!active) return true;
    const allowed = new Set(active.allowedParagraphs);
    return ranges.every((r) => {
      for (let n = r.from; n <= r.to; n += 1) if (!allowed.has(n)) return false;
      return true;
    });
  };

  const formatScopeShiftNotice = (
    prevAllowed: number[] | null,
    nextDoc: WorkspaceProject,
  ): string | null => {
    if (!prevAllowed || !latestScope) return null;
    const updated = syncScopeToDoc(nextDoc);
    if (!updated) return null;
    const changed =
      updated.allowedParagraphs.length !== prevAllowed.length ||
      updated.allowedParagraphs.some((n, idx) => n !== prevAllowed[idx]);
    if (!changed) return null;
    const totalNow = parseParagraphs(getHeadRevision(nextDoc).content).length;
    const nextLabel = updated.allowedParagraphs.length
      ? formatParagraphRanges(mergeParagraphNumbers(updated.allowedParagraphs))
      : '（无剩余选区段落）';
    return `【选区段号已自动同步】本次改动改变了段落位置（当前全文共 ${totalNow} 段），本轮允许修改的选区已同步更新为：${nextLabel}（未选段落继续严格隔离，后续调用请以最新段号为准）。`;
  };

  return {
    getLatestScope: () => latestScope,
    syncScopeToDoc,
    formatCurrentScopeLabel,
    inScope,
    formatScopeShiftNotice,
  };
}
