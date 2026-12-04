import { useCallback, useState, type CSSProperties } from 'react';

export type ReaderFont = 'serif' | 'sans' | 'kai';
export type ReaderTheme = 'paper' | 'white' | 'green' | 'sepia' | 'night';
/** auto: full balloons when there is room, otherwise compact markers. */
export type ReaderMarginMode = 'auto' | 'full' | 'compact';
export type ReaderHeatMode = 'all' | 'active' | 'off';

export interface ReaderSettings {
  font: ReaderFont;
  fontSize: number; // px
  lineHeight: number; // unitless
  paragraphGap: number; // em
  indent: boolean; // 2em first-line indent
  contentWidth: number; // percentage (50–100)
  theme: ReaderTheme;
  showNumbers: boolean;
  autoFormatText: boolean; // auto-add formatted version on paste or opening project text
  heat: ReaderHeatMode;
  margin: ReaderMarginMode;
}

export const DEFAULT_READER_SETTINGS: ReaderSettings = {
  font: 'serif',
  fontSize: 17,
  lineHeight: 1.9,
  paragraphGap: 0.7,
  indent: true,
  contentWidth: 100,
  theme: 'paper',
  showNumbers: true,
  autoFormatText: true,
  heat: 'active',
  margin: 'auto',
};

const STORAGE_KEY = 'inkwash:reader-settings:v1';

export const READER_FONT_STACKS: Record<ReaderFont, string> = {
  serif:
    '"Noto Serif SC", "Source Han Serif SC", "Songti SC", "STSong", "SimSun", "Noto Serif CJK SC", serif',
  sans: '"PingFang SC", "Noto Sans SC", "Source Han Sans SC", "Microsoft YaHei", "Noto Sans CJK SC", system-ui, sans-serif',
  kai: '"LXGW WenKai", "LXGW WenKai Screen", "Kaiti SC", "STKaiti", "KaiTi", "AR PL UKai CN", serif',
};

export const READER_FONT_LABELS: Record<ReaderFont, string> = {
  serif: '宋体',
  sans: '黑体',
  kai: '楷体',
};

export const READER_THEME_LABELS: Record<ReaderTheme, string> = {
  paper: '素纸',
  white: '纯白',
  green: '护眼',
  sepia: '羊皮',
  night: '夜间',
};

function clamp(n: unknown, lo: number, hi: number, fallback: number): number {
  return typeof n === 'number' && Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
}

function pick<T extends string>(v: unknown, allowed: readonly T[], fallback: T): T {
  return typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : fallback;
}

export function normalizeReaderSettings(raw: unknown): ReaderSettings {
  const d = DEFAULT_READER_SETTINGS;
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    font: pick(r.font, ['serif', 'sans', 'kai'] as const, d.font),
    fontSize: clamp(r.fontSize, 13, 28, d.fontSize),
    lineHeight: clamp(r.lineHeight, 1.4, 2.6, d.lineHeight),
    paragraphGap: clamp(r.paragraphGap, 0, 2, d.paragraphGap),
    indent: typeof r.indent === 'boolean' ? r.indent : d.indent,
    contentWidth: clamp(
      typeof r.contentWidth === 'number' && r.contentWidth > 100 ? d.contentWidth : r.contentWidth,
      50,
      100,
      d.contentWidth,
    ),
    theme: pick(r.theme, ['paper', 'white', 'green', 'sepia', 'night'] as const, d.theme),
    showNumbers: typeof r.showNumbers === 'boolean' ? r.showNumbers : d.showNumbers,
    autoFormatText: typeof r.autoFormatText === 'boolean' ? r.autoFormatText : d.autoFormatText,
    heat: pick(r.heat, ['all', 'active', 'off'] as const, d.heat),
    margin: pick(
      r.margin === 'show' ? 'full' : r.margin === 'hide' ? 'compact' : r.margin,
      ['auto', 'full', 'compact'] as const,
      d.margin,
    ),
  };
}

export function loadReaderSettings(): ReaderSettings {
  try {
    let raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      raw = window.localStorage.getItem('deai-studio:reader-settings:v1');
      if (raw) window.localStorage.setItem(STORAGE_KEY, raw);
    }
    return normalizeReaderSettings(raw ? JSON.parse(raw) : null);
  } catch {
    return DEFAULT_READER_SETTINGS;
  }
}

export function useReaderSettings() {
  const [settings, setSettings] = useState<ReaderSettings>(loadReaderSettings);

  const update = useCallback((patch: Partial<ReaderSettings>) => {
    setSettings((prev) => {
      const next = normalizeReaderSettings({ ...prev, ...patch });
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore quota / private mode
      }
      return next;
    });
  }, []);

  const reset = useCallback(() => update(DEFAULT_READER_SETTINGS), [update]);

  return { settings, update, reset };
}

/** CSS custom properties consumed by `.inkwash-reader-*` styles. */
export function readerCssVars(s: ReaderSettings): CSSProperties {
  return {
    '--reader-font': READER_FONT_STACKS[s.font],
    '--reader-size': `${s.fontSize}px`,
    '--reader-lh': String(s.lineHeight),
    '--reader-gap': `${s.paragraphGap}em`,
    '--reader-indent': s.indent ? '2em' : '0',
    '--reader-width': `${s.contentWidth}%`,
    '--reader-width-ratio': String(s.contentWidth / 100),
  } as CSSProperties;
}
