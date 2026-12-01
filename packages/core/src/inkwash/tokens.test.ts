import { describe, expect, it } from 'vitest';
import { calculateTokenCredits, estimateTokens } from './tokens.js';

describe('token estimation and credit calculation', () => {
  it('returns 0 for empty strings and estimates mixed CJK/ASCII text deterministically', () => {
    expect(estimateTokens('')).toBe(0);
    expect(estimateTokens('中文十个汉字测试文本')).toBe(8);
    expect(estimateTokens('Hello world')).toBeGreaterThanOrEqual(4);
  });

  it('computes scan and rewrite credits using per-1k token rates and min charge floor', () => {
    const rates = {
      scanCreditsPer1kTokens: 1,
      inputCreditsPer1kTokens: 2,
      outputCreditsPer1kTokens: 6,
      minChargeCredits: 1,
    };

    expect(
      calculateTokenCredits({
        operation: 'scan',
        inputTokens: 400,
        outputTokens: 0,
        rates,
        billingEnabled: true,
      }),
    ).toBe(1);

    expect(
      calculateTokenCredits({
        operation: 'scan',
        inputTokens: 2500,
        outputTokens: 0,
        rates,
        billingEnabled: true,
      }),
    ).toBe(3);

    expect(
      calculateTokenCredits({
        operation: 'rewrite',
        inputTokens: 2000,
        outputTokens: 2000,
        rates,
        billingEnabled: true,
      }),
    ).toBe(16);
  });

  it('returns 0 when billing is disabled or rates are zero', () => {
    expect(
      calculateTokenCredits({
        operation: 'rewrite',
        inputTokens: 5000,
        outputTokens: 5000,
        rates: {
          scanCreditsPer1kTokens: 1,
          inputCreditsPer1kTokens: 2,
          outputCreditsPer1kTokens: 6,
          minChargeCredits: 5,
        },
        billingEnabled: false,
      }),
    ).toBe(0);

    expect(
      calculateTokenCredits({
        operation: 'scan',
        inputTokens: 5000,
        outputTokens: 0,
        rates: {
          scanCreditsPer1kTokens: 0,
          inputCreditsPer1kTokens: 2,
          outputCreditsPer1kTokens: 6,
          minChargeCredits: 5,
        },
        billingEnabled: true,
      }),
    ).toBe(0);
  });
});
