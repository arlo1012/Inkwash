import {
  alignScanResponse,
  buildRewriteFeedbackNotes,
  computeFidelityDiff,
  computeRoutingRecommendation,
  computeTextSimilarity,
  detectDegeneration,
  evaluateRewriteEffectiveness,
  getHeadRevision,
  hasSpeakerRegression,
  mergeParagraphNumbers,
  type ScanReport,
} from '@inkwash/core';
import { runAndPollInkwashRewriteJob } from '../../../../infra/api/gateway';
import { commitOnBase, type EngineActionContext, type InkwashActionResult } from './warming';

export interface RewriteActionOptions {
  docId?: string;
  force?: boolean;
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

  return ctx.track('rewrite', async () => {
    const { controller, release } = ctx.createManagedController(options?.signal);
    try {
      const jobState = await ctx.runWithWarmupRetry(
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
              ...(ctx.selectedModelId ? { modelId: ctx.selectedModelId } : {}),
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
      const ok = await ctx.mutateDocument(docId, (latest) => {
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
      if (ctx.projectRef.current?.id === docId && !forkedBranch) {
        ctx.setCompareBaseId(head.id);
        ctx.setCompareTargetId(committedId);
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

      const summarySuffix =
        effectiveness.grade === 'improved_with_fidelity_warnings'
          ? '含重点保真提示，请局部核查'
          : effectiveness.grade;

      return {
        ok: true,
        summary: forkedBranch
          ? `整章精修完成 → 已存入分支「${forkedBranch}」(${summarySuffix})`
          : `整章精修完成 (${summarySuffix})`,
        notes: forkedBranch
          ? `${notes}\n注意：改写期间正文已有新版本，结果已保存到分支「${forkedBranch}」，当前正文未改变。`
          : notes,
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
