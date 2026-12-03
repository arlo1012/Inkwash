import { useCallback, useEffect, useRef, useState } from 'react';
import {
  alignScanResponse,
  attachScanToRevision,
  buildRewriteFeedbackNotes,
  commitRevision,
  computeFidelityDiff,
  computeRoutingRecommendation,
  computeTextSimilarity,
  detectDegeneration,
  evaluateRewriteEffectiveness,
  formatParagraphRanges,
  getHeadRevision,
  hasSpeakerRegression,
  mergeParagraphNumbers,
  normalizeNonOverlappingRanges,
  parseParagraphs,
  spliceParagraphPatches,
  type ParagraphRange,
  type RevisionActor,
  type ScanReport,
  type WorkspaceProject,
} from '@inkwash/core';
import {
  GatewayApiError,
  requestInkwashScan,
  requestInkwashSurgicalBatch,
  runAndPollInkwashRewriteJob,
  waitForEngineReady,
} from '../../../infra/api/gateway';
import { loadDocumentVcsDetailed } from '../../../infra/storage/db';

export interface EnginePatchSegment extends ParagraphRange {
  repairNotes?: string;
  sourceReference?: string;
}

export interface InkwashActionResult {
  ok: boolean;
  summary: string;
  notes: string;
  revisionId: string | null;
  /** Set when the document moved on while the job ran and the result was saved on a side branch. */
  forkedBranch?: string;
}

type BusyKind = 'warming' | 'scan' | 'patch' | 'rewrite';

const BUSY_LABELS: Record<BusyKind, string> = {
  warming: '引擎冷却唤醒中',
  scan: '正在体检全文',
  patch: '引擎正在定点精修所选段落',
  rewrite: '引擎正在整章精修',
};

/**
 * Commits a job result onto the revision it was computed from (W01):
 * - base is still HEAD → normal commit;
 * - base is no longer HEAD → commit on a new side branch, HEAD and the author's newer
 *   work stay untouched.
 */
export function commitOnBase(
  latest: WorkspaceProject,
  baseRevisionId: string,
  params: Parameters<typeof commitRevision>[1],
): { project: WorkspaceProject; revisionId: string; forkedBranch?: string } {
  if (latest.headRevisionId === baseRevisionId) {
    // If HEAD was a historical revision core forks a new branch and moves HEAD onto it;
    // the result is still the visible current text, so this is not a "side branch".
    const c = commitRevision(latest, params);
    return { project: c.project, revisionId: c.revision.id };
  }
  const base = latest.revisions[baseRevisionId];
  if (!base) throw new Error('原始版本已不存在，结果无法保存');
  let name = '引擎结果';
  let i = 2;
  while (latest.branches.some((b) => b.name === name)) name = `引擎结果-${i++}`;
  const now = new Date().toISOString();
  const temp: WorkspaceProject = {
    ...latest,
    currentBranch: name,
    headRevisionId: baseRevisionId,
    branches: [
      ...latest.branches,
      { name, headRevisionId: baseRevisionId, createdAt: now, updatedAt: now },
    ],
  };
  const c = commitRevision(temp, params);
  return {
    project: {
      ...c.project,
      currentBranch: latest.currentBranch,
      headRevisionId: latest.headRevisionId,
    },
    revisionId: c.revision.id,
    forkedBranch: name,
  };
}

export function useInkwashActions(params: {
  projectRef: { current: WorkspaceProject | null };
  mutateDocument: (
    docId: string,
    updater: (latest: WorkspaceProject) => WorkspaceProject | null,
  ) => Promise<boolean>;
  setCompareBaseId: (id: string) => void;
  setCompareTargetId: (id: string) => void;
  selectedModelId?: string;
  authRequired?: boolean;
  isAuthenticated?: boolean;
  onRequireLogin?: () => void;
  onNotice?: (message: string, uniqueId?: string) => void;
  onBillingChanged?: () => void;
}) {
  const {
    projectRef,
    mutateDocument,
    setCompareBaseId,
    setCompareTargetId,
    selectedModelId,
    authRequired = false,
    isAuthenticated = true,
    onRequireLogin,
    onNotice,
    onBillingChanged,
  } = params;
  const [busy, setBusy] = useState<BusyKind[]>([]);
  const busyRef = useRef<BusyKind[]>([]);
  const activeControllersRef = useRef(new Set<AbortController>());

  const assertEngineAuth = useCallback(() => {
    if (authRequired && !isAuthenticated) {
      onRequireLogin?.();
      throw new GatewayApiError('请先登录后再执行检测或精修', 401, 'AUTH_REQUIRED');
    }
  }, [authRequired, isAuthenticated, onRequireLogin]);

  const handleEngineAuthError = useCallback(
    (err: unknown): never => {
      if (err instanceof GatewayApiError && err.status === 401) {
        onRequireLogin?.();
      }
      if (err instanceof GatewayApiError && err.status === 503 && err.code === 'ENGINE_COOLDOWN') {
        const waitSec = err.retryAfterMs ? Math.max(1, Math.ceil(err.retryAfterMs / 1000)) : 20;
        throw new GatewayApiError(
          `引擎健康检测失败，冷却退避中，请约 ${waitSec} 秒后重试`,
          503,
          'ENGINE_COOLDOWN',
          { retryAfterMs: err.retryAfterMs, state: err.state },
        );
      }
      throw err;
    },
    [onRequireLogin],
  );

  // A12: a counter of running operations instead of one shared boolean.
  const track = useCallback(async <T>(kind: BusyKind, fn: () => Promise<T>): Promise<T> => {
    busyRef.current = [...busyRef.current, kind];
    setBusy(busyRef.current);
    try {
      return await fn();
    } finally {
      const idx = busyRef.current.indexOf(kind);
      busyRef.current = busyRef.current.filter((_, i) => i !== idx);
      setBusy(busyRef.current);
    }
  }, []);

  /**
   * Executes an engine call and, if the gateway replies with `503 ENGINE_WARMING`,
   * waits for the single-flight health check via `/api/inkwash/health?async=true`
   * and retries once automatically.
   */
  const runWithWarmupRetry = useCallback(
    async <T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> => {
      try {
        return await fn();
      } catch (err) {
        if (err instanceof GatewayApiError && err.status === 503 && err.code === 'ENGINE_WARMING') {
          onNotice?.('引擎冷却唤醒中，正在等待健康检测就绪…', 'engine-warming');
          await track('warming', () =>
            waitForEngineReady({
              modelId: selectedModelId,
              signal,
              initialDelayMs: err.retryAfterMs ?? 3000,
            }),
          );
          onNotice?.('引擎已就绪，正在自动继续执行…', 'engine-warming');
          return await fn();
        }
        throw err;
      }
    },
    [onNotice, selectedModelId, track],
  );

  useEffect(() => {
    const controllers = activeControllersRef.current;
    return () => {
      for (const ctrl of controllers) {
        ctrl.abort();
      }
      controllers.clear();
    };
  }, []);

  const createManagedController = useCallback((externalSignal?: AbortSignal) => {
    const controller = new AbortController();
    activeControllersRef.current.add(controller);
    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
      if (externalSignal.aborted) {
        controller.abort();
      } else {
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }
    const release = () => {
      activeControllersRef.current.delete(controller);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    };
    return { controller, release };
  }, []);

  const resolveProject = useCallback(
    async (targetDocId?: string): Promise<WorkspaceProject> => {
      const current = projectRef.current;
      if (!targetDocId) {
        if (!current) throw new Error('未加载当前项目');
        return current;
      }
      if (current && current.id === targetDocId) return current;
      const loaded = await loadDocumentVcsDetailed(targetDocId);
      if (loaded.status !== 'ok') throw new Error('目标文稿已不存在或无法读取');
      return loaded.doc;
    },
    [projectRef],
  );

  const executeScan = useCallback(
    async (options?: {
      docId?: string;
      attempt?: number;
      includeParagraphs?: boolean;
      signal?: AbortSignal;
    }): Promise<ScanReport> => {
      assertEngineAuth();
      const proj = await resolveProject(options?.docId);
      const head = getHeadRevision(proj);
      const trimmed = head.content.trim();
      if (trimmed.length < 10) throw new Error('当前正文不足 10 字，无法进行检测');
      const docId = proj.id;
      const policy = proj.policy;

      return track('scan', async () => {
        const { controller, release } = createManagedController(options?.signal);
        try {
          const res = await runWithWarmupRetry(
            () =>
              requestInkwashScan(
                {
                  text: trimmed,
                  include_windows: true,
                  include_paragraphs: options?.includeParagraphs ?? true,
                  window_chars: 265,
                  top_k_paragraphs: 12,
                  temp: 0.9,
                  ...(selectedModelId ? { modelId: selectedModelId } : {}),
                },
                controller.signal,
              ),
            controller.signal,
          );

          const aligned = alignScanResponse(head.content, res.data);
          const routing = computeRoutingRecommendation({
            summary: aligned.summary,
            windows: aligned.windows,
            paragraphs: aligned.paragraphs,
            defectSummary: aligned.defectSummary,
            policy,
            attempt: options?.attempt ?? head.modeSnapshot?.attempt ?? 0,
          });

          const report: ScanReport = {
            scannedAt: new Date().toISOString(),
            elapsedMs: res.elapsedMs,
            serviceElapsedSec: res.data.elapsed_sec ?? null,
            totalParagraphs: aligned.totalParagraphs,
            summary: aligned.summary,
            windows: aligned.windows,
            paragraphs: aligned.paragraphs,
            speakerHotspots: aligned.speakerHotspots,
            defectSummary: aligned.defectSummary,
            routing,
          };

          // Attach to the scanned revision inside the latest record (never the stale snapshot).
          await mutateDocument(docId, (latest) =>
            latest.revisions[head.id] ? attachScanToRevision(latest, head.id, report) : null,
          );
          return report;
        } catch (err) {
          return handleEngineAuthError(err);
        } finally {
          release();
          onBillingChanged?.();
        }
      });
    },
    [
      assertEngineAuth,
      createManagedController,
      handleEngineAuthError,
      mutateDocument,
      onBillingChanged,
      resolveProject,
      runWithWarmupRetry,
      selectedModelId,
      track,
    ],
  );

  const executeEnginePatch = useCallback(
    async (
      ranges: EnginePatchSegment[],
      options?: {
        docId?: string;
        aggressive?: boolean;
        bestOf?: number;
        linkedTurnId?: string;
        signal?: AbortSignal;
        actor?: RevisionActor;
      },
    ): Promise<InkwashActionResult> => {
      assertEngineAuth();
      const proj = await resolveProject(options?.docId);
      const head = getHeadRevision(proj);
      const blocks = parseParagraphs(head.content);
      const metaByRangeKey = new Map<string, { repairNotes?: string; sourceReference?: string }>();
      for (const r of ranges) {
        const key = `${r.from}:${r.to ?? r.from}`;
        if (!metaByRangeKey.has(key)) {
          metaByRangeKey.set(key, {
            ...(r.repairNotes ? { repairNotes: r.repairNotes } : {}),
            ...(r.sourceReference ? { sourceReference: r.sourceReference } : {}),
          });
        }
      }
      const normalizedRanges = normalizeNonOverlappingRanges(ranges, blocks.length);
      const docId = proj.id;
      const policy = proj.policy;
      const knownEntities = proj.knownEntities;
      const isPostAssistantEdit =
        head.actor === 'agent-verify' ||
        head.actor === 'agent-self-fix' ||
        head.actor === 'agent-trim';

      const items: Array<{
        text: string;
        prev_context: string;
        repair_notes?: string;
        source_reference?: string;
      }> = [];
      let autoSourceRefCount = 0;
      for (const range of normalizedRanges) {
        const segText = blocks
          .slice(range.from - 1, range.to)
          .map((b) => b.text)
          .join('\n\n');
        if (segText.length < 10 || segText.length > 4000) {
          throw new Error(
            `第${range.from}-${range.to}段长度须在 10 到 4000 字之间（当前 ${segText.length} 字）`,
          );
        }
        const prevSlice =
          range.from > 1
            ? blocks
                .slice(Math.max(0, range.from - 3), range.from - 1)
                .map((b) => b.text)
                .join('\n\n')
                .slice(-policy.prevContextChars)
            : '';
        const meta = metaByRangeKey.get(`${range.from}:${range.to}`);
        const explicitSourceRef = meta?.sourceReference?.trim().slice(0, 4000);
        const resolvedSourceRef =
          explicitSourceRef || (isPostAssistantEdit ? segText.slice(0, 4000) : undefined);
        if (!explicitSourceRef && resolvedSourceRef) {
          autoSourceRefCount += 1;
        }
        const resolvedRepairNotes = meta?.repairNotes?.trim().slice(0, 800) || undefined;
        items.push({
          text: segText,
          prev_context: prevSlice,
          ...(resolvedSourceRef ? { source_reference: resolvedSourceRef } : {}),
          ...(resolvedRepairNotes ? { repair_notes: resolvedRepairNotes } : {}),
        });
      }

      return track('patch', async () => {
        const { controller, release } = createManagedController(options?.signal);
        try {
          const res = await runWithWarmupRetry(
            () =>
              requestInkwashSurgicalBatch(
                {
                  items,
                  temperature: Math.min(0.95, Math.max(0.75, policy.surgicalTemperature)),
                  top_p: policy.topP,
                  repetition_penalty: policy.repetitionPenalty,
                  best_of: options?.bestOf ?? policy.surgicalBestOf,
                  aggressive: options?.aggressive ?? true,
                  return_jev_scores: true,
                  ...(selectedModelId ? { modelId: selectedModelId } : {}),
                },
                controller.signal,
              ),
            controller.signal,
          );

          // A14: pair results by their declared index, never by array position.
          const byIndex = new Map<
            number,
            { text: string; sim?: number | null; beforeAi?: number | null; afterAi?: number | null }
          >();
          for (const r of res.data.results) {
            if (
              Number.isInteger(r.index) &&
              r.index >= 0 &&
              r.index < items.length &&
              !byIndex.has(r.index)
            ) {
              byIndex.set(r.index, {
                text: r.rewritten_text,
                sim: r.char_similarity,
                beforeAi: r.jev_before_ai,
                afterAi: r.jev_after_ai,
              });
            }
          }

          const patches: Array<{ from: number; to: number; newText: string }> = [];
          const skippedReasons: string[] = [];
          const stalledRanges: string[] = [];
          const regressedRanges: string[] = [];
          normalizedRanges.forEach((range, i) => {
            const origSeg = items[i]!.text.trim();
            const entry = byIndex.get(i);
            const candText = entry?.text?.trim() ?? '';
            const label =
              range.to !== range.from ? `第${range.from}-${range.to}段` : `第${range.from}段`;
            const degen = detectDegeneration(origSeg, candText);
            if (!candText || degen.severe) {
              skippedReasons.push(
                `${label}(${degen.issues.map((x) => x.message).join('；') || '无结果'})`,
              );
              return;
            }
            const sim = entry?.sim ?? computeTextSimilarity(origSeg, candText);
            const beforeAi = entry?.beforeAi;
            const afterAi = entry?.afterAi;
            const regressed =
              typeof beforeAi === 'number' &&
              typeof afterAi === 'number' &&
              ((beforeAi < 0.2 && afterAi >= 0.25) ||
                (afterAi > beforeAi + 0.03 && afterAi >= 0.2));
            if (regressed) {
              regressedRanges.push(`${label}(${beforeAi.toFixed(2)}→${afterAi.toFixed(2)})`);
              return;
            }
            const unchanged =
              candText.replace(/\s+/gu, '') === origSeg.replace(/\s+/gu, '') ||
              (sim >= 0.97 &&
                typeof entry?.beforeAi === 'number' &&
                typeof entry?.afterAi === 'number' &&
                entry.afterAi >= entry.beforeAi - 0.02);
            if (unchanged) {
              stalledRanges.push(label);
              return;
            }
            patches.push({ from: range.from, to: range.to, newText: candText });
          });

          const rangeText = formatParagraphRanges(normalizedRanges);
          if (patches.length === 0) {
            const regressMsg = regressedRanges.length
              ? `不退化守卫已拦截 JEV 反升选区并保留原稿：${regressedRanges.join('、')}`
              : '';
            const stallMsg = stalledRanges.length
              ? `选区 ${stalledRanges.join('、')} 在严格保真与对白约束下未能生成更优句式（可能为高密度短对话或需先精简结构）`
              : '';
            const skipMsg = skippedReasons.length ? `守卫拦截：${skippedReasons.join('；')}` : '';
            const combined = [regressMsg, stallMsg, skipMsg].filter(Boolean).join('；');
            return {
              ok: false,
              summary: `局部精修未产生有效改动：${combined}`,
              notes: [
                `局部精修未覆盖工作稿（${combined}）。`,
                '【防死循环熔断提示】请勿对上述未变化或已拦退化段落再次重复调用 run_inkwash_patch；若原段本就已绿请直接保留，或仅对极小硬伤使用 replace_snippets 原地修正。',
              ].join('\n'),
              revisionId: null,
            };
          }

          // Splice on the original text so untouched paragraphs keep their exact formatting.
          const { content: stitched } = spliceParagraphPatches(head.content, patches);
          const fidelityDiff = computeFidelityDiff(head.content, stitched, knownEntities);
          const out: { id: string | null; fork?: string } = { id: null };
          const ok = await mutateDocument(docId, (latest) => {
            const c = commitOnBase(latest, head.id, {
              content: stitched,
              actor: options?.actor ?? 'engine-patch',
              message: `局部精修 ${rangeText}`,
              linkedTurnId: options?.linkedTurnId ?? null,
              fidelityDiff,
              warnings: [
                ...(skippedReasons.length ? [`跳过退化段：${skippedReasons.join('；')}`] : []),
                ...(regressedRanges.length
                  ? [`不退化守卫已拦截并保留原段：${regressedRanges.join('、')}`]
                  : []),
                ...(stalledRanges.length
                  ? [`保真无变动选区（勿重复调用 run_inkwash_patch）：${stalledRanges.join('、')}`]
                  : []),
                ...fidelityDiff.summaryLines,
              ],
            });
            out.id = c.revisionId;
            out.fork = c.forkedBranch;
            return c.project;
          });
          const committedId = out.id;
          const forkedBranch = out.fork;
          if (!ok || !committedId) {
            return {
              ok: false,
              summary: '精修结果保存失败',
              notes: '精修结果未能写入本地版本库。',
              revisionId: null,
            };
          }
          if (projectRef.current?.id === docId && !forkedBranch) {
            setCompareBaseId(head.id);
            setCompareTargetId(committedId);
          }

          const notes = [
            `局部精修完成（${patches.length}/${normalizedRanges.length} 个选区：${rangeText}；其余段落逐字未动${autoSourceRefCount > 0 ? `；已自动附带 ${autoSourceRefCount} 处 source_reference 保真锁死` : ''}）。`,
            ...(forkedBranch
              ? [
                  `注意：精修期间正文已有新版本，结果已保存到分支「${forkedBranch}」，当前正文未改变。`,
                ]
              : []),
            ...(skippedReasons.length ? [`跳过退化段：${skippedReasons.join('；')}`] : []),
            ...(regressedRanges.length
              ? [`不退化守卫已拦截并保留原段：${regressedRanges.join('、')}`]
              : []),
            ...(stalledRanges.length
              ? [`保真无变动选区（勿重复调用 run_inkwash_patch）：${stalledRanges.join('、')}`]
              : []),
            ...(fidelityDiff.summaryLines.length
              ? [`保真差分雷达：${fidelityDiff.summaryLines.join('；')}`]
              : ['保真差分雷达：未发现硬伤告警。']),
            isPostAssistantEdit
              ? '已完成助手修对事实后的单轮定点洗味（已自动透传 source_reference 锁死事实）。如无明显残余硬伤请直接向用户汇报停机，严禁再次循环调用 run_inkwash_patch；若确有 2–8 字极小硬伤，仅用 replace_snippets 原地修正即停机。'
              : '请仅核查修改段客观硬伤（数字/时间/专名/极性/说话人归属）：只要事实无误严禁润色绿段；极小硬伤优先用 replace_snippets 原地替换即收工，切勿与 run_inkwash_patch 交替循环补刀。',
          ].join('\n');

          return {
            ok: true,
            summary: forkedBranch
              ? `精修 ${rangeText} → 已存入分支「${forkedBranch}」`
              : `精修 ${rangeText} 完成`,
            notes,
            revisionId: committedId,
            ...(forkedBranch ? { forkedBranch } : {}),
          };
        } catch (err) {
          return handleEngineAuthError(err);
        } finally {
          release();
          onBillingChanged?.();
        }
      });
    },
    [
      assertEngineAuth,
      createManagedController,
      handleEngineAuthError,
      mutateDocument,
      onBillingChanged,
      projectRef,
      resolveProject,
      runWithWarmupRetry,
      selectedModelId,
      setCompareBaseId,
      setCompareTargetId,
      track,
    ],
  );

  const executeEngineRewrite = useCallback(
    async (options?: {
      docId?: string;
      force?: boolean;
      linkedTurnId?: string;
      signal?: AbortSignal;
    }): Promise<InkwashActionResult> => {
      assertEngineAuth();
      const proj = await resolveProject(options?.docId);
      const head = getHeadRevision(proj);
      const body = head.content.trim();
      const policy = proj.policy;
      const docId = proj.id;
      const knownEntities = proj.knownEntities;

      if (
        !options?.force &&
        head.scanReport?.routing.targetMet &&
        (head.scanReport.routing.problemSpots?.length ?? 0) === 0
      ) {
        return {
          ok: true,
          summary:
            '当前整篇已达标且无残余问题点（如需强行整章改写可传 force=true，或直接调用局部精修）',
          notes:
            '整体指标已达标且无单段病灶；如用户仍要求整章重写，请传 force=true 再次调用，或使用 patch_paragraphs / run_inkwash_patch 定点精修用户指定的段落。',
          revisionId: null,
        };
      }

      return track('rewrite', async () => {
        const { controller, release } = createManagedController(options?.signal);
        try {
          const jobState = await runWithWarmupRetry(
            () =>
              runAndPollInkwashRewriteJob(
                {
                  text: body,
                  prev_context: '',
                  chunk_chars: policy.chunkChars,
                  temperature: policy.temperature,
                  top_p: policy.topP,
                  repetition_penalty: policy.repetitionPenalty,
                  surgical_second_pass: policy.surgicalSecondPass,
                  surgical_threshold: policy.surgicalThreshold,
                  surgical_temperature: policy.surgicalTemperature,
                  surgical_max_rounds: policy.surgicalMaxRounds,
                  surgical_best_of: policy.surgicalBestOf,
                  surgical_max_blocks: policy.surgicalMaxBlocks,
                  surgical_sliding_window: true,
                  max_elapsed_sec: policy.maxElapsedSec,
                  coalesce_micro_paragraphs: policy.coalesceMicroParagraphs,
                  return_jev_scores: true,
                  preserve_frontmatter: false,
                  ...(selectedModelId ? { modelId: selectedModelId } : {}),
                },
                { signal: controller.signal },
              ),
            controller.signal,
          );

          if (jobState.status !== 'completed' || !jobState.result) {
            throw new Error(jobState.error ?? '整章精修处理失败，请稍后重试');
          }

          const rw = jobState.result;
          const rewritten = rw.rewritten_text.trim();
          const degen = detectDegeneration(body, rewritten);
          if (degen.severe) {
            const msg = `检测到输出退化，已拦截落盘：${degen.issues.map((i) => i.message).join('；')}`;
            return { ok: false, summary: msg, notes: msg, revisionId: null };
          }

          const sim =
            typeof rw.char_similarity === 'number'
              ? rw.char_similarity
              : computeTextSimilarity(body, rewritten);
          const spRegressed = hasSpeakerRegression(
            rw.jev_before?.speaker_error_prob,
            rw.jev_after?.speaker_error_prob,
          );
          const fidelityDiff = computeFidelityDiff(body, rewritten, knownEntities);
          const effectiveness = evaluateRewriteEffectiveness({
            jevBefore: rw.jev_before ?? null,
            jevAfter: rw.jev_after ?? null,
            similarity: sim,
            fidelityDiff,
            speakerRegressed: spRegressed,
          });

          const warnings: string[] = [];
          const drift = Math.abs(rewritten.length - body.length) / Math.max(1, body.length);
          if (drift > policy.maxLengthDriftRatio) {
            warnings.push(
              `篇幅变化 ${(drift * 100).toFixed(1)}%（${body.length}→${rewritten.length}字）`,
            );
          }
          if (spRegressed) {
            warnings.push(
              `参考预警：模型估算说话人风险上升（${rw.jev_before?.speaker_error_prob ?? 'N/A'}→${rw.jev_after?.speaker_error_prob ?? 'N/A'}），请结合保真雷达人工复核`,
            );
          }

          const alignedAfter = rw.jev_after ? alignScanResponse(rewritten, rw.jev_after) : null;
          const residualHotspots = alignedAfter
            ? alignedAfter.windows.filter((w) => w.aiProb >= policy.skipThresholdWindowMax)
            : [];
          const suggestedPatchSegments = mergeParagraphNumbers(
            residualHotspots.flatMap((w) => w.paragraphs),
          );
          const speakerHotspots = spRegressed && alignedAfter ? alignedAfter.speakerHotspots : [];

          if (!effectiveness.effective && policy.rejectIneffectiveRewrite) {
            warnings.unshift(effectiveness.reason);
            const notes = buildRewriteFeedbackNotes({
              action: 'ineffective',
              jevBefore: rw.jev_before,
              jevAfter: rw.jev_after,
              inChars: body.length,
              outChars: rewritten.length,
              warnings,
              speakerHotspots,
              residualHotspots,
              residualThreshold: policy.skipThresholdWindowMax,
              suggestedPatchSegments,
              fidelityDiff,
            });
            return { ok: false, summary: effectiveness.reason, notes, revisionId: null };
          }

          const afterScanReport: ScanReport | null = alignedAfter
            ? {
                scannedAt: new Date().toISOString(),
                serviceElapsedSec: rw.elapsed_sec ?? null,
                totalParagraphs: alignedAfter.totalParagraphs,
                summary: alignedAfter.summary,
                windows: alignedAfter.windows,
                paragraphs: alignedAfter.paragraphs,
                speakerHotspots: alignedAfter.speakerHotspots,
                defectSummary: alignedAfter.defectSummary,
                routing: computeRoutingRecommendation({
                  summary: alignedAfter.summary,
                  windows: alignedAfter.windows,
                  paragraphs: alignedAfter.paragraphs,
                  defectSummary: alignedAfter.defectSummary,
                  policy,
                  attempt: policy.maxLlmAttempts,
                }),
              }
            : null;

          const out: { id: string | null; fork?: string } = { id: null };
          const ok = await mutateDocument(docId, (latest) => {
            const c = commitOnBase(latest, head.id, {
              content: rewritten,
              actor: 'engine-rewrite',
              message: `整章精修 (${rw.jev_before?.segment_ai_prob?.toFixed(2) ?? '?'} → ${rw.jev_after?.segment_ai_prob?.toFixed(2) ?? '?'})`,
              linkedTurnId: options?.linkedTurnId ?? null,
              scanReport: afterScanReport,
              fidelityDiff,
              warnings: [...warnings, ...fidelityDiff.summaryLines],
            });
            out.id = c.revisionId;
            out.fork = c.forkedBranch;
            return c.project;
          });
          const committedId = out.id;
          const forkedBranch = out.fork;
          if (!ok || !committedId) {
            return {
              ok: false,
              summary: '整章精修结果保存失败',
              notes: '结果未能写入本地版本库。',
              revisionId: null,
            };
          }
          if (projectRef.current?.id === docId && !forkedBranch) {
            setCompareBaseId(head.id);
            setCompareTargetId(committedId);
          }

          const notes = buildRewriteFeedbackNotes({
            action: 'rewritten',
            jevBefore: rw.jev_before,
            jevAfter: rw.jev_after,
            inChars: body.length,
            outChars: rewritten.length,
            nChunks: rw.n_chunks,
            pass1Retried: rw.pass1_retried_chunks,
            surgicalPatched: rw.surgical_patched_blocks,
            surgicalTotal: rw.surgical_total_blocks,
            surgicalRoundsUsed: rw.surgical_rounds_used,
            warnings,
            speakerHotspots,
            residualHotspots,
            residualThreshold: policy.skipThresholdWindowMax,
            suggestedPatchSegments,
            fidelityDiff,
          });

          return {
            ok: true,
            summary: forkedBranch
              ? `整章精修完成 → 已存入分支「${forkedBranch}」(${effectiveness.grade})`
              : `整章精修完成 (${effectiveness.grade})`,
            notes: forkedBranch
              ? `${notes}\n注意：改写期间正文已有新版本，结果已保存到分支「${forkedBranch}」，当前正文未改变。`
              : notes,
            revisionId: committedId,
            ...(forkedBranch ? { forkedBranch } : {}),
          };
        } catch (err) {
          return handleEngineAuthError(err);
        } finally {
          release();
          onBillingChanged?.();
        }
      });
    },
    [
      assertEngineAuth,
      createManagedController,
      handleEngineAuthError,
      mutateDocument,
      onBillingChanged,
      projectRef,
      resolveProject,
      runWithWarmupRetry,
      selectedModelId,
      setCompareBaseId,
      setCompareTargetId,
      track,
    ],
  );

  const isEngineBusy = busy.length > 0;
  const busyLabel = busy.length ? BUSY_LABELS[busy[busy.length - 1]!] : null;

  return {
    isEngineBusy,
    busyLabel,
    executeScan,
    executeEnginePatch,
    executeEngineRewrite,
  };
}
