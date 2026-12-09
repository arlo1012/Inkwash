/**
 * Clean Markdown -> plain-text (.txt) novel exporter shared across @inkwash/core,
 * @inkwash/cli, and future Web UI export controls.
 */

export interface ExportTxtOptions {
  /** Prepend two full-width spaces (`\u3000\u3000`) to body paragraphs (default: true). */
  indent?: boolean;
  /** Separate paragraphs with a blank line (default: true). */
  blankLineBetweenParagraphs?: boolean;
  /** Insert volume divider lines when exporting multi-volume chapters (default: true). */
  includeVolumeTitle?: boolean;
  /** Insert book title header when exporting multiple chapters (default: true). */
  includeBookHeader?: boolean;
  /** Optional book title for multi-chapter export header. */
  bookTitle?: string;
  /** Use Windows CRLF line endings instead of LF (default: false). */
  crlf?: boolean;
  /** Prepend UTF-8 BOM for legacy Windows/e-reader compatibility (default: false). */
  bom?: boolean;
}

export interface ExportChapterInput {
  content: string;
  /** Fallback title if the chapter markdown has no leading heading line. */
  fallbackTitle?: string;
  /** Optional volume label (e.g. "第一卷"). */
  volume?: string;
}

const CN_DIGITS: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

const CN_UNITS: Record<string, number> = {
  十: 10,
  百: 100,
  千: 1000,
  万: 10000,
};

/** Parse Arabic or Chinese numerals ("12", "十二", "一百零五") into an integer. */
export function parseChineseOrArabicNumber(raw: string): number | null {
  const s = (raw || '').trim();
  if (!s) return null;
  if (/^\d+$/.test(s)) return Number.parseInt(s, 10);

  let total = 0;
  let section = 0;
  let num = 0;
  let seen = false;
  for (const ch of s) {
    if (ch in CN_DIGITS) {
      num = CN_DIGITS[ch]!;
      seen = true;
    } else if (ch in CN_UNITS) {
      const unit = CN_UNITS[ch]!;
      seen = true;
      if (unit === 10000) {
        section = (section + num) * unit;
        total += section;
        section = 0;
        num = 0;
      } else {
        if (num === 0 && unit === 10 && section === 0) num = 1;
        section += num * unit;
        num = 0;
      }
    } else {
      return null;
    }
  }
  return seen ? total + section + num : null;
}

/** Extract numeric sort order from a volume directory name like "第一卷", "卷十二", "02_卷二". */
export function extractVolumeOrder(dirName: string): number | null {
  const name = (dirName || '').trim();
  const volMatch = /(?:第\s*([0-9零〇一二两三四五六七八九十百千万]+)\s*[卷部篇季册]|(?:卷|部|篇|vol(?:ume)?\.?)\s*([0-9零〇一二两三四五六七八九十百千万]+))/iu.exec(
    name,
  );
  if (volMatch) {
    const token = volMatch[1] ?? volMatch[2];
    if (token) return parseChineseOrArabicNumber(token);
  }
  const lead = /^(\d+)(?:[-_.\s]|$)/.exec(name);
  if (lead?.[1]) return Number.parseInt(lead[1], 10);
  return null;
}

function stripYamlFrontmatter(text: string): string {
  const normalized = (text || '').replace(/\r\n?/g, '\n');
  if (!normalized.startsWith('---\n')) return normalized;
  const lines = normalized.split('\n');
  for (let i = 1; i < lines.length; i += 1) {
    const trimmed = lines[i]!.trim();
    if (trimmed === '---' || trimmed === '...') {
      return lines.slice(i + 1).join('\n');
    }
  }
  return normalized;
}

function cleanInlineMarkdown(line: string): string {
  let out = line;
  // Strip HTML comments
  out = out.replace(/<!--[\s\S]*?-->/g, '');
  // Convert markdown links [label](url) -> label
  out = out.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
  // Strip bold/italic/strikethrough/inline code markers without touching Chinese brackets/quotes
  out = out.replace(/\*\*([^*\n]+)\*\*/g, '$1');
  out = out.replace(/__([^_\n]+)__/g, '$1');
  out = out.replace(/(?<!\*)\*([^*\n]+)\*(?!\*)/g, '$1');
  out = out.replace(/~~([^~\n]+)~~/g, '$1');
  out = out.replace(/`([^`\n]+)`/g, '$1');
  // Strip blockquote prefix
  out = out.replace(/^\s*>\s?/, '');
  return out;
}

const HEADING_LINE_RE = /^#{1,6}\s+(.+?)\s*#*$/;
const HR_LINE_RE = /^(?:[-*_]\s*){3,}$/;
const CHAPTER_TITLE_PLAIN_RE = /^第\s*[0-9零〇一二两三四五六七八九十百千万]+\s*[章节回话集]/;

/**
 * Convert a single Markdown chapter into clean plain text suitable for e-readers and publishing platforms.
 */
export function formatChapterToNovelTxt(
  markdown: string,
  options?: Pick<ExportTxtOptions, 'indent' | 'blankLineBetweenParagraphs'> & {
    fallbackTitle?: string;
  },
): { title: string | null; paragraphs: string[]; text: string; chars: number } {
  const indent = options?.indent ?? true;
  const blankLine = options?.blankLineBetweenParagraphs ?? true;
  const stripped = stripYamlFrontmatter(markdown).replace(/<!--[\s\S]*?-->/g, '');

  let title: string | null = null;
  const paragraphs: string[] = [];
  let inCodeFence = false;

  for (const rawLine of stripped.split('\n')) {
    const trimmed = rawLine.trim();
    if (/^(`{3,}|~{3,})/.test(trimmed)) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence) continue;
    if (!trimmed) continue;
    if (HR_LINE_RE.test(trimmed)) continue;

    const headingMatch = HEADING_LINE_RE.exec(trimmed);
    if (headingMatch) {
      const cleanedHeading = cleanInlineMarkdown(headingMatch[1]!.trim()).trim();
      if (cleanedHeading) {
        if (title === null && paragraphs.length === 0) {
          title = cleanedHeading;
        } else {
          paragraphs.push(cleanedHeading);
        }
      }
      continue;
    }

    const cleaned = cleanInlineMarkdown(trimmed).replace(/^[\u3000 \t]+/, '').trim();
    if (!cleaned) continue;

    if (title === null && paragraphs.length === 0 && CHAPTER_TITLE_PLAIN_RE.test(cleaned)) {
      title = cleaned;
      continue;
    }
    paragraphs.push(cleaned);
  }

  if (title === null && options?.fallbackTitle?.trim()) {
    title = options.fallbackTitle.trim();
  }

  const paraSep = blankLine ? '\n\n' : '\n';
  const formattedParas = paragraphs.map((p) => (indent ? `\u3000\u3000${p}` : p));
  const body = formattedParas.join(paraSep);
  const text = title ? (body ? `${title}\n\n${body}` : title) : body;
  const chars = text.replace(/\s+/gu, '').length;
  return { title, paragraphs, text, chars };
}

/**
 * Assemble one or more chapters into a complete, reader-ready `.txt` novel string.
 */
export function exportChaptersToNovelTxt(
  chapters: readonly ExportChapterInput[],
  options?: ExportTxtOptions,
): { text: string; chapterCount: number; totalChars: number } {
  const indent = options?.indent ?? true;
  const blankLine = options?.blankLineBetweenParagraphs ?? true;
  const includeVolumeTitle = options?.includeVolumeTitle ?? true;
  const includeBookHeader = options?.includeBookHeader ?? chapters.length > 1;
  const useCrlf = options?.crlf ?? false;
  const useBom = options?.bom ?? false;

  const sections: string[] = [];
  if (includeBookHeader && options?.bookTitle?.trim()) {
    sections.push(`《${options.bookTitle.trim()}》`);
  }

  let currentVolume: string | null = null;
  let totalChars = 0;

  for (const ch of chapters) {
    const vol = ch.volume?.trim() || null;
    if (includeVolumeTitle && vol && vol !== currentVolume) {
      currentVolume = vol;
      sections.push(vol);
    }
    const formatted = formatChapterToNovelTxt(ch.content, {
      indent,
      blankLineBetweenParagraphs: blankLine,
      fallbackTitle: ch.fallbackTitle,
    });
    if (formatted.text) {
      sections.push(formatted.text);
      totalChars += formatted.chars;
    }
  }

  let output = sections.join('\n\n\n');
  if (output && !output.endsWith('\n')) output += '\n';
  if (useCrlf) output = output.replace(/\n/g, '\r\n');
  if (useBom) output = `\uFEFF${output}`;

  return { text: output, chapterCount: chapters.length, totalChars };
}
