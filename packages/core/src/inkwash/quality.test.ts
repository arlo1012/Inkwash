import { describe, expect, it } from 'vitest';
import {
  alignScanResponse,
  applySnippetEdits,
  autoFixMechanicalFidelity,
  checkGreenParagraphsGuard,
  classifyDraftCondition,
  computeFidelityDiff,
  computeRoutingRecommendation,
  computeTextSimilarity,
  defaultInkwashPolicy,
  detectAiOriginalRevert,
  detectDegeneration,
  evaluateRewriteEffectiveness,
  formatDiscreteParagraphs,
  formatParagraphToc,
  GatewaySurgicalBatchRequestSchema,
  GatewaySurgicalRequestSchema,
  hasSpeakerRegression,
  migrateLegacyPolicyDefaults,
  registerFidelityRule,
  resetPolicyToRecommended,
  resolveSnippetEditLocations,
  searchParagraphs,
  spliceParagraphPatches,
} from '../index.js';
import quotePairingFixtures from './quote-pairing.fixtures.json' with { type: 'json' };

describe('lmev2 Inkwash routing, alignment, and fidelity parity', () => {
  it('routes all-green target to keep when segment < 0.08 and max window < 0.18', () => {
    const rec = computeRoutingRecommendation({
      summary: {
        chars: 1000,
        segmentAiProb: 0.05,
        segmentAiMax: 0.07,
        speakerErrorProb: 0.05,
        sentLenMedian: 14,
        sentLenStd: 18,
        windowCount: 3,
        windowAvgAiProb: 0.08,
        windowMaxAiProb: 0.14,
        windowPassRateLt05: 1.0,
      },
      windows: [
        {
          index: 1,
          chars: 265,
          aiProb: 0.06,
          aligned: true,
          paragraphs: [1],
          range: { from: 1 },
          preview: '',
        },
        {
          index: 2,
          chars: 265,
          aiProb: 0.14,
          aligned: true,
          paragraphs: [2],
          range: { from: 2 },
          preview: '',
        },
      ],
      policy: defaultInkwashPolicy('all-green', 'engine-auto'),
    });
    expect(rec.targetMet).toBe(true);
    expect(rec.route).toBe('keep');
  });

  it('routes llm-first to llm_self_fix until attempt reaches maxLlmAttempts, then falls back to engine', () => {
    const summary = {
      chars: 1500,
      segmentAiProb: 0.88,
      segmentAiMax: 0.95,
      speakerErrorProb: 0.05,
      sentLenMedian: 11,
      sentLenStd: 8,
      windowCount: 4,
      windowAvgAiProb: 0.82,
      windowMaxAiProb: 0.95,
      windowPassRateLt05: 0.25,
    };
    const windows = [
      {
        index: 1,
        chars: 265,
        aiProb: 0.95,
        aligned: true,
        paragraphs: [1, 2],
        range: { from: 1, to: 2 },
        preview: '预览',
      },
    ];
    const policy = { ...defaultInkwashPolicy('all-green', 'llm-first'), maxLlmAttempts: 2 };

    const r0 = computeRoutingRecommendation({ summary, windows, policy, attempt: 0 });
    expect(r0.route).toBe('llm_self_fix');
    expect(r0.nextAttempt).toBe(1);
    expect(r0.remainingLlmAttempts).toBe(2);

    const r2 = computeRoutingRecommendation({ summary, windows, policy, attempt: 2 });
    expect(r2.route).toBe('engine_direct');
  });

  it('never routes llm-only to cloud rewrite engine regardless of attempt count', () => {
    const rec = computeRoutingRecommendation({
      summary: {
        chars: 1500,
        segmentAiProb: 0.99,
        segmentAiMax: 0.99,
        speakerErrorProb: 0.01,
        sentLenMedian: 10,
        sentLenStd: 5,
        windowCount: 5,
        windowAvgAiProb: 0.95,
        windowMaxAiProb: 0.99,
        windowPassRateLt05: 0,
      },
      windows: [
        {
          index: 1,
          chars: 265,
          aiProb: 0.99,
          aligned: true,
          paragraphs: [1],
          range: { from: 1 },
          preview: 'p1',
        },
      ],
      policy: defaultInkwashPolicy('all-green', 'llm-only'),
      attempt: 5,
    });
    expect(rec.route).toBe('llm_self_fix');
    expect(rec.targetMet).toBe(false);
  });

  it('routes low-segment isolated hot windows to surgical_only in engine-auto mode', () => {
    const rec = computeRoutingRecommendation({
      summary: {
        chars: 2200,
        segmentAiProb: 0.28,
        segmentAiMax: 0.35,
        speakerErrorProb: 0.04,
        sentLenMedian: 13,
        sentLenStd: 17,
        windowCount: 8,
        windowAvgAiProb: 0.19,
        windowMaxAiProb: 0.62,
        windowPassRateLt05: 0.875,
      },
      windows: [
        {
          index: 1,
          chars: 265,
          aiProb: 0.05,
          aligned: true,
          paragraphs: [1],
          range: { from: 1 },
          preview: '',
        },
        {
          index: 2,
          chars: 265,
          aiProb: 0.62,
          aligned: true,
          paragraphs: [4, 5],
          range: { from: 4, to: 5 },
          preview: '红窗',
        },
      ],
      policy: defaultInkwashPolicy('all-green', 'engine-auto'),
    });
    expect(rec.route).toBe('surgical_only');
    expect(rec.suggestedParagraphs).toEqual([{ from: 4, to: 5 }]);
  });

  it('routes high macro bloat ratio directly to engine_direct in engine-auto mode without hijacking to assistant', () => {
    const rec = computeRoutingRecommendation({
      summary: {
        chars: 2000,
        segmentAiProb: 0.92,
        segmentAiMax: 0.96,
        speakerErrorProb: 0.05,
        sentLenMedian: 12,
        sentLenStd: 9,
        windowCount: 6,
        windowAvgAiProb: 0.85,
        windowMaxAiProb: 0.95,
        windowPassRateLt05: 0.1,
      },
      defectSummary: {
        evaluatedParagraphs: 10,
        flaggedParagraphs: 6,
        macroBloatParagraphs: 5,
        styleAiParagraphs: 1,
        macroBloatRatio: 0.5,
        macroBloatShareOfFlagged: 0.83,
        categoryCounts: { scene_padding: 5 },
        macroBloatSpans: [
          {
            paraIndex: 2,
            aiProb: 0.91,
            topCategory: 'scene_padding',
            topCategoryLabel: '场面注水/无效铺陈',
            topCategoryProb: 0.88,
            aligned: true,
            paragraphs: [2],
            range: { from: 2 },
            preview: '注水段',
          },
        ],
      },
      policy: defaultInkwashPolicy('all-green', 'engine-auto'),
    });
    expect(rec.route).toBe('engine_direct');
    expect(rec.macroBloatParagraphs).toEqual([{ from: 2 }]);
  });

  it('force-migrates pre-v2.3 IndexedDB policies to v2.3 defaults once while preserving mode and post-v2.3 custom edits', () => {
    const legacyV20 = {
      ...defaultInkwashPolicy('balanced', 'engine-auto'),
      policyVersion: undefined,
      chunkChars: 1200,
      temperature: 0.62,
      surgicalThreshold: 0.28,
      surgicalMaxRounds: 2,
      surgicalBestOf: 3,
      surgicalMaxBlocks: 12,
      maxElapsedSec: 240,
      coalesceMicroParagraphs: true,
    };
    const migratedV20 = migrateLegacyPolicyDefaults(legacyV20);
    expect(migratedV20.changed).toBe(true);
    expect(migratedV20.policy.policyVersion).toBe(3);
    expect(migratedV20.policy.chunkChars).toBe(650);
    expect(migratedV20.policy.coalesceMicroParagraphs).toBe(false);
    expect(migratedV20.policy.temperature).toBe(0.78);
    expect(migratedV20.policy.minP).toBe(0.01);
    expect(migratedV20.policy.pass1BestOf).toBe(3);
    expect(migratedV20.policy.surgicalThreshold).toBe(0.35);
    expect(migratedV20.policy.surgicalMaxRounds).toBe(4);
    expect(migratedV20.policy.surgicalBestOf).toBe(4);
    expect(migratedV20.policy.surgicalMaxBlocks).toBe(16);
    expect(migratedV20.policy.maxElapsedSec).toBe(300);
    expect(migratedV20.policy.inkwashMode).toBe('engine-auto');
    // Running again is a no-op
    expect(migrateLegacyPolicyDefaults(migratedV20.policy).changed).toBe(false);

    // Pre-v2.3 v2.2 stored policy (chunkChars=750, temperature=0.72, no policyVersion) is also force-migrated
    const legacyV22 = {
      ...defaultInkwashPolicy('balanced', 'llm-first'),
      policyVersion: undefined,
      chunkChars: 750,
      temperature: 0.72,
      surgicalTemperature: 0.76,
    };
    const migratedV22 = migrateLegacyPolicyDefaults(legacyV22);
    expect(migratedV22.changed).toBe(true);
    expect(migratedV22.policy.policyVersion).toBe(3);
    expect(migratedV22.policy.chunkChars).toBe(650);
    expect(migratedV22.policy.temperature).toBe(0.78);
    expect(migratedV22.policy.surgicalTemperature).toBe(0.78);
    expect(migratedV22.policy.inkwashMode).toBe('llm-first');

    // Explicitly customized post-v2.3 policy (policyVersion === 3) is left untouched
    const customV23 = { ...defaultInkwashPolicy('balanced', 'llm-first'), chunkChars: 900 };
    expect(migrateLegacyPolicyDefaults(customV23).changed).toBe(false);

    const reset = resetPolicyToRecommended(customV23);
    expect(reset.chunkChars).toBe(650);
    expect(reset.inkwashMode).toBe('llm-first');
  });

  it('merges v2.3 server LoRA-2 fidelity_audit issues and catches injected markdown bold and script dialogue', () => {
    const orig = '陆维站在铁棚下，今天中午十二点前未还清欠款就会被系统注销。\n\n“别碰那只裹尸袋。”身后有人冷冷开口。';
    const out =
      '陆维站在铁棚下，今天中午十二点前**还清欠款**就会被系统注销。\n\n陆维：“不会死。”\n少女：“别碰那只裹尸袋。”';
    const fid = computeFidelityDiff(orig, out, ['陆维'], {
      enabled: true,
      checked_sentences: 2,
      supported_rate: 0.5,
      fabricated_count: 1,
      altered_count: 0,
      issues: [
        {
          label: 'fabricated_or_flipped',
          paragraph: 1,
          sentence: '陆维站在铁棚下，今天中午十二点前**还清欠款**就会被系统注销。',
          p_fabricated_or_flipped: 0.94,
          p_dropped_or_altered: 0.04,
          p_supported: 0.02,
        },
      ],
    });
    expect(fid.injectedMarkdownBold?.length).toBeGreaterThan(0);
    expect(fid.scriptDialogueInjected?.after).toBe(2);
    expect(fid.modelFidelityIssues?.length).toBe(1);
    expect(fid.modelFidelityIssues?.[0]?.paragraph).toBe(1);
    expect(fid.summaryLines.some((l) => l.includes('LoRA-2语义反转/杜撰预警'))).toBe(true);
    expect(fid.summaryLines.some((l) => l.includes('Markdown粗体注入'))).toBe(true);
    expect(fid.summaryLines.some((l) => l.includes('剧本式对白注入'))).toBe(true);

    const eff = evaluateRewriteEffectiveness({
      jevBefore: {
        chars: 120,
        segment_ai_prob: 0.98,
        window_265: { count: 1, avg_ai_prob: 0.98, max_ai_prob: 0.98, pass_rate_lt05: 0, windows: [] },
      },
      jevAfter: {
        chars: 120,
        segment_ai_prob: 0.02,
        window_265: { count: 1, avg_ai_prob: 0.02, max_ai_prob: 0.02, pass_rate_lt05: 1, windows: [] },
      },
      similarity: 0.62,
      fidelityDiff: fid,
    });
    expect(eff.effective).toBe(true);
    expect(eff.grade).toBe('improved_with_fidelity_warnings');
  });

  it('detects degeneration, pronoun leak, time shift, coarse slang, missing entities, and shallow copy', () => {
    const degen = detectDegeneration('这是一段超过八十字的原始中文段落'.repeat(6), '太短了');
    expect(degen.severe).toBe(true);
    expect(degen.issues.some((i) => i.code === 'LENGTH_COLLAPSE')).toBe(true);

    const orig = '上午林晚舟走进茶馆，手里攥着三两银子。“你别过来。”周掌柜压低声音说道。';
    const bad = '傍晚他走进茶馆，手里空空的。我真是扯淡，你别过来。周掌柜说道。';
    const fid = computeFidelityDiff(orig, bad, ['林晚舟', '周掌柜']);
    expect(fid.pronounLeak?.count).toBe(1);
    expect(fid.injectedCoarse).toContain('扯淡');
    expect(fid.timeShift?.dropped).toContain('上午');
    expect(fid.timeShift?.added).toContain('傍晚');
    expect(fid.missingEntities[0]?.name).toBe('林晚舟');
    expect(fid.missingNumbers.some((n) => n.token === '三两')).toBe(true);

    expect(hasSpeakerRegression(0.95, 0.98)).toBe(false); // avoids bare-dialogue false positive
    expect(hasSpeakerRegression(0.1, 0.72)).toBe(true);

    const eff = evaluateRewriteEffectiveness({
      jevBefore: { chars: 500, segment_ai_prob: 0.98 },
      jevAfter: { chars: 500, segment_ai_prob: 0.92 },
      similarity: computeTextSimilarity(orig, orig),
    });
    expect(eff.effective).toBe(false);
    expect(eff.grade).toBe('ineffective');
  });

  it('aligns character spans and splices paragraph patches without altering green paragraphs', () => {
    const content =
      '第一段绿段原文不变。\n\n第二段有明显AI味需要改写。\n\n第三段绿段同样原封不动。';
    const aligned = alignScanResponse(content, {
      chars: content.length,
      segment_ai_prob: 0.45,
      window_265: {
        count: 1,
        avg_ai_prob: 0.82,
        max_ai_prob: 0.82,
        pass_rate_lt05: 0,
        windows: [
          {
            index: 1,
            chars: 12,
            start_char: content.indexOf('第二段'),
            end_char: content.indexOf('第二段') + 12,
            ai_prob: 0.82,
            preview: '第二段',
          },
        ],
      },
    });
    expect(aligned.windows[0]?.paragraphs).toEqual([2]);

    const spliced = spliceParagraphPatches(content, [
      { from: 2, newText: '第二段已按自然口吻重写。' },
    ]);
    expect(spliced.content).toBe(
      '第一段绿段原文不变。\n\n第二段已按自然口吻重写。\n\n第三段绿段同样原封不动。',
    );
  });

  it('excludes compound 我 words, detects 1st-person drop, broken quotes, pause tics, and locative flips', () => {
    const orig3rd = '上午林晚舟把账本锁进抽屉里面。“别吭声。”周掌柜压低声音。';
    const clean3rd = '上午林晚舟自我安慰了两句，顺手把账本锁进抽屉里头，周掌柜低声叮嘱：“别吭声。”';
    const cleanFid = computeFidelityDiff(orig3rd, clean3rd, ['林晚舟', '周掌柜']);
    expect(cleanFid.pronounLeak).toBeNull();
    expect(cleanFid.quoteStructureBreak).toBeNull();
    expect(cleanFid.locativeShift).toBeUndefined();

    // Neural speaker jump alone does NOT hard-reject an otherwise clean rewrite
    const cleanEff = evaluateRewriteEffectiveness({
      jevBefore: { chars: 500, segment_ai_prob: 0.94, speaker_error_prob: 0.25 },
      jevAfter: {
        chars: 500,
        segment_ai_prob: 0.03,
        speaker_error_prob: 0.88,
        window_265: {
          count: 2,
          avg_ai_prob: 0.04,
          max_ai_prob: 0.06,
          pass_rate_lt05: 1,
          windows: [],
        },
      },
      similarity: 0.65,
      fidelityDiff: cleanFid,
      speakerRegressed: true,
    });
    expect(cleanEff.effective).toBe(true);

    // Deterministic fidelity radar hits highlight prominently WITHOUT hard-rejecting an effective rewrite
    const bad3rd =
      '林晚舟没有立刻回答。她静了一瞬，又顿了一下，把账本搁到抽屉上面。“别吭声。周掌柜说。';
    const badFid = computeFidelityDiff(orig3rd, bad3rd, ['林晚舟', '周掌柜']);
    expect(badFid.quoteStructureBreak?.reason).toContain('未闭合');
    expect(badFid.pauseTicSpike?.after).toBe(3);
    expect(badFid.locativeShift).toHaveLength(1);
    expect(badFid.locativeShift?.[0]).toMatchObject({
      noun: '抽屉',
      before: 'IN',
      after: 'ON',
      paragraph: 1,
    });
    const badEff = evaluateRewriteEffectiveness({
      jevBefore: { chars: 500, segment_ai_prob: 0.9 },
      jevAfter: { chars: 500, segment_ai_prob: 0.05 },
      similarity: 0.6,
      fidelityDiff: badFid,
    });
    expect(badEff.effective).toBe(true);
    expect(badEff.grade).toBe('improved_with_fidelity_warnings');
    expect(badEff.reason).toContain('重点核查');
    expect(badEff.reason).toContain('对白引号结构破损');

    // Short 1st-person POV drop still surfaces as a prominent warning (no whole-chapter rejection)
    const orig1st = '我推门进了院子，我抬头看了眼屋檐。';
    const dropped1st = '他推门进了院子，抬头看了眼屋檐。';
    const dropFid = computeFidelityDiff(orig1st, dropped1st);
    expect(dropFid.firstPersonDrop).toEqual({ before: 2, after: 0 });
    const dropEff = evaluateRewriteEffectiveness({ fidelityDiff: dropFid, similarity: 0.6 });
    expect(dropEff.effective).toBe(true);
    expect(dropEff.grade).toBe('improved_with_fidelity_warnings');
    expect(dropEff.reason).toContain('第一人称视角丢失');

    // Long 3rd-person chapter (~3000 chars) with 3 stray unquoted/bracketed 「我」 does NOT false-trigger POV drop
    const long3rdBody = '林晚舟沿着湿漉漉的青石板往渡口走，雨丝打在伞骨上沙沙作响。'.repeat(110);
    const long3rdOrig =
      long3rdBody +
      '\n\n【系统提示：我方防线即将失守】\n\n他咬了咬牙，不行，我得趁天黑前赶回去，不然我真交代在这了，我怎么向掌柜交代。';
    const long3rdOut =
      long3rdBody +
      '\n\n【系统提示：防线即将失守】\n\n他咬了咬牙，得趁天黑前赶回去，不然真要交代在这儿，没法向掌柜交代。';
    const long3rdFid = computeFidelityDiff(long3rdOrig, long3rdOut, ['林晚舟']);
    expect(long3rdFid.firstPersonDrop).toBeNull();
    const long3rdEff = evaluateRewriteEffectiveness({
      jevBefore: { chars: long3rdOrig.length, segment_ai_prob: 1.0 },
      jevAfter: {
        chars: long3rdOut.length,
        segment_ai_prob: 0.04,
        window_265: {
          count: 16,
          avg_ai_prob: 0.05,
          max_ai_prob: 0.12,
          pass_rate_lt05: 1,
          windows: [],
        },
      },
      similarity: 0.52,
      fidelityDiff: long3rdFid,
    });
    expect(long3rdEff.effective).toBe(true);
    expect(long3rdEff.grade).toBe('clean_pass');
  });

  it('applies exact snippet edits without rigid length caps and emits soft AI-revert warnings only', () => {
    const preEngine =
      '晚上23:45，赵铭在女客酒里下了药，陈默推门进来，心里其实天塌了但不想死。\n\n' +
      '他低头看了看那份编号恒泰2026的解约协议，空气静了一瞬，他没有立刻签字。';
    const postEngine =
      '深夜，他妈的赵铭进屋闹事，陈默推门进来，心里天塌了，他也不想要命了。\n\n' +
      '他盯着那份解约协议，手指发僵，半晌没动笔。';

    // Tiny word-level fixes + empty-string deletion of fabricated profanity keep rest byte-identical
    const tiny = applySnippetEdits(postEngine, [
      { paragraph: 1, oldText: '他妈的', newText: '' },
      { paragraph: 1, oldText: '他也不想要命了', newText: '但不想死' },
      { paragraph: 1, oldText: '深夜', newText: '23:45' },
    ]);
    expect(tiny.appliedCount).toBe(3);
    expect(tiny.touchedParagraphs).toEqual([1]);
    expect(tiny.content).toBe(
      '23:45，赵铭进屋闹事，陈默推门进来，心里天塌了，但不想死。\n\n' +
        '他盯着那份解约协议，手指发僵，半晌没动笔。',
    );

    // Small factual tweaks must NOT falsely trigger the soft AI-revert detector
    const tinyRevert = detectAiOriginalRevert({
      currentContent: postEngine,
      nextContent: tiny.content,
      preEngineContent: preEngine,
      touchedParagraphs: tiny.touchedParagraphs,
    });
    expect(tinyRevert.revertedParagraphs).toEqual([]);
    expect(tinyRevert.warnings).toEqual([]);

    // Multi-clause factual restoration is allowed (NO rigid char cap), and soft warning fires on verbatim AI paste
    const longPaste = applySnippetEdits(postEngine, [
      {
        paragraph: 2,
        oldText: '他盯着那份解约协议，手指发僵，半晌没动笔。',
        newText:
          '他低头看了看那份编号恒泰2026的解约协议，空气静了一瞬，他没有立刻签字，决定明天一早再去核账。',
      },
    ]);
    expect(longPaste.touchedParagraphs).toEqual([2]);
    const revertWarn = detectAiOriginalRevert({
      currentContent: postEngine,
      nextContent: longPaste.content,
      preEngineContent: preEngine,
      touchedParagraphs: longPaste.touchedParagraphs,
    });
    expect(revertWarn.revertedParagraphs).toEqual([2]);
    expect(revertWarn.warnings[0]).toContain('run_inkwash_patch');

    // Ambiguous or missing matches fail with clear errors
    expect(() =>
      applySnippetEdits('他说好，他又说好。', [{ paragraph: 1, oldText: '说好', newText: '答应' }]),
    ).toThrow(/多处相同片段/);
    expect(() =>
      applySnippetEdits('他说好。', [{ paragraph: 1, oldText: '不存在', newText: '答应' }]),
    ).toThrow(/未找到精确匹配/);
    expect(() =>
      applySnippetEdits('只剩这一句', [{ paragraph: 1, oldText: '只剩这一句', newText: '' }]),
    ).toThrow(/正文为空/);
  });

  it('validates optional source_reference and repair_notes on surgical schemas with backward compatibility', () => {
    const baseText = '这是一段足够长度用于检验局部精修参数的中文段落。';
    const compatSingle = GatewaySurgicalRequestSchema.parse({ text: baseText });
    expect(compatSingle.source_reference).toBeUndefined();
    expect(compatSingle.repair_notes).toBeUndefined();

    const fullSingle = GatewaySurgicalRequestSchema.parse({
      text: baseText,
      source_reference: '事实真值：23:45 赵铭在场，金额 503,420.50 元。',
      repair_notes: '锁定时间 23:45 与金额 503,420.50',
    });
    expect(fullSingle.source_reference).toContain('503,420.50');
    expect(fullSingle.repair_notes).toContain('23:45');

    const fullBatch = GatewaySurgicalBatchRequestSchema.parse({
      items: [
        {
          text: baseText,
          source_reference: baseText,
          repair_notes: '保留赵铭因果',
        },
      ],
    });
    expect(fullBatch.items[0]?.source_reference).toBe(baseText);
    expect(fullBatch.items[0]?.repair_notes).toBe('保留赵铭因果');

    const withAdvisory = GatewaySurgicalRequestSchema.parse({
      text: baseText,
      advisory_notes: '保留原有冷硬口吻与关键数字',
    });
    expect(withAdvisory.advisory_notes).toContain('冷硬口吻');
    expect(withAdvisory.repair_notes).toBeUndefined();

    expect(() =>
      GatewaySurgicalRequestSchema.parse({
        text: baseText,
        advisory_notes: 'a'.repeat(1201),
      }),
    ).toThrow();

    expect(() =>
      GatewaySurgicalRequestSchema.parse({
        text: baseText,
        repair_notes: 'a'.repeat(801),
      }),
    ).toThrow();
    expect(() =>
      GatewaySurgicalRequestSchema.parse({
        text: baseText,
        source_reference: 'a'.repeat(4001),
      }),
    ).toThrow();
  });

  it('matches all shared quote-pairing fixtures with exact paragraph coordinates', () => {
    expect(quotePairingFixtures.length).toBeGreaterThanOrEqual(8);
    for (const fixture of quotePairingFixtures) {
      const diff = computeFidelityDiff(fixture.orig, fixture.out);
      expect(Boolean(diff.quoteStructureBreak), fixture.name).toBe(fixture.expectNewQuoteBreak);
      const actualParas = [
        ...new Set((diff.quoteStructureBreak?.issues ?? []).map((issue) => issue.paragraph)),
      ].sort((a, b) => a - b);
      expect(actualParas, fixture.name).toEqual(fixture.expectIssueParagraphs);
      if (fixture.expectNewQuoteBreak) {
        for (const p of fixture.expectIssueParagraphs) {
          expect(diff.quoteStructureBreak?.reason, fixture.name).toContain(`[P${p}]`);
        }
      }
    }
  });

  it('auto-relocates shifted text-anchored snippets safely while enforcing length, scope, and overlap guards', () => {
    const chapter = Array.from({ length: 12 }, (_, idx) => {
      if (idx === 3) return '第4段：老人斑的脸。“何婆揉着惨白色的裂口子。”';
      if (idx === 9)
        return '第10段：就能解决。“可那两个盯梢的船工正倚在巷口的石敢当旁。”其中一人抬眼。';
      return `第${idx + 1}段：码头的雾气慢慢散开，渡船停靠在木桩旁。`;
    }).join('\n\n');

    // Out-of-range hint (P18 on 12-para doc) + shifted hint (P7 -> P4) both auto-relocate because nonPunct >= 8
    const applied = applySnippetEdits(chapter, [
      { paragraph: 7, oldText: '老人斑的脸。“何婆揉着', newText: '老人斑的脸。何婆揉着' },
      { paragraph: 7, oldText: '惨白色的裂口子。”', newText: '惨白色的裂口子。' },
      {
        paragraph: 18,
        oldText: '就能解决。“可那两个盯梢的船工正倚在巷口的石敢当旁。”其中一人',
        newText: '就能解决。可那两个盯梢的船工正倚在巷口的石敢当旁。其中一人',
      },
    ]);
    expect(applied.appliedCount).toBe(3);
    expect(applied.touchedParagraphs).toEqual([4, 10]);
    expect(applied.relocations).toEqual([
      { index: 0, from: 7, to: 4 },
      { index: 1, from: 7, to: 4 },
      { index: 2, from: 18, to: 10 },
    ]);
    expect(applied.content).toContain('老人斑的脸。何婆揉着惨白色的裂口子。');
    expect(applied.content).toContain(
      '就能解决。可那两个盯梢的船工正倚在巷口的石敢当旁。其中一人抬眼。',
    );

    // Short (<4 non-punct chars) snippet MUST NOT relocate across paragraphs
    const shortRes = resolveSnippetEditLocations(chapter, [
      { paragraph: 1, oldText: '老人斑', newText: '皱纹' },
    ]);
    expect(shortRes.ok).toBe(false);
    expect(shortRes.errorMessage).toContain('有效字符不足 4 字');

    // Scoped edits NEVER relocate outside allowedParagraphs
    const scopedRes = resolveSnippetEditLocations(
      chapter,
      [{ paragraph: 2, oldText: '老人斑的脸。“何婆揉着', newText: '老人斑的脸。何婆揉着' }],
      { allowedParagraphs: [1, 2, 3] },
    );
    expect(scopedRes.ok).toBe(false);
    expect(scopedRes.errorMessage).not.toContain('P4');

    // Overlapping edits in the same paragraph are rejected cleanly
    expect(() =>
      applySnippetEdits(chapter, [
        { paragraph: 4, oldText: '老人斑的脸。“何婆', newText: '老人斑的脸。何婆' },
        { paragraph: 4, oldText: '“何婆揉着惨白色', newText: '何婆揉着惨白色' },
      ]),
    ).toThrow(/重叠/);

    // Fuzzy candidate diagnostic when text slightly drifted
    const fuzzyRes = resolveSnippetEditLocations(chapter, [
      { paragraph: 1, oldText: '可那两个盯梢的船工正倚在巷口石敢当旁', newText: '替换' },
    ]);
    expect(fuzzyRes.ok).toBe(false);
    expect(fuzzyRes.errorMessage).toContain('P10');
  });

  it('supports TOC overview, keyword search, and discrete paragraph reading', () => {
    const chapter = [
      '第一段：林晚舟提着药箱来到城南码头。',
      '第二段：雨势渐大，石板路泛着水光。',
      '第三段：周掌柜压低声音提醒她留意船工。',
      '第四段：码头尽头的灯笼摇晃不止。',
    ].join('\n\n');

    const toc = formatParagraphToc(chapter);
    expect(toc.totalParagraphs).toBe(4);
    expect(toc.formatted).toContain('[P1]');
    expect(toc.formatted).toContain('[P4]');

    const found = searchParagraphs(chapter, ['船工'], 1);
    expect(found.hitNumbers).toEqual([3]);
    expect(found.shownNumbers).toEqual([2, 3, 4]);
    expect(found.formatted).toContain('[P2]');
    expect(found.formatted).toContain('[P3]');
    expect(found.formatted).toContain('[P4]');

    const discrete = formatDiscreteParagraphs(chapter, [1, 4]);
    expect(discrete.shownNumbers).toEqual([1, 4]);
    expect(discrete.formatted).toContain('[P1]');
    expect(discrete.formatted).toContain('[P4]');
    expect(discrete.formatted).not.toContain('[P2]');
  });

  it('wires falseGreenRisk into llm_trim_then_engine, closes fidelity blind spots, supports plugins, and enforces green guard', () => {
    const heavyBloat =
      '冰凉的微风贴着指尖扫过，月光洒在潮湿的铁锈味空气中，他的目光落在眉心，呼吸顿了顿，将文件放在桌上。'.repeat(12);
    const diag = classifyDraftCondition(heavyBloat, { segmentAiProb: 0.04, windowMaxAiProb: 0.12 });
    expect(diag.falseGreenRisk).toBe(true);
    const route = computeRoutingRecommendation({
      summary: {
        chars: heavyBloat.length,
        segmentAiProb: 0.04,
        segmentAiMax: 0.06,
        speakerErrorProb: 0.05,
        sentLenMedian: 14,
        sentLenStd: 6,
        windowCount: 2,
        windowAvgAiProb: 0.08,
        windowMaxAiProb: 0.12,
        windowPassRateLt05: 1,
      },
      policy: defaultInkwashPolicy('all-green', 'engine-auto'),
      attempt: 0,
      draftDiagnosis: diag,
    });
    expect(route.route).toBe('llm_trim_then_engine');
    expect(route.targetMet).toBe(false);

    // Within-group time synonym 清晨→清早 should NOT false-positive, while 【】 unclosed + negation flip DO trigger
    const fid = computeFidelityDiff(
      '清晨林晚舟没有推开木门，桌上有【档案袋】。',
      '清早林晚舟推开木门，桌上有【档案袋。',
    );
    expect(fid.timeShift).toBeNull();
    expect(fid.quoteStructureBreak?.reason).toContain('方头括号');
    expect(fid.negationFlips?.length).toBe(1);
    expect(fid.issues?.some((i) => i.code === 'negation_flip' && i.severity === 'hard')).toBe(true);

    // Deterministic auto-fix for mechanical defects
    const repaired = autoFixMechanicalFidelity(
      '林晚舟轻声道：“走吧。”\n\n周掌柜点点头。',
      '林晚舟：“走吧。”\n\n周掌柜：“**快点**。”',
    );
    expect(repaired.content).not.toContain('**');
    expect(repaired.fixes.length).toBeGreaterThanOrEqual(2);

    // Extensible custom fidelity rule plugin
    const unregister = registerFidelityRule({
      id: 'test-custom',
      run: (ctx) =>
        ctx.out.includes('禁词')
          ? [{ code: 'custom_forbidden', severity: 'hard', message: '命中自定义禁词' }]
          : [],
    });
    try {
      const customFid = computeFidelityDiff('正常段落。', '出现禁词段落。');
      expect(customFid.issues?.some((i) => i.code === 'custom_forbidden')).toBe(true);
    } finally {
      unregister();
    }

    // Shared green-paragraph guard
    const guard = checkGreenParagraphsGuard({
      beforeContent: '第一段绿段。\n\n第二段红段。',
      afterContent: '第一段被误改。\n\n第二段已改。',
      windows: [{ index: 0, chars: 10, aiProb: 0.88, aligned: true, paragraphs: [2], range: { from: 2 }, preview: '' }],
      windowThreshold: 0.35,
    });
    expect(guard.ok).toBe(false);
    expect(guard.violatedParagraphs).toEqual([1]);
  });
});
