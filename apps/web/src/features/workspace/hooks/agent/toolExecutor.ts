import type { AgentToolExecutor } from '@inkwash/core';
import { createRunInkwashPatchTool, createRunInkwashRewriteTool } from './engineTools';
import { createPatchParagraphsTool } from './patchTools';
import { createGetArticleStateTool, createScanArticleTool } from './readScanTools';
import { createReplaceArticleTool, createRevertParagraphsTool } from './revertAndReplaceTools';
import { createReplaceSnippetsTool } from './snippetTools';
import type { AgentToolRuntime } from './types';

export function createAgentToolExecutor(rt: AgentToolRuntime): AgentToolExecutor {
  return {
    get_article_state: createGetArticleStateTool(rt),
    scan_article: createScanArticleTool(rt),
    patch_paragraphs: createPatchParagraphsTool(rt),
    replace_snippets: createReplaceSnippetsTool(rt),
    revert_paragraphs: createRevertParagraphsTool(rt),
    replace_article: createReplaceArticleTool(rt),
    run_inkwash_rewrite: createRunInkwashRewriteTool(rt),
    run_inkwash_patch: createRunInkwashPatchTool(rt),
  };
}
