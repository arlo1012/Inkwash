import { afterEach, describe, expect, it, vi } from 'vitest';
import { SlidingWindowLimiter } from './middleware.js';

describe('SlidingWindowLimiter cleanup', () => {
  afterEach(() => vi.restoreAllMocks());

  it('bounds full-map sweeps during a burst and preserves the per-key window', () => {
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const limiter = new SlidingWindowLimiter();
    // Only limiter.check runs while tracking iteration of the key map.
    const iterator = vi.spyOn(Map.prototype, Symbol.iterator);
    for (let index = 0; index < 5010; index++) {
      limiter.check(`client-${index}`, 1);
    }
    const sweepsDuringBurst = iterator.mock.calls.length;
    iterator.mockRestore();
    expect(sweepsDuringBurst).toBe(1);
    expect(limiter.check('client-0', 1).allowed).toBe(false);
    now += 60_000;
    expect(limiter.check('client-0', 1).allowed).toBe(true);
    expect(limiter.check('client-0', 1).allowed).toBe(false);
  });
});
