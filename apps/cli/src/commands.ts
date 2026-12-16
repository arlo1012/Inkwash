import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import {
  alignScanResponse,
  applySnippetEdits,
  autoFixMechanicalFidelity,
  buildRewriteFeedbackNotes,
  classifyDraftCondition,
  computeArticleDiff,
  computeFidelityDiff,
  computePhysicalProfile,
  computeRoutingRecommendation,
  computeTextSimilarity,
  detectAiOriginalRevert,
  detectDegeneration,
  evaluateRewriteEffectiveness,
  evaluateSurgicalBatchResults,
  exportChaptersToNovelTxt,
  extractVolumeOrder,
  findRegressedDiffHunks,
  formatChapterToNovelTxt,
  formatDiscreteParagraphs,
  formatNumberedParagraphs,
  formatParagraphRanges,
  formatParagraphToc,
  getParagraphScoreMap,
  hasSpeakerRegression,
  mergeAdjacentSurgicalRanges,
  mergeParagraphNumbers,
  parseParagraphs,
  revertParagraphsFromRevision,
  searchParagraphs,
  SECTION_REWRITE_MIN_RECOMMENDED_CHARS,
  spliceParagraphPatches,
  type AlignedScanData,
  type DraftDiagnosis,
  type FidelityDiff,
  type RevisionNode,
  type RoutingRecommendation,
  type ScanReport,
} from '@inkwash/core';
import {
  cliConfigToCorePolicy,
  parseParaSpec,
  redactSecret,
  resolveEntities,
  resolvePathArg,
  validateSingleChapter,
  type CliConfig,
  type FidelityMode,
  type Lora2GateMode,
  type ResolvedConfigMeta,
} from './config.js';
import { InkwashTransport } from './transport.js';

export interface ParsedCliArgs {
  command: string;
  positionals: string[];
  flags: Record<string, string | boolean | string[]>;
}

function getStr(args: ParsedCliArgs, key: string): string | undefined {
  const v = args.flags[key];
  if (typeof v === 'string') return v;
  if (Array.isArray(v) && v.length > 0) return v[v.length - 1];
  return undefined;
}

function getBool(args: ParsedCliArgs, key: string): boolean {
  return args.flags[key] === true;
}

function getStrList(args: ParsedCliArgs, key: string): string[] {
  const v = args.flags[key];
  if (Array.isArray(v)) return v;
  if (typeof v === 'string') return [v];
  return [];
}

function getInt(args: ParsedCliArgs, key: string, fallback: number): number {
  const raw = getStr(args, key);
  if (raw === undefined) return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) throw new Error(`参数 --${key} 必须为整数: ${raw}`);
  return n;
}

function readInputText(fileArg: string): string {
  if (fileArg === '-') {
    return readFileSync(0, 'utf-8');
  }
  const p = resolvePathArg(fileArg);
  if (!existsSync(p)) {
    throw new Error(`输入文件不存在: ${p}`);
  }
  return readFileSync(p, 'utf-8');
}

function writeOutFile(outArg: string | undefined, content: string): void {
  if (!outArg) return;
  const p = resolvePathArg(outArg);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content, 'utf-8');
}

function emitOutput(
  payload: unknown,
  summaryLines: string[],
  asJson: boolean,
  secret: string,
): void {
  const raw = asJson ? JSON.stringify(payload, null, 2) : summaryLines.join('\n');
  process.stdout.write(`${redactSecret(raw, secret)}\n`);
}

function makePseudoRevision(id: string, content: string, scanReport: ScanReport | null): RevisionNode {
  const blocks = parseParagraphs(content);
  return {
    id,
    shortHash: id.slice(0, 7),
    parentId: null,
    branch: 'main',
    content,
    actor: 'user',
    message: id,
    linkedTurnId: null,
    createdAt: new Date().toISOString(),
    charCount: content.length,
    paragraphCount: blocks.length,
    scanReport,
    fidelityDiff: null,
    similarityFromParent: null,
    warnings: [],
  };
}

function buildScanReport(
  aligned: AlignedScanData,
  routing: RoutingRecommendation,
  serviceElapsedSec?: number | null,
): ScanReport {
  return {
    scannedAt: new Date().toISOString(),
    serviceElapsedSec: serviceElapsedSec ?? null,
    totalParagraphs: aligned.totalParagraphs,
    summary: aligned.summary,
    windows: aligned.windows,
    paragraphs: aligned.paragraphs,
    speakerHotspots: aligned.speakerHotspots,
    defectSummary: aligned.defectSummary,
    sentinelV25: aligned.sentinelV25,
    routing,
  };
}

function saveScanSnapshot(pathArg: string | undefined, text: string, report: ScanReport): void {
  if (!pathArg) return;
  const p = resolvePathArg(pathArg);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify({ text, report }, null, 2), 'utf-8');
}

function checkPrevScanRegressions(
  prevScanArg: string | undefined,
  curText: string,
  curReport: ScanReport,
): Array<{ paragraph: number; beforeAi: number; afterAi: number }> {
  if (!prevScanArg) return [];
  const p = resolvePathArg(prevScanArg);
  if (!existsSync(p)) return [];
  try {
    const prev = JSON.parse(readFileSync(p, 'utf-8')) as { text?: string; report?: ScanReport };
    if (typeof prev.text !== 'string' || !prev.report) return [];
    const diff = computeArticleDiff(
      makePseudoRevision('prev', prev.text, prev.report),
      makePseudoRevision('cur', curText, curReport),
      [],
      { includeInlineDiff: false, includeFidelity: false, includeSimilarity: false },
    );
    const regressed = findRegressedDiffHunks(diff);
    return regressed
      .filter((h) => h.targetParagraphNumber !== null)
      .map((h) => ({
        paragraph: h.targetParagraphNumber!,
        beforeAi: Number((h.aiProbBefore ?? 0).toFixed(3)),
        afterAi: Number((h.aiProbAfter ?? 0).toFixed(3)),
      }));
  } catch {
    return [];
  }
}

function formatFidelityLines(fidelity: FidelityDiff): string[] {
  if (!fidelity.summaryLines.length) return ['保真雷达：未发现异常。'];
  const prio: string[] = [];
  const adv: string[] = [];
  if (fidelity.issues?.length) {
    for (const issue of fidelity.issues) {
      if (issue.severity === 'hard') prio.push(issue.message);
      else adv.push(issue.message);
    }
  } else {
    for (const ln of fidelity.summaryLines) {
      if (/引号结构破损|第一人称视角丢失|人称串位|新增粗口|方位极性翻转|肯定否定极性|段落粘连糊墙|专名\/人物消失|LoRA-2语义反转\/杜撰预警|Markdown粗体注入|剧本式对白注入/u.test(ln)) {
        prio.push(ln);
      } else {
        adv.push(ln);
      }
    }
  }
  const out: string[] = [];
  if (prio.length) {
    out.push('【⚠️ 重点核查项（已正常落盘，请仅局部定点核修、切勿整章重洗）】');
    for (const ln of prio) out.push(`  - ${ln}`);
  }
  if (adv.length) {
    out.push(`保真差分参考提示：${adv.join('；')}`);
  }
  return out;
}

function formatScanSummary(
  aligned: AlignedScanData,
  routing: RoutingRecommendation,
  diag?: DraftDiagnosis,
): string[] {
  const s = aligned.summary;
  const pol = routing.policy;
  const passRateStr =
    s.windowPassRateLt05 !== null && s.windowPassRateLt05 !== undefined
      ? `${(s.windowPassRateLt05 * 100).toFixed(1)}%`
      : 'N/A';
  const lines = [
    `【单章体检】字数：${s.chars}｜段数：${aligned.totalParagraphs}｜档位：${pol.targetLevel}｜模式：${pol.inkwashMode}（第 ${pol.attempt}/${pol.maxLlmAttempts} 轮）`,
    `- 整段 AI 概率：${s.segmentAiProb.toFixed(4)}（最高段 ${s.segmentAiMax ?? 'N/A'}）`,
    `- 265 字短窗：最高 ${s.windowMaxAiProb ?? 'N/A'}｜过检率(<0.5) ${passRateStr}｜超标窗 ${routing.metrics.hotWindowCount}/${s.windowCount}`,
  ];
  const ds = aligned.defectSummary;
  if (ds) {
    lines.push(
      `- 病灶分布：已评 ${ds.evaluatedParagraphs} 段，告警 ${ds.flaggedParagraphs} 段（结构注水 ${ds.macroBloatParagraphs} 段 / ${(ds.macroBloatRatio * 100).toFixed(1)}%）`,
    );
  }
  const s25 = aligned.sentinelV25;
  if (s25 && (s25.zqV1 || s25.jevV24)) {
    const parts: string[] = [];
    if (s25.zqV1) {
      parts.push(
        `zq_v1(<0.02/<0.50) ${(s25.zqV1.passRateLt002 * 100).toFixed(1)}% / ${(s25.zqV1.passRateLt050 * 100).toFixed(1)}% (max=${s25.zqV1.maxProb.toFixed(3)})`,
      );
    }
    if (s25.jevV24) {
      parts.push(
        `jev_v24(<0.50) ${(s25.jevV24.passRateLt050 * 100).toFixed(1)}% (max=${s25.jevV24.maxProb.toFixed(3)})`,
      );
    }
    lines.push(`- 观察哨兵(${s25.mode})：${parts.join('｜')}`);
    if (s25.falseGreenWindows.length > 0) {
      const locs = s25.falseGreenWindows
        .slice(0, 6)
        .map((w) => {
          const tag = w.range
            ? w.range.to && w.range.to !== w.range.from
              ? `第${w.range.from}-${w.range.to}段`
              : `第${w.range.from}段`
            : `窗#${w.index}`;
          return `${tag}(zq=${(w.zqProb ?? 0).toFixed(3)})`;
        })
        .join('、');
      lines.push(`- ⚠️ 假绿高危窗（v2.2 放行但 zq_v1≥0.50）：${locs}`);
    }
  }
  if (diag) {
    const reg = diag.coarseRegister;
    const prof = diag.profile;
    const condLabel =
      diag.condition === 'heavy_ai_bloat'
        ? '重度 AI 注水/坏稿（建议先外科手术减法 + --fidelity-mode reconstruct）'
        : '轻中度可直洗（默认 --fidelity-mode preserve）';
    lines.push(
      `- 物理指纹：${condLabel}｜语域 \`${reg.register}\`（${reg.label}）｜五感镜头 ${prof.sensoryCamera10k}/万字｜的 ${prof.dePct.toFixed(2)}%｜将 ${prof.jiang1k}/千字｜句长std ${prof.sentStd}｜乒乓 ${prof.pingpongRuns10k}/万字`,
    );
    if (diag.signals.length) {
      lines.push(`- 物理告警：${diag.signals.join('；')}`);
    }
    if (diag.falseGreenRisk) {
      lines.push(
        '- ⚠️ 漏绿风险：JEV 分数偏低但物理指纹明显 AI 化，建议勿直接放行，按硬事实账本执行外科手术改稿后再送洗味。',
      );
    }
  }
  lines.push(
    `- 路由建议：${routing.targetMet ? '✅ 已达标' : '❌ 未达标'} | \`${routing.route}\`（${routing.label}）`,
  );
  lines.push(`- 下一步：${routing.nextStep}`);
  if (routing.problemSpots.length) {
    lines.push('【问题定位 problem_spots】');
    for (const sp of routing.problemSpots.slice(0, 10)) {
      const loc = sp.range
        ? formatParagraphRanges([sp.range])
        : sp.kind === 'window'
          ? `窗#${sp.windowIndex}`
          : `段#${sp.paraIndex}`;
      if (sp.kind === 'window') {
        lines.push(`  · [${loc}] ai=${sp.aiProb.toFixed(3)}：「${sp.preview}」`);
      } else {
        lines.push(
          `  · [${loc}] ${sp.label}(${sp.category}, ai=${sp.aiProb.toFixed(3)})：「${sp.preview}」`,
        );
      }
    }
  }
  return lines;
}

function asText(v: unknown, fallback = ''): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return fallback;
}

export function cmdConfig(
  args: ParsedCliArgs,
  cfg: CliConfig,
  meta: ResolvedConfigMeta,
): number {
  const safeCfg: Record<string, unknown> = { ...cfg };
  if (safeCfg.api_key) safeCfg.api_key = '[REDACTED]';
  if (safeCfg.modal_proxy_key) safeCfg.modal_proxy_key = '[REDACTED]';
  if (safeCfg.modal_proxy_secret) safeCfg.modal_proxy_secret = '[REDACTED]';
  const payload = {
    effective_config: safeCfg,
    auth: {
      configured: meta.api_key_configured,
      source: redactSecret(meta.api_key_source, meta._api_key_secret),
    },
    config_sources: meta.sources,
  };
  const lines = [
    `transport: ${cfg.transport} | base_url: ${cfg.base_url || '(未配置)'}`,
    `inkwash_mode: ${cfg.inkwash_mode} | target_level: ${cfg.target_level} | max_llm_attempts: ${cfg.max_llm_attempts}`,
    `single_chapter_max_chars: ${cfg.single_chapter_max_chars} | auth_configured: ${meta.api_key_configured} (${meta.api_key_source})`,
    `layers: ${meta.sources.map((s) => `${s.layer}(${s.path})`).join(' -> ')}`,
  ];
  emitOutput(payload, lines, getBool(args, 'json'), meta._api_key_secret);
  return 0;
}

export async function cmdHealth(
  args: ParsedCliArgs,
  cfg: CliConfig,
  meta: ResolvedConfigMeta,
): Promise<number> {
  const client = new InkwashTransport(cfg, meta._api_key_secret);
  const res = await client.health();
  const svc = res.service ?? {};
  const lines = [
    `service ok: ${res.ok} | status: ${res.status}`,
    `version: ${asText(svc.version, 'unknown')} | run_name: ${asText(svc.run_name ?? svc.runName, 'unknown')}`,
    `rewriter: ${asText(svc.rewriter, 'unknown')} | detector: ${asText(svc.detector, 'unknown')}`,
  ];
  emitOutput(res, lines, getBool(args, 'json'), meta._api_key_secret);
  return res.ok ? 0 : 2;
}

export async function cmdScan(
  args: ParsedCliArgs,
  cfg: CliConfig,
  meta: ResolvedConfigMeta,
): Promise<number> {
  if (args.positionals.length === 0) {
    throw new Error('scan 需要传入单章文件路径（或多个文件路径，或 "-" 从标准输入读取）');
  }
  const client = new InkwashTransport(cfg, meta._api_key_secret);
  const policy = cliConfigToCorePolicy(cfg);
  const attempt = getInt(args, 'attempt', 0);

  // Multi-file concurrent scan in a single Node process (eliminates N*cold-start + overlaps I/O).
  if (args.positionals.length > 1) {
    const files = args.positionals;
    const concurrency = Math.max(1, Math.min(getInt(args, 'concurrency', 4), files.length, 16));
    const items = new Array<Record<string, unknown>>(files.length);
    let nextIdx = 0;
    const workers = Array.from({ length: concurrency }, async () => {
      while (nextIdx < files.length) {
        const idx = nextIdx++;
        const f = files[idx]!;
        const text = readInputText(f);
        validateSingleChapter(text, {
          maxChars: cfg.single_chapter_max_chars,
          hardApiMaxChars: cfg.hard_api_max_chars,
          allowLong: getBool(args, 'allow-long'),
          forceSingle: getBool(args, 'force-single'),
        });
        const body = text.replace(/\r\n/g, '\n').trim();
        const raw = await client.scan(body);
        const aligned = alignScanResponse(text, raw);
        const draftDiagnosis = classifyDraftCondition(body, {
          segmentAiProb: aligned.summary.segmentAiProb,
          windowMaxAiProb: aligned.summary.windowMaxAiProb,
        });
        const routing = computeRoutingRecommendation({
          summary: aligned.summary,
          windows: aligned.windows,
          paragraphs: aligned.paragraphs,
          defectSummary: aligned.defectSummary,
          policy,
          attempt,
          draftDiagnosis,
        });
        items[idx] = {
          file: f,
          chars: aligned.summary.chars,
          segmentAiProb: aligned.summary.segmentAiProb,
          windowMaxAiProb: aligned.summary.windowMaxAiProb,
          targetMet: routing.targetMet,
          route: routing.route,
          falseGreenRisk: draftDiagnosis.falseGreenRisk,
          falseGreenWindowCount: aligned.sentinelV25?.falseGreenWindows.length ?? 0,
          zqV1MaxProb: aligned.sentinelV25?.zqV1?.maxProb ?? null,
        };
      }
    });
    await Promise.all(workers);
    items.sort((a, b) => Number(b.windowMaxAiProb ?? b.segmentAiProb ?? 0) - Number(a.windowMaxAiProb ?? a.segmentAiProb ?? 0));
    const lines = [
      `【并发多章体检】共 ${items.length} 章（并发 ${concurrency}，按 265 字短窗峰值降序）：`,
      ...items.map(
        (it) =>
          `  ${it.targetMet ? '✅' : '❌'} ${String(it.file)} | seg=${Number(it.segmentAiProb).toFixed(3)} | win_max=${it.windowMaxAiProb ?? 'N/A'} | route=${String(it.route)}${it.falseGreenRisk ? ' [⚠️漏绿]' : ''}${Number(it.falseGreenWindowCount) > 0 ? ` [⚠️假绿${Number(it.falseGreenWindowCount)}窗 zq_max=${Number(it.zqV1MaxProb ?? 0).toFixed(2)}]` : ''}`,
      ),
    ];
    emitOutput({ count: items.length, concurrency, items }, lines, getBool(args, 'json'), meta._api_key_secret);
    return 0;
  }

  const fileArg = args.positionals[0]!;
  const text = readInputText(fileArg);
  validateSingleChapter(text, {
    maxChars: cfg.single_chapter_max_chars,
    hardApiMaxChars: cfg.hard_api_max_chars,
    allowLong: getBool(args, 'allow-long'),
    forceSingle: getBool(args, 'force-single'),
  });
  const body = text.replace(/\r\n/g, '\n').trim();
  const raw = await client.scan(body);
  const aligned = alignScanResponse(text, raw);
  const draftDiagnosis = classifyDraftCondition(body, {
    segmentAiProb: aligned.summary.segmentAiProb,
    windowMaxAiProb: aligned.summary.windowMaxAiProb,
  });
  const routing = computeRoutingRecommendation({
    summary: aligned.summary,
    windows: aligned.windows,
    paragraphs: aligned.paragraphs,
    defectSummary: aligned.defectSummary,
    policy,
    attempt,
    draftDiagnosis,
  });
  const report = buildScanReport(aligned, routing, raw.elapsed_sec ?? null);
  const greenRegressions = checkPrevScanRegressions(
    getStr(args, 'prev-scan-json'),
    text,
    report,
  );
  saveScanSnapshot(getStr(args, 'save-scan-json'), text, report);

  const payload = {
    aligned,
    routing,
    draft_diagnosis: draftDiagnosis,
    ...(greenRegressions.length ? { green_regressions: greenRegressions } : {}),
  };
  const lines = formatScanSummary(aligned, routing, draftDiagnosis);
  if (greenRegressions.length) {
    const details = greenRegressions
      .map((g) => `第${g.paragraph}段(${g.beforeAi.toFixed(2)}→${g.afterAi.toFixed(2)})`)
      .join('、');
    const regSpec = greenRegressions.map((g) => g.paragraph).join(',');
    lines.push(
      `【⚠️ 绿段 AI 味严重退化告警】对比上次体检基准，以下原绿段出现明显退化：${details}。若属顺手润色误改，请立刻执行 \`revert-paras <file> --from <base> --paras ${regSpec}\` 字节级复原后改用 \`replace-snippets\` 最小修词。`,
    );
  }
  emitOutput(payload, lines, getBool(args, 'json'), meta._api_key_secret);
  return 0;
}

export async function cmdPatch(
  args: ParsedCliArgs,
  cfg: CliConfig,
  meta: ResolvedConfigMeta,
): Promise<number> {
  const forceEngine = getBool(args, 'force-engine');
  const noGuard = getBool(args, 'no-guard');
  if (cfg.inkwash_mode === 'llm-only' && !forceEngine) {
    throw new Error(
      '当前为 llm-only 模式，禁止调用去味引擎 patch；如需单次覆盖可传 --mode engine-auto 或 --force-engine。',
    );
  }
  const fileArg = args.positionals[0];
  if (!fileArg) throw new Error('patch 需要传入单章文件路径');
  const parasArg = getStr(args, 'paras');
  if (!parasArg) throw new Error('patch 需要指定 --paras 参数，例如 --paras 3,7-9');

  const text = readInputText(fileArg);
  validateSingleChapter(text, {
    maxChars: cfg.single_chapter_max_chars,
    hardApiMaxChars: cfg.hard_api_max_chars,
    allowLong: getBool(args, 'allow-long'),
    forceSingle: getBool(args, 'force-single'),
  });
  const blocks = parseParagraphs(text);
  const rawRanges = parseParaSpec(parasArg, blocks.length);
  const ranges = mergeAdjacentSurgicalRanges(rawRanges, blocks);
  if (ranges.length > 12) {
    throw new Error('单次 patch 最多支持 12 个段落区间。');
  }

  const lockFacts = getBool(args, 'lock-facts');
  const requestedCount = ranges.reduce((acc, r) => acc + (r.to - r.from + 1), 0);
  if (lockFacts && blocks.length >= 4 && requestedCount > Math.floor(blocks.length / 2) && !noGuard) {
    throw new Error(
      `定点洗味（--lock-facts）范围过大：请求 ${requestedCount}/${blocks.length} 段（超过半数篇幅）。请仅传入刚修对事实的 1–3 个段号，或改用整章/区段 \`rewrite\`。`,
    );
  }

  const sourceRefArg = getStr(args, 'source-ref');
  const refFullText = sourceRefArg ? readInputText(sourceRefArg) : null;
  const refBlocks = refFullText !== null ? parseParagraphs(refFullText) : null;
  const repairNotesVal = (getStr(args, 'repair-notes') ?? '').trim().slice(0, 800);
  const advisoryNotesVal = (getStr(args, 'advisory-notes') ?? '').trim().slice(0, 1200);

  const items: Array<Record<string, unknown> & { text: string }> = [];
  for (const r of ranges) {
    const segText = blocks
      .slice(r.from - 1, r.to)
      .map((b) => b.text)
      .join('\n\n');
    if (segText.length < 10 || segText.length > 4000) {
      throw new Error(
        `第${r.from}-${r.to}段长度须在 10 到 4000 字之间（当前 ${segText.length} 字）；超长连续红区请改用 \`rewrite --paras\` 执行区段整洗。`,
      );
    }
    const prevCtx =
      r.from > 1
        ? blocks
            .slice(Math.max(0, r.from - 3), r.from - 1)
            .map((b) => b.text)
            .join('\n\n')
            .slice(-300)
        : '';
    const nextCtx =
      r.to < blocks.length
        ? blocks
            .slice(r.to, Math.min(blocks.length, r.to + 2))
            .map((b) => b.text)
            .join('\n\n')
            .slice(0, 300)
        : '';
    let srcRef: string | undefined;
    if (refBlocks && r.to <= refBlocks.length) {
      srcRef = refBlocks
        .slice(r.from - 1, r.to)
        .map((b) => b.text)
        .join('\n\n')
        .slice(0, 4000);
    } else if (refFullText && ranges.length === 1) {
      srcRef = refFullText.trim().slice(0, 4000);
    } else if (lockFacts) {
      srcRef = segText.slice(0, 4000);
    }
    items.push({
      text: segText,
      prev_context: prevCtx,
      ...(nextCtx ? { next_context: nextCtx } : {}),
      ...(srcRef ? { source_reference: srcRef } : {}),
      ...(repairNotesVal ? { repair_notes: repairNotesVal } : {}),
      ...(advisoryNotesVal ? { advisory_notes: advisoryNotesVal } : {}),
    });
  }

  const client = new InkwashTransport(cfg, meta._api_key_secret);
  const batchRes = await client.surgicalBatch(items, !getBool(args, 'mild'));
  if (!Array.isArray(batchRes.results) || batchRes.results.length === 0) {
    throw new Error('局部精修未返回有效结果列表');
  }

  const { patches, skippedReasons, stalledRanges, regressedRanges, probeNotes } =
    evaluateSurgicalBatchResults({
      ranges,
      sourceTexts: items.map((it) => it.text),
      results: batchRes.results,
      skipGuards: noGuard,
    });

  if (patches.length === 0) {
    const parts = [
      regressedRanges.length ? `不退化守卫拦截 JEV 反升选区：${regressedRanges.join('、')}` : '',
      stalledRanges.length ? `选区未产生更优候选（原样保留）：${stalledRanges.join('、')}` : '',
      skippedReasons.length ? `退化守卫拦截：${skippedReasons.join('；')}` : '',
    ].filter(Boolean);
    const combined = parts.join('；') || '局部精修未产生有效改动';
    const payload = {
      accepted: false,
      changed: false,
      blocked_reason: combined,
      stalled_ranges: stalledRanges,
      regressed_ranges: regressedRanges,
      skipped_reasons: skippedReasons,
    };
    const lines = [
      `❌ 局部精修未产生有效改动（未写入）：${combined}`,
      '【升级建议】请勿用完全相同的窄区段反复重跑 patch：① 若邻近段落同样偏红，请合并为连续区间重试；② 若连续红区达到约 400 字以上，请升级调用 `rewrite <file> --paras <from>-<to>` 执行区段整洗（绿段逐字不动）；③ 若仅需修极小事实硬伤，请改用 `replace-snippets` 原地替换。',
    ];
    emitOutput(payload, lines, getBool(args, 'json'), meta._api_key_secret);
    return 4;
  }

  const spliced = spliceParagraphPatches(text, patches);
  const autoFixed = getBool(args, 'no-auto-fix')
    ? { content: spliced.content, fixes: [] as string[] }
    : autoFixMechanicalFidelity(text, spliced.content);
  const newText = autoFixed.content;
  const entities = resolveEntities(getStr(args, 'entities'), cfg);
  const degen = detectDegeneration(text, newText);
  const fidelity = computeFidelityDiff(text, newText, entities);
  const similarity = computeTextSimilarity(text, newText);
  const effectiveness = evaluateRewriteEffectiveness({ similarity, fidelityDiff: fidelity });

  if ((degen.severe || !effectiveness.effective) && !noGuard) {
    const blockedReason = degen.severe ? degen.issues[0]!.message : effectiveness.reason;
    const payload = {
      accepted: false,
      blocked_reason: blockedReason,
      degeneration: degen,
      fidelity_diff: fidelity,
      effectiveness,
    };
    emitOutput(
      payload,
      [`❌ 局部精修结果被门禁拦截（未写入）：${blockedReason}`, ...formatFidelityLines(fidelity)],
      getBool(args, 'json'),
      meta._api_key_secret,
    );
    return 3;
  }

  const outArg = getStr(args, 'out');
  writeOutFile(outArg, newText);
  const payload = {
    accepted: true,
    changed: true,
    patched_ranges: spliced.patchedRanges,
    stalled_ranges: stalledRanges,
    regressed_ranges: regressedRanges,
    skipped_reasons: skippedReasons,
    probe_notes: probeNotes,
    similarity,
    degeneration: degen,
    fidelity_diff: fidelity,
    effectiveness,
    out_file: outArg ?? null,
    rewritten_text: outArg && !getBool(args, 'json') ? null : newText,
  };
  const lines = [
    `✅ 局部精修完成（${patches.length}/${ranges.length} 个选区：${formatParagraphRanges(spliced.patchedRanges)}，其余绿段逐字未动，相似度 ${similarity.toFixed(4)}）`,
    ...(probeNotes.length ? [`三探针上下文评分：${probeNotes.join('；')}`] : []),
    ...(skippedReasons.length ? [`跳过退化段：${skippedReasons.join('；')}`] : []),
    ...(regressedRanges.length ? [`不退化守卫已拦截并保留原段：${regressedRanges.join('、')}`] : []),
    ...(stalledRanges.length
      ? [`未推进选区（可合并相邻红段或升级 \`rewrite --paras\` 区段整洗）：${stalledRanges.join('、')}`]
      : []),
    ...formatFidelityLines(fidelity),
    ...(outArg ? [`已写入：${outArg}`] : ['--- 改后正文 ---', newText]),
  ];
  emitOutput(payload, lines, getBool(args, 'json'), meta._api_key_secret);
  return 0;
}

export function cmdReplaceSnippets(
  args: ParsedCliArgs,
  cfg: CliConfig,
  meta: ResolvedConfigMeta,
): number {
  const fileArg = args.positionals[0];
  if (!fileArg) throw new Error('replace-snippets 需要传入单章文件路径');
  const editsArg = getStr(args, 'edits');
  if (!editsArg) throw new Error('replace-snippets 需要指定 --edits');

  const text = readInputText(fileArg);
  let rawSpec = editsArg.trim();
  if (rawSpec.startsWith('@')) {
    rawSpec = readInputText(rawSpec.slice(1));
  }
  const parsed = JSON.parse(rawSpec) as unknown;
  const rawEdits = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { edits?: unknown }).edits)
      ? (parsed as { edits: unknown[] }).edits
      : null;
  if (!rawEdits) {
    throw new Error('--edits 必须为 JSON 数组或包含 edits 列表的 JSON 对象（也支持 @文件路径）。');
  }
  const normalizedEdits = rawEdits.map((raw) => {
    if (!raw || typeof raw !== 'object') throw new Error('每条 edit 必须为 JSON 对象。');
    const obj = raw as Record<string, unknown>;
    return {
      paragraph: Number(obj.paragraph),
      oldText: asText(obj.oldText ?? obj.old_text, ''),
      newText: asText(obj.newText ?? obj.new_text, ''),
    };
  });

  const applied = applySnippetEdits(text, normalizedEdits);
  const newText = applied.content;
  const entities = resolveEntities(getStr(args, 'entities'), cfg);
  const fidelity = computeFidelityDiff(text, newText, entities);
  const origArg = getStr(args, 'orig');
  const preEngineContent = origArg ? readInputText(origArg) : null;
  const revertCheck = preEngineContent
    ? detectAiOriginalRevert({
        currentContent: text,
        nextContent: newText,
        preEngineContent,
        touchedParagraphs: applied.touchedParagraphs,
      })
    : { revertedParagraphs: [], warnings: [] };

  const allowRevertPhrase = getStr(args, 'allow-revert');
  const allowRevertReason = getStr(args, 'reason');
  const blockedDecorative = (revertCheck.decorativeReverts ?? [])
    .map((item) => ({
      paragraph: item.paragraph,
      phrases: item.phrases.filter(
        (ph) => !(allowRevertPhrase && allowRevertReason && allowRevertPhrase === ph),
      ),
    }))
    .filter((item) => item.phrases.length > 0);
  if (blockedDecorative.length > 0) {
    const desc = blockedDecorative
      .map((item) => `第${item.paragraph}段[${item.phrases.join('、')}]`)
      .join('；');
    throw new Error(
      `已拦截 L3 装饰/微动作套话回填（未写入）：${desc}。请仅替换 L1 硬事实（数字/专名/因果）；如确属作者明确要求保留某短语，请逐条附带 --allow-revert "<精确短语>" --reason "<作者原话或出处>"。`,
    );
  }

  const outArg = getStr(args, 'out');
  writeOutFile(outArg, newText);
  const rangeDesc = applied.editedRanges.length
    ? formatParagraphRanges(applied.editedRanges)
    : '无实质变动';
  const relocDesc = applied.relocations.length
    ? `；跨段自动对齐：${applied.relocations.map((r) => `原指P${r.from}→实际P${r.to}`).join('、')}`
    : '';
  const payload = {
    accepted: true,
    applied_count: applied.appliedCount,
    touched_paragraphs: applied.touchedParagraphs,
    edited_ranges: applied.editedRanges,
    relocations: applied.relocations,
    max_paragraph_change_ratio: applied.maxParagraphChangeRatio,
    fidelity_diff: fidelity,
    ai_revert_warning: revertCheck,
    out_file: outArg ?? null,
    content: outArg && !getBool(args, 'json') ? null : newText,
  };
  const lines = [
    `✅ 局部精准替换完成（共 ${applied.appliedCount} 处，涉及 ${rangeDesc}${relocDesc}，其余字符与段落字节级未动）`,
    ...formatFidelityLines(fidelity),
    ...(revertCheck.warnings.length ? [`⚠️ ${revertCheck.warnings.join('；')}`] : []),
    ...(outArg ? [`已写入：${outArg}`] : ['--- 改后正文 ---', newText]),
  ];
  emitOutput(payload, lines, getBool(args, 'json'), meta._api_key_secret);
  return 0;
}

export async function cmdRewrite(
  args: ParsedCliArgs,
  cfg: CliConfig,
  meta: ResolvedConfigMeta,
): Promise<number> {
  const forceEngine = getBool(args, 'force-engine');
  const noGuard = getBool(args, 'no-guard');
  if (cfg.inkwash_mode === 'llm-only' && !forceEngine) {
    throw new Error(
      '当前为 llm-only 模式，禁止调用去味引擎 rewrite；如需单次覆盖可传 --mode engine-auto 或 --force-engine。',
    );
  }
  const fileArg = args.positionals[0];
  if (!fileArg) throw new Error('rewrite 需要传入单章文件路径');
  const text = readInputText(fileArg);
  validateSingleChapter(text, {
    maxChars: cfg.single_chapter_max_chars,
    hardApiMaxChars: cfg.hard_api_max_chars,
    allowLong: getBool(args, 'allow-long'),
    forceSingle: getBool(args, 'force-single'),
  });
  const body = text.replace(/\r\n/g, '\n').trim();
  const blocks = parseParagraphs(text);
  const policy = cliConfigToCorePolicy(cfg);

  const parasArg = getStr(args, 'paras') ?? getStr(args, 'range');
  const sectionRanges = parasArg ? parseParaSpec(parasArg, blocks.length) : [];
  const sectionRange: { from: number; to: number } | null =
    sectionRanges.length === 1 ? sectionRanges[0]! : null;
  const entities = resolveEntities(getStr(args, 'entities'), cfg);
  const client = new InkwashTransport(cfg, meta._api_key_secret);
  const prevCtxArg = getStr(args, 'prev-context');
  const explicitPrevCtx = prevCtxArg ? readInputText(prevCtxArg).slice(-300) : '';
  const fidelityModeArg = getStr(args, 'fidelity-mode') as FidelityMode | undefined;
  const lora2GateArg = getStr(args, 'lora2-gate-mode') as Lora2GateMode | undefined;
  const registerHintArg = getStr(args, 'register-hint');
  const advisoryNotesArg = (getStr(args, 'advisory-notes') ?? '').trim().slice(0, 1200) || undefined;
  const roundsRaw = getStr(args, 'rounds');
  const parsedRounds = roundsRaw !== undefined ? Number.parseInt(roundsRaw, 10) : undefined;
  const surgicalMaxRounds =
    parsedRounds !== undefined && Number.isInteger(parsedRounds) && parsedRounds >= 1 && parsedRounds <= 5
      ? parsedRounds
      : undefined;
  const draftDiag = classifyDraftCondition(body);
  const resolvedFidelityMode: FidelityMode = fidelityModeArg ?? draftDiag.recommendedFidelityMode;
  const resolvedRegisterHint = registerHintArg ?? draftDiag.coarseRegister.guidance;

  // Multi-range concurrent section rewrite: process discontinuous red zones in parallel (concurrency <= 3) and splice atomically.
  if (sectionRanges.length > 1) {
    const tasks = sectionRanges.map((r) => {
      const sliceText = blocks.slice(r.from - 1, r.to).map((b) => b.text).join('\n\n');
      if (
        sliceText.length < SECTION_REWRITE_MIN_RECOMMENDED_CHARS &&
        !(getBool(args, 'force-section') || forceEngine || noGuard)
      ) {
        throw new Error(
          `目标区段第${r.from}-${r.to}段仅 ${sliceText.length} 字（低于推荐下限 ${SECTION_REWRITE_MIN_RECOMMENDED_CHARS} 字）。请对短区段改用 \`patch\`，或加 \`--force-section\`。`,
        );
      }
      const prevContext =
        explicitPrevCtx ||
        (r.from > 1
          ? blocks
              .slice(Math.max(0, r.from - 3), r.from - 1)
              .map((b) => b.text)
              .join('\n\n')
              .slice(-Math.max(policy.prevContextChars, 300))
          : '');
      return { range: r, sliceText, prevContext };
    });

    const results = new Array<{ range: { from: number; to: number }; rewritten: string; rw: Awaited<ReturnType<InkwashTransport['rewrite']>> }>(tasks.length);
    let nextIdx = 0;
    const workers = Array.from({ length: Math.min(3, tasks.length) }, async () => {
      while (nextIdx < tasks.length) {
        const idx = nextIdx++;
        const task = tasks[idx]!;
        const rw = await client.rewrite(task.sliceText, {
          prevContext: task.prevContext,
          lockedFacts: entities,
          fidelityMode: resolvedFidelityMode,
          lora2GateMode: lora2GateArg,
          registerHint: resolvedRegisterHint,
          advisoryNotes: advisoryNotesArg,
          surgicalMaxRounds,
        });
        results[idx] = { range: task.range, rewritten: String(rw.rewritten_text ?? '').trim(), rw };
      }
    });
    await Promise.all(workers);

    const patches = results.map((r) => ({ from: r.range.from, to: r.range.to, newText: r.rewritten }));
    const splicedText = spliceParagraphPatches(text, patches, blocks).content;
    const finalText = getBool(args, 'no-auto-fix')
      ? splicedText
      : autoFixMechanicalFidelity(text, splicedText).content;
    const outBlocks = parseParagraphs(finalText);
    const fidelity = computeFidelityDiff(text, finalText, entities);
    const label = formatParagraphRanges(sectionRanges);
    const outArg = getStr(args, 'out');
    writeOutFile(outArg, finalText);
    const payload = {
      action: 'rewritten',
      section_ranges: sectionRanges,
      in_chars: text.length,
      out_chars: finalText.length,
      in_paragraphs: blocks.length,
      out_paragraphs: outBlocks.length,
      fidelity_diff: fidelity,
      out_file: outArg ?? null,
    };
    const lines = [
      `并发区段整洗完成（${label}，共 ${sectionRanges.length} 段区间并行处理，区间外绿段逐字保留）。`,
      `字数变化：${text.length} → ${finalText.length}｜段数：${blocks.length} → ${outBlocks.length}`,
      ...formatFidelityLines(fidelity),
      ...(outArg ? [`已写入：${outArg}`] : []),
    ];
    emitOutput(payload, lines, getBool(args, 'json'), meta._api_key_secret);
    return 0;
  }

  let targetText = body;
  if (sectionRange) {
    targetText = blocks
      .slice(sectionRange.from - 1, sectionRange.to)
      .map((b) => b.text)
      .join('\n\n');
    if (
      targetText.length < SECTION_REWRITE_MIN_RECOMMENDED_CHARS &&
      !(getBool(args, 'force-section') || forceEngine || noGuard)
    ) {
      throw new Error(
        `目标区段第${sectionRange.from}-${sectionRange.to}段仅 ${targetText.length} 字（低于推荐下限 ${SECTION_REWRITE_MIN_RECOMMENDED_CHARS} 字，易被 Pass 2 跳过）。请优先使用 \`patch\` 处理短区段；如确需强制区段整洗，请加 \`--force-section\`。`,
      );
    }
  }

  let prevContext = explicitPrevCtx;
  if (!prevContext && sectionRange && sectionRange.from > 1) {
    prevContext = blocks
      .slice(Math.max(0, sectionRange.from - 3), sectionRange.from - 1)
      .map((b) => b.text)
      .join('\n\n')
      .slice(-Math.max(policy.prevContextChars, 300));
  }

  const rw = await client.rewrite(targetText, {
    prevContext,
    lockedFacts: entities,
    fidelityMode: resolvedFidelityMode,
    lora2GateMode: lora2GateArg,
    registerHint: resolvedRegisterHint,
    advisoryNotes: advisoryNotesArg,
    surgicalMaxRounds,
  });
  const rewrittenSlice = String(rw.rewritten_text ?? '').trim();
  const degen = detectDegeneration(targetText, rewrittenSlice);
  const rawFinalText = sectionRange
    ? spliceParagraphPatches(text, [
        { from: sectionRange.from, to: sectionRange.to, newText: rewrittenSlice },
      ]).content
    : rewrittenSlice;
  const finalText = getBool(args, 'no-auto-fix')
    ? rawFinalText
    : autoFixMechanicalFidelity(sectionRange ? text : body, rawFinalText).content;
  const outBlocks = parseParagraphs(finalText);
  const fidelity = computeFidelityDiff(
    sectionRange ? text : body,
    finalText,
    entities,
    rw.fidelity_audit ?? null,
    sectionRange ? sectionRange.from - 1 : 0,
  );
  const similarity =
    typeof rw.char_similarity === 'number'
      ? rw.char_similarity
      : computeTextSimilarity(targetText, rewrittenSlice);
  const spRegressed = hasSpeakerRegression(
    rw.jev_before?.speaker_error_prob,
    rw.jev_after?.speaker_error_prob,
  );
  const effectiveness = evaluateRewriteEffectiveness({
    jevBefore: rw.jev_before ?? null,
    jevAfter: rw.jev_after ?? null,
    similarity,
    fidelityDiff: fidelity,
    speakerRegressed: spRegressed,
  });

  const alignedAfter =
    !sectionRange && rw.jev_after ? alignScanResponse(finalText, rw.jev_after) : null;
  const residualHotspots = alignedAfter
    ? alignedAfter.windows.filter((w) => w.aiProb >= policy.skipThresholdWindowMax)
    : [];
  const suggestedPatchSegments = mergeParagraphNumbers(
    residualHotspots.flatMap((w) => w.paragraphs),
  );
  const speakerHotspots = spRegressed && alignedAfter ? alignedAfter.speakerHotspots : [];

  if ((degen.severe || !effectiveness.effective) && !noGuard) {
    const blockedReason = degen.severe ? degen.issues[0]!.message : effectiveness.reason;
    const payload = {
      accepted: false,
      blocked_reason: blockedReason,
      degeneration: degen,
      fidelity_diff: fidelity,
      fidelity_audit: rw.fidelity_audit ?? null,
      effectiveness,
      jev_before: rw.jev_before ?? null,
      jev_after: rw.jev_after ?? null,
    };
    emitOutput(
      payload,
      [
        `❌ ${sectionRange ? '区段整洗' : '整章去味'}被门禁拦截（未写入）：${blockedReason}`,
        ...formatFidelityLines(fidelity),
      ],
      getBool(args, 'json'),
      meta._api_key_secret,
    );
    return 3;
  }

  const outArg = getStr(args, 'out');
  writeOutFile(outArg, finalText);

  if (alignedAfter) {
    const afterRouting = computeRoutingRecommendation({
      summary: alignedAfter.summary,
      windows: alignedAfter.windows,
      paragraphs: alignedAfter.paragraphs,
      defectSummary: alignedAfter.defectSummary,
      policy,
      attempt: policy.maxLlmAttempts,
    });
    saveScanSnapshot(
      getStr(args, 'save-scan-json'),
      finalText,
      buildScanReport(alignedAfter, afterRouting, rw.elapsed_sec ?? null),
    );
  }

  const warnings: string[] = [];
  const drift = Math.abs(rewrittenSlice.length - targetText.length) / Math.max(1, targetText.length);
  if (drift > policy.maxLengthDriftRatio) {
    warnings.push(
      `篇幅变化 ${(drift * 100).toFixed(1)}%（${targetText.length}→${rewrittenSlice.length}字）`,
    );
  }
  if (spRegressed) {
    warnings.push(
      `参考预警：模型估算说话人风险上升（${rw.jev_before?.speaker_error_prob ?? 'N/A'}→${rw.jev_after?.speaker_error_prob ?? 'N/A'}）`,
    );
  }
  const sectionLabel = sectionRange ? formatParagraphRanges([sectionRange]) : undefined;
  const feedbackNotes = buildRewriteFeedbackNotes({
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
    fidelityDiff: fidelity,
  });

  const payload = {
    accepted: true,
    section_range: sectionRange,
    similarity,
    in_paragraphs: blocks.length,
    out_paragraphs: outBlocks.length,
    degeneration: degen,
    fidelity_diff: fidelity,
    fidelity_audit: rw.fidelity_audit ?? null,
    effectiveness,
    speaker_regressed: spRegressed,
    speaker_hotspots: speakerHotspots,
    residual_hotspots: residualHotspots,
    suggested_patch_segments: suggestedPatchSegments,
    aligned_after: alignedAfter,
    jev_before: rw.jev_before ?? null,
    jev_after: rw.jev_after ?? null,
    out_file: outArg ?? null,
    rewritten_text: outArg && !getBool(args, 'json') ? null : finalText,
  };
  const actionTitle = sectionLabel ? `区段整洗（${sectionLabel}，其余绿段逐字未动）` : '整章去味';
  const lines = [
    `✅ ${actionTitle}完成：${effectiveness.reason}（相似度 ${similarity.toFixed(4)}，${targetText.length}→${rewrittenSlice.length}字）`,
    feedbackNotes,
    ...(sectionRange
      ? ['注：区段整洗仅重构了目标区间、其余绿段逐字未动，建议补一次 `scan` 或 `audit --rescan` 核对拼回后的全章与接缝指标。']
      : []),
    ...(outArg ? [`已写入：${outArg}`] : ['--- 改后正文 ---', finalText]),
  ];
  emitOutput(payload, lines, getBool(args, 'json'), meta._api_key_secret);
  return 0;
}

export async function cmdAudit(
  args: ParsedCliArgs,
  cfg: CliConfig,
  meta: ResolvedConfigMeta,
): Promise<number> {
  const origArg = getStr(args, 'orig');
  const newArg = getStr(args, 'new');
  if (!origArg || !newArg) throw new Error('audit 需要同时指定 --orig 与 --new');

  const origText = readInputText(origArg);
  const newText = readInputText(newArg);
  validateSingleChapter(newText, {
    maxChars: cfg.single_chapter_max_chars,
    hardApiMaxChars: cfg.hard_api_max_chars,
    allowLong: getBool(args, 'allow-long'),
    forceSingle: getBool(args, 'force-single'),
  });
  const entities = resolveEntities(getStr(args, 'entities'), cfg);
  const degen = detectDegeneration(origText, newText);
  const fidelity = computeFidelityDiff(origText, newText, entities);
  const similarity = computeTextSimilarity(origText, newText);
  const physBefore = computePhysicalProfile(origText);
  const physAfter = computePhysicalProfile(newText);

  let aligned: AlignedScanData | null = null;
  let routing: RoutingRecommendation | null = null;
  let draftDiagnosis: DraftDiagnosis | null = null;
  let jevAfter = null;
  let greenRegressions: Array<{ paragraph: number; beforeAi: number; afterAi: number }> = [];

  if (getBool(args, 'rescan')) {
    const client = new InkwashTransport(cfg, meta._api_key_secret);
    jevAfter = await client.scan(newText.replace(/\r\n/g, '\n').trim());
    aligned = alignScanResponse(newText, jevAfter);
    const policy = cliConfigToCorePolicy(cfg);
    routing = computeRoutingRecommendation({
      summary: aligned.summary,
      windows: aligned.windows,
      paragraphs: aligned.paragraphs,
      defectSummary: aligned.defectSummary,
      policy,
      attempt: getInt(args, 'attempt', 0),
    });
    const report = buildScanReport(aligned, routing, jevAfter.elapsed_sec ?? null);
    draftDiagnosis = classifyDraftCondition(newText, {
      segmentAiProb: aligned.summary.segmentAiProb,
      windowMaxAiProb: aligned.summary.windowMaxAiProb,
    });
    greenRegressions = checkPrevScanRegressions(getStr(args, 'prev-scan-json'), newText, report);
    saveScanSnapshot(getStr(args, 'save-scan-json'), newText, report);
  }

  const effectiveness = evaluateRewriteEffectiveness({
    jevAfter,
    similarity,
    fidelityDiff: fidelity,
  });
  const passed = !degen.severe && effectiveness.effective;

  const payload = {
    passed,
    similarity,
    degeneration: degen,
    fidelity_diff: fidelity,
    physical_metrics: { before: physBefore, after: physAfter },
    effectiveness,
    ...(aligned ? { aligned, routing, draft_diagnosis: draftDiagnosis } : {}),
    ...(greenRegressions.length ? { green_regressions: greenRegressions } : {}),
  };
  const lines = [
    `【保真与退化审计】结果：${passed ? '✅ 通过' : '❌ 存在拦截级硬伤'}｜相似度 ${similarity.toFixed(4)}｜评级 ${effectiveness.grade}`,
    `- 结论：${effectiveness.reason}`,
    `- 物理指标变化：五感镜头 ${physBefore.sensoryCamera10k}→${physAfter.sensoryCamera10k}/万字｜的 ${physBefore.dePct.toFixed(2)}%→${physAfter.dePct.toFixed(2)}%｜将 ${physBefore.jiangCount}→${physAfter.jiangCount}处｜句长std ${physBefore.sentStd}→${physAfter.sentStd}｜乒乓 ${physBefore.pingpongRuns10k}→${physAfter.pingpongRuns10k}`,
    ...(degen.issues.length ? [`- 退化问题：${degen.issues.map((i) => i.message).join('；')}`] : []),
    ...formatFidelityLines(fidelity),
  ];
  if (greenRegressions.length) {
    const details = greenRegressions
      .map((g) => `第${g.paragraph}段(${g.beforeAi.toFixed(2)}→${g.afterAi.toFixed(2)})`)
      .join('、');
    const regSpec = greenRegressions.map((g) => g.paragraph).join(',');
    lines.push(
      `【⚠️ 绿段 AI 味严重退化告警】对比上次体检基准，以下原绿段明显退化：${details}。若属顺手润色误改，请立刻执行 \`revert-paras ${newArg} --from <base> --paras ${regSpec}\` 字节级复原后改用 \`replace-snippets\` 最小修词。`,
    );
  }
  if (aligned && routing) {
    lines.push('', ...formatScanSummary(aligned, routing, draftDiagnosis ?? undefined));
  }
  emitOutput(payload, lines, getBool(args, 'json'), meta._api_key_secret);
  return passed ? 0 : 3;
}

export function cmdRevertParas(
  args: ParsedCliArgs,
  _cfg: CliConfig,
  meta: ResolvedConfigMeta,
): number {
  const fileArg = args.positionals[0];
  const baseArg = getStr(args, 'from');
  const parasArg = getStr(args, 'paras');
  if (!fileArg || !baseArg || !parasArg) {
    throw new Error('revert-paras 需要传入 <file> --from <base_file> --paras <段号>');
  }
  const curText = readInputText(fileArg);
  const baseText = readInputText(baseArg);
  const curBlocks = parseParagraphs(curText);
  const ranges = parseParaSpec(parasArg, curBlocks.length);
  const targetNums = ranges.flatMap((r) =>
    Array.from({ length: r.to - r.from + 1 }, (_, i) => r.from + i),
  );
  const reverted = revertParagraphsFromRevision(
    makePseudoRevision('base', baseText, null),
    makePseudoRevision('cur', curText, null),
    targetNums,
  );
  if (reverted.matchedHunkIds.length === 0 || reverted.content === curText) {
    emitOutput(
      { accepted: false, changed: false, reverted_paragraphs: [] },
      ['ℹ️ 指定段落与基准版本无差异，未产生改动。'],
      getBool(args, 'json'),
      meta._api_key_secret,
    );
    return 0;
  }
  const outArg = getStr(args, 'out');
  writeOutFile(outArg, reverted.content);
  const desc = formatParagraphRanges(mergeParagraphNumbers(reverted.revertedNumbers));
  emitOutput(
    {
      accepted: true,
      changed: true,
      reverted_paragraphs: reverted.revertedNumbers,
      out_file: outArg ?? null,
      content: outArg && !getBool(args, 'json') ? null : reverted.content,
    },
    [
      `✅ 已从基准稿字节级复原 ${desc}（其余段落保持最新改动不变）`,
      ...(outArg ? [`已写入：${outArg}`] : ['--- 复原后正文 ---', reverted.content]),
    ],
    getBool(args, 'json'),
    meta._api_key_secret,
  );
  return 0;
}

export function cmdInspect(
  args: ParsedCliArgs,
  _cfg: CliConfig,
  meta: ResolvedConfigMeta,
): number {
  const fileArg = args.positionals[0];
  if (!fileArg) throw new Error('inspect 需要传入单章文件路径');
  const text = readInputText(fileArg);
  const blocks = parseParagraphs(text);
  const ctxN = Math.max(0, Math.min(2, getInt(args, 'context', 1)));

  let scoreMap: Map<number, { aiProb: number; categories: string[] }> | undefined;
  const scanJsonArg = getStr(args, 'scan-json');
  if (scanJsonArg) {
    const sp = resolvePathArg(scanJsonArg);
    if (existsSync(sp)) {
      try {
        const snap = JSON.parse(readFileSync(sp, 'utf-8')) as { report?: ScanReport };
        if (snap.report) scoreMap = getParagraphScoreMap(snap.report);
      } catch {
        // ignore
      }
    }
  }

  const queries = getStrList(args, 'query')
    .map((q) => q.trim())
    .filter(Boolean);
  if (queries.length > 0) {
    const found = searchParagraphs(text, queries, ctxN);
    const unmatched = found.unmatchedQueries.length
      ? `；未命中：${found.unmatchedQueries.join('、')}`
      : '';
    emitOutput(
      {
        total_paragraphs: found.totalParagraphs,
        hit_paragraphs: found.hitNumbers,
        shown_paragraphs: found.shownNumbers,
        unmatched: found.unmatchedQueries,
        formatted: found.formatted,
      },
      [
        `【按关键词检索】命中 ${found.hitNumbers.length} 段（${found.hitNumbers.map((n) => `P${n}`).join(', ') || '无'}），展示 ${found.shownNumbers.length}/${found.totalParagraphs} 段${unmatched}`,
        ...(found.formatted ? [found.formatted] : []),
      ],
      getBool(args, 'json'),
      meta._api_key_secret,
    );
    return 0;
  }

  const parasArg = getStr(args, 'paras');
  if (parasArg) {
    const ranges = parseParaSpec(parasArg, blocks.length);
    const nums = ranges.flatMap((r) =>
      Array.from({ length: r.to - r.from + 1 }, (_, i) => r.from + i),
    );
    const res = formatDiscreteParagraphs(text, nums, ctxN);
    emitOutput(
      {
        total_paragraphs: res.totalParagraphs,
        shown_paragraphs: res.shownNumbers,
        formatted: res.formatted,
      },
      [`【指定段落】共展示 ${res.shownNumbers.length}/${res.totalParagraphs} 段`, res.formatted],
      getBool(args, 'json'),
      meta._api_key_secret,
    );
    return 0;
  }

  if (getBool(args, 'toc') || blocks.length > 30) {
    const toc = formatParagraphToc(text, scoreMap);
    emitOutput(
      { total_paragraphs: toc.totalParagraphs, mode: 'toc', formatted: toc.formatted },
      [
        `【长章段落目录】共 ${toc.totalParagraphs} 段（可用 \`--paras\` 或 \`--query\` 按需读取具体段落）`,
        toc.formatted,
      ],
      getBool(args, 'json'),
      meta._api_key_secret,
    );
    return 0;
  }

  const full = formatNumberedParagraphs(text);
  emitOutput(
    { total_paragraphs: full.totalParagraphs, mode: 'full', formatted: full.formatted },
    [`【编号正文】共 ${full.totalParagraphs} 段`, full.formatted],
    getBool(args, 'json'),
    meta._api_key_secret,
  );
  return 0;
}

function collectMarkdownTargets(
  rawPaths: readonly string[],
): Array<{ volume?: string; filePath: string; stem: string }> {
  const results: Array<{ volume?: string; filePath: string; stem: string; sortKey: [number, number, string] }> = [];
  const walk = (dirPath: string, rootDir: string) => {
    const entries = readdirSync(dirPath, { withFileTypes: true });
    for (const ent of entries) {
      if (ent.name.startsWith('.') || ent.name === '导出' || ent.name === 'exports') continue;
      const fullPath = join(dirPath, ent.name);
      if (ent.isDirectory()) {
        walk(fullPath, rootDir);
      } else if (ent.isFile() && ent.name.endsWith('.md') && ent.name !== 'index.md' && ent.name !== 'AGENTS.md' && ent.name !== 'CLAUDE.md') {
        const rel = fullPath.slice(rootDir.length + 1);
        const parts = rel.split('/');
        const vol = parts.length > 1 ? parts[0] : undefined;
        const volOrd = vol ? (extractVolumeOrder(vol) ?? 999999) : -1;
        const leadMatch = /^(\d+)/.exec(ent.name);
        const chapOrd = leadMatch ? Number.parseInt(leadMatch[1]!, 10) : 999999;
        results.push({
          ...(vol ? { volume: vol } : {}),
          filePath: fullPath,
          stem: basename(ent.name, extname(ent.name)),
          sortKey: [volOrd, chapOrd, ent.name],
        });
      }
    }
  };

  for (const raw of rawPaths) {
    const p = resolvePathArg(raw);
    if (!existsSync(p)) throw new Error(`路径不存在: ${p}`);
    const st = statSync(p);
    if (st.isFile()) {
      results.push({
        filePath: p,
        stem: basename(p, extname(p)),
        sortKey: [-1, 0, basename(p)],
      });
    } else if (st.isDirectory()) {
      walk(p, p);
    }
  }
  results.sort((a, b) =>
    a.sortKey[0] - b.sortKey[0] ||
    a.sortKey[1] - b.sortKey[1] ||
    a.sortKey[2].localeCompare(b.sortKey[2], 'zh-Hans-CN', { numeric: true }),
  );
  return results.map(({ volume, filePath, stem }) => ({ ...(volume ? { volume } : {}), filePath, stem }));
}

export function cmdExportTxt(
  args: ParsedCliArgs,
  _cfg: CliConfig,
  meta: ResolvedConfigMeta,
): number {
  if (args.positionals.length === 0) {
    throw new Error('export-txt 需要传入至少一个章节文件或目录路径');
  }
  const targets = collectMarkdownTargets(args.positionals);
  if (targets.length === 0) {
    throw new Error('未找到可导出的 .md 章节文件');
  }

  const indent = !getBool(args, 'no-indent');
  const blankLine = !getBool(args, 'no-blank-line');
  const includeVolumeTitle = !getBool(args, 'no-volume-title');
  const includeBookHeader = !getBool(args, 'no-book-header');
  const crlf = getBool(args, 'crlf');
  const bom = getBool(args, 'bom');
  const bookTitle = getStr(args, 'title');
  const outArg = getStr(args, 'out');

  if (getBool(args, 'split')) {
    const outDir = resolvePathArg(outArg ?? join(process.cwd(), '导出', '分章'));
    mkdirSync(outDir, { recursive: true });
    const files: string[] = [];
    let totalChars = 0;
    for (const item of targets) {
      const formatted = formatChapterToNovelTxt(readFileSync(item.filePath, 'utf-8'), {
        indent,
        blankLineBetweenParagraphs: blankLine,
        fallbackTitle: item.stem,
      });
      let text = formatted.text.endsWith('\n') ? formatted.text : `${formatted.text}\n`;
      if (crlf) text = text.replace(/\n/g, '\r\n');
      if (bom) text = `\uFEFF${text}`;
      const dest = join(outDir, `${item.stem}.txt`);
      writeFileSync(dest, text, 'utf-8');
      files.push(dest);
      totalChars += formatted.chars;
    }
    emitOutput(
      { mode: 'split', chapter_count: files.length, total_chars: totalChars, out_dir: outDir, files },
      [`✅ 已分章导出 ${files.length} 章（共 ${totalChars} 字）-> ${outDir}`],
      getBool(args, 'json'),
      meta._api_key_secret,
    );
    return 0;
  }

  const assembled = exportChaptersToNovelTxt(
    targets.map((item) => ({
      content: readFileSync(item.filePath, 'utf-8'),
      fallbackTitle: item.stem,
      ...(item.volume ? { volume: item.volume } : {}),
    })),
    {
      indent,
      blankLineBetweenParagraphs: blankLine,
      includeVolumeTitle,
      includeBookHeader,
      bookTitle,
      crlf,
      bom,
    },
  );
  const defaultName =
    targets.length === 1 ? `${targets[0]!.stem}.txt` : `${bookTitle || '全本导出'}.txt`;
  const dest = outArg ? resolvePathArg(outArg) : join(process.cwd(), '导出', defaultName);
  writeOutFile(dest, assembled.text);
  emitOutput(
    {
      mode: targets.length === 1 ? 'single' : 'merged',
      chapter_count: assembled.chapterCount,
      total_chars: assembled.totalChars,
      out: dest,
    },
    [
      `✅ 已导出${targets.length === 1 ? '单章' : `合集（${assembled.chapterCount} 章）`} TXT（${assembled.totalChars} 字）-> ${dest}`,
    ],
    getBool(args, 'json'),
    meta._api_key_secret,
  );
  return 0;
}
