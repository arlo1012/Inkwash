import { useCallback, useState, type RefObject } from 'react';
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
  type ParagraphRange,
  type ScanReport,
  type WorkspaceProject,
} from '@deai-studio/core';
import {
  requestDeaiScan,
  requestDeaiSurgicalBatch,
  runAndPollDeaiRewriteJob,
} from '../../../infra/api/gateway';

export interface DeaiActionResult {
  ok: boolean;
  summary: string;
  notes: string;
  revisionId: string | null;
}

export function useDeaiActions(params: {
  projectRef: RefObject<WorkspaceProject | null>;
  persistProject: (next: WorkspaceProject) => void;
  setCompareBaseId: (id: string) => void;
  setCompareTargetId: (id: string) => void;
}) {
  const { projectRef, persistProject, setCompareBaseId, setCompareTargetId } = params;
  const [isDeaiBusy, setIsDeaiBusy] = useState(false);

  const executeScan = useCallback(
    async (options?: {
      attempt?: number;
      includeParagraphs?: boolean;
      signal?: AbortSignal;
    }): Promise<ScanReport> => {
      const proj = projectRef.current;
      if (!proj) throw new Error('未加载当前项目');
      const head = getHeadRevision(proj);
      const trimmed = head.content.trim();
      if (trimmed.length < 10) {
        throw new Error('当前正文不足 10 字，无法进行检测');
      }

      setIsDeaiBusy(true);
      try {
        const res = await requestDeaiScan(
          {
            text: trimmed,
            include_windows: true,
            include_paragraphs: options?.includeParagraphs ?? true,
            window_chars: 265,
            top_k_paragraphs: 12,
            temp: 0.9,
          },
          options?.signal,
        );

        const aligned = alignScanResponse(head.content, res.data);
        const routing = computeRoutingRecommendation({
          summary: aligned.summary,
          windows: aligned.windows,
          paragraphs: aligned.paragraphs,
          defectSummary: aligned.defectSummary,
          policy: proj.policy,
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

        persistProject(attachScanToRevision(proj, head.id, report));
        return report;
      } finally {
        setIsDeaiBusy(false);
      }
    },
    [persistProject, projectRef],
  );

  const executeEnginePatch = useCallback(
    async (
      ranges: ParagraphRange[],
      options?: {
        aggressive?: boolean;
        bestOf?: number;
        linkedTurnId?: string;
        signal?: AbortSignal;
      },
    ): Promise<DeaiActionResult> => {
      const proj = projectRef.current;
      if (!proj) throw new Error('未加载当前项目');
      const head = getHeadRevision(proj);
      const blocks = parseParagraphs(head.content);
      const normalizedRanges = normalizeNonOverlappingRanges(ranges, blocks.length);

      const items = normalizedRanges.map((range) => {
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
                .slice(-proj.policy.prevContextChars)
            : '';
        return { text: segText, prev_context: prevSlice };
      });

      setIsDeaiBusy(true);
      try {
        const res = await requestDeaiSurgicalBatch(
          {
            items,
            temperature: Math.min(0.95, Math.max(0.75, proj.policy.surgicalTemperature)),
            top_p: proj.policy.topP,
            repetition_penalty: proj.policy.repetitionPenalty,
            best_of: options?.bestOf ?? proj.policy.surgicalBestOf,
            aggressive: options?.aggressive ?? true,
            return_jev_scores: true,
          },
          options?.signal,
        );

        const outParagraphs: string[] = [];
        const skippedReasons: string[] = [];
        let patchedCount = 0;
        let cursor = 1;

        for (let i = 0; i < normalizedRanges.length; i += 1) {
          const range = normalizedRanges[i]!;
          while (cursor < range.from) {
            outParagraphs.push(blocks[cursor - 1]!.text);
            cursor += 1;
          }
          const origSeg = items[i]!.text;
          const candText = res.data.results[i]?.rewritten_text?.trim() ?? '';
          const degen = detectDegeneration(origSeg, candText);
          if (!candText || degen.severe) {
            for (let p = range.from; p <= range.to; p += 1) {
              outParagraphs.push(blocks[p - 1]!.text);
            }
            skippedReasons.push(
              `第${range.from}-${range.to}段(${degen.issues.map((x) => x.message).join('；') || '空输出'})`,
            );
          } else {
            outParagraphs.push(candText);
            patchedCount += 1;
          }
          cursor = range.to + 1;
        }
        while (cursor <= blocks.length) {
          outParagraphs.push(blocks[cursor - 1]!.text);
          cursor += 1;
        }

        const stitched = outParagraphs.join('\n\n').trim();
        const fidelityDiff = computeFidelityDiff(head.content, stitched, proj.knownEntities);
        const rangeText = formatParagraphRanges(normalizedRanges);

        if (patchedCount === 0) {
          return {
            ok: false,
            summary: `局部精修未能产出有效替换：${skippedReasons.join('；')}`,
            notes: `所有选中段落均被质量守卫拦截：${skippedReasons.join('；')}`,
            revisionId: null,
          };
        }

        const committed = commitRevision(proj, {
          content: stitched,
          actor: 'engine-patch',
          message: `局部精修 ${rangeText}`,
          linkedTurnId: options?.linkedTurnId ?? null,
          fidelityDiff,
          warnings: [
            ...(skippedReasons.length ? [`跳过退化段：${skippedReasons.join('；')}`] : []),
            ...fidelityDiff.summaryLines,
          ],
        });
        persistProject(committed.project);
        setCompareBaseId(head.id);
        setCompareTargetId(committed.revision.id);

        const versionNum = Object.keys(committed.project.revisions).length;
        const notes = [
          `局部精修完成（${patchedCount}/${normalizedRanges.length} 个选区：${rangeText}；其余绿段逐字未动，已记录为 v${versionNum}）。`,
          ...(skippedReasons.length ? [`跳过退化段：${skippedReasons.join('；')}`] : []),
          ...(fidelityDiff.summaryLines.length
            ? [`保真差分雷达：${fidelityDiff.summaryLines.join('；')}`]
            : ['保真差分雷达：未发现硬伤告警。']),
          '请仅核查修改段事实与对白归属，随后补一次 scan_article 确认全窗达标。',
        ].join('\n');

        return {
          ok: true,
          summary: `精修 ${rangeText} → v${versionNum}`,
          notes,
          revisionId: committed.revision.id,
        };
      } finally {
        setIsDeaiBusy(false);
      }
    },
    [persistProject, projectRef, setCompareBaseId, setCompareTargetId],
  );

  const executeEngineRewrite = useCallback(
    async (options?: {
      force?: boolean;
      linkedTurnId?: string;
      signal?: AbortSignal;
    }): Promise<DeaiActionResult> => {
      const proj = projectRef.current;
      if (!proj) throw new Error('未加载当前项目');
      const head = getHeadRevision(proj);
      const body = head.content.trim();
      const policy = proj.policy;

      setIsDeaiBusy(true);
      try {
        if (!options?.force && head.scanReport?.routing.targetMet && (head.scanReport.routing.problemSpots?.length ?? 0) === 0) {
          return {
            ok: true,
            summary: '当前整篇已达标且无残余问题点（如需强行整章改写可传 force=true，或直接调用局部精修）',
            notes: '整体指标已达标且无单段病灶；如用户仍要求整章重写，请传 force=true 再次调用，或使用 patch_paragraphs / run_deai_patch 定点精修用户指定的段落。',
            revisionId: null,
          };
        }

        const jobState = await runAndPollDeaiRewriteJob(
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
            max_elapsed_sec: policy.maxElapsedSec,
            coalesce_micro_paragraphs: policy.coalesceMicroParagraphs,
            return_jev_scores: true,
            preserve_frontmatter: false,
          },
          { signal: options?.signal },
        );

        if (jobState.status !== 'completed' || !jobState.result) {
          throw new Error(jobState.error ?? '整章去味处理失败，请稍后重试');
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
        const fidelityDiff = computeFidelityDiff(body, rewritten, proj.knownEntities);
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
          warnings.push(`篇幅变化 ${(drift * 100).toFixed(1)}%（${body.length}→${rewritten.length}字）`);
        }
        if (spRegressed) {
          warnings.push(
            `说话人风险上升（${rw.jev_before?.speaker_error_prob ?? 'N/A'}→${rw.jev_after?.speaker_error_prob ?? 'N/A'}）`,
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

        const committed = commitRevision(proj, {
          content: rewritten,
          actor: 'engine-rewrite',
          message: `整章去味 (${rw.jev_before?.segment_ai_prob?.toFixed(2) ?? '?'} → ${rw.jev_after?.segment_ai_prob?.toFixed(2) ?? '?'})`,
          linkedTurnId: options?.linkedTurnId ?? null,
          scanReport: afterScanReport,
          fidelityDiff,
          warnings: [...warnings, ...fidelityDiff.summaryLines],
        });
        persistProject(committed.project);
        setCompareBaseId(head.id);
        setCompareTargetId(committed.revision.id);

        const versionNum = Object.keys(committed.project.revisions).length;
        return {
          ok: true,
          summary: `整章去味完成 → v${versionNum} (${effectiveness.grade})`,
          notes,
          revisionId: committed.revision.id,
        };
      } finally {
        setIsDeaiBusy(false);
      }
    },
    [persistProject, projectRef, setCompareBaseId, setCompareTargetId],
  );

  return {
    isDeaiBusy,
    executeScan,
    executeEnginePatch,
    executeEngineRewrite,
  };
}
