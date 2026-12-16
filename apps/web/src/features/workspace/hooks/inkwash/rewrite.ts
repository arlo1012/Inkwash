import {
  alignScanResponse,
  buildRewriteFeedbackNotes,
  classifyDraftCondition,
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
  type ScanReport,
} from '@inkwash/core';
import { runAndPollInkwashRewriteJob } from '../../../../infra/api/gateway';
import {
  commitOnBase,
  commitToSideBranch,
  type EngineActionContext,
  type InkwashActionResult,
} from './warming';

export interface RewriteActionOptions {
  docId?: string;
  /** Optional contiguous paragraph range for Tier-2 section-level Pass1+Pass2 rewrite. */
  range?: ParagraphRange;
  force?: boolean;
  surgicalMaxRounds?: number;
  advisoryNotes?: string;
  linkedTurnId?: string;
  signal?: AbortSignal;
}

export async function runRewriteAction(
  ctx: EngineActionContext,
  options?: RewriteActionOptions,
): Promise<InkwashActionResult> {
  ctx.assertEngineAuth();
  const proj = await ctx.resolveProject(options?.docId);
  const head = getHeadRevision(proj);
  const fullBody = head.content.trim();
  const blocks = parseParagraphs(head.content);
  const policy = proj.policy;
  const docId = proj.id;
  const knownEntities = proj.knownEntities;

  const normalizedRange = options?.range
    ? normalizeNonOverlappingRanges([options.range], blocks.length)[0]!
    : null;
  const isSectionRewrite = normalizedRange !== null;
  const sectionLabel = normalizedRange ? formatParagraphRanges([normalizedRange]) : undefined;

  const targetText = normalizedRange
    ? blocks
        .slice(normalizedRange.from - 1, normalizedRange.to)
        .map((b) => b.text)
        .join('\n\n')
    : fullBody;
  if (targetText.length < 10 || targetText.length > 30000) {
    throw new Error(
      `${sectionLabel ?? '正文'}长度须在 10 到 30000 字之间（当前 ${targetText.length} 字）`,
    );
  }
  const prevContext =
    normalizedRange && normalizedRange.from > 1
      ? blocks
          .slice(Math.max(0, normalizedRange.from - 3), normalizedRange.from - 1)
          .map((b) => b.text)
          .join('\n\n')
          .slice(-Math.max(policy.prevContextChars, 300))
      : '';

  if (
    !isSectionRewrite &&
    !options?.force &&
    head.scanReport?.routing.targetMet &&
    (head.scanReport.routing.problemSpots?.length ?? 0) === 0
  ) {
    return {
      ok: true,
      summary:
        '当前整篇已达标且无残余问题点（如需强行整章改写可传 force=true，或直接调用局部精修/区段整洗）',
      notes:
        '整体指标已达标且无单段病灶；如用户仍要求整章重写，请传 force=true 再次调用，或使用 patch_paragraphs / run_inkwash_patch / run_inkwash_rewrite(range=...) 定点处理。',
      revisionId: null,
    };
  }

  return ctx.track('rewrite', async () => {
    const { controller, release } = ctx.createManagedController(options?.signal);
    try {
      const lockedFacts = [
        ...new Set(knownEntities.map((e) => e.trim()).filter((e) => e.length >= 2 && e.length <= 16)),
      ].slice(0, 32);
      const registerHint = classifyDraftCondition(targetText).coarseRegister.guidance;
      const jobState = await ctx.runWithWarmupRetry(
        () =>
          runAndPollInkwashRewriteJob(
            {
              text: targetText,
              prev_context: prevContext,
              chunk_chars: policy.chunkChars,
              temperature: policy.temperature,
              top_p: policy.topP,
              min_p: policy.minP,
              repetition_penalty: policy.repetitionPenalty,
              pass1_best_of: policy.pass1BestOf,
              pass2_mode: 'sliding',
              fidelity_mode: policy.fidelityMode ?? 'preserve',
              lora2_gate_mode: policy.lora2GateMode ?? 'soft',
              ...(lockedFacts.length ? { locked_facts: lockedFacts } : {}),
              ...(registerHint ? { register_hint: registerHint } : {}),
              ...(options?.advisoryNotes?.trim()
                ? { advisory_notes: options.advisoryNotes.trim().slice(0, 1200) }
                : {}),
              surgical_second_pass: policy.surgicalSecondPass,
              surgical_threshold: policy.surgicalThreshold,
              surgical_temperature: policy.surgicalTemperature,
              surgical_max_rounds: options?.surgicalMaxRounds ?? policy.surgicalMaxRounds,
              surgical_best_of: policy.surgicalBestOf,
              surgical_max_blocks: policy.surgicalMaxBlocks,
              surgical_sliding_window: true,
              max_elapsed_sec: policy.maxElapsedSec,
              coalesce_micro_paragraphs: policy.coalesceMicroParagraphs,
              return_jev_scores: true,
              preserve_frontmatter: false,
              ...(ctx.selectedModelId ? { modelId: ctx.selectedModelId } : {}),
            },
            { signal: controller.signal },
          ),
        controller.signal,
      );

      if (jobState.status !== 'completed' || !jobState.result) {
        throw new Error(
          jobState.error ?? `${isSectionRewrite ? '区段整洗' : '整章精修'}处理失败，请稍后重试`,
        );
      }

      const rw = jobState.result;
      const rewrittenSlice = rw.rewritten_text.trim();
      const degen = detectDegeneration(targetText, rewrittenSlice);
      if (degen.severe) {
        const msg = `检测到输出退化，已拦截落盘：${degen.issues.map((i) => i.message).join('；')}`;
        return { ok: false, summary: msg, notes: msg, revisionId: null };
      }

      const finalContent = normalizedRange
        ? spliceParagraphPatches(head.content, [
            { from: normalizedRange.from, to: normalizedRange.to, newText: rewrittenSlice },
          ]).content
        : rewrittenSlice;
      const outBlocks = parseParagraphs(finalContent);

      const sim =
        typeof rw.char_similarity === 'number'
          ? rw.char_similarity
          : computeTextSimilarity(targetText, rewrittenSlice);
      const spRegressed = hasSpeakerRegression(
        rw.jev_before?.speaker_error_prob,
        rw.jev_after?.speaker_error_prob,
      );
      // Always compute fidelity diff against full chapter so knownEntities coverage is complete,
      // and merge server-side LoRA-2 sentence fidelity audit issues when returned.
      const fidelityDiff = computeFidelityDiff(
        head.content,
        finalContent,
        knownEntities,
        rw.fidelity_audit ?? null,
        normalizedRange ? normalizedRange.from - 1 : 0,
      );
      const effectiveness = evaluateRewriteEffectiveness({
        jevBefore: rw.jev_before ?? null,
        jevAfter: rw.jev_after ?? null,
        similarity: sim,
        fidelityDiff,
        speakerRegressed: spRegressed,
      });

      const warnings: string[] = [];
      const drift =
        Math.abs(rewrittenSlice.length - targetText.length) / Math.max(1, targetText.length);
      if (drift > policy.maxLengthDriftRatio) {
        warnings.push(
          `篇幅变化 ${(drift * 100).toFixed(1)}%（${targetText.length}→${rewrittenSlice.length}字）`,
        );
      }
      if (spRegressed) {
        warnings.push(
          `参考预警：模型估算说话人风险上升（${rw.jev_before?.speaker_error_prob ?? 'N/A'}→${rw.jev_after?.speaker_error_prob ?? 'N/A'}），请结合保真雷达人工复核`,
        );
      }

      const alignedAfter =
        !isSectionRewrite && rw.jev_after ? alignScanResponse(finalContent, rw.jev_after) : null;
      const residualHotspots = alignedAfter
        ? alignedAfter.windows.filter((w) => w.aiProb >= policy.skipThresholdWindowMax)
        : [];
      const suggestedPatchSegments = mergeParagraphNumbers(
        residualHotspots.flatMap((w) => w.paragraphs),
      );
      const speakerHotspots = spRegressed && alignedAfter ? alignedAfter.speakerHotspots : [];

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

      // Preserve ineffective rewrites on a dedicated side branch (`引擎候选`) instead of discarding
      // paid GPU work or advancing HEAD prematurely.
      if (!effectiveness.effective && policy.rejectIneffectiveRewrite) {
        warnings.unshift(effectiveness.reason);
        const candOut: { id: string | null; branchName?: string } = { id: null };
        await ctx.mutateDocument(docId, (latest) => {
          const side = commitToSideBranch(
            latest,
            head.id,
            {
              content: finalContent,
              actor: 'engine-rewrite',
              message: `${isSectionRewrite ? `区段整洗候选 ${sectionLabel}` : '整章精修候选'} (${rw.jev_before?.segment_ai_prob?.toFixed(2) ?? '?'} → ${rw.jev_after?.segment_ai_prob?.toFixed(2) ?? '?'})`,
              linkedTurnId: options?.linkedTurnId ?? null,
              scanReport: afterScanReport,
              fidelityDiff,
              warnings: [...warnings, ...fidelityDiff.summaryLines],
            },
            { prefix: '引擎候选', maxBranches: 3 },
          );
          candOut.id = side.revisionId;
          candOut.branchName = side.branchName;
          return side.project;
        });
        const notes = buildRewriteFeedbackNotes({
          action: 'ineffective',
          jevBefore: rw.jev_before,
          jevAfter: rw.jev_after,
          inChars: targetText.length,
          outChars: rewrittenSlice.length,
          inParagraphs: blocks.length,
          outParagraphs: outBlocks.length,
          candidateBranch: candOut.branchName,
          sectionLabel,
          warnings,
          speakerHotspots,
          residualHotspots,
          residualThreshold: policy.skipThresholdWindowMax,
          suggestedPatchSegments,
          fidelityDiff,
        });
        const summary = candOut.branchName
          ? '精修降幅未达预期，已保存为候选版本（当前正文未变，可在历史或对比中查看采用）'
          : effectiveness.reason;
        return {
          ok: false,
          summary,
          notes,
          revisionId: candOut.id,
          ...(candOut.branchName ? { candidateBranch: candOut.branchName } : {}),
        };
      }

      const out: { id: string | null; fork?: string } = { id: null };
      const ok = await ctx.mutateDocument(docId, (latest) => {
        const c = commitOnBase(latest, head.id, {
          content: finalContent,
          actor: 'engine-rewrite',
          message: `${isSectionRewrite ? `区段整洗 ${sectionLabel}` : '整章精修'} (${rw.jev_before?.segment_ai_prob?.toFixed(2) ?? '?'} → ${rw.jev_after?.segment_ai_prob?.toFixed(2) ?? '?'})`,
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
          summary: `${isSectionRewrite ? '区段整洗' : '整章精修'}结果保存失败`,
          notes: '结果未能写入本地版本库。',
          revisionId: null,
        };
      }
      if (ctx.projectRef.current?.id === docId && !forkedBranch) {
        ctx.setCompareBaseId(head.id);
        ctx.setCompareTargetId(committedId);
      }

      const notes = buildRewriteFeedbackNotes({
        action: 'rewritten',
        jevBefore: rw.jev_before,
        jevAfter: rw.jev_after,
        inChars: targetText.length,
        outChars: rewrittenSlice.length,
        inParagraphs: blocks.length,
        outParagraphs: outBlocks.length,
        sectionLabel,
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

      const summarySuffix =
        effectiveness.grade === 'improved_with_fidelity_warnings'
          ? '含重点保真提示，请局部核查'
          : effectiveness.grade;
      const actionTitle = isSectionRewrite ? `区段整洗 ${sectionLabel}` : '整章精修';
      const sectionPostNote = isSectionRewrite
        ? '\n注：区段整洗仅重构了目标区间、其余绿段逐字未动，建议补一次 scan_article 核对拼回后的全章与接缝指标。'
        : '';

      return {
        ok: true,
        summary: forkedBranch
          ? `${actionTitle}完成 → 已存入分支「${forkedBranch}」(${summarySuffix})`
          : `${actionTitle}完成 (${summarySuffix})`,
        notes: forkedBranch
          ? `${notes}${sectionPostNote}\n注意：改写期间正文已有新版本，结果已保存到分支「${forkedBranch}」，当前正文未改变。`
          : `${notes}${sectionPostNote}`,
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
