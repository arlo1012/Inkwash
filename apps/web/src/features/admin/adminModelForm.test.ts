import { describe, expect, it } from 'vitest';
import { buildModelUpsertPayload, emptyModelForm } from './adminModelForm';

describe('buildModelUpsertPayload (BUG-12 & dynamic multi-platform fields)', () => {
  it('preserves sortOrder = 0 and warmTtlSec = 0 (always-on) instead of coercing to defaults', () => {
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
      warmTtlSec: '0',
      healthCooldownSec: '15',
      healthPath: '/v1/health',
      authHeader: 'X-API-Key',
      authScheme: '',
      notes: '自有常驻 GPU 节点',
    };
    const res = buildModelUpsertPayload(form);
    expect(typeof res).toBe('object');
    if (typeof res !== 'string') {
      expect(res.sortOrder).toBe(0);
      expect(res.warmTtlSec).toBe(0);
      expect(res.healthCooldownSec).toBe(15);
      expect(res.healthPath).toBe('/v1/health');
      expect(res.authHeader).toBe('X-API-Key');
      expect(res.authScheme).toBe('');
      expect(res.notes).toBe('自有常驻 GPU 节点');
    }
  });

  it('defaults blank sortOrder/warmTtlSec/healthCooldownSec, validates bounds, and forwards clearInlineApiKey', () => {
    const base = {
      ...emptyModelForm(),
      isNew: false,
      id: 'model-existing',
      name: '已有模型',
      upstreamBaseUrl: 'http://127.0.0.1:8080',
      hasInlineApiKey: true,
      clearInlineApiKey: true,
      sortOrder: '   ',
      warmTtlSec: '',
      healthCooldownSec: '',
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
      expect(res.warmTtlSec).toBe(300);
      expect(res.healthCooldownSec).toBe(20);
      expect(res.healthPath).toBe('/health');
      expect(res.authHeader).toBe('Authorization');
      expect(res.authScheme).toBe('Bearer');
      expect(res.clearInlineApiKey).toBe(true);
    }

    expect(typeof buildModelUpsertPayload({ ...base, sortOrder: '10001' })).toBe('string');
    expect(typeof buildModelUpsertPayload({ ...base, warmTtlSec: '99999' })).toBe('string');
    expect(typeof buildModelUpsertPayload({ ...base, healthPath: 'health' })).toBe('string');
    expect(typeof buildModelUpsertPayload({ ...base, authHeader: 'Bad Header!' })).toBe('string');
  });
});
