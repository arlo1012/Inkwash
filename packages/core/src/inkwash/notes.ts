import type {
  AlignedSpeakerHotspot,
  AlignedWindow,
  FidelityDiff,
  ParagraphRange,
  RawScanResponse,
  ScanReport,
} from '../schemas/inkwash.js';
import { formatParagraphRanges } from './quality.js';

function pct(value: number | null | undefined): string {
  return value === null || value === undefined ? 'N/A' : `${(value * 100).toFixed(1)}%`;
}

function formatRangeTag(range: ParagraphRange | null, fallback: string): string {
  if (!range) return fallback;
  return range.to && range.to !== range.from
    ? `第${range.from}-${range.to}段`
    : `第${range.from}段`;
}

/**
 * Strips newlines, control chars, Markdown heading markers, backticks, and XML/tag brackets
 * from untrusted manuscript previews before embedding them into Agent diagnostic prompts.
 */
export function sanitizePromptPreview(raw: string | null | undefined, maxLen = 160): string {
  if (!raw) return '';
  return raw
    .replace(/\p{Cc}+/gu, ' ')
    .replace(/[`<>]/gu, (ch) => (ch === '<' ? '＜' : ch === '>' ? '＞' : '＇'))
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, maxLen);
}

/**
 * Formats a concise, structured Chinese diagnostic report to feed directly back into
 * the chat Agent context without bloating context with raw JSON noise.
 */
export function formatScanFeedbackForAgent(report: ScanReport): string {
  const { summary, routing, defectSummary } = report;
  const lines: string[] = [
    `【文章体检回执】档位：${routing.policy.targetLevelLabel}｜模式：${routing.policy.inkwashModeLabel}｜当前轮次：${routing.policy.attempt}/${routing.policy.maxLlmAttempts}`,
    `- 整段异味指数：${summary.segmentAiProb.toFixed(4)}（最高段 ${summary.segmentAiMax?.toFixed(4) ?? 'N/A'}）`,
    `- 265 字短窗：最高 ${summary.windowMaxAiProb?.toFixed(4) ?? 'N/A'}，过检率(<0.5) ${pct(summary.windowPassRateLt05)}，超标窗 ${routing.metrics.hotWindowCount}/${summary.windowCount} 个`,
    `- 说话人风险：${summary.speakerErrorProb?.toFixed(4) ?? 'N/A'}｜句长中位数/标准差：${summary.sentLenMedian ?? 'N/A'} / ${summary.sentLenStd ?? 'N/A'}`,
  ];

  if (defectSummary) {
    lines.push(
      `- 病灶分布：已评 ${defectSummary.evaluatedParagraphs} 段，告警 ${defectSummary.flaggedParagraphs} 段（结构注水 ${defectSummary.macroBloatParagraphs} 段，占比 ${pct(defectSummary.macroBloatRatio)}；表达层异味 ${defectSummary.styleAiParagraphs} 段）`,
    );
  }

  const s25 = report.sentinelV25;
  if (s25 && (s25.zqV1 || s25.jevV24)) {
    const parts: string[] = [];
    if (s25.zqV1) {
      parts.push(
        `辅助底线哨兵绿率(<0.02/<0.50) ${pct(s25.zqV1.passRateLt002)} / ${pct(s25.zqV1.passRateLt050)}（峰值 ${s25.zqV1.maxProb.toFixed(3)}）`,
      );
    }
    if (s25.jevV24) {
      parts.push(
        `辅助上限哨兵(<0.50) ${pct(s25.jevV24.passRateLt050)}（峰值 ${s25.jevV24.maxProb.toFixed(3)}）`,
      );
    }
    lines.push(`- 辅助观察哨兵(${s25.mode})：${parts.join('｜')}（仅参考预警，不驱动自动刷分）`);
    if (s25.falseGreenWindows.length > 0) {
      lines.push('【⚠️ 假绿高危窗（主检测放行但辅助底线 ≥ 0.50，建议定点核查）】');
      for (const fw of s25.falseGreenWindows.slice(0, 6)) {
        const loc = formatRangeTag(fw.range, `窗#${fw.index}`);
        const safePreview = sanitizePromptPreview(fw.preview, 120);
        lines.push(
          `  · [${loc}] 辅助底线=${(fw.zqProb ?? 0).toFixed(3)} / 主检测=${fw.aiProb.toFixed(3)}：「${safePreview}」`,
        );
      }
    }
  }

  lines.push(
    `- 达标判定：${routing.targetMet ? '✅ 已达标' : '❌ 未达标'}｜路由建议：\`${routing.route}\`（${routing.label}）`,
  );
  lines.push(`- 路由原因：${routing.reason}`);
  lines.push(`- 下一步指引：${routing.nextStep}`);

  if (routing.problemSpots.length > 0) {
    lines.push('【重点问题点 problemSpots】');
    for (const spot of routing.problemSpots.slice(0, 12)) {
      const loc = formatRangeTag(
        spot.range,
        spot.kind === 'window' ? `窗#${spot.windowIndex}` : `段#${spot.paraIndex}`,
      );
      const safePreview = sanitizePromptPreview(spot.preview, 160);
      const safeLabel = sanitizePromptPreview(spot.label, 48);
      if (spot.kind === 'window') {
        lines.push(`  · [${loc}] ${safeLabel} (ai=${spot.aiProb.toFixed(3)})：「${safePreview}」`);
      } else {
        const safeCategory = sanitizePromptPreview(spot.category, 32);
        lines.push(
          `  · [${loc}] 病灶「${safeLabel}」(${safeCategory}, ai=${spot.aiProb.toFixed(3)})：「${safePreview}」`,
        );
      }
    }
  }

  return lines.join('\n');
}

export function buildRewriteFeedbackNotes(params: {
  action: 'kept' | 'rewritten' | 'ineffective';
  jevBefore?: RawScanResponse | null;
  jevAfter?: RawScanResponse | null;
  inChars: number;
  outChars: number;
  inParagraphs?: number;
  outParagraphs?: number;
  candidateBranch?: string;
  sectionLabel?: string;
  nChunks?: number;
  pass1Retried?: number;
  surgicalPatched?: number;
  surgicalTotal?: number;
  surgicalRoundsUsed?: number;
  warnings: string[];
  speakerHotspots: AlignedSpeakerHotspot[];
  residualHotspots: AlignedWindow[];
  residualThreshold: number;
  suggestedPatchSegments: ParagraphRange[];
  fidelityDiff?: FidelityDiff | null;
}): string {
  const {
    action,
    jevBefore,
    jevAfter,
    inChars,
    outChars,
    inParagraphs,
    outParagraphs,
    candidateBranch,
    sectionLabel,
    nChunks = 0,
    pass1Retried = 0,
    surgicalPatched = 0,
    surgicalTotal = 0,
    surgicalRoundsUsed = 0,
    warnings,
    speakerHotspots,
    residualHotspots,
    residualThreshold,
    suggestedPatchSegments,
    fidelityDiff,
  } = params;

  if (action === 'kept') {
    return `前置检测已达标（整段 ${jevBefore?.segment_ai_prob ?? 'N/A'}，短窗最高 ${jevBefore?.window_265?.max_ai_prob ?? 'N/A'}），保留原稿未改写。`;
  }

  if (action === 'ineffective') {
    const lines = [
      candidateBranch
        ? '精修验收未达预期（当前工作稿未覆盖，已自动保存为候选版本供作者对比或手动采用；本次推理已计费）。'
        : '精修验收未通过（已拦截，未覆盖当前工作稿）。',
      `整段异味指数：${jevBefore?.segment_ai_prob ?? 'N/A'} → ${jevAfter?.segment_ai_prob ?? 'N/A'}；265 字短窗过检率：${pct(jevBefore?.window_265?.pass_rate_lt05)} → ${pct(jevAfter?.window_265?.pass_rate_lt05)}；字数：${inChars} → ${outChars}。`,
    ];
    if (warnings.length) lines.push(`原因与预警：${warnings.join('；')}`);
    lines.push(
      '建议：请勿用相同参数盲目重跑，直接向作者汇报实况并由其决定是否采用候选版本或另行处理。',
    );
    return lines.join('\n');
  }

  const roundSuffix = surgicalRoundsUsed > 0 ? `，共 ${surgicalRoundsUsed} 轮精修` : '';
  const retrySuffix = pass1Retried > 0 ? `，首轮重试 ${pass1Retried} 块` : '';
  const scopePrefix = sectionLabel ? `区段整洗（${sectionLabel}）完成` : '整章精修引擎完成';
  const paraShiftSuffix =
    typeof inParagraphs === 'number' && typeof outParagraphs === 'number'
      ? inParagraphs !== outParagraphs
        ? `；段数变化：${inParagraphs} → ${outParagraphs}（段号已重排，旧段号作废）`
        : `；总段数：${outParagraphs} 段`
      : '';
  const lines = [
    `${scopePrefix}（分块 ${nChunks}${retrySuffix}，局部精修 ${surgicalPatched}/${surgicalTotal} 块${roundSuffix}）。`,
    `整段异味指数：${jevBefore?.segment_ai_prob ?? 'N/A'} → ${jevAfter?.segment_ai_prob ?? 'N/A'}；265 字短窗过检率：${pct(jevBefore?.window_265?.pass_rate_lt05)} → ${pct(jevAfter?.window_265?.pass_rate_lt05)}。`,
    `对白说话人风险：${jevBefore?.speaker_error_prob ?? 'N/A'} → ${jevAfter?.speaker_error_prob ?? 'N/A'}；字数变化：${inChars} → ${outChars}${paraShiftSuffix}。`,
  ];
  if (warnings.length) lines.push(`核对预警：${warnings.join('；')}`);
  if (speakerHotspots.length) {
    const spSpots = speakerHotspots
      .slice(0, 5)
      .map(
        (item) =>
          `${formatRangeTag(item.range, `区段#${item.index}`)}(sp=${item.speakerErrorProb})`,
      )
      .join('、');
    lines.push(`对白说话人重点核对段号：${spSpots}。`);
  }
  if (fidelityDiff?.summaryLines.length) {
    const priorityLines: string[] = [];
    const advisoryLines: string[] = [];
    if (fidelityDiff.issues?.length) {
      for (const issue of fidelityDiff.issues) {
        if (issue.severity === 'hard') priorityLines.push(issue.message);
        else advisoryLines.push(issue.message);
      }
    } else {
      for (const line of fidelityDiff.summaryLines) {
        if (
          /引号结构破损|第一人称视角丢失|人称串位|新增粗口|方位极性翻转|肯定否定极性|段落粘连糊墙|专名\/人物消失|(?:句级|LoRA-2)语义反转\/杜撰预警|Markdown粗体注入|剧本式对白注入/u.test(
            line,
          )
        ) {
          priorityLines.push(line);
        } else {
          advisoryLines.push(line);
        }
      }
    }
    if (priorityLines.length) {
      lines.push(
        `【⚠️ 重点核查项（已正常落盘，请仅局部定点核修、切勿整章丢弃或全篇重洗）】\n` +
          priorityLines.map((l) => `  - ${l}`).join('\n'),
      );
    }
    if (advisoryLines.length) {
      lines.push(`保真差分参考提示：${advisoryLines.join('；')}。`);
    }
  }
  if (residualHotspots.length) {
    const spots = residualHotspots
      .slice(0, 5)
      .map((item) => `${formatRangeTag(item.range, `窗#${item.index}`)}(score=${item.aiProb})`)
      .join('、');
    lines.push(`残余高异味窗口（>=${residualThreshold}）：${spots}。`);
    if (suggestedPatchSegments.length) {
      lines.push(
        `残余高异味段落：${formatParagraphRanges(suggestedPatchSegments)}（优先核清事实后，按需最多补 1 轮 run_inkwash_patch 或交由作者决定）。`,
      );
    }
  }
  lines.push(
    '下一步：优先对照上方 [P?] 坐标核查并最小修复 L1 硬事实与明显病句（严禁回贴原稿 L3 装饰废料、默认不主动润色文风）；若仍剩零星红窗或引擎推不动，直接停手向作者汇报。',
  );
  return lines.join('\n');
}
