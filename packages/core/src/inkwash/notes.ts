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
      '精修验收未通过（已拦截，未覆盖当前工作稿）。',
      `整段异味指数：${jevBefore?.segment_ai_prob ?? 'N/A'} → ${jevAfter?.segment_ai_prob ?? 'N/A'}；265 字短窗过检率：${pct(jevBefore?.window_265?.pass_rate_lt05)} → ${pct(jevAfter?.window_265?.pass_rate_lt05)}；字数：${inChars} → ${outChars}。`,
    ];
    if (warnings.length) lines.push(`拦截原因与预警：${warnings.join('；')}`);
    lines.push('建议：先由审校助手精简冗余结构，或改用局部精修后再复检。');
    return lines.join('\n');
  }

  const roundSuffix = surgicalRoundsUsed > 0 ? `，共 ${surgicalRoundsUsed} 轮精修` : '';
  const retrySuffix = pass1Retried > 0 ? `，首轮重试 ${pass1Retried} 块` : '';
  const lines = [
    `整章精修引擎完成（分块 ${nChunks}${retrySuffix}，局部精修 ${surgicalPatched}/${surgicalTotal} 块${roundSuffix}）。`,
    `整段异味指数：${jevBefore?.segment_ai_prob ?? 'N/A'} → ${jevAfter?.segment_ai_prob ?? 'N/A'}；265 字短窗过检率：${pct(jevBefore?.window_265?.pass_rate_lt05)} → ${pct(jevAfter?.window_265?.pass_rate_lt05)}。`,
    `对白说话人风险：${jevBefore?.speaker_error_prob ?? 'N/A'} → ${jevAfter?.speaker_error_prob ?? 'N/A'}；字数变化：${inChars} → ${outChars}。`,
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
    for (const line of fidelityDiff.summaryLines) {
      if (
        /引号结构破损|第一人称视角丢失|人称串位|新增粗口|方位极性翻转|段落粘连糊墙|专名\/人物消失/u.test(
          line,
        )
      ) {
        priorityLines.push(line);
      } else {
        advisoryLines.push(line);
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
        `建议局部补刀段落：${formatParagraphRanges(suggestedPatchSegments)}（可调用 run_inkwash_patch 只改红段、不动绿段）。`,
      );
    }
  }
  lines.push(
    '请仅对照上述告警核查客观硬伤（数字/时间/金额、专名称谓、肯定否定极性、人称/说话人归属、关键剧情因果缺失或杜撰、括号配对）：只要事实无误严禁润色绿段；极小硬伤（2–8 字）优先用 replace_snippets 原地替换即收工，不再调引擎；若遇缺失整句/因果颠倒等中大硬伤，先由助手放开把这 1–3 段事实彻底修对，再仅对这 1–3 段调用 1 次 run_inkwash_patch（自动携带 source_reference 锁死事实）洗回全绿后直接停机汇报（最多 1 轮，严禁把未修对的错稿直接丢给引擎，也严禁反复打乒乓）；如整段异味已 < 0.10 且过检率 >= 85%，个别孤立高分短窗无需死磕。',
  );
  return lines.join('\n');
}
