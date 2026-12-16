import {
  computeFidelityDiff,
  evaluateSurgicalBatchResults,
  formatParagraphRanges,
  getHeadRevision,
  mergeAdjacentSurgicalRanges,
  parseParagraphs,
  spliceParagraphPatches,
  type RevisionActor,
} from '@inkwash/core';
import { requestInkwashSurgicalBatch } from '../../../../infra/api/gateway';
import {
  commitOnBase,
  type EngineActionContext,
  type EnginePatchSegment,
  type InkwashActionResult,
} from './warming';

export interface SurgicalPatchOptions {
  docId?: string;
  aggressive?: boolean;
  bestOf?: number;
  linkedTurnId?: string;
  signal?: AbortSignal;
  actor?: RevisionActor;
}

const CONTEXT_PROBE_CHARS = 300;

export async function runSurgicalPatchAction(
  ctx: EngineActionContext,
  ranges: EnginePatchSegment[],
  options?: SurgicalPatchOptions,
): Promise<InkwashActionResult> {
  ctx.assertEngineAuth();
  const proj = await ctx.resolveProject(options?.docId);
  const head = getHeadRevision(proj);
  const blocks = parseParagraphs(head.content);
  const mergedRanges = mergeAdjacentSurgicalRanges(ranges, blocks);
  const docId = proj.id;
  const policy = proj.policy;
  const knownEntities = proj.knownEntities;
  const isPostAssistantEdit =
    head.actor === 'agent-verify' || head.actor === 'agent-self-fix' || head.actor === 'agent-trim';

  const items: Array<{
    text: string;
    prev_context: string;
    next_context?: string;
    repair_notes?: string;
    advisory_notes?: string;
    source_reference?: string;
  }> = [];
  let autoSourceRefCount = 0;
  const prevLimit = Math.max(policy.prevContextChars, CONTEXT_PROBE_CHARS);
  for (const range of mergedRanges) {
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
            .slice(-prevLimit)
        : '';
    const nextSlice =
      range.to < blocks.length
        ? blocks
            .slice(range.to, Math.min(blocks.length, range.to + 2))
            .map((b) => b.text)
            .join('\n\n')
            .slice(0, CONTEXT_PROBE_CHARS)
        : '';
    const explicitSourceRef = range.sourceReference?.trim().slice(0, 4000);
    const resolvedSourceRef =
      explicitSourceRef || (isPostAssistantEdit ? segText.slice(0, 4000) : undefined);
    if (!explicitSourceRef && resolvedSourceRef) {
      autoSourceRefCount += 1;
    }
    const resolvedRepairNotes = range.repairNotes?.trim().slice(0, 800) || undefined;
    const resolvedAdvisoryNotes = range.advisoryNotes?.trim().slice(0, 1200) || undefined;
    items.push({
      text: segText,
      prev_context: prevSlice,
      ...(nextSlice ? { next_context: nextSlice } : {}),
      ...(resolvedSourceRef ? { source_reference: resolvedSourceRef } : {}),
      ...(resolvedRepairNotes ? { repair_notes: resolvedRepairNotes } : {}),
      ...(resolvedAdvisoryNotes ? { advisory_notes: resolvedAdvisoryNotes } : {}),
    });
  }

  return ctx.track('patch', async () => {
    const { controller, release } = ctx.createManagedController(options?.signal);
    try {
      const res = await ctx.runWithWarmupRetry(
        () =>
          requestInkwashSurgicalBatch(
            {
              items,
              temperature: Math.min(0.95, Math.max(0.75, policy.surgicalTemperature)),
              top_p: policy.topP,
              min_p: policy.minP,
              repetition_penalty: policy.repetitionPenalty,
              best_of: options?.bestOf ?? policy.surgicalBestOf,
              aggressive: options?.aggressive ?? true,
              return_jev_scores: true,
              ...(ctx.selectedModelId ? { modelId: ctx.selectedModelId } : {}),
            },
            controller.signal,
          ),
        controller.signal,
      );

      const { patches, skippedReasons, stalledRanges, regressedRanges, probeNotes } =
        evaluateSurgicalBatchResults({
          ranges: mergedRanges,
          sourceTexts: items.map((it) => it.text),
          results: res.data.results,
        });

      const rangeText = formatParagraphRanges(mergedRanges);
      if (patches.length === 0) {
        const regressMsg = regressedRanges.length
          ? `不退化守卫已拦截 JEV 反升选区并保留原稿：${regressedRanges.join('、')}`
          : '';
        const stallMsg = stalledRanges.length
          ? `选区 ${stalledRanges.join('、')} 在当前上下文与保真约束下未产生更优候选`
          : '';
        const skipMsg = skippedReasons.length ? `守卫拦截：${skippedReasons.join('；')}` : '';
        const combined = [regressMsg, stallMsg, skipMsg].filter(Boolean).join('；');
        return {
          ok: false,
          summary: `局部精修未产生有效改动：${combined}`,
          notes: [
            `局部精修未覆盖工作稿（${combined}）。`,
            '【升级建议】请勿用完全相同的窄区段反复重复调用 run_inkwash_patch：① 若邻近段落同样偏红，请合并为连续区间重试；② 若连续红区达到约 400 字以上，请升级调用 run_inkwash_rewrite(range={from, to}) 执行区段整洗（绿段不动）；③ 若原段本就已绿请直接保留，或仅对极小硬伤使用 replace_snippets 原地修正。',
          ].join('\n'),
          revisionId: null,
        };
      }

      const { content: stitched } = spliceParagraphPatches(head.content, patches);
      const fidelityDiff = computeFidelityDiff(head.content, stitched, knownEntities);
      const out: { id: string | null; fork?: string } = { id: null };
      const ok = await ctx.mutateDocument(docId, (latest) => {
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
              ? [`未推进选区（可合并相邻红段或升级区段整洗）：${stalledRanges.join('、')}`]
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
      if (ctx.projectRef.current?.id === docId && !forkedBranch) {
        ctx.setCompareBaseId(head.id);
        ctx.setCompareTargetId(committedId);
      }

      const notes = [
        `局部精修完成（${patches.length}/${mergedRanges.length} 个选区：${rangeText}；其余段落逐字未动${autoSourceRefCount > 0 ? `；已自动附带 ${autoSourceRefCount} 处 source_reference 保真锁死` : ''}）。`,
        ...(probeNotes.length ? [`三探针上下文评分：${probeNotes.join('；')}。`] : []),
        ...(forkedBranch
          ? [`注意：精修期间正文已有新版本，结果已保存到分支「${forkedBranch}」，当前正文未改变。`]
          : []),
        ...(skippedReasons.length ? [`跳过退化段：${skippedReasons.join('；')}`] : []),
        ...(regressedRanges.length
          ? [`不退化守卫已拦截并保留原段：${regressedRanges.join('、')}`]
          : []),
        ...(stalledRanges.length
          ? [
              `未推进选区（若需突破请合并相邻红段或升级 run_inkwash_rewrite(range=...) 区段整洗）：${stalledRanges.join('、')}`,
            ]
          : []),
        ...(fidelityDiff.summaryLines.length
          ? [`保真差分雷达：${fidelityDiff.summaryLines.join('；')}`]
          : ['保真差分雷达：未发现硬伤告警。']),
        isPostAssistantEdit
          ? '已完成助手修对事实后的单轮定点洗味（已自动透传 source_reference 锁死事实）。如无明显残余硬伤请直接向用户汇报停机；若确有极小硬伤，仅用 replace_snippets 原地修正即停机。'
          : '请仅对照带 [P?] 坐标的保真告警核查客观硬伤（数字/时间/专名/极性/说话人归属）：只要事实无误严禁润色绿段；极小硬伤优先用 replace_snippets 原地替换即收工。',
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
      return ctx.handleEngineAuthError(err);
    } finally {
      release();
      ctx.onBillingChanged?.();
    }
  });
}
