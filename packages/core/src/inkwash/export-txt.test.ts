import { describe, expect, it } from 'vitest';
import {
  exportChaptersToNovelTxt,
  extractVolumeOrder,
  formatChapterToNovelTxt,
  parseChineseOrArabicNumber,
} from './export-txt.js';

describe('export-txt', () => {
  it('parses Chinese and Arabic numerals and volume orders accurately', () => {
    expect(parseChineseOrArabicNumber('一')).toBe(1);
    expect(parseChineseOrArabicNumber('十')).toBe(10);
    expect(parseChineseOrArabicNumber('十二')).toBe(12);
    expect(parseChineseOrArabicNumber('二十三')).toBe(23);
    expect(parseChineseOrArabicNumber('一百零五')).toBe(105);
    expect(extractVolumeOrder('第一卷')).toBe(1);
    expect(extractVolumeOrder('第十卷')).toBe(10);
    expect(extractVolumeOrder('卷十二')).toBe(12);
  });

  it('strips frontmatter/markdown noise while preserving novel brackets and adding full-width indent', () => {
    const md = [
      '---',
      'summary: test',
      '---',
      '',
      '# 第 6 章 天天看天气预报的人',
      '',
      '6月中旬的**汐城**，很热。【地点：海角旧气象站】',
      '',
      '---',
      '',
      '“怕湿。”',
    ].join('\n');

    const res = formatChapterToNovelTxt(md);
    expect(res.title).toBe('第 6 章 天天看天气预报的人');
    expect(res.text).toBe(
      '第 6 章 天天看天气预报的人\n\n\u3000\u30006月中旬的汐城，很热。【地点：海角旧气象站】\n\n\u3000\u3000“怕湿。”',
    );
  });

  it('assembles multi-volume chapters with book header, volume dividers, and CRLF/BOM options', () => {
    const out = exportChaptersToNovelTxt(
      [
        { volume: '第一卷', content: '# 第 1 章 开篇\n\n正文一。' },
        { volume: '第二卷', content: '# 第 2 章 续篇\n\n正文二。' },
      ],
      { bookTitle: '晴雨集', crlf: true, bom: true },
    );
    expect(out.chapterCount).toBe(2);
    expect(out.text.startsWith('\uFEFF《晴雨集》\r\n\r\n\r\n第一卷\r\n\r\n\r\n第 1 章 开篇')).toBe(true);
    expect(out.text).toContain('\r\n\r\n\u3000\u3000正文一。');
    expect(out.text).toContain('第二卷\r\n\r\n\r\n第 2 章 续篇');
  });
});
