export interface DiffSegment {
  type: 'equal' | 'del' | 'ins';
  text: string;
}

export interface LandingDiffExample {
  id: string;
  genre: string;
  title: string;
  chapterHint: string;
  beforeAiScore: number;
  afterAiScore: number;
  fidelityPct: number;
  removedPatterns: string[];
  preservedFacts: string[];
  editorialNote: string;
  beforeParagraphs: string[];
  afterParagraphs: string[];
  inlineParagraphs: DiffSegment[][];
}

export interface EngineStageInfo {
  step: string;
  title: string;
  subtitle: string;
  description: string;
  highlights: string[];
}

export interface ArchitectureModuleInfo {
  name: string;
  packageName: string;
  role: string;
  detail: string;
}

export interface AccessModeInfo {
  id: 'web' | 'cli' | 'docker';
  label: string;
  title: string;
  description: string;
  code: string;
}

export const LANDING_DIFF_EXAMPLES: readonly [LandingDiffExample, ...LandingDiffExample[]] = [
  {
    id: 'cyber',
    genre: '都市奇幻',
    title: '九环雨夜 · 急单接驳与悬赏突变',
    chapterHint: '长篇正文章节 · 节选',
    beforeAiScore: 0.96,
    afterAiScore: 0.04,
    fidelityPct: 98.2,
    removedPatterns: ['空气中弥漫着压抑', '毫无征兆地震动', '眼神中闪过一丝复杂', '孤立拟声行'],
    preservedFacts: ['4800 银盾', '中午 12 点', '三号高架桥', '编号 XII-07', '十万银盾'],
    editorialNote:
      '拆散连串长定语与逐拍播报句式，清掉“毫无征兆”“弥漫压抑”等书面过渡语，同时完整锁定欠费金额、截止时间、桥墩位置与铭牌编号。',
    beforeParagraphs: [
      '雨幕笼罩着三号高架桥，空气中仿佛弥漫着某种难以言说的压抑感。陆维心里很清楚，中午 12 点前若交不上 4800 银盾居住费，他就会被赶出防卫圈。',
      '就在他掀开桥墩下黑色裹尸袋的一刻，口袋里的终端毫无征兆地震动起来。他眼神中闪过一丝复杂，低头看见少女领口的铭牌——编号 XII-07，而屏幕上原本五千的急单，已变成十万银盾的悬赏令。',
    ],
    afterParagraphs: [
      '三号高架桥底下全是雨腥味。离中午 12 点只剩四个钟头，陆维兜里还差 4800 银盾居住费，凑不齐就得卷铺盖滚出防卫圈。',
      '他拿撬棍挑开桥墩阴影里的黑裹尸袋，裤兜里的终端猛地嗡了一声。低头一看，少女领口别着一枚「编号 XII-07」的金属牌；手机屏幕上，原本五千银盾的急单已经被后台顶掉，换成了明晃晃的十万银盾悬赏令。',
    ],
    inlineParagraphs: [
      [
        { type: 'del', text: '雨幕笼罩着三号高架桥，空气中仿佛弥漫着某种难以言说的压抑感。陆维心里很清楚，' },
        { type: 'ins', text: '三号高架桥底下全是雨腥味。离' },
        { type: 'equal', text: '中午 12 点' },
        { type: 'del', text: '前若交不上' },
        { type: 'ins', text: '只剩四个钟头，陆维兜里还差' },
        { type: 'equal', text: ' 4800 银盾居住费，' },
        { type: 'del', text: '他就会被赶出防卫圈。' },
        { type: 'ins', text: '凑不齐就得卷铺盖滚出防卫圈。' },
      ],
      [
        { type: 'del', text: '就在他掀开桥墩下黑色裹尸袋的一刻，口袋里的终端毫无征兆地震动起来。他眼神中闪过一丝复杂，低头看见少女领口的铭牌——' },
        { type: 'ins', text: '他拿撬棍挑开桥墩阴影里的黑裹尸袋，裤兜里的终端猛地嗡了一声。低头一看，少女领口别着一枚「' },
        { type: 'equal', text: '编号 XII-07' },
        { type: 'del', text: '，而屏幕上原本五千的急单，已变成' },
        { type: 'ins', text: '」的金属牌；手机屏幕上，原本五千银盾的急单已经被后台顶掉，换成了明晃晃的' },
        { type: 'equal', text: '十万银盾' },
        { type: 'del', text: '的悬赏令。' },
        { type: 'ins', text: '悬赏令。' },
      ],
    ],
  },
  {
    id: 'folklore',
    genre: '民国志怪',
    title: '雾邮局退件 · 活人声口与节奏还原',
    chapterHint: '长篇正文章节 · 节选',
    beforeAiScore: 0.92,
    afterAiScore: 0.05,
    fidelityPct: 97.6,
    removedPatterns: ['眼神游离若无其事', '自顾自地说道理', '静默无声唯有雨声', '对称倒计时模板'],
    preservedFacts: ['四毛跑腿费 / 扣一分', '三十天烧信炉', '拒收不是免责', '23:50 发条钟'],
    editorialNote:
      '压缩冗余的微动作修饰与解释腔，让老掌柜与账房的对话恢复干脆老辣的市井口吻，守住账目扣费、三十天规矩与时间刻度。',
    beforeParagraphs: [
      '老掌柜温启年慢吞吞地从门帘后走出，眼神自茶碗边缘游离出去，在陆潮生襟口轻轻一搭便若无其事地移开，自顾自地说着门规大道理：“信没送成，三十天期满进烧信炉。可拒收不是免责，雾会记住是谁拒了这封信。”',
      '房间里静默无声，唯有铁窗外淅淅沥沥的雨声。墙上的发条圆钟显示时间是 23:50，距离四毛跑腿费扣一分后结账下班，还有不到一刻钟。',
    ],
    afterParagraphs: [
      '温启年掀帘出来，端着粗陶茶碗站到柜台边，眼皮只往陆潮生衣襟上扫了一眼：“退件入档，满三十天进烧信炉。不过拒收不等于销账，雾里头记着呢，回头怎么讨，是收信人自个儿的事。”',
      '屋里一时没人接茬，只听见铁窗外哗啦啦的雨点和墙上圆钟咔哒走字。指针刚过 23:50，四毛跑腿费扣掉一分印油火耗，离收摊平账不到一刻钟。',
    ],
    inlineParagraphs: [
      [
        { type: 'equal', text: '温启年' },
        { type: 'del', text: '慢吞吞地从门帘后走出，眼神自茶碗边缘游离出去，在陆潮生襟口轻轻一搭便若无其事地移开，自顾自地说着门规大道理' },
        { type: 'ins', text: '掀帘出来，端着粗陶茶碗站到柜台边，眼皮只往陆潮生衣襟上扫了一眼' },
        { type: 'equal', text: '：“' },
        { type: 'del', text: '信没送成，三十天期满进烧信炉。可拒收不是免责，雾会记住是谁拒了这封信' },
        { type: 'ins', text: '退件入档，满三十天进烧信炉。不过拒收不等于销账，雾里头记着呢，回头怎么讨，是收信人自个儿的事' },
        { type: 'equal', text: '。”' },
      ],
      [
        { type: 'del', text: '房间里静默无声，唯有铁窗外淅淅沥沥的雨声。墙上的发条圆钟显示时间是' },
        { type: 'ins', text: '屋里一时没人接茬，只听见铁窗外哗啦啦的雨点和墙上圆钟咔哒走字。指针刚过' },
        { type: 'equal', text: ' 23:50，' },
        { type: 'del', text: '距离四毛跑腿费扣一分后结账下班，还有不到一刻钟。' },
        { type: 'ins', text: '四毛跑腿费扣掉一分印油火耗，离收摊平账不到一刻钟。' },
      ],
    ],
  },
  {
    id: 'urban',
    genre: '现代商战',
    title: '会议室对峙 · 情绪标签去模板化',
    chapterHint: '中短篇章节 · 节选',
    beforeAiScore: 0.89,
    afterAiScore: 0.06,
    fidelityPct: 98.5,
    removedPatterns: ['空气仿佛凝固', '不易察觉的弧度', '心中五味杂陈', '不容置疑的压迫感'],
    preservedFacts: ['23:45 截标', '503 万保证金', '没动底价（否定极性）', '违约条款'],
    editorialNote:
      '去掉“空气凝固”“五味杂陈”等心理贴标签套话，用实景停顿与动作落点承载张力，严守 23:45、503 万与“底价没动”的否定极性。',
    beforeParagraphs: [
      '林致远推开会议室玻璃门，屋里的空气仿佛瞬间凝固。长桌尽头的顾明深嘴角勾起一抹不易察觉的弧度，眼底闪过一丝复杂的情绪：“23:45 前 503 万保证金必须到账，这份并购案的底价你比谁都清楚。”',
      '顾明深缓缓放下钢笔，语气带着不容置疑的压迫感。林致远深吸一口气，心中五味杂陈，却依然强迫自己冷静下来，沉声道：“底价我没动，改动的是违约条款。”',
    ],
    afterParagraphs: [
      '林致远推开玻璃门，屋里原本低声议论的几个人同时停了口。长桌尽头的顾明深只扯了扯嘴角，目光落在他手里的文件夹上：“23:45 前 503 万保证金必须到账，并购案的底价你比谁都清楚。”',
      '他把钢笔搁在桌面，笔帽磕出一声轻响。林致远拉过椅子坐下，把文件夹推到桌心，语气压得很稳：“底价我没动，改的是违约条款。”',
    ],
    inlineParagraphs: [
      [
        { type: 'equal', text: '林致远推开' },
        { type: 'del', text: '会议室玻璃门，屋里的空气仿佛瞬间凝固' },
        { type: 'ins', text: '玻璃门，屋里原本低声议论的几个人同时停了口' },
        { type: 'equal', text: '。长桌尽头的顾明深' },
        { type: 'del', text: '嘴角勾起一抹不易察觉的弧度，眼底闪过一丝复杂的情绪' },
        { type: 'ins', text: '只扯了扯嘴角，目光落在他手里的文件夹上' },
        { type: 'equal', text: '：“23:45 前 503 万保证金必须到账，' },
        { type: 'del', text: '这份' },
        { type: 'equal', text: '并购案的底价你比谁都清楚。”' },
      ],
      [
        { type: 'del', text: '顾明深缓缓放下钢笔，语气带着不容置疑的压迫感' },
        { type: 'ins', text: '他把钢笔搁在桌面，笔帽磕出一声轻响' },
        { type: 'equal', text: '。林致远' },
        { type: 'del', text: '深吸一口气，心中五味杂陈，却依然强迫自己冷静下来，沉声道' },
        { type: 'ins', text: '拉过椅子坐下，把文件夹推到桌心，语气压得很稳' },
        { type: 'equal', text: '：“底价我没动，改' },
        { type: 'del', text: '动' },
        { type: 'equal', text: '的是违约条款。”' },
      ],
    ],
  },
];

export const ENGINE_STAGES: readonly EngineStageInfo[] = [
  {
    step: '01',
    title: '多维体检与假绿预警',
    subtitle: '265 字滑窗 · 物理指纹 · 辅助哨兵',
    description:
      '不仅按 265 字短窗与自然段粒度标出高异味区间与 11 类表达病灶，还叠加零开销物理文风指纹与辅助底线预警，提前揪出“看似流畅却易触发外检”的假绿段。',
    highlights: ['段级风险热力与病灶坐标', '物理文风指纹与假绿风险提示', '自然绿段自动识别并保护'],
  },
  {
    step: '02',
    title: '三阶精修与助手协同',
    subtitle: '定点局修 → 区段整洗 → 全章精修',
    description:
      '按问题密度自动匹配策略：孤立红窗定点并发精修、连续红区无缝区段整洗、大面积高异味整章打散骨架；已过检绿段逐字不动，再由对话助手做词级定点核修。',
    highlights: ['三探针接缝评分防割裂', '绿段保护锁与防退化拦截', '极小硬伤支持词级秒替不返潮'],
  },
  {
    step: '03',
    title: '句级保真审计与版本树',
    subtitle: '语义核验 · 字符级 Diff · 一键复原',
    description:
      '改写后自动对照原稿执行句级事实核验与专名、数字、时间、极性、说话人雷达扫描，所有迭代沉淀为本地分支版本树，支持按段一键字节级回退。',
    highlights: ['句级杜撰与语义反转软拦截', '双栏 / 行内字符级差异对照', '本地 IndexedDB 版本树随时回滚'],
  },
];

export const ARCHITECTURE_MODULES: readonly ArchitectureModuleInfo[] = [
  {
    name: '浏览器创作工作台',
    packageName: '@inkwash/web',
    role: 'React + 本地优先存储',
    detail:
      '集成文稿阅读编辑、页边批注、双栏 Diff、趋势雷达、版本历史树与协作对话，文稿与自定义 Key 仅保存在本机。',
  },
  {
    name: '独立 CLI 与 Agent Skill',
    packageName: '@inkwash/cli',
    role: '零依赖单文件 + 代理技能包',
    detail:
      '提供 scan / rewrite / patch / audit / replace-snippets 全套命令，可直接挂载为各类 AI 代理技能自动化执行单章去味闭环。',
  },
  {
    name: '鉴权与配额网关',
    packageName: '@inkwash/gateway',
    role: 'Fastify + PostgreSQL',
    detail:
      '统一承载多模型动态路由、OAuth / 口令门禁、积分账本、异步任务队列、敏感词拦截与调用审计。',
  },
  {
    name: '共享核心与保真引擎',
    packageName: '@inkwash/core',
    role: 'TypeScript + Zod Schema',
    detail:
      '沉淀段落对齐、物理文风指纹、路由决策、保真差分雷达与多协议 LLM 适配层，供 Web、CLI 与网关单一事实源复用。',
  },
];

export const ACCESS_MODES: readonly AccessModeInfo[] = [
  {
    id: 'web',
    label: '浏览器工作台',
    title: '打开即写，文稿与密钥留在本机',
    description:
      '无需配置本地环境。导入 TXT / Markdown 或直接粘贴章节，即可在浏览器内完成滑窗体检、三阶精修、双栏 Diff 审计与版本回溯；自带自定义对话模型 Key 时仅存本机存储。',
    code: `# 推荐三步日常工作流
1. 粘贴或导入单章正文 → 点击「全面体检」定位问题段
2. 按路由建议执行「局部精修 / 区段整洗 / 整章精修」
3. 对照保真差分雷达与双栏 Diff 核查细节，一键导出成稿`,
  },
  {
    id: 'cli',
    label: 'CLI & Agent Skill',
    title: '命令行直驱，无缝接入 AI 代理工作流',
    description:
      '内置零依赖独立命令行脚本与标准 Agent Skill 定义，支持在终端或 Claude Code / Codex / Antigravity 等代理中直接调度体检、洗味与保真核验。',
    code: `# 1. 检查节点连通性与模型状态
node skills/inkwash/scripts/inkwash_cli.mjs health

# 2. 单章体检并查看段落级路由建议
node skills/inkwash/scripts/inkwash_cli.mjs scan chapter.txt

# 3. 整章去味或仅对顽固区间执行区段整洗
node skills/inkwash/scripts/inkwash_cli.mjs rewrite chapter.txt --out clean.txt
node skills/inkwash/scripts/inkwash_cli.mjs audit --orig chapter.txt --new clean.txt`,
  },
  {
    id: 'docker',
    label: 'Docker 私有部署',
    title: '开源 Monorepo，一套命令自托管',
    description:
      '全栈代码与协议层开源。配置环境变量与推理上游地址后，可通过 Docker Compose 一键拉起网关与前端服务，按需开启 OAuth 登录、注册门禁与积分管理。',
    code: `git clone https://github.com/arlo1012/Inkwash.git
cd Inkwash
cp .env.example .env
docker compose up -d --build`,
  },
];
