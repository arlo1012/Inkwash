import type { ChatTurn } from '../schemas/agent.js';
import type {
  EditTraceCreatePayload,
  TraceChatTurnEntry,
  TraceRevisionEntry,
  TraceVerdict,
} from '../schemas/traces.js';
import type { RevisionNode, WorkspaceProject } from '../schemas/vcs.js';

const MAX_REVISIONS = 80;
const MAX_CHAT_TURNS = 120;
const MAX_TURN_CONTENT = 8000;
const MAX_TOOL_ARGS = 8000;

function trimText(value: string, maxLen: number): string {
  if (value.length <= maxLen) return value;
  return `${value.slice(0, Math.max(0, maxLen - 1))}…`;
}

function toTraceRevision(rev: RevisionNode, isOnMainLine: boolean): TraceRevisionEntry {
  return {
    id: rev.id,
    shortHash: rev.shortHash,
    parentId: rev.parentId,
    branch: rev.branch,
    isOnMainLine,
    actor: rev.actor,
    message: trimText(rev.message, 300),
    content: rev.content.slice(0, 60000),
    charCount: rev.charCount,
    paragraphCount: rev.paragraphCount,
    linkedTurnId: rev.linkedTurnId ?? null,
    scanSummary: rev.scanReport?.summary ?? null,
    scanWindows: (rev.scanReport?.windows ?? []).slice(0, 200),
    scanParagraphs: (rev.scanReport?.paragraphs ?? []).slice(0, 200),
    fidelityDiff: rev.fidelityDiff ?? null,
    similarityFromParent: rev.similarityFromParent ?? null,
    warnings: (rev.warnings ?? []).slice(0, 30).map((w) => trimText(w, 500)),
    createdAt: rev.createdAt,
  };
}

function walkMainLine(project: WorkspaceProject): RevisionNode[] {
  const chain: RevisionNode[] = [];
  const visited = new Set<string>();
  let cur: RevisionNode | undefined = project.revisions[project.headRevisionId];
  while (cur && !visited.has(cur.id)) {
    visited.add(cur.id);
    chain.push(cur);
    cur = cur.parentId ? project.revisions[cur.parentId] : undefined;
  }
  chain.reverse();
  return chain;
}

function sanitizeChatTurn(turn: ChatTurn): TraceChatTurnEntry {
  return {
    id: turn.id.slice(0, 80),
    role: turn.role,
    content: trimText(turn.content, MAX_TURN_CONTENT),
    toolCalls: (turn.toolCalls ?? []).slice(0, 60).map((tc) => ({
      id: tc.id.slice(0, 80),
      name: tc.name.slice(0, 64),
      argsPreview: trimText(tc.argsJson ?? '', MAX_TOOL_ARGS),
      status: tc.status.slice(0, 32),
      ...(tc.summary ? { summary: trimText(tc.summary, 400) } : {}),
      ...(tc.error ? { error: trimText(tc.error, 600) } : {}),
      ...(tc.createdRevisionId !== undefined ? { createdRevisionId: tc.createdRevisionId } : {}),
      ...(typeof tc.durationMs === 'number' && tc.durationMs >= 0
        ? { durationMs: Math.round(tc.durationMs) }
        : typeof tc.startedAt === 'number' &&
            typeof tc.completedAt === 'number' &&
            tc.completedAt >= tc.startedAt
          ? { durationMs: Math.round(tc.completedAt - tc.startedAt) }
          : {}),
      ...(typeof tc.startedAt === 'number' ? { startedAt: tc.startedAt } : {}),
      ...(typeof tc.completedAt === 'number' ? { completedAt: tc.completedAt } : {}),
    })),
    linkedRevisionIds: (turn.linkedRevisionIds ?? []).slice(0, 60),
    ...(typeof turn.usage?.inputTokens === 'number' && turn.usage.inputTokens >= 0
      ? { inputTokens: turn.usage.inputTokens }
      : {}),
    ...(typeof turn.usage?.outputTokens === 'number' && turn.usage.outputTokens >= 0
      ? { outputTokens: turn.usage.outputTokens }
      : {}),
    ...(typeof turn.usage?.cachedInputTokens === 'number' && turn.usage.cachedInputTokens >= 0
      ? { cachedInputTokens: turn.usage.cachedInputTokens }
      : {}),
    ...(typeof turn.usage?.cacheCreationInputTokens === 'number' &&
    turn.usage.cacheCreationInputTokens >= 0
      ? { cacheCreationInputTokens: turn.usage.cacheCreationInputTokens }
      : {}),
    ...(turn.error ? { error: trimText(turn.error, 600) } : {}),
    createdAt: turn.createdAt,
  };
}

export interface BuildEditTraceParams {
  project: WorkspaceProject;
  turns?: readonly ChatTurn[];
  modelId?: string | null;
  assistantModel?: string | null;
  verdict?: TraceVerdict;
  zhuqueResult?: string;
  tags?: readonly string[];
  note?: string;
  includeSideBranches?: boolean;
  includeChatTurns?: boolean;
}

/**
 * Packages the current document's multi-round revision DAG (main lineage + optional side branches)
 * and sanitized agent tool trajectory into a compact, training-ready trace payload.
 */
export function buildEditTracePayload(params: BuildEditTraceParams): EditTraceCreatePayload {
  const {
    project,
    turns = [],
    modelId = null,
    assistantModel = null,
    verdict = 'other',
    zhuqueResult = '',
    tags = [],
    note = '',
    includeSideBranches = true,
    includeChatTurns = true,
  } = params;

  const mainNodes = walkMainLine(project);
  const mainIdSet = new Set(mainNodes.map((n) => n.id));

  // Keep root + most recent main-line nodes if a chapter somehow exceeded MAX_REVISIONS.
  const keptMainNodes =
    mainNodes.length <= MAX_REVISIONS
      ? mainNodes
      : [mainNodes[0]!, ...mainNodes.slice(-(MAX_REVISIONS - 1))];

  const sideNodes = includeSideBranches
    ? Object.values(project.revisions)
        .filter((r) => !mainIdSet.has(r.id))
        .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
        .slice(-Math.max(0, MAX_REVISIONS - keptMainNodes.length))
    : [];

  const revisions: TraceRevisionEntry[] = [
    ...keptMainNodes.map((r) => toTraceRevision(r, true)),
    ...sideNodes.map((r) => toTraceRevision(r, false)),
  ];

  const includedTurns = includeChatTurns ? turns.slice(-MAX_CHAT_TURNS).map(sanitizeChatTurn) : [];

  const actorCounts: Record<string, number> = {};
  for (const rev of revisions) {
    actorCounts[rev.actor] = (actorCounts[rev.actor] ?? 0) + 1;
  }

  const toolCounts: Record<string, number> = {};
  let toolCallCount = 0;
  let totalToolDurationMs = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalCachedInputTokens = 0;
  let totalCacheCreationInputTokens = 0;
  for (const turn of includedTurns) {
    totalInputTokens += turn.inputTokens ?? 0;
    totalOutputTokens += turn.outputTokens ?? 0;
    totalCachedInputTokens += turn.cachedInputTokens ?? 0;
    totalCacheCreationInputTokens += turn.cacheCreationInputTokens ?? 0;
    for (const tc of turn.toolCalls) {
      toolCallCount += 1;
      toolCounts[tc.name] = (toolCounts[tc.name] ?? 0) + 1;
      totalToolDurationMs += tc.durationMs ?? 0;
    }
  }

  const timestamps: number[] = [];
  for (const rev of revisions) {
    const ms = Date.parse(rev.createdAt);
    if (Number.isFinite(ms)) timestamps.push(ms);
  }
  for (const turn of includedTurns) {
    const ms = Date.parse(turn.createdAt);
    if (Number.isFinite(ms)) timestamps.push(ms);
  }
  const durationSec =
    timestamps.length >= 2
      ? Math.max(0, Math.round((Math.max(...timestamps) - Math.min(...timestamps)) / 1000))
      : 0;

  const firstMain = keptMainNodes[0];
  const lastMain = keptMainNodes[keptMainNodes.length - 1];
  const firstScanned = keptMainNodes.find((r) => r.scanReport?.summary);
  const lastScanned = [...keptMainNodes].reverse().find((r) => r.scanReport?.summary);

  const normalizedTags = [...new Set(tags.map((t) => t.trim()).filter(Boolean))].slice(0, 16);

  return {
    schemaVersion: 1,
    projectId: project.id,
    projectTitle: project.title.trim() || '未命名章节',
    headRevisionId: project.headRevisionId,
    modelId: modelId?.trim() || null,
    assistantModel: assistantModel?.trim() || null,
    policy: project.policy,
    knownEntities: (project.knownEntities ?? []).slice(0, 200),
    verdict,
    zhuqueResult: zhuqueResult.trim().slice(0, 200),
    tags: normalizedTags,
    note: note.trim().slice(0, 2000),
    includeSideBranches,
    includeChatTurns,
    stats: {
      revisionCount: revisions.length,
      mainLineCount: keptMainNodes.length,
      sideBranchCount: sideNodes.length,
      turnCount: includedTurns.length,
      toolCallCount,
      durationSec,
      totalToolDurationMs,
      totalInputTokens,
      totalOutputTokens,
      totalCachedInputTokens,
      totalCacheCreationInputTokens,
      actorCounts,
      toolCounts,
      initialChars: firstMain?.charCount ?? 0,
      finalChars: lastMain?.charCount ?? 0,
      initialParagraphs: firstMain?.paragraphCount ?? 0,
      finalParagraphs: lastMain?.paragraphCount ?? 0,
      initialSegAi: firstScanned?.scanReport?.summary.segmentAiProb ?? null,
      finalSegAi: lastScanned?.scanReport?.summary.segmentAiProb ?? null,
      initialWinMax: firstScanned?.scanReport?.summary.windowMaxAiProb ?? null,
      finalWinMax: lastScanned?.scanReport?.summary.windowMaxAiProb ?? null,
    },
    revisions,
    chatTurns: includedTurns,
  };
}
