import { beforeEach, describe, expect, it } from 'vitest';
import { getSwrCache, hasSwrCache, invalidateSwrCache, setSwrCache } from './swrCache';

describe('shared/swrCache', () => {
  beforeEach(() => {
    invalidateSwrCache();
  });

  it('stores and retrieves typed entries synchronously', () => {
    expect(hasSwrCache('admin:overview')).toBe(false);
    expect(getSwrCache('admin:overview')).toBeUndefined();

    setSwrCache('admin:overview', { users: 12 });
    expect(hasSwrCache('admin:overview')).toBe(true);
    expect(getSwrCache<{ users: number }>('admin:overview')).toEqual({ users: 12 });
  });

  it('invalidates by prefix or clears all entries', () => {
    setSwrCache('account:overview', { balance: 100 });
    setSwrCache('account:ledger:p1', { items: [] });
    setSwrCache('admin:models', { items: [] });

    invalidateSwrCache('account:');
    expect(hasSwrCache('account:overview')).toBe(false);
    expect(hasSwrCache('account:ledger:p1')).toBe(false);
    expect(hasSwrCache('admin:models')).toBe(true);

    invalidateSwrCache();
    expect(hasSwrCache('admin:models')).toBe(false);
  });
});
