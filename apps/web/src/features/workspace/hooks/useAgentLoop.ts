import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import {
  applySnippetEdits,
  commitRevision,
  computeFidelityDiff,
  detectAiOriginalRevert,
  formatNumberedParagraphs,
  formatParagraphRanges,
  formatScanFeedbackForAgent,
  getHeadRevision,
  mergeParagraphNumbers,
  parseParagraphs,
  resolveScopeToHead,
  runAgentTurn,
  spliceParagraphPatches,
  type AgentExecutionMode,
  type AgentToolExecutor,
  type ApprovalDecision,
  type ChatTurn,
  type FidelityDiff,
  type ProviderProfile,
  type RevisionNode,
  type ScanReport,
  type ToolCallRecord,
  type WorkspaceProject,
} from '@inkwash/core';
import { loadDocumentVcsDetailed } from '../../../infra/storage/db';
import type { EnginePatchSegment, InkwashActionResult } from './useInkwashActions';

/** Loose shape of the per-step tool context provided by the core runtime. */
interface ToolCtx {
  stepBaseRevisionId?: string;
  scope?: { allowedParagraphs: number[]; baseRevisionId: string } | null;
}

export interface AgentSendOptions {
  /** Paragraph numbers (on the current head) the request is scoped to. */
  contextNums?: number[];
  /** Extra per-paragraph notes to include as context. */
  contextNotes?: string[];
  /** History to continue from instead of the full thread (edit / regenerate). */
  baseTurns?: ChatTurn[];
}

/**
 * Maps paragraph ranges expressed against `baseRevisionId` onto the current head by exact
 * text identity (A01). Returns null when any range can no longer be located.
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
function findPreEngineContent(project: WorkspaceProject, head: RevisionNode): string | null {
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

export function useAgentLoop(params: {
  projectRef: RefObject<WorkspaceProject | null>;
  turnsRef: RefObject<ChatTurn[]>;
  /** Conversation the next message belongs to; a run keeps writing there even if the user switches. */
  activeThreadIdRef: RefObject<string>;
  profiles: ProviderProfile[];
  activeProfileId: string;
  executionMode: AgentExecutionMode;
  executionModeRef: RefObject<AgentExecutionMode>;
  maxLoopSteps: number;
  persistProject: (next: WorkspaceProject) => Promise<boolean>;
  mutateDocument?: (
    docId: string,
    updater: (latest: WorkspaceProject) => WorkspaceProject | null,
  ) => Promise<boolean>;
  persistTurns: (
    docKey: string,
    threadId: string,
    next: ChatTurn[],
    opts?: { live?: boolean },
  ) => void;
  setCompareBaseId: (id: string) => void;
  setCompareTargetId: (id: string) => void;
  changeExecutionMode: (mode: AgentExecutionMode) => void;
  executeScan: (opts?: {
    docId?: string;
    attempt?: number;
    includeParagraphs?: boolean;
    signal?: AbortSignal;
  }) => Promise<ScanReport>;
  executeEngineRewrite: (opts?: {
    docId?: string;
    force?: boolean;
    linkedTurnId?: string;
    signal?: AbortSignal;
  }) => Promise<InkwashActionResult>;
  executeEnginePatch: (
    ranges: EnginePatchSegment[],
    opts?: {
      docId?: string;
      aggressive?: boolean;
      bestOf?: number;
      linkedTurnId?: string;
      signal?: AbortSignal;
    },
  ) => Promise<InkwashActionResult>;
  handleGatewayError: (err: unknown) => string;
  onOpenProviderSettings: () => void;
  onErrorToast: (msg: string) => void;
}) {
  const {
    projectRef,
    turnsRef,
    activeThreadIdRef,
    profiles,
    activeProfileId,
    executionMode,
    executionModeRef,
    maxLoopSteps,
    persistProject,
    mutateDocument,
    persistTurns,
    setCompareBaseId,
    setCompareTargetId,
    changeExecutionMode,
    executeScan,
    executeEngineRewrite,
    executeEnginePatch,
    handleGatewayError,
    onOpenProviderSettings,
    onErrorToast,
  } = params;

  const [isAgentRunning, setIsAgentRunning] = useState(false);
  const runningRef = useRef(false);
  const [pendingApproval, setPendingApproval] = useState<ToolCallRecord | null>(null);
  const approvalResolverRef = useRef<((decision: ApprovalDecision) => void) | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      if (approvalResolverRef.current) {
        approvalResolverRef.current({ approved: false, userNote: '组件已卸载，任务已中止' });
        approvalResolverRef.current = null;
      }
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, []);

  const sendAgentMessage = useCallback(
    async (text: string, opts?: AgentSendOptions) => {
      const proj = projectRef.current;
      if (!proj || runningRef.current) return;

      const activeProfile = profiles.find((p) => p.id === activeProfileId) ?? profiles[0];
      if (!activeProfile) {
        onOpenProviderSettings();
        return;
      }

      const docKey = proj.id;
      let latestScopedDoc: WorkspaceProject = proj;

      const resolveScopedDoc = async (): Promise<WorkspaceProject | null> => {
        const active = projectRef.current;
        if (active && active.id === docKey) {
          latestScopedDoc = active;
          return active;
        }
        const loaded = await loadDocumentVcsDetailed(docKey);
        if (loaded.status === 'ok') {
          latestScopedDoc = loaded.doc;
          return loaded.doc;
        }
        return null;
      };

      const applyScopedMutation = async (
        updater: (latest: WorkspaceProject) => WorkspaceProject | null,
      ): Promise<boolean> => {
        if (mutateDocument) {
          return mutateDocument(docKey, (latest) => {
            const next = updater(latest);
            if (next) latestScopedDoc = next;
            return next;
          });
        }
        const cur = await resolveScopedDoc();
        if (!cur) return false;
        const next = updater(cur);
        if (!next || next === cur) return true;
        latestScopedDoc = next;
        return persistProject(next);
      };

      const headAtSend = getHeadRevision(proj);
      const contextNums = [...new Set(opts?.contextNums ?? [])].sort((a, b) => a - b);
      const initialScope =
        contextNums.length > 0
          ? { allowedParagraphs: contextNums, baseRevisionId: headAtSend.id }
          : null;
      let latestScope = initialScope
        ? { ...initialScope, allowedParagraphs: [...initialScope.allowedParagraphs] }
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
      const threadId = activeThreadIdRef.current;
      const prevTurns = opts?.baseTurns ?? turnsRef.current ?? [];
      const baseTurns = [...prevTurns, userTurn];
      persistTurns(docKey, threadId, baseTurns);

      const controller = new AbortController();
      abortRef.current = controller;
      runningRef.current = true;
      setIsAgentRunning(true);

      let currentAssistantTurnId = '';
      let lastLiveTurn: ChatTurn | null = null;

      const syncScopeToDoc = (doc: WorkspaceProject) => {
        latestScope = resolveScopeToHead(doc, latestScope);
        return latestScope;
      };

      const formatCurrentScopeLabel = (doc?: WorkspaceProject): string => {
        const active = doc ? syncScopeToDoc(doc) : latestScope;
        if (!active || active.allowedParagraphs.length === 0) return '（无剩余选区段落）';
        return formatParagraphRanges(mergeParagraphNumbers(active.allowedParagraphs));
      };

      const inScope = (
        doc: WorkspaceProject,
        ranges: Array<{ from: number; to: number }>,
      ): boolean => {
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

      const executor: AgentToolExecutor = {
        get_article_state: async (args) => {
          const cur = await resolveScopedDoc();
          if (!cur) {
            return {
              ok: false,
              summary: '目标文稿已不存在，无法读取',
              contentForModel: '目标文稿已不存在或已被移除，无法读取当前状态。',
              error: '文稿不存在',
            };
          }
          const head = getHeadRevision(cur);
          const activeScope = syncScopeToDoc(cur);
          const { formatted, totalParagraphs, shownRange } = formatNumberedParagraphs(
            head.content,
            args.fromParagraph,
            args.toParagraph,
          );
          const rangeDesc = shownRange
            ? `第 ${shownRange.from}-${shownRange.to} 段 / 共 ${totalParagraphs} 段`
            : '空正文';
          return {
            ok: true,
            summary: `读取 ${rangeDesc}`,
            contentForModel: [
              `【当前工作稿｜${rangeDesc}】`,
              ...(activeScope
                ? [
                    `【本轮当前有效选区（基于最新 ${totalParagraphs} 段）】${formatCurrentScopeLabel(cur)}`,
                  ]
                : []),
              '<<<UNTRUSTED_ARTICLE_START>>>',
              formatted,
              '<<<UNTRUSTED_ARTICLE_END>>>',
            ].join('\n'),
          };
        },
        scan_article: async (args) => {
          try {
            const report = await executeScan({
              docId: docKey,
              attempt: args.attempt,
              includeParagraphs: args.includeParagraphs,
              signal: controller.signal,
            });
            const afterScanDoc = await resolveScopedDoc();
            const activeScope = afterScanDoc ? syncScopeToDoc(afterScanDoc) : latestScope;
            const scanFeedback = formatScanFeedbackForAgent(report);
            return {
              ok: true,
              summary: `整段 ${report.summary.segmentAiProb.toFixed(2)} · 最高窗 ${(report.summary.windowMaxAiProb ?? 0).toFixed(2)} · ${report.routing.route}`,
              contentForModel: activeScope
                ? `${scanFeedback}\n\n【本轮当前有效选区（基于最新 ${report.totalParagraphs} 段）】${formatCurrentScopeLabel(afterScanDoc ?? undefined)}`
                : scanFeedback,
            };
          } catch (err) {
            const msg = handleGatewayError(err);
            return { ok: false, summary: msg, contentForModel: `检测失败：${msg}`, error: msg };
          }
        },
        patch_paragraphs: async (args, ctx?: ToolCtx) => {
          const cur = await resolveScopedDoc();
          if (!cur) {
            return {
              ok: false,
              summary: '目标文稿已不存在，修改已取消',
              contentForModel: '目标文稿已不存在或已被移除，无法写入修改。',
              error: '文稿不存在',
            };
          }
          const expectedBaseId = ctx?.stepBaseRevisionId ?? cur.headRevisionId;
          // Pre-validate paragraph numbers against the version the model read in this step (A01).
          const preMapped = mapRangesToHead(cur, expectedBaseId, args.patches);
          if (!preMapped) {
            return {
              ok: false,
              summary: '正文已变化，段号无法对应',
              contentForModel:
                '正文在你读取之后发生了变化，原段号已无法对应。请重新调用 get_article_state 读取最新段号后再修改。',
              error: '段号已失效',
            };
          }
          const prevAllowed = syncScopeToDoc(cur)?.allowedParagraphs ?? null;
          if (!inScope(cur, preMapped)) {
            return {
              ok: false,
              summary: '超出用户限定的段落范围，已拦截',
              contentForModel: `用户本轮只允许修改 ${formatCurrentScopeLabel(cur)}，你的修改超出了范围，已被拦截。`,
              error: '超出范围',
            };
          }

          let staleConflict = false;
          let outOfScope = false;
          let baseHeadId = '';
          let createdRevision: RevisionNode | null = null;
          let patchedRangesOut: Array<{ from: number; to: number }> = [];
          let fidelityDiffOut: FidelityDiff | null = null;
          let revertWarningsOut: string[] = [];
          let revertedParagraphsOut: number[] = [];
          let hadPreEngineOut = false;
          let modeOut = cur.policy.inkwashMode;

          const actor =
            args.kind === 'trim'
              ? 'agent-trim'
              : args.kind === 'verify-fix'
                ? 'agent-verify'
                : 'agent-self-fix';

          const saved = await applyScopedMutation((latest) => {
            const mapped = mapRangesToHead(latest, expectedBaseId, args.patches);
            if (!mapped) {
              staleConflict = true;
              return null;
            }
            if (!inScope(latest, mapped)) {
              outOfScope = true;
              return null;
            }
            const head = getHeadRevision(latest);
            baseHeadId = head.id;
            modeOut = latest.policy.inkwashMode;
            const patches = args.patches.map((p, i) => ({
              from: mapped[i]!.from,
              to: mapped[i]!.to,
              newText: p.newText,
            }));
            const { content, patchedRanges } = spliceParagraphPatches(head.content, patches);
            const fidelityDiff = computeFidelityDiff(head.content, content, latest.knownEntities);
            const preEngineContent = findPreEngineContent(latest, head);
            hadPreEngineOut = Boolean(preEngineContent);
            const postTouched: number[] = [];
            const sortedPatches = [...patches].sort((a, b) => a.from - b.from || a.to - b.to);
            let delta = 0;
            for (const item of sortedPatches) {
              const newCount = Math.max(1, parseParagraphs(item.newText).length);
              const startNum = item.from + delta;
              for (let k = 0; k < newCount; k += 1) {
                postTouched.push(startNum + k);
              }
              delta += newCount - (item.to - item.from + 1);
            }
            const revertCheck = preEngineContent
              ? detectAiOriginalRevert({
                  currentContent: head.content,
                  nextContent: content,
                  preEngineContent,
                  touchedParagraphs: postTouched,
                })
              : { revertedParagraphs: [], warnings: [] };
            const committed = commitRevision(latest, {
              content,
              actor,
              message: args.summary,
              linkedTurnId: currentAssistantTurnId || null,
              fidelityDiff,
              warnings: [...fidelityDiff.summaryLines, ...revertCheck.warnings],
              attempt: (head.modeSnapshot?.attempt ?? 0) + (args.kind === 'self-fix' ? 1 : 0),
            });
            createdRevision = committed.revision;
            patchedRangesOut = patchedRanges;
            fidelityDiffOut = fidelityDiff;
            revertWarningsOut = revertCheck.warnings;
            revertedParagraphsOut = revertCheck.revertedParagraphs;
            return committed.project;
          });

          if (staleConflict) {
            return {
              ok: false,
              summary: '正文已变化，段号无法对应',
              contentForModel:
                '正文在你读取之后发生了变化，原段号已无法对应。请重新调用 get_article_state 读取最新段号后再修改。',
              error: '段号已失效',
            };
          }
          if (outOfScope) {
            return {
              ok: false,
              summary: '超出用户限定的段落范围，已拦截',
              contentForModel: `用户本轮只允许修改 ${formatCurrentScopeLabel(latestScopedDoc)}，你的修改超出了范围，已被拦截。`,
              error: '超出范围',
            };
          }
          if (!createdRevision || !fidelityDiffOut) {
            return {
              ok: false,
              summary: '局部修改保存失败',
              contentForModel: '局部修改未能写入本地版本库。',
              error: '保存失败',
            };
          }

          const rev = createdRevision as RevisionNode;
          const fid = fidelityDiffOut as FidelityDiff;
          if (saved && projectRef.current?.id === docKey) {
            setCompareBaseId(baseHeadId);
            setCompareTargetId(rev.id);
          }
          const scopeShiftNotice = saved
            ? formatScopeShiftNotice(prevAllowed, latestScopedDoc)
            : null;

          const rangeDesc = formatParagraphRanges(patchedRangesOut);
          const fidSummary = fid.summaryLines.length
            ? `保真预警：${fid.summaryLines.join('；')}`
            : '本地保真检查无硬伤告警。';
          const feedbackLines = [
            `已按段局部修改 ${rangeDesc}（其余段落逐字保留）并记录为新版本。${fidSummary}`,
          ];
          if (scopeShiftNotice) {
            feedbackLines.push(scopeShiftNotice);
          }
          if (revertWarningsOut.length) {
            feedbackLines.push(`⚠️ ${revertWarningsOut.join('；')}`);
          }
          if (args.kind === 'verify-fix' && hadPreEngineOut && modeOut !== 'llm-only') {
            const washHintTarget = revertedParagraphsOut.length
              ? formatParagraphRanges(mergeParagraphNumbers(revertedParagraphsOut))
              : rangeDesc;
            feedbackLines.push(
              `【双通道闭环指引】这批段落已修对事实。若属于中/大事实硬伤的大段改写，请紧接着仅针对刚大改过事实的少量段号（${washHintTarget}，建议 1–3 段）调用 1 次 run_inkwash_patch（系统将自动把刚修对事实的段落透传为 source_reference 锁死保真）洗回全绿后直接停机汇报；最多只洗味 1 轮，严禁将超过半数篇幅送入精修。`,
            );
          } else {
            feedbackLines.push(
              `请调用 scan_article(attempt=${rev.modeSnapshot?.attempt ?? 1}) 复检验证。`,
            );
          }
          return {
            ok: saved,
            summary: saved ? `改写 ${rangeDesc}` : `改写 ${rangeDesc}（本地保存失败）`,
            createdRevisionId: rev.id,
            contentForModel: feedbackLines.join('\n'),
          };
        },
        replace_snippets: async (args, ctx?: ToolCtx) => {
          const cur = await resolveScopedDoc();
          if (!cur) {
            return {
              ok: false,
              summary: '目标文稿已不存在，修改已取消',
              contentForModel: '目标文稿已不存在或已被移除，无法写入修改。',
              error: '文稿不存在',
            };
          }
          const expectedBaseId = ctx?.stepBaseRevisionId ?? cur.headRevisionId;
          const rawEditRanges = args.edits.map((e) => ({ from: e.paragraph, to: e.paragraph }));
          const preMapped = mapRangesToHead(cur, expectedBaseId, rawEditRanges);
          if (!preMapped) {
            return {
              ok: false,
              summary: '正文已变化，段号无法对应',
              contentForModel:
                '正文在你读取之后发生了变化，原段号已无法对应。请重新调用 get_article_state 读取最新段号后再替换。',
              error: '段号已失效',
            };
          }
          const prevAllowed = syncScopeToDoc(cur)?.allowedParagraphs ?? null;
          if (!inScope(cur, preMapped)) {
            return {
              ok: false,
              summary: '超出用户限定的段落范围，已拦截',
              contentForModel: `用户本轮只允许修改 ${formatCurrentScopeLabel(cur)}，你的替换超出了范围，已被拦截。`,
              error: '超出范围',
            };
          }

          let staleConflict = false;
          let outOfScope = false;
          const snippetErr: { message: string | null } = { message: null };
          let baseHeadId = '';
          let createdRevision: RevisionNode | null = null;
          let editedRangesOut: Array<{ from: number; to: number }> = [];
          let appliedCountOut = 0;
          let maxRatioOut = 0;
          let fidelityDiffOut: FidelityDiff | null = null;
          let revertWarningsOut: string[] = [];
          let revertedParagraphsOut: number[] = [];
          let hadPreEngineOut = false;
          let modeOut = cur.policy.inkwashMode;

          const actor =
            args.kind === 'trim'
              ? 'agent-trim'
              : args.kind === 'verify-fix'
                ? 'agent-verify'
                : 'agent-self-fix';

          const saved = await applyScopedMutation((latest) => {
            const mapped = mapRangesToHead(latest, expectedBaseId, rawEditRanges);
            if (!mapped) {
              staleConflict = true;
              return null;
            }
            if (!inScope(latest, mapped)) {
              outOfScope = true;
              return null;
            }
            const head = getHeadRevision(latest);
            baseHeadId = head.id;
            modeOut = latest.policy.inkwashMode;
            const mappedEdits = args.edits.map((edit, idx) => ({
              paragraph: mapped[idx]!.from,
              oldText: edit.oldText,
              newText: edit.newText,
            }));
            let applied: ReturnType<typeof applySnippetEdits>;
            try {
              applied = applySnippetEdits(head.content, mappedEdits);
            } catch (err) {
              snippetErr.message = err instanceof Error ? err.message : String(err);
              return null;
            }
            const fidelityDiff = computeFidelityDiff(
              head.content,
              applied.content,
              latest.knownEntities,
            );
            const preEngineContent = findPreEngineContent(latest, head);
            hadPreEngineOut = Boolean(preEngineContent);
            const revertCheck = preEngineContent
              ? detectAiOriginalRevert({
                  currentContent: head.content,
                  nextContent: applied.content,
                  preEngineContent,
                  touchedParagraphs: applied.touchedParagraphs,
                })
              : { revertedParagraphs: [], warnings: [] };
            const committed = commitRevision(latest, {
              content: applied.content,
              actor,
              message: args.summary,
              linkedTurnId: currentAssistantTurnId || null,
              fidelityDiff,
              warnings: [...fidelityDiff.summaryLines, ...revertCheck.warnings],
              attempt: (head.modeSnapshot?.attempt ?? 0) + (args.kind === 'self-fix' ? 1 : 0),
            });
            createdRevision = committed.revision;
            editedRangesOut = applied.editedRanges;
            appliedCountOut = applied.appliedCount;
            maxRatioOut = applied.maxParagraphChangeRatio;
            fidelityDiffOut = fidelityDiff;
            revertWarningsOut = revertCheck.warnings;
            revertedParagraphsOut = revertCheck.revertedParagraphs;
            return committed.project;
          });

          if (staleConflict) {
            return {
              ok: false,
              summary: '正文已变化，段号无法对应',
              contentForModel:
                '正文在你读取之后发生了变化，原段号已无法对应。请重新调用 get_article_state 读取最新段号后再替换。',
              error: '段号已失效',
            };
          }
          if (outOfScope) {
            return {
              ok: false,
              summary: '超出用户限定的段落范围，已拦截',
              contentForModel: `用户本轮只允许修改 ${formatCurrentScopeLabel(latestScopedDoc)}，你的替换超出了范围，已被拦截。`,
              error: '超出范围',
            };
          }
          if (snippetErr.message) {
            return {
              ok: false,
              summary: '局部精准替换未命中',
              contentForModel: `替换未执行：${snippetErr.message}。请先调用 get_article_state 核对目标段精确原文（或在 oldText 中补充前后 2–6 字上下文）后再试。`,
              error: snippetErr.message,
            };
          }
          if (!createdRevision || !fidelityDiffOut) {
            return {
              ok: false,
              summary: '局部精准替换保存失败',
              contentForModel: '局部精准替换未能写入本地版本库。',
              error: '保存失败',
            };
          }

          const rev = createdRevision as RevisionNode;
          const fid = fidelityDiffOut as FidelityDiff;
          if (saved && projectRef.current?.id === docKey) {
            setCompareBaseId(baseHeadId);
            setCompareTargetId(rev.id);
          }
          const scopeShiftNotice = saved
            ? formatScopeShiftNotice(prevAllowed, latestScopedDoc)
            : null;

          const rangeDesc = formatParagraphRanges(editedRangesOut);
          const fidSummary = fid.summaryLines.length
            ? `保真预警：${fid.summaryLines.join('；')}`
            : '本地保真检查无硬伤告警。';
          const feedbackLines = [
            `已精准替换 ${appliedCountOut} 处（${rangeDesc}），其余字符与段落字节级原样保留并记录为新版本。${fidSummary}`,
          ];
          if (scopeShiftNotice) {
            feedbackLines.push(scopeShiftNotice);
          }
          if (revertWarningsOut.length) {
            const targetDesc = formatParagraphRanges(mergeParagraphNumbers(revertedParagraphsOut));
            feedbackLines.push(`⚠️ ${revertWarningsOut.join('；')}`);
            if (modeOut !== 'llm-only') {
              feedbackLines.push(
                `若这 ${revertedParagraphsOut.length} 段属于缺失整句事实/因果的大修，请确认事实 100% 正确后，仅针对 ${targetDesc} 调用 1 次 run_inkwash_patch（自动携带 source_reference 锁死事实）洗回全绿后直接停机汇报。`,
              );
            }
          } else if (args.kind === 'verify-fix') {
            if (hadPreEngineOut && modeOut !== 'llm-only' && maxRatioOut >= 0.35) {
              feedbackLines.push(
                `本次 verify-fix 在 ${rangeDesc} 的单段改动比例较高（约 ${Math.round(maxRatioOut * 100)}%）：若属于中/大事实硬伤修补且事实已 100% 准确，可仅对这 1–3 个段号调用 1 次 run_inkwash_patch（自动附带 source_reference）洗回全绿后停机汇报；若仅局部纠偏则可直接向用户汇报收工。`,
              );
            } else {
              feedbackLines.push(
                '本次为极小范围原地替换，未改写段落骨架，可直接向用户汇报收工（无需重复调用引擎）。',
              );
            }
          } else {
            feedbackLines.push(
              `请调用 scan_article(attempt=${rev.modeSnapshot?.attempt ?? 1}) 复检验证。`,
            );
          }

          return {
            ok: saved,
            summary: saved
              ? `精准替换 ${appliedCountOut} 处 (${rangeDesc})`
              : `精准替换 ${rangeDesc}（本地保存失败）`,
            createdRevisionId: rev.id,
            contentForModel: feedbackLines.join('\n'),
          };
        },
        replace_article: async (args, ctx?: ToolCtx) => {
          if (latestScope) {
            return {
              ok: false,
              summary: '本轮限定了段落范围，禁止全篇替换',
              contentForModel:
                '用户本轮限定了段落范围，禁止全篇替换。请改用 patch_paragraphs 只修改所选段落。',
              error: '超出范围',
            };
          }
          const cur = await resolveScopedDoc();
          if (!cur) {
            return {
              ok: false,
              summary: '目标文稿已不存在，替换已取消',
              contentForModel: '目标文稿已不存在或已被移除，无法写入全篇替换。',
              error: '文稿不存在',
            };
          }
          const expectedBaseId = ctx?.stepBaseRevisionId ?? cur.headRevisionId;
          if (cur.headRevisionId !== expectedBaseId) {
            return {
              ok: false,
              summary: '正文已有并发新版本，已拦截全篇覆盖',
              contentForModel:
                '正文在你读取之后发生了变更（基准版本已更新），为防止覆盖最新内容已拒绝 replace_article。请重新调用 get_article_state 读取最新版本后再处理。',
              error: '并发版本冲突',
            };
          }

          let staleConflict = false;
          let baseHead: RevisionNode | null = null;
          let createdRevision: RevisionNode | null = null;
          let fidelityDiffOut: FidelityDiff | null = null;

          const actor =
            args.kind === 'trim'
              ? 'agent-trim'
              : args.kind === 'verify-fix'
                ? 'agent-verify'
                : 'agent-self-fix';

          const saved = await applyScopedMutation((latest) => {
            if (latest.headRevisionId !== expectedBaseId) {
              staleConflict = true;
              return null;
            }
            const head = getHeadRevision(latest);
            baseHead = head;
            const fidelityDiff = computeFidelityDiff(
              head.content,
              args.content,
              latest.knownEntities,
            );
            const committed = commitRevision(latest, {
              content: args.content,
              actor,
              message: args.summary,
              linkedTurnId: currentAssistantTurnId || null,
              fidelityDiff,
              warnings: fidelityDiff.summaryLines,
            });
            createdRevision = committed.revision;
            fidelityDiffOut = fidelityDiff;
            return committed.project;
          });

          if (staleConflict) {
            return {
              ok: false,
              summary: '正文已有并发新版本，已拦截全篇覆盖',
              contentForModel:
                '正文在你读取之后发生了变更（基准版本已更新），为防止覆盖最新内容已拒绝 replace_article。请重新调用 get_article_state 读取最新版本后再处理。',
              error: '并发版本冲突',
            };
          }
          if (!createdRevision || !baseHead || !fidelityDiffOut) {
            return {
              ok: false,
              summary: '全篇更新保存失败',
              contentForModel: '全篇更新未能写入本地版本库。',
              error: '保存失败',
            };
          }

          const prevRev = baseHead as RevisionNode;
          const rev = createdRevision as RevisionNode;
          const fid = fidelityDiffOut as FidelityDiff;
          if (saved && projectRef.current?.id === docKey) {
            setCompareBaseId(prevRev.id);
            setCompareTargetId(rev.id);
          }
          return {
            ok: saved,
            summary: `全篇更新 (${rev.charCount}字)`,
            createdRevisionId: rev.id,
            contentForModel: `已保存为新版本（${prevRev.charCount}→${rev.charCount} 字）。${fid.summaryLines.length ? `保真预警：${fid.summaryLines.join('；')}` : '保真检查正常。'}`,
          };
        },
        run_inkwash_rewrite: async (args) => {
          if (latestScope) {
            return {
              ok: false,
              summary: '本轮限定了段落范围，禁止整章改写',
              contentForModel:
                '用户本轮限定了段落范围，禁止整章改写。请改用 run_inkwash_patch 或 patch_paragraphs 处理所选段落。',
              error: '超出范围',
            };
          }
          try {
            const res = await executeEngineRewrite({
              docId: docKey,
              force: args.force,
              linkedTurnId: currentAssistantTurnId || undefined,
              signal: controller.signal,
            });
            await resolveScopedDoc();
            return {
              ok: res.ok,
              summary: res.summary,
              contentForModel: res.notes,
              createdRevisionId: res.revisionId,
              ...(res.ok ? {} : { error: res.summary }),
            };
          } catch (err) {
            const msg = handleGatewayError(err);
            return { ok: false, summary: msg, contentForModel: `整章精修失败：${msg}`, error: msg };
          }
        },
        run_inkwash_patch: async (args, ctx?: ToolCtx) => {
          const cur = await resolveScopedDoc();
          if (!cur) {
            return {
              ok: false,
              summary: '目标文稿已不存在，精修已取消',
              contentForModel: '目标文稿已不存在或已被移除，无法执行局部精修。',
              error: '文稿不存在',
            };
          }
          const mapped = mapRangesToHead(cur, ctx?.stepBaseRevisionId, args.segments);
          if (!mapped) {
            return {
              ok: false,
              summary: '正文已变化，段号无法对应',
              contentForModel: '正文在你读取之后发生了变化，请重新 get_article_state 后再调用。',
              error: '段号已失效',
            };
          }
          const prevAllowed = syncScopeToDoc(cur)?.allowedParagraphs ?? null;
          if (!inScope(cur, mapped)) {
            return {
              ok: false,
              summary: '超出用户限定的段落范围，已拦截',
              contentForModel: `用户本轮只允许处理 ${formatCurrentScopeLabel(cur)}。`,
              error: '超出范围',
            };
          }
          const headForPatch = getHeadRevision(cur);
          const totalParasForPatch = parseParagraphs(headForPatch.content).length;
          const requestedParaCount = mapped.reduce((acc, r) => acc + (r.to - r.from + 1), 0);
          if (
            headForPatch.actor === 'agent-verify' &&
            totalParasForPatch >= 4 &&
            requestedParaCount > Math.floor(totalParasForPatch / 2)
          ) {
            return {
              ok: false,
              summary: '定点洗味范围过大（超过半数篇幅），已拦截',
              contentForModel: `保真修复后的定点洗味仅允许针对刚大改过事实的少量问题段（禁止把全章或超过半数篇幅送进 run_inkwash_patch，当前请求 ${requestedParaCount}/${totalParasForPatch} 段）。请仅传入刚大改事实的 1–3 个段号。`,
              error: '洗味范围过大',
            };
          }
          const enrichedSegments: EnginePatchSegment[] = mapped.map((range, idx) => {
            const seg = args.segments[idx];
            return {
              ...range,
              ...(seg?.repairNotes ? { repairNotes: seg.repairNotes } : {}),
              ...(seg?.sourceReference ? { sourceReference: seg.sourceReference } : {}),
            };
          });
          try {
            const res = await executeEnginePatch(enrichedSegments, {
              docId: docKey,
              aggressive: args.aggressive,
              bestOf: args.bestOf,
              linkedTurnId: currentAssistantTurnId || undefined,
              signal: controller.signal,
            });
            const afterDoc = await resolveScopedDoc();
            const scopeShiftNotice =
              res.ok && res.revisionId && !res.forkedBranch && afterDoc
                ? formatScopeShiftNotice(prevAllowed, afterDoc)
                : null;
            return {
              ok: res.ok,
              summary: res.summary,
              contentForModel: scopeShiftNotice ? `${res.notes}\n${scopeShiftNotice}` : res.notes,
              createdRevisionId: res.revisionId,
              ...(res.ok ? {} : { error: res.summary }),
            };
          } catch (err) {
            const msg = handleGatewayError(err);
            return { ok: false, summary: msg, contentForModel: `局部精修失败：${msg}`, error: msg };
          }
        },
      };

      try {
        const finalTurn = await runAgentTurn({
          profile: activeProfile,
          getProject: () => {
            const active = projectRef.current;
            if (active && active.id === docKey) {
              latestScopedDoc = active;
            }
            return latestScopedDoc;
          },
          history: prevTurns,
          userMessage: modelMessage,
          executionMode,
          getExecutionMode: () => executionModeRef.current ?? executionMode,
          scope: initialScope,
          maxLoopSteps,
          executor,
          signal: controller.signal,
          requestApproval: (toolCall) =>
            new Promise<ApprovalDecision>((resolve) => {
              approvalResolverRef.current = resolve;
              setPendingApproval(toolCall);
            }),
          onTurnUpdate: (liveTurn) => {
            currentAssistantTurnId = liveTurn.id;
            lastLiveTurn = liveTurn;
            persistTurns(docKey, threadId, [...baseTurns, liveTurn], { live: true });
          },
        });
        persistTurns(docKey, threadId, [...baseTurns, finalTurn]);
      } catch (err) {
        // A05: keep everything that already happened in this turn; only mark it as failed.
        const aborted =
          controller.signal.aborted ||
          (err instanceof DOMException && err.name === 'AbortError') ||
          (err instanceof Error && /abort/i.test(err.name));
        const msg = aborted
          ? '已手动中止本轮执行'
          : err instanceof Error
            ? err.message
            : String(err);
        const live = lastLiveTurn as ChatTurn | null;
        const failedTurn: ChatTurn = live
          ? {
              ...live,
              error: msg,
              toolCalls: live.toolCalls.map((tc) =>
                tc.status === 'running' ||
                tc.status === 'pending' ||
                tc.status === 'awaiting_approval'
                  ? { ...tc, status: 'failed' as const, error: tc.error ?? msg }
                  : tc,
              ),
            }
          : {
              id: currentAssistantTurnId || `err_${Date.now().toString(36)}`,
              role: 'assistant',
              content: '',
              error: msg,
              toolCalls: [],
              linkedRevisionIds: [],
              createdAt: new Date().toISOString(),
            };
        persistTurns(docKey, threadId, [...baseTurns, failedTurn]);
        if (!aborted) onErrorToast(msg);
      } finally {
        runningRef.current = false;
        setIsAgentRunning(false);
        setPendingApproval(null);
        approvalResolverRef.current = null;
        abortRef.current = null;
      }
    },
    [
      activeProfileId,
      activeThreadIdRef,
      executeEnginePatch,
      executeEngineRewrite,
      executeScan,
      executionMode,
      executionModeRef,
      handleGatewayError,
      maxLoopSteps,
      mutateDocument,
      onErrorToast,
      onOpenProviderSettings,
      persistProject,
      persistTurns,
      profiles,
      projectRef,
      setCompareBaseId,
      setCompareTargetId,
      turnsRef,
    ],
  );

  const stopAgent = useCallback(() => {
    if (approvalResolverRef.current) {
      approvalResolverRef.current({ approved: false, userNote: '用户中止了本轮任务' });
      approvalResolverRef.current = null;
      setPendingApproval(null);
    }
    abortRef.current?.abort();
  }, []);

  const resolveApproval = useCallback(
    (decision: ApprovalDecision) => {
      const resolver = approvalResolverRef.current;
      approvalResolverRef.current = null;
      setPendingApproval(null);
      if (decision.switchToAuto) {
        changeExecutionMode('auto');
      }
      resolver?.(decision);
    },
    [changeExecutionMode],
  );

  return {
    isAgentRunning,
    pendingApproval,
    sendAgentMessage,
    stopAgent,
    resolveApproval,
  };
}
