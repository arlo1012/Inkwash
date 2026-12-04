import type { LlmToolSpec } from '../providers/types.js';
import type { InkwashMode } from '../schemas/inkwash.js';

export function getAgentToolSpecs(inkwashMode: InkwashMode): LlmToolSpec[] {
  const baseTools: LlmToolSpec[] = [
    {
      name: 'get_article_state',
      description:
        '按段号、离散段列表或关键词检索读取正文（带 [P1]..[Pn] 编号）。超过 30 段的长章在未传筛选参数时默认只返回精简目录（段号+红绿分+首14字）以节省 Token；支持 source="pre_engine" 按需检索改写前原稿核对事实，无需通读全文。',
      parameters: {
        type: 'object',
        properties: {
          fromParagraph: {
            type: 'integer',
            minimum: 1,
            description: '连续区间起始段号（1-based）',
          },
          toParagraph: {
            type: 'integer',
            minimum: 1,
            description: '连续区间结束段号（1-based）',
          },
          paragraphs: {
            type: 'array',
            minItems: 1,
            maxItems: 30,
            items: { type: 'integer', minimum: 1 },
            description: '离散 1-based 段号列表（如 [12, 39, 55]），适合一次精准查看多处告警段',
          },
          queries: {
            type: 'array',
            minItems: 1,
            maxItems: 8,
            items: { type: 'string', minLength: 1, maxLength: 80 },
            description: '按关键词/短语检索命中段落（配合 contextParagraphs 自动带出上下文）',
          },
          contextParagraphs: {
            type: 'integer',
            minimum: 0,
            maximum: 2,
            description:
              '搭配 queries 或 paragraphs 使用：每处命中前后额外带出的邻段数（0..2，queries 默认 1）',
          },
          source: {
            type: 'string',
            enum: ['current', 'pre_engine'],
            description:
              '读取来源：默认 current（当前工作稿）；传 pre_engine 可按关键词/段号核对最近一次引擎改写前的原稿事实',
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
      name: 'replace_snippets',
      description:
        '在指定段落内执行精确子串替换（oldText -> newText），未提及字符与其余段落字节级原样保留。最适合引擎改写后的客观硬伤局部修复（改数字、时间、金额、专名、称谓、肯定否定极性、说话人归属、删去杜撰词句等），不设死板字数限制，避免整段重写重新引入 AI 味。',
      parameters: {
        type: 'object',
        required: ['edits', 'summary'],
        properties: {
          edits: {
            type: 'array',
            minItems: 1,
            maxItems: 40,
            items: {
              type: 'object',
              required: ['paragraph', 'oldText', 'newText'],
              properties: {
                paragraph: { type: 'integer', minimum: 1, description: '目标段号 (1-based)' },
                oldText: {
                  type: 'string',
                  minLength: 1,
                  description:
                    '当前段落中必须精确且唯一命中的原文片段（如短词在段内多次出现，请带前后 2-6 字上下文确保唯一）',
                },
                newText: {
                  type: 'string',
                  description: '替换后的文本片段；若要删除杜撰词句可传空字符串',
                },
              },
              additionalProperties: false,
            },
          },
          summary: { type: 'string', description: '简明 Git Commit 修改说明' },
          kind: {
            type: 'string',
            enum: ['verify-fix', 'self-fix', 'trim'],
            description:
              '修改性质：默认 verify-fix(保真硬伤修复) / self-fix(按问题点自改) / trim(局部删减)',
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'patch_paragraphs',
      description:
        '按段号定点改写指定的一个或多个非重叠段落区间，其余未提及段落逐字物理保留不变，并自动创建一个新的 Git Commit。仅需改动极少数词句（数字/专名/极性/错词）时请优先使用 replace_snippets；需要补全整句缺失事件、纠正因果颠倒或大改 1-3 个问题段时使用本工具。',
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
          allowGreenRewrite: {
            type: 'boolean',
            description:
              '默认 false（对 aiProb < 0.20 的已过检绿段默认拦截整段覆写，强制改用 replace_snippets 最小修词）；仅当该绿段确属整句情节缺失或因果崩坏不得不整段重写时显式设为 true，改后须复扫并在退化时立即复原或单段调用 run_inkwash_patch 洗回绿段。',
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'revert_paragraphs',
      description:
        '将指定的一个或多个段落从历史版本字节级一键复原（默认自动回退到最近一个更优/改前的祖先版本，或通过 targetRevisionId 精确指定），其余段落保持最新改动不变。当改后复扫发现某段从绿段退化为高 AI 味红段（如 0.01→1.00）时，应立刻调用本工具撤销过度改写，再改用 replace_snippets 仅替换出错词句。',
      parameters: {
        type: 'object',
        required: ['paragraphs', 'summary'],
        properties: {
          paragraphs: {
            type: 'array',
            minItems: 1,
            maxItems: 30,
            items: { type: 'integer', minimum: 1 },
            description: '需要复原的当前正文 1-based 段号列表',
          },
          targetRevisionId: {
            type: 'string',
            description:
              '可选：要恢复自的历史版本 ID（如告警给出的基准版本 ID）；省略则自动回退到最近更优/改前祖先版本',
          },
          summary: { type: 'string', description: '简明复原原因说明' },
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
          '调用去味引擎执行「区段整洗（传 range，推荐 400–3000 字连续红区，其余绿段逐字不动）」或「整章去味（省略 range）」，自动运行 Pass 1 + 多轮滑窗 Pass 2 与本地保真差分雷达；若降幅未达预期将保存至候选分支供作者对比而不覆盖当前工作稿。',
        parameters: {
          type: 'object',
          properties: {
            range: {
              type: 'object',
              required: ['from'],
              properties: {
                from: { type: 'integer', minimum: 1, description: '区段整洗起始段号（1-based）' },
                to: { type: 'integer', minimum: 1, description: '区段整洗结束段号（1-based）' },
              },
              additionalProperties: false,
              description:
                '可选：指定连续段落区间执行「区段整洗」（约 400–3000 字，走完整两阶段滑窗且不触碰区间外绿段，选区内同样可用）；省略则执行整章精修（单轮最多 1 次）。',
            },
            force: {
              type: 'boolean',
              description: '是否跳过前置阈值门控强制改写（默认 false）',
            },
            reason: { type: 'string', description: '触发去味的原因说明' },
          },
          additionalProperties: false,
        },
      },
      {
        name: 'run_inkwash_patch',
        description:
          '调用局部精修服务并发洗味 1..12 个段落范围（其余绿段逐字不动），创建新版本并返回保真差分雷达结果。既可用于孤立红窗补刀，也可在助手把中/大事实硬伤彻底修对后，仅针对这 1..3 个刚修过事实的段号执行 1 轮定点洗味（自动透传 source_reference 锁死事实）。严禁把事实本身仍写错的残稿直接送进来指望引擎改对事实。',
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
                  sourceReference: {
                    type: 'string',
                    maxLength: 4000,
                    description:
                      '可选：该段事实 100% 正确的保真真值参考（若当前版本刚由助手修对事实，省略时系统也会自动以当前工作段作为 source_reference 锁死专名/时间/金额/极性）',
                  },
                  repairNotes: {
                    type: 'string',
                    maxLength: 800,
                    description:
                      '可选：补充保真要点提示（仅用于强化防丢失，不可替代先由助手把输入段落事实改对）',
                  },
                },
                additionalProperties: false,
              },
              description:
                '需要并行精修/洗味的非重叠段落范围列表（中/大硬伤洗味仅限刚修过事实的 1..3 段）',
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
