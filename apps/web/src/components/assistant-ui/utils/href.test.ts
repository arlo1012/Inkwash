import { describe, expect, it } from 'vitest';
import { canPreload, hostOf, safeHref } from './href';

describe('href security helpers (SEC-07)', () => {
  describe('safeHref', () => {
    it('rejects protocol-relative URLs and backslash host escapes', () => {
      expect(safeHref('//evil.example/steal')).toBeUndefined();
      expect(safeHref('   //evil.example/steal')).toBeUndefined();
      expect(safeHref('/\\evil.example/steal')).toBeUndefined();
    });

    it('rejects dangerous schemes', () => {
      expect(safeHref('javascript:alert(1)')).toBeUndefined();
      expect(safeHref('JAVASCRIPT:alert(1)')).toBeUndefined();
      expect(safeHref('data:text/html,<script>alert(1)</script>')).toBeUndefined();
      expect(safeHref('vbscript:msgbox(1)')).toBeUndefined();
    });

    it('allows safe http(s), mailto, and genuine relative paths', () => {
      expect(safeHref('https://example.com/docs?x=1')).toBe('https://example.com/docs?x=1');
      expect(safeHref('http://127.0.0.1:8080/v1')).toBe('http://127.0.0.1:8080/v1');
      expect(safeHref('mailto:support@example.com')).toBe('mailto:support@example.com');
      expect(safeHref('/docs/guide')).toBe('/docs/guide');
      expect(safeHref('#section-2')).toBe('#section-2');
      expect(safeHref('?tab=diff')).toBe('?tab=diff');
      expect(safeHref('./chapter1.md')).toBe('./chapter1.md');
      expect(safeHref('../notes.md')).toBe('../notes.md');
    });
  });

  describe('canPreload', () => {
    it('blocks remote http(s) and protocol-relative images when allowlist is empty', () => {
      expect(canPreload('https://attacker.example/exfil?secret=abc', [])).toBe(false);
      expect(canPreload('http://attacker.example/pixel.gif', [])).toBe(false);
      expect(canPreload('//attacker.example/pixel.gif', [])).toBe(false);
      expect(canPreload('/\\attacker.example/pixel.gif', [])).toBe(false);
    });

    it('allows data:image, blob:, and same-origin relative assets', () => {
      expect(canPreload('data:image/png;base64,iVBORw0KGgo=', [])).toBe(true);
      expect(canPreload('blob:https://example.com/1234', [])).toBe(true);
      expect(canPreload('/assets/banner.png', [])).toBe(true);
    });
  });

  describe('hostOf', () => {
    it('extracts clean hostname and returns undefined for protocol-relative URLs', () => {
      expect(hostOf('https://www.example.com/a/b')).toBe('example.com');
      expect(hostOf('//evil.example/a')).toBeUndefined();
    });
  });
});
