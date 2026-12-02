import { describe, expect, it } from 'vitest';
import { buildModelUpsertPayload, emptyModelForm } from './adminModelForm';

describe('buildModelUpsertPayload (BUG-12)', () => {
  it('preserves sortOrder = 0 instead of coercing to 100', () => {
    const form = {
      ...emptyModelForm(),
      id: 'model-top',
      name: '置顶模型',
      upstreamBaseUrl: 'http://127.0.0.1:8080',
      sortOrder: '0',
      scanCreditsPer1kTokens: '1',
      inputCreditsPer1kTokens: '2',
      outputCreditsPer1kTokens: '4',
      minChargeCredits: '1',
      maxConcurrency: '2',
    };
    const res = buildModelUpsertPayload(form);
    expect(typeof res).toBe('object');
    if (typeof res !== 'string') {
      expect(res.sortOrder).toBe(0);
    }
  });

  it('defaults blank sortOrder to 100, rejects > 10000, and forwards clearInlineApiKey', () => {
    const base = {
      ...emptyModelForm(),
      isNew: false,
      id: 'model-existing',
      name: '已有模型',
      upstreamBaseUrl: 'http://127.0.0.1:8080',
      hasInlineApiKey: true,
      clearInlineApiKey: true,
      sortOrder: '   ',
      scanCreditsPer1kTokens: '0',
      inputCreditsPer1kTokens: '0',
      outputCreditsPer1kTokens: '0',
      minChargeCredits: '0',
      maxConcurrency: '1',
    };
    const res = buildModelUpsertPayload(base);
    expect(typeof res).toBe('object');
    if (typeof res !== 'string') {
      expect(res.sortOrder).toBe(100);
      expect(res.clearInlineApiKey).toBe(true);
    }

    expect(typeof buildModelUpsertPayload({ ...base, sortOrder: '10001' })).toBe('string');
  });
});
