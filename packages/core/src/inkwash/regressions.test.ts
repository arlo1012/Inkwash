import { describe, expect, it } from 'vitest';
import { alignScanResponse, alignSpanToParagraphs } from './alignment.js';
import { computeRoutingRecommendation } from './routing.js';
import { categoryLabel, defaultInkwashPolicy } from './presets.js';
import { RawScanResponseSchema } from '../schemas/scan.js';

describe('routing ranges and shared scan alignment index', () => {
  it('keeps unknown category labels as strings even when they name Object prototype properties', () => {
    for (const category of ['constructor', '__proto__', 'toString', 'unknown_category']) {
      expect(categoryLabel(category)).toBe(category);
      const scan = alignScanResponse('原文。', {
        chars: 3,
        segment_ai_prob: 0.8,
        paragraphs: [{ para_index: 1, ai_prob: 0.8, top_category: category, preview: '' }],
      });
      expect(scan.paragraphs[0]?.topCategoryLabel).toBe(category);
    }
    expect(categoryLabel('scene_padding')).toBe('场面注水/无效铺陈');
  });

  it.each([
    { segment_ai_prob: -0.1 },
    { segment_ai_prob: 1.1 },
    { chars: -1 },
    { speaker_error_prob: 2 },
    { window_265: { count: -1 } },
    { window_265: { count: 1, max_ai_prob: -0.1 } },
    { window_265: { count: 1, pass_rate_lt05: 1.1 } },
    { window_265: { count: 1, windows: [{ index: 1, chars: 3, ai_prob: 2 }] } },
    { paragraphs: [{ para_index: 1, ai_prob: -1, top_category: 'none' }] },
    { defect_summary: { macro_bloat_ratio: 2 } },
    { defect_summary: { category_counts: { scene_padding: -1 } } },
  ])('rejects invalid upstream scan metrics %j', (invalid) => {
    expect(
      RawScanResponseSchema.safeParse({ chars: 3, segment_ai_prob: 0.5, ...invalid }).success,
    ).toBe(false);
  });

  it('accepts probability boundaries and legacy absent or null optional scan metrics', () => {
    expect(
      RawScanResponseSchema.safeParse({
        chars: 0,
        segment_ai_prob: 0,
        segment_ai_max: 1,
        window_265: { count: 0, avg_ai_prob: null, max_ai_prob: null, pass_rate_lt05: null },
      }).success,
    ).toBe(true);
  });

  it('does not report target met when window details contradict a passing summary maximum', () => {
    const recommendation = computeRoutingRecommendation({
      summary: {
        chars: 100,
        segmentAiProb: 0.05,
        segmentAiMax: 0.06,
        speakerErrorProb: null,
        sentLenMedian: null,
        sentLenStd: null,
        windowCount: 1,
        windowAvgAiProb: 0.1,
        windowMaxAiProb: 0.1,
        windowPassRateLt05: 1,
      },
      windows: [
        {
          index: 1,
          chars: 100,
          aiProb: 0.9,
          aligned: true,
          paragraphs: [1],
          range: { from: 1 },
          preview: '',
        },
      ],
      policy: defaultInkwashPolicy('all-green', 'engine-auto'),
    });
    expect(recommendation.targetMet).toBe(false);
    expect(recommendation.route).toBe('surgical_only');
    expect(recommendation.metrics.winMax).toBe(0.9);
  });

  it('includes every paragraph inside an otherwise-passing multi-paragraph problem spot', () => {
    const recommendation = computeRoutingRecommendation({
      summary: {
        chars: 100,
        segmentAiProb: 0.05,
        segmentAiMax: 0.06,
        speakerErrorProb: null,
        sentLenMedian: null,
        sentLenStd: null,
        windowCount: 0,
        windowAvgAiProb: null,
        windowMaxAiProb: 0.1,
        windowPassRateLt05: null,
      },
      paragraphs: [
        {
          paraIndex: 1,
          aiProb: 0.8,
          topCategory: 'formal_register',
          topCategoryLabel: '表达生硬',
          topCategoryProb: 0.8,
          aligned: true,
          paragraphs: [2, 3, 4, 5],
          range: { from: 2, to: 5 },
          preview: '',
        },
      ],
      policy: defaultInkwashPolicy('all-green', 'engine-auto'),
    });
    expect(recommendation.targetMet).toBe(true);
    expect(recommendation.suggestedParagraphs).toEqual([{ from: 2, to: 5 }]);
  });

  it('aligns window, paragraph, speaker and defect spans consistently across CRLF whitespace', () => {
    const content = ' \r\n　甲。\r\n\r\n　乙。\r\n\r\n丙。\r\n';
    const body = content.replace(/\r\n/g, '\n').trim();
    const start = body.indexOf('乙');
    const end = body.indexOf('丙') + 2;
    const scan = alignScanResponse(content, {
      chars: body.length,
      segment_ai_prob: 0.6,
      window_265: {
        count: 1,
        windows: [
          {
            index: 1,
            chars: end - start,
            start_char: start,
            end_char: end,
            ai_prob: 0.8,
            preview: '',
          },
        ],
      },
      paragraphs: [
        {
          para_index: 1,
          start_char: start,
          end_char: end,
          ai_prob: 0.8,
          top_category: 'formal_register',
          preview: '',
        },
      ],
      speaker_hotspots: [
        {
          index: 1,
          chars: end - start,
          start_char: start,
          end_char: end,
          speaker_error_prob: 0.8,
          preview: '',
        },
      ],
      defect_summary: {
        evaluated_paragraphs: 3,
        flagged_paragraphs: 2,
        macro_bloat_paragraphs: 2,
        style_ai_paragraphs: 0,
        macro_bloat_ratio: 2 / 3,
        macro_bloat_share_of_flagged: 1,
        category_counts: {},
        macro_bloat_spans: [
          {
            para_index: 1,
            start_char: start,
            end_char: end,
            ai_prob: 0.8,
            top_category: 'scene_padding',
            preview: '',
          },
        ],
      },
    });
    expect(scan.totalParagraphs).toBe(3);
    expect(scan.windows[0]!.paragraphs).toEqual([2, 3]);
    expect(scan.paragraphs[0]!.paragraphs).toEqual([2, 3]);
    expect(scan.speakerHotspots[0]!.paragraphs).toEqual([2, 3]);
    expect(scan.defectSummary!.macroBloatSpans[0]!.paragraphs).toEqual([2, 3]);
    expect(alignSpanToParagraphs(content, body, body.length, body.length + 1).aligned).toBe(false);
    expect(alignSpanToParagraphs(content, body, undefined, undefined).aligned).toBe(false);
    expect(alignSpanToParagraphs(content, body, 2, 3).aligned).toBe(false);
  });
});
