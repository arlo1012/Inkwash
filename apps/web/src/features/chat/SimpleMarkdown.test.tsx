import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SimpleMarkdown } from './SimpleMarkdown';

describe('SimpleMarkdown', () => {
  it('renders headings, bold, inline code, lists, and GFM tables without hanging', () => {
    const sample = [
      '## 执行汇报（第 2 轮 · 已达标）',
      '',
      '**整章精修（第三阶）结果**',
      '- 整段异味指数：1.0000 → **0.0005**',
      '- 265 字短窗过检率：0% → **85.7%**（最高窗 0.9951 → 0.2054）',
      '- 达标判定：✅ 已达标，路由 `keep`',
      '',
      '**保真核对与硬伤定点修复（3 处，均对照 `pre_engine` 原稿）**',
      '| 段 | 问题类型 | 处理 |',
      '|---|---|---|',
      '| P58 | 律师台词**条件关系反转** | 改回原文 |',
      '| P74 | **语义反转** | 恢复原句 |',
      '',
      '# ',
      '**nested `code` inside bold** and ~~strike~~ and *italic* and [link](https://example.com)',
    ].join('\n');

    const html = renderToStaticMarkup(<SimpleMarkdown text={sample} />);
    expect(html).toContain('<h2 class="iw-md-h iw-md-h2">执行汇报（第 2 轮 · 已达标）</h2>');
    expect(html).toContain('<strong>0.0005</strong>');
    expect(html).toContain('<code class="iw-md-code">keep</code>');
    expect(html).toContain('<table class="iw-md-table">');
    expect(html).toContain('<strong>条件关系反转</strong>');
    expect(html).toContain('<code class="iw-md-code">code</code>');
    expect(html).toContain('<a href="https://example.com"');
  });
});
