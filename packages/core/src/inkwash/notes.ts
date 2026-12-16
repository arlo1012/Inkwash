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
        `朱雀底线 zq_v1 绿率(<0.02/<0.50) ${pct(s25.zqV1.passRateLt002)} / ${pct(s25.zqV1.passRateLt050)}（峰值 ${s25.zqV1.maxProb.toFixed(3)}）`,
      );
    }
    if (s25.jevV24) {
      parts.push(
        `上限哨兵 jev_v24(<0.50) ${pct(s25.jevV24.passRateLt050)}（峰值 ${s25.jevV24.maxProb.toFixed(3)}，仅 AI 头）`,
      );
    }
    lines.push(`- 观察哨兵(${s25.mode})：${parts.join('｜')}（仅参考预警，不驱动自动刷分）`);
    if (s25.falseGreenWindows.length > 0) {
      lines.push('【⚠️ 假绿高危窗（v2.2 放行但 zq_v1 ≥ 0.50，建议定点精修）】');
      for (const fw of s25.falseGreenWindows.slice(0, 6)) {
        const loc = formatRangeTag(fw.range, `窗#${fw.index}`);
        const safePreview = sanitizePromptPreview(fw.preview, 120);
        lines.push(
          `  · [${loc}] zq_v1=${(fw.zqProb ?? 0).toFixed(3)} vs v2.2=${fw.aiProb.toFixed(3)}：「${safePreview}」`,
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
      '建议：请勿用相同参数盲目重跑；可先对结构注水段减脂，或改用局部精修 / 区段整洗（run_inkwash_rewrite(range=...)）定向突破，也可由作者直接对比采用候选版本。',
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
          /引号结构破损|第一人称视角丢失|人称串位|新增粗口|方位极性翻转|肯定否定极性|段落粘连糊墙|专名\/人物消失|LoRA-2语义反转\/杜撰预警|Markdown粗体注入|剧本式对白注入/u.test(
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
        `建议局部补刀段落：${formatParagraphRanges(suggestedPatchSegments)}（可调用 run_inkwash_patch 只改红段、不动绿段）。`,
      );
    }
  }
  lines.push(
    '请仅对照上述带 [P?] 坐标的告警核查 L1 客观硬伤（数字/时间/金额、专名称谓、核心道具、肯定否定极性、人称/说话人归属、关键剧情因果缺失或杜撰、括号配对）与引擎偶发次生机翻/语病/台词严重失真；注意：引擎洗淡原稿的 L3 装饰形容词/微动作套话（如眼皮都没眨、复合气味、长定语）属于正向去味，严禁用 replace_snippets 填回原稿！如需查改前原稿请用 get_article_state(source="pre_engine", queries=[...]) 按需检索，无需通读全文；只要事实与语病无误严禁润色绿段；极小硬伤或次生语病优先用 replace_snippets 原地替换即收工（支持跨段自动对齐）；若遇缺失整句/因果颠倒等中大硬伤，先由助手放开把这 1–3 段事实修对，再仅对这 1–3 段调用 1 次 run_inkwash_patch（自动附带 source_reference 锁死事实）洗回全绿；若遇顽固连续红区（>=400字），可升级调用 run_inkwash_rewrite(range={from, to}) 执行区段整洗（绿段逐字不动）。如整段异味已 < 0.10 且过检率 >= 85%，个别孤立高分短窗无需死磕。',
  );
  return lines.join('\n');
}
