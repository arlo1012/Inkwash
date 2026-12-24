import { z } from 'zod';
import type { LlmToolSpec } from '../providers/types.js';
import {
  GetArticleStateArgsSchema,
  PatchParagraphsArgsSchema,
  ReplaceArticleArgsSchema,
  ReplaceSnippetsArgsSchema,
  RevertParagraphsArgsSchema,
  RunInkwashPatchArgsSchema,
  RunInkwashRewriteArgsSchema,
  ScanArticleArgsSchema,
} from '../schemas/agent.js';
import type { InkwashMode } from '../schemas/inkwash.js';

function schemaToParams(schema: z.ZodType): Record<string, unknown> {
  const raw = z.toJSONSchema(schema, { unrepresentable: 'any' }) as Record<string, unknown>;
  delete raw.$schema;
  return raw;
}

const TOOL_CATALOG: ReadonlyArray<{
  name: string;
  description: string;
  schema: z.ZodType;
  engineOnly?: boolean;
}> = [
  {
    name: 'get_article_state',
    description:
      '按段号、离散段列表或关键词检索读取正文（带 [P1]..[Pn] 编号）。超过 30 段的长章未传筛选参数时默认返回精简目录；支持 source="pre_engine" 按需检索改写前原稿核对事实。',
    schema: GetArticleStateArgsSchema,
  },
  {
    name: 'scan_article',
    description:
      '调用文章检测服务扫描当前工作稿，返回整段 AI 概率、265 字短窗热点、11 类段落病灶、problemSpots 与路由建议。',
    schema: ScanArticleArgsSchema,
  },
  {
    name: 'replace_snippets',
    description:
      '在指定段落内执行精确子串替换（oldText -> newText），其余字符与段落字节级原样保留；用于修复数字、时间、专名、极性、称谓、漏句与明显病句等局部硬伤，默认不主动用于文风润色或替引擎整句降 AI 味。',
    schema: ReplaceSnippetsArgsSchema,
  },
  {
    name: 'patch_paragraphs',
    description:
      '按段号定点改写指定非重叠段落区间，其余段落逐字保留并创建新 Git Commit；已达标绿段默认受保护（allowGreenRewrite=false）。',
    schema: PatchParagraphsArgsSchema,
  },
  {
    name: 'revert_paragraphs',
    description:
      '将指定段落从更优/改前祖先版本字节级一键复原，其余段落保持最新改动不变；用于撤销绿段退化。',
    schema: RevertParagraphsArgsSchema,
  },
  {
    name: 'replace_article',
    description:
      '全篇替换当前正文并创建新 Git Commit，仅用于 llm_trim_then_engine 大幅删减/重组结构时；常规局部修改优先用 patch_paragraphs。',
    schema: ReplaceArticleArgsSchema,
  },
  {
    name: 'run_inkwash_rewrite',
    description:
      '调用去味引擎执行「区段整洗（传 range，推荐 400–3000 字连续红区）」或「整章去味（省略 range）」，自动运行 Pass 1 + 滑窗 Pass 2 与保真差分雷达。',
    schema: RunInkwashRewriteArgsSchema,
    engineOnly: true,
  },
  {
    name: 'run_inkwash_patch',
    description:
      '调用局部精修服务并发洗味 1..12 个段落范围（其余绿段逐字不动），支持透传 sourceReference 锁死事实。严禁将事实写错的残稿直接送入。',
    schema: RunInkwashPatchArgsSchema,
    engineOnly: true,
  },
];

let cachedAll: LlmToolSpec[] | null = null;
let cachedLlmOnly: LlmToolSpec[] | null = null;

export function getAgentToolSpecs(inkwashMode: InkwashMode): LlmToolSpec[] {
  if (inkwashMode === 'llm-only') {
    cachedLlmOnly ??= TOOL_CATALOG.filter((t) => !t.engineOnly).map((t) => ({
      name: t.name,
      description: t.description,
      parameters: schemaToParams(t.schema),
    }));
    return cachedLlmOnly;
  }
  cachedAll ??= TOOL_CATALOG.map((t) => ({
    name: t.name,
    description: t.description,
    parameters: schemaToParams(t.schema),
  }));
  return cachedAll;
}
