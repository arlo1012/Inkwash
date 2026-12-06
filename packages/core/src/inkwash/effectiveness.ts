import type {
  DegenerationResult,
  FidelityDiff,
  RawScanResponse,
  RewriteEffectiveness,
} from '../schemas/inkwash.js';

/**
 * Deterministic safety checks for neural rewrites.
 * Catches repetition loops, severe length collapse/explosion, and hallucinated headings.
 */
export function detectDegeneration(originalText: string, outputText: string): DegenerationResult {
  const original = (originalText ?? '').replace(/\r\n/g, '\n').trim();
  const output = (outputText ?? '').replace(/\r\n/g, '\n').trim();
  const issues: DegenerationResult['issues'] = [];

  if (!output) {
    return {
      severe: true,
      issues: [{ code: 'EMPTY_OUTPUT', severe: true, message: '改写输出为空' }],
    };
  }

  const inChars = original.length;
  const outChars = output.length;
  const ratio = outChars / Math.max(1, inChars);

  if (inChars >= 80 && ratio < 0.45) {
    issues.push({
      code: 'LENGTH_COLLAPSE',
      severe: true,
      message: `输出异常塌缩（${inChars}→${outChars}字，仅为原稿 ${(ratio * 100).toFixed(1)}%）`,
    });
  } else if (inChars >= 80 && ratio > 1.85) {
    issues.push({
      code: 'LENGTH_EXPLOSION',
      severe: true,
      message: `输出异常膨胀（${inChars}→${outChars}字，为原稿 ${(ratio * 100).toFixed(1)}%）`,
    });
  }

  const phraseLoop = /([^\s]{2,24})\1{5,}/u.exec(output);
  if (phraseLoop && phraseLoop[1]) {
    issues.push({
      code: 'REPETITION_LOOP',
      severe: true,
      message: `检测到连续复读退化片段（"${phraseLoop[1].slice(0, 16)}" 连续重复多次）`,
    });
  } else {
    const ellipsisLoop = /(?:……[\s\n]*){8,}/u.exec(output);
    if (ellipsisLoop) {
      issues.push({
        code: 'ELLIPSIS_LOOP',
        severe: true,
        message: '检测到连续省略号退化循环',
      });
    }
  }

  const lines = output
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length >= 12) {
    const uniqueRatio = new Set(lines).size / lines.length;
    if (uniqueRatio < 0.4) {
      issues.push({
        code: 'LINE_CYCLE_LOOP',
        severe: true,
        message: `检测到周期性复读行退化（共 ${lines.length} 行，唯一行仅占 ${(uniqueRatio * 100).toFixed(1)}%）`,
      });
    }
  }

  const chapterHeading = /^第\s*[0-9零一二三四五六七八九十百千万两]+\s*[章节回卷页]/u;
  if (!chapterHeading.test(original) && chapterHeading.test(output)) {
    const firstLine = output.split('\n', 1)[0] ?? '';
    issues.push({
      code: 'HALLUCINATED_HEADING',
      severe: true,
      message: `改写擅自编造了不存在的章节标题前缀（"${firstLine.slice(0, 24)}"）`,
    });
  }

  return {
    severe: issues.some((item) => item.severe),
    issues,
  };
}

/**
 * Fast bigram Sørensen-Dice similarity (ignoring whitespace) for shallow-copy detection.
 */
export function computeTextSimilarity(originalText: string, rewrittenText: string): number {
  const a = (originalText ?? '').replace(/\s+/gu, '');
  const b = (rewrittenText ?? '').replace(/\s+/gu, '');
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return a === b ? 1 : 0;
  const counts = new Map<string, number>();
  for (let i = 0; i < a.length - 1; i += 1) {
    const bg = a.slice(i, i + 2);
    counts.set(bg, (counts.get(bg) ?? 0) + 1);
  }
  let overlap = 0;
  for (let i = 0; i < b.length - 1; i += 1) {
    const bg = b.slice(i, i + 2);
    const n = counts.get(bg) ?? 0;
    if (n > 0) {
      overlap += 1;
      counts.set(bg, n - 1);
    }
  }
  return Math.round(((2 * overlap) / (a.length + b.length - 2)) * 10000) / 10000;
}

export function hasSpeakerRegression(
  spBefore: number | null | undefined,
  spAfter: number | null | undefined,
): boolean {
  if (spAfter === null || spAfter === undefined) return false;
  if (spBefore !== null && spBefore !== undefined) {
    return spAfter - spBefore >= 0.15 && spAfter >= 0.5;
  }
  return spAfter >= 0.8;
}

export function evaluateRewriteEffectiveness(params: {
  jevBefore?: RawScanResponse | null;
  jevAfter?: RawScanResponse | null;
  similarity: number | null;
  fidelityDiff?: FidelityDiff | null;
  speakerRegressed?: boolean;
}): RewriteEffectiveness {
  const {
    jevBefore = null,
    jevAfter = null,
    similarity,
    fidelityDiff = null,
    speakerRegressed = false,
  } = params;
  const segBefore = jevBefore?.segment_ai_prob ?? null;
  const segAfter = jevAfter?.segment_ai_prob ?? null;
  const winPassBefore = jevBefore?.window_265?.pass_rate_lt05 ?? null;
  const winPassAfter = jevAfter?.window_265?.pass_rate_lt05 ?? null;
  const spBefore = jevBefore?.speaker_error_prob ?? null;
  const spAfter = jevAfter?.speaker_error_prob ?? null;
  const segDrop =
    segBefore !== null && segAfter !== null
      ? Math.round((segBefore - segAfter) * 10000) / 10000
      : null;
  const winPassGain =
    winPassBefore !== null && winPassAfter !== null
      ? Math.round((winPassAfter - winPassBefore) * 10000) / 10000
      : null;

  const severePronounLeak = Boolean(
    fidelityDiff?.pronounLeak && fidelityDiff.pronounLeak.count >= 1,
  );
  const severeFirstPersonDrop = Boolean(fidelityDiff?.firstPersonDrop);
  const severeQuoteBreak = Boolean(fidelityDiff?.quoteStructureBreak);
  const severeCoarseContam = Boolean(fidelityDiff?.injectedCoarse.length);
  const severeMarkdownBold = Boolean(fidelityDiff?.injectedMarkdownBold?.length);
  const severeScriptDialogue = Boolean(fidelityDiff?.scriptDialogueInjected);
  const modelFabCount =
    fidelityDiff?.modelFidelityIssues?.filter((i) => i.label === 'fabricated_or_flipped').length ??
    0;

  // Enumerated fidelity heuristics NEVER hard-reject a full-chapter rewrite: discarding a
  // multi-minute rewrite costs far more than committing it and fixing 1-2 flagged spots locally.
  // Surface every hit prominently as high-priority review warnings instead.
  const fidelityReasons: string[] = [];
  if (modelFabCount > 0) {
    fidelityReasons.push(`LoRA-2检出疑似语义反转/杜撰(${modelFabCount}处)`);
  }
  if (severeQuoteBreak && fidelityDiff?.quoteStructureBreak) {
    fidelityReasons.push(`对白引号结构破损(${fidelityDiff.quoteStructureBreak.reason})`);
  }
  if (severeFirstPersonDrop && fidelityDiff?.firstPersonDrop) {
    fidelityReasons.push(
      `疑似第一人称视角丢失(旁白「我」${fidelityDiff.firstPersonDrop.before}→0)`,
    );
  }
  if (severePronounLeak && fidelityDiff?.pronounLeak) {
    fidelityReasons.push(`第三人称旁白串入「我」(${fidelityDiff.pronounLeak.count}处)`);
  }
  if (severeCoarseContam && fidelityDiff) {
    fidelityReasons.push(`文风窜入糙词[${fidelityDiff.injectedCoarse.join('、')}]`);
  }
  if (severeMarkdownBold) {
    fidelityReasons.push(`注入Markdown粗体(${fidelityDiff?.injectedMarkdownBold?.length ?? 0}处)`);
  }
  if (severeScriptDialogue) {
    fidelityReasons.push('注入剧本式对白格式');
  }

  if (speakerRegressed && fidelityReasons.length === 0) {
    fidelityReasons.push(`模型估算说话人风险参考上升(${spBefore ?? 'N/A'}→${spAfter ?? 'N/A'})`);
  }

  const hasFidelityWarnings = fidelityReasons.length > 0;
  const warningSuffix = hasFidelityWarnings
    ? `【重点核查】${fidelityReasons.join('；')}（已正常落盘，请仅局部定点核修，勿整章重洗）。`
    : '';

  if (segAfter === null) {
    return {
      effective: true,
      grade: hasFidelityWarnings ? 'improved_with_fidelity_warnings' : 'unscored',
      segBefore,
      segAfter,
      segDrop,
      winPassBefore,
      winPassAfter,
      winPassGain,
      similarity,
      reason: hasFidelityWarnings ? warningSuffix : '未开启改后复检，跳过有效性门控。',
    };
  }

  if (segAfter < 0.25 && (winPassAfter === null || winPassAfter >= 0.8)) {
    return {
      effective: true,
      grade: hasFidelityWarnings ? 'improved_with_fidelity_warnings' : 'clean_pass',
      segBefore,
      segAfter,
      segDrop,
      winPassBefore,
      winPassAfter,
      winPassGain,
      similarity,
      reason: hasFidelityWarnings
        ? `异味指数已压低（${segBefore ?? 'N/A'}→${segAfter}），${warningSuffix}`
        : `精修达标（整段 ${segBefore ?? 'N/A'}→${segAfter}，短窗过检 ${winPassAfter !== null ? `${(winPassAfter * 100).toFixed(1)}%` : 'N/A'}）。`,
    };
  }

  const shallowCopy =
    typeof similarity === 'number' &&
    similarity >= 0.86 &&
    segAfter >= 0.5 &&
    segBefore !== null &&
    (segDrop === null || segDrop < 0.15);
  const noMeaningfulDrop =
    segAfter >= 0.7 &&
    (segDrop === null || segDrop < 0.15) &&
    (winPassGain === null || winPassGain < 0.15);

  if (shallowCopy || noMeaningfulDrop) {
    const cause = shallowCopy
      ? `改写结果与原文过于雷同（字符相似度 ${(similarity * 100).toFixed(1)}%），未有效重构句式`
      : `整段异味指数与 265 字短窗均未有效下降（${segBefore ?? 'N/A'}→${segAfter}，短窗过检 ${winPassBefore !== null ? `${(winPassBefore * 100).toFixed(1)}%` : 'N/A'}→${winPassAfter !== null ? `${(winPassAfter * 100).toFixed(1)}%` : 'N/A'}）`;
    return {
      effective: false,
      grade: 'ineffective',
      segBefore,
      segAfter,
      segDrop,
      winPassBefore,
      winPassAfter,
      winPassGain,
      similarity,
      reason: `${cause}；请勿直接采用此稿，建议先精简结构或局部精修。`,
    };
  }

  return {
    effective: true,
    grade: hasFidelityWarnings ? 'improved_with_fidelity_warnings' : 'improved',
    segBefore,
    segAfter,
    segDrop,
    winPassBefore,
    winPassAfter,
    winPassGain,
    similarity,
    reason: hasFidelityWarnings
      ? `精修有明显改善（整段 ${segBefore ?? 'N/A'}→${segAfter}，短窗过检 ${winPassBefore !== null ? `${(winPassBefore * 100).toFixed(1)}%` : 'N/A'}→${winPassAfter !== null ? `${(winPassAfter * 100).toFixed(1)}%` : 'N/A'}），${warningSuffix}`
      : `精修有明显改善（整段 ${segBefore ?? 'N/A'}→${segAfter}，短窗过检 ${winPassBefore !== null ? `${(winPassBefore * 100).toFixed(1)}%` : 'N/A'}→${winPassAfter !== null ? `${(winPassAfter * 100).toFixed(1)}%` : 'N/A'}），残余热点可局部精修。`,
  };
}
