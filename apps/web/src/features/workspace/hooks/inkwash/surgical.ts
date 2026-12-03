import {
  computeFidelityDiff,
  computeTextSimilarity,
  detectDegeneration,
  formatParagraphRanges,
  getHeadRevision,
  normalizeNonOverlappingRanges,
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

export async function runSurgicalPatchAction(
  ctx: EngineActionContext,
  ranges: EnginePatchSegment[],
  options?: SurgicalPatchOptions,
): Promise<InkwashActionResult> {
  ctx.assertEngineAuth();
  const proj = await ctx.resolveProject(options?.docId);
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
    head.actor === 'agent-verify' || head.actor === 'agent-self-fix' || head.actor === 'agent-trim';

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
          ((beforeAi < 0.2 && afterAi >= 0.25) || (afterAi > beforeAi + 0.03 && afterAi >= 0.2));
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
      if (ctx.projectRef.current?.id === docId && !forkedBranch) {
        ctx.setCompareBaseId(head.id);
        ctx.setCompareTargetId(committedId);
      }

      const notes = [
        `局部精修完成（${patches.length}/${normalizedRanges.length} 个选区：${rangeText}；其余段落逐字未动${autoSourceRefCount > 0 ? `；已自动附带 ${autoSourceRefCount} 处 source_reference 保真锁死` : ''}）。`,
        ...(forkedBranch
          ? [`注意：精修期间正文已有新版本，结果已保存到分支「${forkedBranch}」，当前正文未改变。`]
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
      return ctx.handleEngineAuthError(err);
    } finally {
      release();
      ctx.onBillingChanged?.();
    }
  });
}
