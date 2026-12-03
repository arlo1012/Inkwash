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

export const LANDING_DIFF_EXAMPLES: readonly [LandingDiffExample, ...LandingDiffExample[]] = [
  {
    id: 'urban',
    genre: '现代都市',
    title: '会议室对峙 · 情绪细节精修',
    chapterHint: '第 14 章 · 节选',
    beforeAiScore: 0.87,
    afterAiScore: 0.12,
    fidelityPct: 96.4,
    removedPatterns: ['空气仿佛凝固', '不易察觉的弧度', '眼底闪过一丝复杂', '深吸了一口气'],
    editorialNote:
      '剔除“空气凝固”“不易察觉的弧度”“复杂情绪”等高频模板化心理标签，改用杯沿磕碰、停顿与具体视线落点承载压迫感，保留全部对话与人物立场。',
    beforeParagraphs: [
      '林致远推开会议室的玻璃门，屋里的空气仿佛在这一刻瞬间凝固了。长桌尽头的顾明深抬起眼，嘴角勾起一抹不易察觉的弧度，眼底闪过一丝复杂的情绪。',
      '“这份并购案的底价，你比谁都清楚。”顾明深缓缓放下手中的钢笔，语气中带着一丝不容置疑的压迫感。林致远深吸了一口气，心中五味杂陈，却依然强迫自己冷静下来，沉声道：“底价我没动，改动的是违约条款。”',
    ],
    afterParagraphs: [
      '林致远推开会议室的玻璃门，屋里原本低声议论的几个人同时停了口。长桌尽头的顾明深抬眼看过来，只扯了扯嘴角，目光在他手里的文件夹上停了两秒。',
      '“这份并购案的底价，你比谁都清楚。”顾明深把钢笔搁在桌面，笔帽磕出一声轻响。林致远拉过椅子坐下，把文件夹推到桌心，声音压得很稳：“底价我没动，改动的是违约条款。”',
    ],
    inlineParagraphs: [
      [
        { type: 'equal', text: '林致远推开会议室的玻璃门，屋里' },
        { type: 'del', text: '的空气仿佛在这一刻瞬间凝固了' },
        { type: 'ins', text: '原本低声议论的几个人同时停了口' },
        { type: 'equal', text: '。长桌尽头的顾明深抬' },
        { type: 'del', text: '起眼，嘴角勾起一抹不易察觉的弧度，眼底闪过一丝复杂的情绪' },
        { type: 'ins', text: '眼看过来，只扯了扯嘴角，目光在他手里的文件夹上停了两秒' },
        { type: 'equal', text: '。' },
      ],
      [
        { type: 'equal', text: '“这份并购案的底价，你比谁都清楚。”顾明深' },
        { type: 'del', text: '缓缓放下手中的钢笔，语气中带着一丝不容置疑的压迫感' },
        { type: 'ins', text: '把钢笔搁在桌面，笔帽磕出一声轻响' },
        { type: 'equal', text: '。林致远' },
        { type: 'del', text: '深吸了一口气，心中五味杂陈，却依然强迫自己冷静下来，沉声道' },
        { type: 'ins', text: '拉过椅子坐下，把文件夹推到桌心，声音压得很稳' },
        { type: 'equal', text: '：“底价我没动，改动的是违约条款。”' },
      ],
    ],
  },
  {
    id: 'xianxia',
    genre: '东方玄幻',
    title: '山门拔剑 · 动作节奏去浮夸',
    chapterHint: '第 62 章 · 节选',
    beforeAiScore: 0.91,
    afterAiScore: 0.14,
    fidelityPct: 95.8,
    removedPatterns: ['无形的威压瞬间席卷', '瞳孔猛地一缩', '仿佛要撕裂天地', '周身气息骤然暴涨'],
    editorialNote:
      '去掉泛滥的“威压席卷”“瞳孔猛缩”“撕裂天地”等空泛战力修辞，用松针震落、剑鞘半寸、气息沉降等实写意象撑起剑拔弩张的古风质感。',
    beforeParagraphs: [
      '青石阶上，一股无形的威压瞬间席卷全场，仿佛要将这片天地都彻底撕裂。站在阵前的两名外门弟子瞳孔猛地一缩，只觉得胸口如同压了一块巨石，连呼吸都变得异常困难。',
      '沈清河周身气息骤然暴涨，长剑发出一声清越的嗡鸣，一股凌厉的剑意直冲云霄。“既然来了，”他淡淡地开口，声音却如同惊雷一般在众人耳畔炸响，“便把令牌留下再走。”',
    ],
    afterParagraphs: [
      '青石阶上的风骤然停住，阶旁松枝无风自颤，细碎的松针扑簌簌落了一地。站在阵前的两名外门弟子下意识往后撤了半步，只觉得咽喉发紧，握剑的指节泛了白。',
      '沈清河拇指一顶，长剑出鞘三寸，清冷的剑鸣顺着山阶荡开。“既然来了，”他语声不高，却字字压在人心口，“便把令牌留下再走。”',
    ],
    inlineParagraphs: [
      [
        { type: 'equal', text: '青石阶上' },
        { type: 'del', text: '，一股无形的威压瞬间席卷全场，仿佛要将这片天地都彻底撕裂' },
        { type: 'ins', text: '的风骤然停住，阶旁松枝无风自颤，细碎的松针扑簌簌落了一地' },
        { type: 'equal', text: '。站在阵前的两名外门弟子' },
        { type: 'del', text: '瞳孔猛地一缩，只觉得胸口如同压了一块巨石，连呼吸都变得异常困难' },
        { type: 'ins', text: '下意识往后撤了半步，只觉得咽喉发紧，握剑的指节泛了白' },
        { type: 'equal', text: '。' },
      ],
      [
        { type: 'equal', text: '沈清河' },
        { type: 'del', text: '周身气息骤然暴涨，长剑发出一声清越的嗡鸣，一股凌厉的剑意直冲云霄' },
        { type: 'ins', text: '拇指一顶，长剑出鞘三寸，清冷的剑鸣顺着山阶荡开' },
        { type: 'equal', text: '。“既然来了，”他' },
        { type: 'del', text: '淡淡地开口，声音却如同惊雷一般在众人耳畔炸响' },
        { type: 'ins', text: '语声不高，却字字压在人心口' },
        { type: 'equal', text: '，“便把令牌留下再走。”' },
      ],
    ],
  },
  {
    id: 'mystery',
    genre: '悬疑推理',
    title: '雨夜问询 · 对话与留白控制',
    chapterHint: '第 29 章 · 节选',
    beforeAiScore: 0.84,
    afterAiScore: 0.09,
    fidelityPct: 97.1,
    removedPatterns: [
      '微不可察地蹙了蹙',
      '沉默在空间里蔓延',
      '带着一丝意味深长',
      '内心掀起了惊涛骇浪',
    ],
    editorialNote:
      '收敛过度解释心理活动的旁白（“惊涛骇浪”“意味深长”），改为白炽灯电流声、指腹摩挲杯壁等白描动作，让悬疑感留在台词潜台词里。',
    beforeParagraphs: [
      '陈默的眉头微不可察地蹙了蹙，沉默在狭小的审讯室里缓缓蔓延开来。窗外的雨声敲打着玻璃，仿佛也在为这场无声的较量添上一抹压抑的底色。',
      '“十一点零五分，你确实离开过便利店？”他抬起头，目光如炬，语气中带着一丝意味深长。对面的男人闻言，内心仿佛掀起了惊涛骇浪，嘴唇动了动，却半晌没能说出话来。',
    ],
    afterParagraphs: [
      '陈默没接话，只低头把笔录纸角按平。狭小的问询室里一时只剩头顶日光灯细微的电流声，和窗外噼啪打在铁皮雨棚上的雨点。',
      '“十一点零五分，你确实离开过便利店？”他重新抬眼看着对方。对面的男人攥着一次性纸杯，指腹把杯壁捏出一道折痕，嘴唇张了张，隔了好几秒才找回声音。',
    ],
    inlineParagraphs: [
      [
        { type: 'equal', text: '陈默' },
        {
          type: 'del',
          text: '的眉头微不可察地蹙了蹙，沉默在狭小的审讯室里缓缓蔓延开来。窗外的雨声敲打着玻璃，仿佛也在为这场无声的较量添上一抹压抑的底色',
        },
        {
          type: 'ins',
          text: '没接话，只低头把笔录纸角按平。狭小的问询室里一时只剩头顶日光灯细微的电流声，和窗外噼啪打在铁皮雨棚上的雨点',
        },
        { type: 'equal', text: '。' },
      ],
      [
        { type: 'equal', text: '“十一点零五分，你确实离开过便利店？”他' },
        { type: 'del', text: '抬起头，目光如炬，语气中带着一丝意味深长' },
        { type: 'ins', text: '重新抬眼看着对方' },
        { type: 'equal', text: '。对面的男人' },
        { type: 'del', text: '闻言，内心仿佛掀起了惊涛骇浪，嘴唇动了动，却半晌没能说出话来' },
        {
          type: 'ins',
          text: '攥着一次性纸杯，指腹把杯壁捏出一道折痕，嘴唇张了张，隔了好几秒才找回声音',
        },
        { type: 'equal', text: '。' },
      ],
    ],
  },
];

export const ENGINE_STAGES: readonly EngineStageInfo[] = [
  {
    step: '01',
    title: '句段级 AI 特征诊断',
    subtitle: '滑窗扫描 · 精准定位',
    description:
      '基于中文叙事语料构建的检测引擎，按滑窗与自然段粒度识别套话密度、情绪标签堆砌与机械转折，而非给出笼统的整篇打分。',
    highlights: ['段级风险热力标注', '高危套话定位批注', '支持局部复检对比'],
  },
  {
    step: '02',
    title: '外科式局部精修引擎',
    subtitle: '上下文感知 · 多候选择优',
    description:
      '只对超标片段发起局部重写或交互式 Agent 精修，严守原有人设口吻、台词信息与叙事节奏，避免整章改写导致的剧情漂移。',
    highlights: ['定点段落批量洗味', '支持自定义 OpenAI 兼容模型', '行内审校与对话协同'],
  },
  {
    step: '03',
    title: '保真审计与版本对照',
    subtitle: '字符级 Diff · 可回溯历史',
    description:
      '每次改写自动生成双栏 / 行内字符级差异与保真度指标，配合完整版本提交树，按段采纳或随时一键回退，创作全程可控。',
    highlights: ['字符级增删对照', '自动保真与退化告警', '本地 IndexedDB 版本库'],
  },
];

export const ARCHITECTURE_MODULES: readonly ArchitectureModuleInfo[] = [
  {
    name: '浏览器创作工作台',
    packageName: '@inkwash/web',
    role: 'React + 本地优先存储',
    detail:
      '集成文稿阅读编辑、批注、双栏 Diff、版本历史树与 Agent 对话，文稿与自定义 Key 保存在本机。',
  },
  {
    name: '鉴权与配额网关',
    packageName: '@inkwash/gateway',
    role: 'Fastify + OAuth / 口令',
    detail: '统一承载 OAuth 登录、可配置注册开关、积分账本、调用日志、敏感词拦截与推理队列调度。',
  },
  {
    name: '共享协议与模型适配',
    packageName: '@inkwash/core',
    role: 'TypeScript + Zod Schema',
    detail:
      '定义扫描、局部精修、版本差异与外部推理协议，支持灵活接入自有精修引擎与任意兼容对话模型。',
  },
];
