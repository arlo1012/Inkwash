import {
  alignScanResponse,
  attachScanToRevision,
  classifyDraftCondition,
  computeRoutingRecommendation,
  getHeadRevision,
  type ScanReport,
} from '@inkwash/core';
import { requestInkwashScan } from '../../../../infra/api/gateway';
import type { EngineActionContext } from './warming';

export interface ScanActionOptions {
  docId?: string;
  attempt?: number;
  includeParagraphs?: boolean;
  signal?: AbortSignal;
}

export async function runScanAction(
  ctx: EngineActionContext,
  options?: ScanActionOptions,
): Promise<ScanReport> {
  ctx.assertEngineAuth();
  const proj = await ctx.resolveProject(options?.docId);
  const head = getHeadRevision(proj);
  const trimmed = head.content.trim();
  if (trimmed.length < 10) throw new Error('当前正文不足 10 字，无法进行检测');
  const docId = proj.id;
  const policy = proj.policy;

  return ctx.track('scan', async () => {
    const { controller, release } = ctx.createManagedController(options?.signal);
    try {
      const res = await ctx.runWithWarmupRetry(
        () =>
          requestInkwashScan(
            {
              text: trimmed,
              include_windows: true,
              include_paragraphs: options?.includeParagraphs ?? true,
              window_chars: 265,
              top_k_paragraphs: 12,
              temp: 0.9,
              ...(ctx.selectedModelId ? { modelId: ctx.selectedModelId } : {}),
            },
            controller.signal,
          ),
        controller.signal,
      );

      const aligned = alignScanResponse(head.content, res.data);
      const draftDiagnosis = classifyDraftCondition(head.content, {
        segmentAiProb: aligned.summary.segmentAiProb,
        windowMaxAiProb: aligned.summary.windowMaxAiProb,
      });
      const routing = computeRoutingRecommendation({
        summary: aligned.summary,
        windows: aligned.windows,
        paragraphs: aligned.paragraphs,
        defectSummary: aligned.defectSummary,
        policy,
        attempt: options?.attempt ?? head.modeSnapshot?.attempt ?? 0,
        draftDiagnosis,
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
        sentinelV25: aligned.sentinelV25,
        routing,
      };

      await ctx.mutateDocument(docId, (latest) =>
        latest.revisions[head.id] ? attachScanToRevision(latest, head.id, report) : null,
      );
      return report;
    } catch (err) {
      return ctx.handleEngineAuthError(err);
    } finally {
      release();
      ctx.onBillingChanged?.();
    }
  });
}
