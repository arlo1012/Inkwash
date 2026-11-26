import type { ChatToolCallItem } from '@astryxdesign/core/Chat';
import type { ToolCallRecord } from '@deai-studio/core';

export const TOOL_LABELS: Record<ToolCallRecord['name'], string> = {
  get_article_state: '读取正文与段号',
  scan_article: '文章检测',
  patch_paragraphs: '按段局部改写',
  replace_article: '全篇结构改写',
  run_deai_rewrite: '整章去味',
  run_deai_patch: '局部精修',
};

export function mapToolStatus(status: ToolCallRecord['status']): ChatToolCallItem['status'] {
  switch (status) {
    case 'running':
    case 'awaiting_approval':
      return 'running';
    case 'succeeded':
      return 'complete';
    case 'failed':
    case 'rejected':
      return 'error';
    default:
      return 'pending';
  }
}
