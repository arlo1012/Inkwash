import type { ToolCallRecord } from '@inkwash/core';

export const TOOL_LABELS: Record<ToolCallRecord['name'], string> = {
  get_article_state: '读取正文与段号',
  scan_article: '文章检测',
  replace_snippets: '局部精准替换',
  patch_paragraphs: '按段局部改写',
  revert_paragraphs: '按段复原历史版本',
  replace_article: '全篇结构改写',
  run_inkwash_rewrite: '整章精修',
  run_inkwash_patch: '定点精修',
};
