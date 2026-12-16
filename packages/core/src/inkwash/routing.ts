import type {
  AlignedParagraph,
  AlignedWindow,
  InkwashMode,
  InkwashPolicyConfig,
  DefectSummary,
  ParagraphRange,
  ProblemSpot,
  RoutingRecommendation,
  ScanSummary,
  TargetLevel,
} from '../schemas/inkwash.js';
import type { DraftDiagnosis } from './physical-metrics.js';
import { INKWASH_MODES, INKWASH_TARGET_LEVELS } from './presets.js';

export function mergeParagraphNumbers(numbers: number[]): ParagraphRange[] {
  const unique = [...new Set(numbers.filter((n) => Number.isSafeInteger(n) && n >= 1))].sort(
    (a, b) => a - b,
  );
  if (!unique.length) return [];
  const ranges: ParagraphRange[] = [];
  let from = unique[0]!;
  let to = unique[0]!;
  for (let i = 1; i < unique.length; i += 1) {
    const curr = unique[i]!;
    if (curr <= to + 1) {
      to = curr;
    } else {
      ranges.push(from === to ? { from } : { from, to });
      from = curr;
      to = curr;
    }
  }
  ranges.push(from === to ? { from } : { from, to });
  return ranges;
}

export function formatParagraphRanges(ranges?: ParagraphRange[] | null): string {
  if (!ranges?.length) return '';
  return ranges
    .map((r) => (r.to && r.to !== r.from ? `第${r.from}-${r.to}段` : `第${r.from}段`))
    .join('、');
}

export function extractProblemSpots(params: {
  windows?: AlignedWindow[];
  paragraphs?: AlignedParagraph[];
  defectSummary?: DefectSummary | null;
  windowThreshold?: number;
}): ProblemSpot[] {
  const { windows = [], paragraphs = [], defectSummary = null, windowThreshold = 0.38 } = params;
  const spots: ProblemSpot[] = [];

  const hotWindows = windows
    .filter((win) => win.aiProb >= windowThreshold)
    .sort((a, b) => b.aiProb - a.aiProb);

  for (const win of hotWindows.slice(0, 8)) {
    spots.push({
      kind: 'window',
      windowIndex: win.index,
      range: win.range,
      aiProb: win.aiProb,
      label: `265字高异味窗 (>=${windowThreshold})`,
      preview: win.preview ?? '',
    });
  }

  const paraPool = paragraphs.length ? paragraphs : (defectSummary?.macroBloatSpans ?? []);
  const flaggedParas = paraPool
    .filter(
      (item) =>
        item.aiProb >= Math.max(0.5, windowThreshold) &&
        item.topCategory &&
        item.topCategory !== 'none',
    )
    .sort((a, b) => b.aiProb - a.aiProb);

  for (const item of flaggedParas.slice(0, 10)) {
    spots.push({
      kind: 'paragraph',
      paraIndex: item.paraIndex,
      range: item.range,
      aiProb: item.aiProb,
      category: item.topCategory,
      label: item.topCategoryLabel ?? item.topCategory,
      categoryProb: item.topCategoryProb ?? null,
      preview: item.preview ?? '',
    });
  }

  return spots;
}

export function computeRoutingRecommendation(params: {
  summary: ScanSummary;
  windows?: AlignedWindow[];
  paragraphs?: AlignedParagraph[];
  defectSummary?: DefectSummary | null;
  policy: Partial<InkwashPolicyConfig>;
  attempt?: number;
  targetLevelOverride?: TargetLevel | null;
  inkwashModeOverride?: InkwashMode | null;
  draftDiagnosis?: DraftDiagnosis | null;
}): RoutingRecommendation {
  const {
    summary,
    windows = [],
    paragraphs = [],
    defectSummary = null,
    policy: defaults,
    attempt = 0,
    targetLevelOverride = null,
    inkwashModeOverride = null,
    draftDiagnosis = null,
  } = params;

  const targetLevel: TargetLevel = targetLevelOverride ?? defaults.targetLevel ?? 'all-green';
  const inkwashMode: InkwashMode = inkwashModeOverride ?? defaults.inkwashMode ?? 'engine-auto';
  const maxLlmAttempts = defaults.maxLlmAttempts ?? 2;

  const preset = INKWASH_TARGET_LEVELS[targetLevel];
  const presetChanged =
    targetLevelOverride !== null && targetLevelOverride !== defaults.targetLevel;
  const skipSegment = presetChanged
    ? preset.thresholds.skipThresholdSegment
    : (defaults.skipThresholdSegment ?? preset.thresholds.skipThresholdSegment);
  const skipWindowMax = presetChanged
    ? preset.thresholds.skipThresholdWindowMax
    : (defaults.skipThresholdWindowMax ?? preset.thresholds.skipThresholdWindowMax);
  const targetWindowPassRate = presetChanged
    ? preset.thresholds.targetWindowPassRate
    : (defaults.targetWindowPassRate ?? preset.thresholds.targetWindowPassRate);
  const bestOf = presetChanged
    ? (preset.thresholds.surgicalBestOf ?? 4)
    : (defaults.surgicalBestOf ?? 4);

  const surgicalMaxSegment = Math.max(0.4, skipSegment + 0.15);
  const segProb = summary.segmentAiProb;
  // On green-segment chapters (e.g. post-v2.3 rewrite with seg < 0.15), prefer targeted surgical
  // cleanup for isolated strict-JEV windows rather than destructive full-chapter re-rewrite.
  const surgicalMaxWindows =
    segProb < 0.15 ? Math.max(4, Math.min(8, Math.ceil(windows.length * 0.35))) : 4;
  const macroBloatRatioThreshold = 0.3;
  const macroBloatMinParagraphs = 4;

  const winMax = windows.reduce(
    (max, window) => Math.max(max, window.aiProb),
    summary.windowMaxAiProb ?? segProb,
  );
  const hotWindows = windows.filter((win) => win.aiProb >= skipWindowMax);
  const passRateAtTarget = windows.length
    ? Math.round(((windows.length - hotWindows.length) / windows.length) * 10000) / 10000
    : (summary.windowPassRateLt05 ?? null);
  const hotParagraphRanges = mergeParagraphNumbers(hotWindows.flatMap((win) => win.paragraphs));
  const problemSpots = extractProblemSpots({
    windows,
    paragraphs,
    defectSummary,
    windowThreshold: skipWindowMax,
  });

  const macroBloatParagraphs = defectSummary?.macroBloatParagraphs ?? 0;
  const evaluatedParagraphs = defectSummary?.evaluatedParagraphs ?? 0;
  const macroBloatRatio = defectSummary?.macroBloatRatio ?? 0;
  const macroBloatRanges = mergeParagraphNumbers(
    (defectSummary?.macroBloatSpans ?? []).flatMap((item) => item.paragraphs),
  );

  const policyMeta = {
    targetLevel,
    targetLevelLabel: preset.label,
    inkwashMode,
    inkwashModeLabel: INKWASH_MODES[inkwashMode].label,
    maxLlmAttempts,
    attempt,
    thresholds: {
      skipThresholdSegment: skipSegment,
      skipThresholdWindowMax: skipWindowMax,
      targetWindowPassRate,
    },
  };

  const metrics = {
    segProb,
    winMax,
    hotWindowCount: hotWindows.length,
    windowPassRateAtTarget: passRateAtTarget,
    macroBloatRatio,
    macroBloatParagraphs,
  };

  if (targetLevel === 'off') {
    return {
      route: 'keep',
      targetMet: true,
      policy: policyMeta,
      problemSpots,
      label: '自动去味已关闭（仅体检）',
      reason: '当前仅开启问题诊断，不自动建议改写。',
      nextStep: '按需查阅问题点，由作者自行决定是否修改或切换目标档位。',
      metrics,
    };
  }

  const targetMet =
    targetWindowPassRate >= 1.0
      ? segProb < skipSegment && winMax < skipWindowMax
      : segProb < skipSegment &&
        (passRateAtTarget === null || passRateAtTarget >= targetWindowPassRate) &&
        winMax < Math.min(0.85, skipWindowMax + 0.2);

  // Wire physical-fingerprint diagnosis into routing: catch JEV false-green heavy AI bloat drafts.
  if (
    draftDiagnosis?.condition === 'heavy_ai_bloat' &&
    attempt === 0 &&
    inkwashMode !== 'llm-only' &&
    (draftDiagnosis.falseGreenRisk || draftDiagnosis.signals.length >= 3)
  ) {
    const signalText = draftDiagnosis.signals.join('；');
    return {
      route: 'llm_trim_then_engine',
      targetMet: false,
      policy: policyMeta,
      problemSpots,
      ...(macroBloatRanges.length ? { macroBloatParagraphs: macroBloatRanges } : {}),
      label: draftDiagnosis.falseGreenRisk
        ? '物理指纹预警（JEV 漏绿 · 先导演减脂再重构洗味）'
        : '重度 AI 注水坏稿（先外科手术改稿再引擎洗味）',
      reason: `物理指纹命中重度 AI 化特征（${signalText}）${draftDiagnosis.falseGreenRisk ? `，尽管 JEV 分数偏低（整段 ${segProb} / 短窗最高 ${winMax}）存在漏绿风险` : ''}；语域识别为「${draftDiagnosis.coarseRegister.label}」。`,
      nextStep: `先抽取 5–8 条硬事实账本（人名/称谓/数字/地点/因果结局），由主模型精准删减五感空镜与冗余旁白、拆散乒乓对白（${draftDiagnosis.coarseRegister.guidance}），再调用去味引擎以 fidelityMode="reconstruct" 洗去残留 AI 句法指纹，最后对照硬事实账本完成保真审计。`,
      metrics,
    };
  }

  if (targetMet) {
    const flaggedRanges = mergeParagraphNumbers(
      problemSpots.flatMap((s) =>
        s.range
          ? Array.from(
              { length: (s.range.to ?? s.range.from) - s.range.from + 1 },
              (_, i) => s.range!.from + i,
            )
          : [],
      ),
    );
    const flaggedText = formatParagraphRanges(flaggedRanges);
    const hasResidualSpots = problemSpots.length > 0;
    return {
      route: 'keep',
      targetMet: true,
      policy: policyMeta,
      problemSpots,
      ...(flaggedRanges.length ? { suggestedParagraphs: flaggedRanges } : {}),
      label: hasResidualSpots
        ? `整体达标 · 另有 ${problemSpots.length} 处局部可精修`
        : `已达标 · ${preset.label}`,
      reason: `整段异味指数 ${segProb} < ${skipSegment}，265 字短窗最高 ${winMax}（过检率 ${passRateAtTarget !== null ? `${(passRateAtTarget * 100).toFixed(1)}%` : 'N/A'}），整体满足「${preset.label}」标准${hasResidualSpots && flaggedText ? `；但局部段落（${flaggedText}）仍有单段提示` : ''}。`,
      nextStep: hasResidualSpots
        ? `整体已达标，可直接定稿；若用户希望继续优化残留提示段（${flaggedText || '见批注列表'}），可直接调用 patch_paragraphs 或 run_inkwash_patch 定点微调，尊重用户修改意愿。`
        : '整体已达标，可直接定稿；如用户仍指定特定段落希望润色或改写，直接按要求执行局部修改即可，不要拒绝。',
      metrics,
    };
  }

  if (inkwashMode === 'llm-only' || (inkwashMode === 'llm-first' && attempt < maxLlmAttempts)) {
    const targetRanges = hotParagraphRanges.length ? hotParagraphRanges : macroBloatRanges;
    const rangeText = formatParagraphRanges(targetRanges);
    const nextAttempt = attempt + 1;
    const remaining = Math.max(0, maxLlmAttempts - attempt);
    const isOnly = inkwashMode === 'llm-only';
    return {
      route: 'llm_self_fix',
      targetMet: false,
      policy: policyMeta,
      problemSpots,
      suggestedParagraphs: targetRanges,
      nextAttempt,
      ...(isOnly ? {} : { remainingLlmAttempts: remaining }),
      label: isOnly
        ? `仅对话助手按问题点自改（第 ${nextAttempt} 轮）`
        : `优先对话助手按问题点自改（第 ${nextAttempt}/${maxLlmAttempts} 轮）`,
      reason: `尚未达到「${preset.label}」目标（整段 ${segProb}，最高窗 ${winMax}，超标窗 ${hotWindows.length} 个${rangeText ? `，集中于 ${rangeText}` : ''}）；按当前策略优先由对话助手按问题点针对性修改。`,
      nextStep: isOnly
        ? `请仅调用 patch_paragraphs 针对性改写 ${rangeText || '标出的问题段落'}（打散均匀短句、书面套话、场面注水与逐拍播报，严禁改动已过检绿段），随后调用 scan_article(attempt=${nextAttempt}) 复检，直至达标。`
        : `请仅调用 patch_paragraphs 针对性改写 ${rangeText || '标出的问题段落'}（严禁改动已过检绿段与整体套话润色），随后调用 scan_article(attempt=${nextAttempt}) 复检；若满 ${maxLlmAttempts} 轮仍未达标，路由将自动转去味引擎兜底。`,
      metrics,
    };
  }

  const fallbackPrefix =
    inkwashMode === 'llm-first'
      ? `对话助手自改已满 ${maxLlmAttempts} 轮仍未达「${preset.label}」，自动转去味引擎兜底：`
      : '';

  const severeChapterBloat =
    evaluatedParagraphs >= 4 &&
    macroBloatRatio >= 0.35 &&
    macroBloatParagraphs >= macroBloatMinParagraphs &&
    segProb >= skipSegment;

  if (
    segProb < surgicalMaxSegment &&
    hotWindows.length >= 1 &&
    hotWindows.length <= surgicalMaxWindows &&
    hotParagraphRanges.length > 0 &&
    !severeChapterBloat
  ) {
    return {
      route: 'surgical_only',
      targetMet: false,
      policy: policyMeta,
      problemSpots,
      label: fallbackPrefix ? '兜底局部精修（可按需升级）' : '局部精修（可按需升级）',
      reason: `${fallbackPrefix}整段异味指数较低（${segProb}），仅在 ${formatParagraphRanges(hotParagraphRanges)} 检测到 ${hotWindows.length} 个 >=${skipWindowMax} 的孤立 265 字窗口。`,
      suggestedParagraphs: hotParagraphRanges,
      nextStep: `对上述局部段落调用 run_inkwash_patch(segments=${JSON.stringify(hotParagraphRanges)}, aggressive=true, bestOf=${bestOf}) 并行精修（相邻红段自动合并、其余绿段逐字不动）；若单轮局部精修触发 rejected_no_gain 或打不动顽固连续红区（>=400字），勿原地重试，请升级调用 run_inkwash_rewrite(range={from, to}) 执行区段整洗（若全章复扫仍大面积偏红可升级一次 surgicalMaxRounds=2 的二次整章精修），完成后补一次 scan_article 确认整体效果。`,
      metrics,
    };
  }

  const hasHighMacroBloat =
    Boolean(defectSummary) &&
    evaluatedParagraphs >= 4 &&
    macroBloatRatio >= macroBloatRatioThreshold &&
    macroBloatParagraphs >= macroBloatMinParagraphs;
  const bloatHint = hasHighMacroBloat
    ? `（另检测到 ${macroBloatParagraphs}/${evaluatedParagraphs} 段疑似结构注水${formatParagraphRanges(macroBloatRanges) ? `，集中于 ${formatParagraphRanges(macroBloatRanges)}` : ''}，如希望大段删减也可按需交由助手精简）`
    : '';

  return {
    route: 'engine_direct',
    targetMet: false,
    policy: policyMeta,
    problemSpots,
    ...(hasHighMacroBloat && macroBloatRanges.length
      ? { macroBloatParagraphs: macroBloatRanges }
      : {}),
    label: fallbackPrefix ? '兜底直通整章精修' : '直通整章精修',
    reason: `${fallbackPrefix}${
      defectSummary
        ? `整段异味指数 ${segProb}、265 字短窗最高 ${winMax}（结构性注水占比 ${(macroBloatRatio * 100).toFixed(1)}%，${macroBloatParagraphs}/${evaluatedParagraphs} 段），直接交由精修引擎执行整章优化与滑窗补刀${bloatHint}。`
        : `整段异味指数 ${segProb}、265 字短窗最高 ${winMax}，建议直接由精修引擎执行整章优化与滑窗补刀。`
    }`,
    nextStep:
      '调用 run_inkwash_rewrite(force=true) 执行整章精修，完成后对照保真差分雷达核对硬伤并复检确认达标。',
    metrics,
  };
}
