import { useCallback, useRef, useState, type RefObject } from 'react';
import {
  commitRevision,
  computeFidelityDiff,
  formatNumberedParagraphs,
  formatParagraphRanges,
  formatScanFeedbackForAgent,
  getHeadRevision,
  runAgentTurn,
  spliceParagraphPatches,
  type AgentExecutionMode,
  type AgentToolExecutor,
  type ApprovalDecision,
  type ChatTurn,
  type ParagraphRange,
  type ProviderProfile,
  type ScanReport,
  type ToolCallRecord,
  type WorkspaceProject,
} from '@deai-studio/core';
import type { DeaiActionResult } from './useDeaiActions';

export function useAgentLoop(params: {
  projectRef: RefObject<WorkspaceProject | null>;
  turnsRef: RefObject<ChatTurn[]>;
  profiles: ProviderProfile[];
  activeProfileId: string;
  executionMode: AgentExecutionMode;
  maxLoopSteps: number;
  persistProject: (next: WorkspaceProject) => void;
  persistTurns: (projectId: string, next: ChatTurn[]) => void;
  setCompareBaseId: (id: string) => void;
  setCompareTargetId: (id: string) => void;
  changeExecutionMode: (mode: AgentExecutionMode) => void;
  executeScan: (opts?: {
    attempt?: number;
    includeParagraphs?: boolean;
    signal?: AbortSignal;
  }) => Promise<ScanReport>;
  executeEngineRewrite: (opts?: {
    force?: boolean;
    linkedTurnId?: string;
    signal?: AbortSignal;
  }) => Promise<DeaiActionResult>;
  executeEnginePatch: (
    ranges: ParagraphRange[],
    opts?: {
      aggressive?: boolean;
      bestOf?: number;
      linkedTurnId?: string;
      signal?: AbortSignal;
    },
  ) => Promise<DeaiActionResult>;
  handleGatewayError: (err: unknown) => string;
  onOpenProviderSettings: () => void;
  onErrorToast: (msg: string) => void;
}) {
  const {
    projectRef,
    turnsRef,
    profiles,
    activeProfileId,
    executionMode,
    maxLoopSteps,
    persistProject,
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
  const [pendingApproval, setPendingApproval] = useState<ToolCallRecord | null>(null);
  const approvalResolverRef = useRef<((decision: ApprovalDecision) => void) | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const sendAgentMessage = useCallback(
    async (text: string) => {
      const proj = projectRef.current;
      if (!proj || isAgentRunning) return;

      const activeProfile = profiles.find((p) => p.id === activeProfileId) ?? profiles[0];
      if (!activeProfile) {
        onOpenProviderSettings();
        return;
      }

      const userTurn: ChatTurn = {
        id: `user_${Date.now().toString(36)}`,
        role: 'user',
        content: text,
        toolCalls: [],
        linkedRevisionIds: [],
        createdAt: new Date().toISOString(),
      };
      const prevTurns = turnsRef.current;
      const baseTurns = [...prevTurns, userTurn];
      persistTurns(proj.id, baseTurns);

      const controller = new AbortController();
      abortRef.current = controller;
      setIsAgentRunning(true);

      let currentAssistantTurnId = '';

      const executor: AgentToolExecutor = {
        get_article_state: (args) => {
          const cur = projectRef.current!;
          const head = getHeadRevision(cur);
          const { formatted, totalParagraphs, shownRange } = formatNumberedParagraphs(
            head.content,
            args.fromParagraph,
            args.toParagraph,
          );
          const rangeDesc = shownRange
            ? `第 ${shownRange.from}-${shownRange.to} 段 / 共 ${totalParagraphs} 段`
            : '空正文';
          return Promise.resolve({
            ok: true,
            summary: `读取 ${rangeDesc}`,
            contentForModel: [
              `【当前工作稿｜${rangeDesc}】`,
              '<<<UNTRUSTED_ARTICLE_START>>>',
              formatted,
              '<<<UNTRUSTED_ARTICLE_END>>>',
            ].join('\n'),
          });
        },
        scan_article: async (args) => {
          try {
            const report = await executeScan({
              attempt: args.attempt,
              includeParagraphs: args.includeParagraphs,
              signal: controller.signal,
            });
            return {
              ok: true,
              summary: `整段 ${report.summary.segmentAiProb.toFixed(2)} · 最高窗 ${(report.summary.windowMaxAiProb ?? 0).toFixed(2)} · 路由 ${report.routing.route}`,
              contentForModel: formatScanFeedbackForAgent(report),
            };
          } catch (err) {
            const msg = handleGatewayError(err);
            return { ok: false, summary: msg, contentForModel: `检测失败：${msg}`, error: msg };
          }
        },
        patch_paragraphs: (args) => {
          const cur = projectRef.current!;
          const head = getHeadRevision(cur);
          const { content, patchedRanges } = spliceParagraphPatches(head.content, args.patches);
          const fidelityDiff = computeFidelityDiff(head.content, content, cur.knownEntities);
          const actor =
            args.kind === 'trim'
              ? 'agent-trim'
              : args.kind === 'verify-fix'
                ? 'agent-verify'
                : 'agent-self-fix';
          const committed = commitRevision(cur, {
            content,
            actor,
            message: args.summary,
            linkedTurnId: currentAssistantTurnId || null,
            fidelityDiff,
            warnings: fidelityDiff.summaryLines,
            attempt: (head.modeSnapshot?.attempt ?? 0) + (args.kind === 'self-fix' ? 1 : 0),
          });
          persistProject(committed.project);
          setCompareBaseId(head.id);
          setCompareTargetId(committed.revision.id);

          const rangeDesc = formatParagraphRanges(patchedRanges);
          const fidSummary = fidelityDiff.summaryLines.length
            ? `保真预警：${fidelityDiff.summaryLines.join('；')}`
            : '本地保真检查无硬伤告警。';
          const versionNum = Object.keys(committed.project.revisions).length;
          return Promise.resolve({
            ok: true,
            summary: `改写 ${rangeDesc} → v${versionNum}`,
            createdRevisionId: committed.revision.id,
            contentForModel: `已按段局部修改 ${rangeDesc}（其余绿段逐字保留）并记录为 v${versionNum}。${fidSummary}\n请立即调用 scan_article(attempt=${committed.revision.modeSnapshot?.attempt ?? 1}) 复检验证。`,
          });
        },
        replace_article: (args) => {
          const cur = projectRef.current!;
          const head = getHeadRevision(cur);
          const fidelityDiff = computeFidelityDiff(head.content, args.content, cur.knownEntities);
          const actor =
            args.kind === 'trim'
              ? 'agent-trim'
              : args.kind === 'verify-fix'
                ? 'agent-verify'
                : 'agent-self-fix';
          const committed = commitRevision(cur, {
            content: args.content,
            actor,
            message: args.summary,
            linkedTurnId: currentAssistantTurnId || null,
            fidelityDiff,
            warnings: fidelityDiff.summaryLines,
          });
          persistProject(committed.project);
          setCompareBaseId(head.id);
          setCompareTargetId(committed.revision.id);

          const versionNum = Object.keys(committed.project.revisions).length;
          return Promise.resolve({
            ok: true,
            summary: `全篇更新 (${committed.revision.charCount}字) → v${versionNum}`,
            createdRevisionId: committed.revision.id,
            contentForModel: `已保存为 v${versionNum}（${head.charCount}→${committed.revision.charCount} 字）。${fidelityDiff.summaryLines.length ? `保真预警：${fidelityDiff.summaryLines.join('；')}` : '保真检查正常。'}`,
          });
        },
        run_deai_rewrite: async (args) => {
          try {
            const res = await executeEngineRewrite({
              force: args.force,
              linkedTurnId: currentAssistantTurnId || undefined,
              signal: controller.signal,
            });
            return {
              ok: res.ok,
              summary: res.summary,
              contentForModel: res.notes,
              createdRevisionId: res.revisionId,
              ...(res.ok ? {} : { error: res.summary }),
            };
          } catch (err) {
            const msg = handleGatewayError(err);
            return { ok: false, summary: msg, contentForModel: `整章去味失败：${msg}`, error: msg };
          }
        },
        run_deai_patch: async (args) => {
          try {
            const res = await executeEnginePatch(args.segments, {
              aggressive: args.aggressive,
              bestOf: args.bestOf,
              linkedTurnId: currentAssistantTurnId || undefined,
              signal: controller.signal,
            });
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
          getProject: () => projectRef.current!,
          history: prevTurns,
          userMessage: text,
          executionMode,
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
            persistTurns(proj.id, [...baseTurns, liveTurn]);
          },
        });
        persistTurns(proj.id, [...baseTurns, finalTurn]);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const failedTurn: ChatTurn = {
          id: currentAssistantTurnId || `err_${Date.now().toString(36)}`,
          role: 'assistant',
          content: '',
          error: msg,
          toolCalls: [],
          linkedRevisionIds: [],
          createdAt: new Date().toISOString(),
        };
        persistTurns(proj.id, [...baseTurns, failedTurn]);
        onErrorToast(msg);
      } finally {
        setIsAgentRunning(false);
        setPendingApproval(null);
        approvalResolverRef.current = null;
        abortRef.current = null;
      }
    },
    [
      activeProfileId,
      executeEnginePatch,
      executeEngineRewrite,
      executeScan,
      executionMode,
      handleGatewayError,
      isAgentRunning,
      maxLoopSteps,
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
