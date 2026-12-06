import {
  computeFidelityDiff,
  computeTextSimilarity,
  detectDegeneration,
  formatParagraphRanges,
  getHeadRevision,
  normalizeNonOverlappingRanges,
  parseParagraphs,
  spliceParagraphPatches,
  type ParagraphBlock,
  type RevisionActor,
  type SurgicalProbeScores,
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

const ADJACENT_AUTO_MERGE_MAX_CHARS = 440;
const CONTEXT_PROBE_CHARS = 300;

interface MergedSurgicalRange {
  from: number;
  to: number;
  repairNotes?: string;
  sourceReference?: string;
}

/**
 * Normalizes non-overlapping ranges and auto-merges directly adjacent ranges (prev.to + 1 === curr.from)
 * when their combined text stays within the 440-char surgical training sweet spot, preserving
 * both `repairNotes` and `sourceReference` metadata without dropping anything.
 */
function mergeAdjacentSurgicalRanges(
  ranges: EnginePatchSegment[],
  blocks: readonly ParagraphBlock[],
): MergedSurgicalRange[] {
  const metaByKey = new Map<string, { repairNotes?: string; sourceReference?: string }>();
  for (const r of ranges) {
    const key = `${r.from}:${r.to ?? r.from}`;
    if (!metaByKey.has(key)) {
      metaByKey.set(key, {
        ...(r.repairNotes?.trim() ? { repairNotes: r.repairNotes.trim() } : {}),
        ...(r.sourceReference?.trim() ? { sourceReference: r.sourceReference.trim() } : {}),
      });
    }
  }
  const normalized = normalizeNonOverlappingRanges(ranges, blocks.length);
  const merged: MergedSurgicalRange[] = [];
  for (const range of normalized) {
    const meta = metaByKey.get(`${range.from}:${range.to}`);
    const prev = merged[merged.length - 1];
    if (prev && prev.to + 1 === range.from) {
      const combinedText = blocks
        .slice(prev.from - 1, range.to)
        .map((b) => b.text)
        .join('\n\n');
      const bothHaveSourceRef = Boolean(prev.sourceReference && meta?.sourceReference);
      const neitherHasSourceRef = !prev.sourceReference && !meta?.sourceReference;
      if (
        combinedText.length <= ADJACENT_AUTO_MERGE_MAX_CHARS &&
        (bothHaveSourceRef || neitherHasSourceRef)
      ) {
        prev.to = range.to;
        if (meta?.repairNotes) {
          prev.repairNotes = prev.repairNotes
            ? `${prev.repairNotes}；${meta.repairNotes}`.slice(0, 800)
            : meta.repairNotes;
        }
        if (bothHaveSourceRef && prev.sourceReference && meta?.sourceReference) {
          prev.sourceReference = `${prev.sourceReference}\n\n${meta.sourceReference}`.slice(
            0,
            4000,
          );
        }
        continue;
      }
    }
    merged.push({
      from: range.from,
      to: range.to,
      ...(meta?.repairNotes ? { repairNotes: meta.repairNotes } : {}),
      ...(meta?.sourceReference ? { sourceReference: meta.sourceReference } : {}),
    });
  }
  return merged;
}

function formatProbeSummary(
  before?: SurgicalProbeScores | null,
  after?: SurgicalProbeScores | null,
): string {
  if (!before || !after || typeof before.core !== 'number' || typeof after.core !== 'number') {
    return '';
  }
  const parts = [`core ${before.core.toFixed(2)}→${after.core.toFixed(2)}`];
  if (typeof before.front === 'number' && typeof after.front === 'number') {
    parts.push(`front ${before.front.toFixed(2)}→${after.front.toFixed(2)}`);
  }
  if (typeof before.back === 'number' && typeof after.back === 'number') {
    parts.push(`back ${before.back.toFixed(2)}→${after.back.toFixed(2)}`);
  }
  return parts.join(', ');
}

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
    items.push({
      text: segText,
      prev_context: prevSlice,
      ...(nextSlice ? { next_context: nextSlice } : {}),
      ...(resolvedSourceRef ? { source_reference: resolvedSourceRef } : {}),
      ...(resolvedRepairNotes ? { repair_notes: resolvedRepairNotes } : {}),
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

      // Pair results by their declared index, never by array position.
      const byIndex = new Map<
        number,
        {
          text: string;
          sim?: number | null;
          beforeAi?: number | null;
          afterAi?: number | null;
          probeBefore?: SurgicalProbeScores | null;
          probeAfter?: SurgicalProbeScores | null;
          probeDecision?: string | null;
          changed?: boolean;
        }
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
            probeBefore: r.probe_before,
            probeAfter: r.probe_after,
            probeDecision: r.probe_decision,
            changed: r.changed,
          });
        }
      }

      const patches: Array<{ from: number; to: number; newText: string }> = [];
      const skippedReasons: string[] = [];
      const stalledRanges: string[] = [];
      const regressedRanges: string[] = [];
      const probeNotes: string[] = [];

      mergedRanges.forEach((range, i) => {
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

        const hasProbeVerdict = Boolean(entry?.probeDecision);
        const probeSummary = formatProbeSummary(entry?.probeBefore, entry?.probeAfter);
        const beforeAi = entry?.beforeAi;
        const afterAi = entry?.afterAi;

        // Version-aware guard: trust the new 3-probe contextual verdict when the engine reports it;
        // retain the legacy isolated +0.03 guard only when talking to an older engine build.
        if (!hasProbeVerdict) {
          const legacyRegressed =
            typeof beforeAi === 'number' &&
            typeof afterAi === 'number' &&
            ((beforeAi < 0.2 && afterAi >= 0.25) || (afterAi > beforeAi + 0.03 && afterAi >= 0.2));
          if (legacyRegressed) {
            regressedRanges.push(`${label}(${beforeAi.toFixed(2)}→${afterAi.toFixed(2)})`);
            return;
          }
        }

        const sim = entry?.sim ?? computeTextSimilarity(origSeg, candText);
        const unchanged =
          entry?.changed === false ||
          candText.replace(/\s+/gu, '') === origSeg.replace(/\s+/gu, '') ||
          (!hasProbeVerdict &&
            sim >= 0.97 &&
            typeof beforeAi === 'number' &&
            typeof afterAi === 'number' &&
            afterAi >= beforeAi - 0.02);
        if (unchanged) {
          const reasonTag =
            entry?.probeDecision && entry.probeDecision !== 'accepted'
              ? `[${entry.probeDecision}${probeSummary ? `: ${probeSummary}` : ''}]`
              : '';
          stalledRanges.push(`${label}${reasonTag}`);
          return;
        }
        if (probeSummary) {
          probeNotes.push(`${label}(${probeSummary})`);
        }
        patches.push({ from: range.from, to: range.to, newText: candText });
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
