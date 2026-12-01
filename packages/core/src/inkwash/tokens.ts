import type { EngineOperation } from '../schemas/billing.js';

const CJK_CHAR_RE = /[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/g;
const WHITESPACE_RE = /\s/g;

/**
 * Deterministically estimates LLM token count for mixed Chinese/English prose.
 * CJK characters average ~0.8 tokens, whitespace ~0.25, and ASCII/other ~0.35.
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  const cjkMatches = text.match(CJK_CHAR_RE);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const wsMatches = text.match(WHITESPACE_RE);
  const wsCount = wsMatches ? wsMatches.length : 0;
  const otherCount = Math.max(0, text.length - cjkCount - wsCount);
  const raw = cjkCount * 0.8 + otherCount * 0.35 + wsCount * 0.25;
  return Math.max(1, Math.ceil(raw));
}

export interface TokenCreditRates {
  scanCreditsPer1kTokens: number;
  inputCreditsPer1kTokens: number;
  outputCreditsPer1kTokens: number;
  minChargeCredits: number;
}

export function calculateTokenCredits(params: {
  operation: EngineOperation;
  inputTokens: number;
  outputTokens: number;
  rates: TokenCreditRates;
  billingEnabled: boolean;
}): number {
  const { operation, inputTokens, outputTokens, rates, billingEnabled } = params;
  if (!billingEnabled) return 0;
  const safeIn = Math.max(0, inputTokens);
  const safeOut = Math.max(0, outputTokens);
  const minCharge = Math.max(0, Math.floor(rates.minChargeCredits));

  if (operation === 'scan') {
    if (rates.scanCreditsPer1kTokens <= 0) return 0;
    const raw = Math.ceil((safeIn * rates.scanCreditsPer1kTokens) / 1000);
    return Math.max(minCharge, raw);
  }

  if (rates.inputCreditsPer1kTokens <= 0 && rates.outputCreditsPer1kTokens <= 0) {
    return 0;
  }
  const raw = Math.ceil(
    (safeIn * rates.inputCreditsPer1kTokens + safeOut * rates.outputCreditsPer1kTokens) / 1000,
  );
  return Math.max(minCharge, raw);
}
