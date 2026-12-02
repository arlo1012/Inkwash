import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import {
  commitRevision,
  computeFidelityDiff,
  formatNumberedParagraphs,
  formatParagraphRanges,
  formatScanFeedbackForAgent,
  getHeadRevision,
  mergeParagraphNumbers,
  parseParagraphs,
  runAgentTurn,
  spliceParagraphPatches,
  type AgentExecutionMode,
  type AgentToolExecutor,
  type ApprovalDecision,
  type ChatTurn,
  type FidelityDiff,
  type ParagraphRange,
  type ProviderProfile,
  type RevisionNode,
  type ScanReport,
  type ToolCallRecord,
  type WorkspaceProject,
} from '@inkwash/core';
import { loadDocumentVcsDetailed } from '../../../infra/storage/db';
import type { InkwashActionResult } from './useInkwashActions';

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
    ranges: ParagraphRange[],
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
      const scope =
        contextNums.length > 0
          ? { allowedParagraphs: contextNums, baseRevisionId: headAtSend.id }
          : null;

      let modelMessage = text;
      if (contextNums.length > 0) {
        const label = formatParagraphRanges(mergeParagraphNumbers(contextNums));
        modelMessage = [
          text,
          '',
          `【本轮限定范围】用户选中了 ${label}（基于当前版本的段号）。只允许修改这些段落；如需改动其他段落，请先说明理由并征得同意。`,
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

      const inScope = (ranges: Array<{ from: number; to: number }>): boolean => {
        if (!scope) return true;
        const allowed = new Set(scope.allowedParagraphs);
        return ranges.every((r) => {
          for (let n = r.from; n <= r.to; n += 1) if (!allowed.has(n)) return false;
          return true;
        });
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
            await resolveScopedDoc();
            return {
              ok: true,
              summary: `整段 ${report.summary.segmentAiProb.toFixed(2)} · 最高窗 ${(report.summary.windowMaxAiProb ?? 0).toFixed(2)} · ${report.routing.route}`,
              contentForModel: formatScanFeedbackForAgent(report),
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
          if (!inScope(preMapped)) {
            return {
              ok: false,
              summary: '超出用户限定的段落范围，已拦截',
              contentForModel: `用户本轮只允许修改 ${formatParagraphRanges(mergeParagraphNumbers(scope!.allowedParagraphs))}，你的修改超出了范围，已被拦截。`,
              error: '超出范围',
            };
          }

          let staleConflict = false;
          let outOfScope = false;
          let baseHeadId = '';
          let createdRevision: RevisionNode | null = null;
          let patchedRangesOut: Array<{ from: number; to: number }> = [];
          let fidelityDiffOut: FidelityDiff | null = null;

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
            if (!inScope(mapped)) {
              outOfScope = true;
              return null;
            }
            const head = getHeadRevision(latest);
            baseHeadId = head.id;
            const patches = args.patches.map((p, i) => ({
              from: mapped[i]!.from,
              to: mapped[i]!.to,
              newText: p.newText,
            }));
            const { content, patchedRanges } = spliceParagraphPatches(head.content, patches);
            const fidelityDiff = computeFidelityDiff(head.content, content, latest.knownEntities);
            const committed = commitRevision(latest, {
              content,
              actor,
              message: args.summary,
              linkedTurnId: currentAssistantTurnId || null,
              fidelityDiff,
              warnings: fidelityDiff.summaryLines,
              attempt: (head.modeSnapshot?.attempt ?? 0) + (args.kind === 'self-fix' ? 1 : 0),
            });
            createdRevision = committed.revision;
            patchedRangesOut = patchedRanges;
            fidelityDiffOut = fidelityDiff;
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
              contentForModel: `用户本轮只允许修改 ${formatParagraphRanges(mergeParagraphNumbers(scope!.allowedParagraphs))}，你的修改超出了范围，已被拦截。`,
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

          const rangeDesc = formatParagraphRanges(patchedRangesOut);
          const fidSummary = fid.summaryLines.length
            ? `保真预警：${fid.summaryLines.join('；')}`
            : '本地保真检查无硬伤告警。';
          return {
            ok: saved,
            summary: saved ? `改写 ${rangeDesc}` : `改写 ${rangeDesc}（本地保存失败）`,
            createdRevisionId: rev.id,
            contentForModel: `已按段局部修改 ${rangeDesc}（其余段落逐字保留）并记录为新版本。${fidSummary}\n请调用 scan_article(attempt=${rev.modeSnapshot?.attempt ?? 1}) 复检验证。`,
          };
        },
        replace_article: async (args, ctx?: ToolCtx) => {
          if (scope) {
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
          if (scope) {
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
          if (!inScope(mapped)) {
            return {
              ok: false,
              summary: '超出用户限定的段落范围，已拦截',
              contentForModel: `用户本轮只允许处理 ${formatParagraphRanges(mergeParagraphNumbers(scope!.allowedParagraphs))}。`,
              error: '超出范围',
            };
          }
          try {
            const res = await executeEnginePatch(mapped, {
              docId: docKey,
              aggressive: args.aggressive,
              bestOf: args.bestOf,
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
          scope,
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
