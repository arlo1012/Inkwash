import { describe, expect, it } from 'vitest';
import { GatewayApiError } from '../infra/api/http';
import { isAbortError } from './async';
import {
  formatCompactTime,
  formatDuration,
  formatTime,
  OPERATION_LABELS,
  splitList,
} from './format';

describe('shared/format', () => {
  it('formats timestamps with fallback for empty or invalid input', () => {
    expect(formatTime(null)).toBe('—');
    expect(formatTime(undefined, '暂无')).toBe('暂无');
    expect(formatTime('not-a-date')).toBe('not-a-date');
    expect(formatTime('2026-03-15T08:05:00.000Z')).toMatch(/2026/);
  });

  it('formats compact MM-DD HH:mm timestamps', () => {
    expect(formatCompactTime('bad')).toBe('');
    expect(formatCompactTime('2026-03-15T08:05:00.000Z')).toMatch(/^\d{2}-\d{2} \d{2}:\d{2}$/);
  });

  it('formats durations in ms or seconds', () => {
    expect(formatDuration(null)).toBe('—');
    expect(formatDuration(-1)).toBe('—');
    expect(formatDuration(450)).toBe('450ms');
    expect(formatDuration(1250)).toBe('1.3s');
  });

  it('splits comma/newline separated lists cleanly', () => {
    expect(splitList('a, b\n c ,\n\n d ')).toEqual(['a', 'b', 'c', 'd']);
    expect(splitList('   ')).toEqual([]);
  });

  it('exposes Chinese operation labels', () => {
    expect(OPERATION_LABELS.scan).toBe('全文检测');
    expect(OPERATION_LABELS.rewrite).toBe('整章改写');
  });
});

describe('shared/async', () => {
  it('detects GatewayApiError ABORTED and DOMException AbortError', () => {
    expect(isAbortError(new GatewayApiError('aborted', 499, 'ABORTED'))).toBe(true);
    expect(isAbortError(new GatewayApiError('server', 500, 'INTERNAL'))).toBe(false);
    expect(isAbortError(new DOMException('aborted', 'AbortError'))).toBe(true);
    expect(isAbortError(new Error('other'))).toBe(false);
  });
});
