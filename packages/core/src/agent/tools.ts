import type { LlmToolSpec } from '../providers/types.js';
import type { InkwashMode } from '../schemas/inkwash.js';

export function getAgentToolSpecs(inkwashMode: InkwashMode): LlmToolSpec[] {
  const baseTools: LlmToolSpec[] = [
    {
      name: 'get_article_state',
      description:
        '按 1-based 段号范围读取当前工作稿正文（带 [P1]..[Pn] 编号）及当前体检摘要。建议优先按需读取问题段落及前后 2 段上下文以节省 Token。',
      parameters: {
        type: 'object',
        properties: {
          fromParagraph: {
            type: 'integer',
            minimum: 1,
            description: '起始段号（1-based，省略则从第 1 段开始）',
          },
          toParagraph: {
            type: 'integer',
            minimum: 1,
            description: '结束段号（1-based，省略则读至末尾）',
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'scan_article',
      description:
        '调用文章检测服务扫描当前工作稿，返回整段 AI 概率、265 字短窗热点、11 类段落病灶、problemSpots 与按当前模式/档位算出的路由建议。',
      parameters: {
        type: 'object',
        properties: {
          attempt: {
            type: 'integer',
            minimum: 0,
            maximum: 10,
            description: '当前自改复扫轮次（首次体检为 0，自改 1 轮后传 1，以此类推）',
          },
          includeParagraphs: {
            type: 'boolean',
            description: '是否开启 11 类段落病灶定位（建议 true）',
          },
          reason: {
            type: 'string',
            description: '本次体检说明',
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'patch_paragraphs',
      description:
        '按段号定点改写指定的一个或多个非重叠段落区间，其余未提及段落逐字物理保留不变，并自动创建一个新的 Git Commit。',
      parameters: {
        type: 'object',
        required: ['patches', 'summary'],
        properties: {
          patches: {
            type: 'array',
            minItems: 1,
            maxItems: 30,
            items: {
              type: 'object',
              required: ['from', 'newText'],
              properties: {
                from: { type: 'integer', minimum: 1, description: '起始段号 (1-based)' },
                to: { type: 'integer', minimum: 1, description: '结束段号（单段可省略）' },
                newText: {
                  type: 'string',
                  description: '替换后的完整中文段落文本（不要带 [Pn] 编号前缀）',
                },
              },
              additionalProperties: false,
            },
          },
          summary: { type: 'string', description: '简明 Git Commit 修改说明' },
          kind: {
            type: 'string',
            enum: ['self-fix', 'verify-fix', 'trim'],
            description:
              '修改性质：self-fix(按问题点自改) / verify-fix(保真硬伤修复) / trim(结构减法)',
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'replace_article',
      description:
        '全篇替换当前正文并创建新 Git Commit，仅用于 llm_trim_then_engine 大幅删减/重组结构时；常规局部修改必须优先使用 patch_paragraphs。',
      parameters: {
        type: 'object',
        required: ['content', 'summary'],
        properties: {
          content: { type: 'string', description: '完整替换后的正文（不要带 [Pn] 前缀）' },
          summary: { type: 'string', description: '简明 Git Commit 说明' },
          kind: {
            type: 'string',
            enum: ['trim', 'self-fix', 'verify-fix'],
          },
        },
        additionalProperties: false,
      },
    },
  ];

  if (inkwashMode !== 'llm-only') {
    baseTools.push(
      {
        name: 'run_inkwash_rewrite',
        description:
          '调用去味引擎执行整章去 AI 味与局部精修，自动执行本地退化/无效/保真差分雷达验收，通过后创建新版本并记录保真告警与残余热点。',
        parameters: {
          type: 'object',
          properties: {
            force: {
              type: 'boolean',
              description: '是否跳过前置阈值门控强制改写（默认 false）',
            },
            reason: { type: 'string', description: '触发整章去味的原因说明' },
          },
          additionalProperties: false,
        },
      },
      {
        name: 'run_inkwash_patch',
        description:
          '调用局部精修服务并发改写 1..12 个孤立高 AI 味段落范围（其余绿段逐字不动），创建新版本并返回保真差分雷达结果。',
        parameters: {
          type: 'object',
          required: ['segments'],
          properties: {
            segments: {
              type: 'array',
              minItems: 1,
              maxItems: 12,
              items: {
                type: 'object',
                required: ['from'],
                properties: {
                  from: { type: 'integer', minimum: 1 },
                  to: { type: 'integer', minimum: 1 },
                },
                additionalProperties: false,
              },
              description: '需要并行补刀的非重叠段落范围列表',
            },
            aggressive: {
              type: 'boolean',
              description: '是否启用强骨架打散（默认 true）',
            },
            bestOf: {
              type: 'integer',
              minimum: 1,
              maximum: 4,
              description: '并行候选择优数 (1..4)',
            },
            reason: { type: 'string', description: '补刀原因说明' },
          },
          additionalProperties: false,
        },
      },
    );
  }

  return baseTools;
}
