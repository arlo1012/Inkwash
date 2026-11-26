import type {
  DeaiMode,
  DeaiPolicyConfig,
  DefectCategory,
  TargetLevel,
} from '../schemas/deai.js';

export interface TargetLevelPreset {
  id: TargetLevel;
  label: string;
  shortLabel: string;
  description: string;
  thresholds: {
    skipThresholdSegment: number;
    skipThresholdWindowMax: number;
    targetWindowPassRate: number;
    temperature?: number;
    surgicalThreshold?: number;
    surgicalTemperature?: number;
    surgicalMaxRounds?: number;
    surgicalBestOf?: number;
  };
}

export const DEAI_TARGET_LEVELS: Readonly<Record<TargetLevel, TargetLevelPreset>> = Object.freeze({
  'all-green': {
    id: 'all-green',
    label: '全绿（严格）',
    shortLabel: '全绿',
    description:
      '追求全篇检测全绿：整段 AI 概率 < 0.20 且全部 265 字短窗 < 0.38（零高危/警戒窗口，多轮候选精修）',
    thresholds: {
      skipThresholdSegment: 0.2,
      skipThresholdWindowMax: 0.38,
      targetWindowPassRate: 1.0,
      temperature: 0.65,
      surgicalThreshold: 0.38,
      surgicalTemperature: 0.78,
      surgicalMaxRounds: 3,
      surgicalBestOf: 4,
    },
  },
  balanced: {
    id: 'balanced',
    label: '均衡（效率与原味兼顾）',
    shortLabel: '均衡',
    description:
      '整段 AI 概率 < 0.30、短窗过检率 >= 85% 且最高窗 < 0.50（兼顾处理速度与原有文风）',
    thresholds: {
      skipThresholdSegment: 0.3,
      skipThresholdWindowMax: 0.5,
      targetWindowPassRate: 0.85,
      temperature: 0.62,
      surgicalThreshold: 0.5,
      surgicalTemperature: 0.75,
      surgicalMaxRounds: 2,
      surgicalBestOf: 3,
    },
  },
  relaxed: {
    id: 'relaxed',
    label: '宽松（仅修重度 AI 味）',
    shortLabel: '宽松',
    description:
      '整段 AI 概率 < 0.45、短窗过检率 >= 70% 且最高窗 < 0.65（仅在明显 AI 味时介入，最大程度保留原文）',
    thresholds: {
      skipThresholdSegment: 0.45,
      skipThresholdWindowMax: 0.65,
      targetWindowPassRate: 0.7,
      temperature: 0.58,
      surgicalThreshold: 0.65,
      surgicalTemperature: 0.72,
      surgicalMaxRounds: 1,
      surgicalBestOf: 2,
    },
  },
  off: {
    id: 'off',
    label: '关闭自动去味（仅体检）',
    shortLabel: '仅体检',
    description: '仅按需进行文章体检与问题定位，不自动推荐或执行去味改写',
    thresholds: {
      skipThresholdSegment: 1.0,
      skipThresholdWindowMax: 1.0,
      targetWindowPassRate: 0.0,
    },
  },
});

export interface DeaiModePreset {
  id: DeaiMode;
  label: string;
  shortLabel: string;
  description: string;
}

export const DEAI_MODES: Readonly<Record<DeaiMode, DeaiModePreset>> = Object.freeze({
  'engine-auto': {
    id: 'engine-auto',
    label: '引擎自动处理',
    shortLabel: '引擎自动',
    description:
      '检测未达标时自动分流（少量热点局部精修 / 高注水先由对话助手精简结构再由去味引擎改写 / 整章直通去味），完成后交由对话助手核对保真硬伤并复检',
  },
  'llm-first': {
    id: 'llm-first',
    label: '优先对话助手自改，兜底调引擎',
    shortLabel: '助手优先',
    description:
      '先通过文章体检定位问题段落与病灶，交由对话助手针对性修改并多轮复检；超过设定自改轮次仍未达标时自动转去味引擎兜底',
  },
  'llm-only': {
    id: 'llm-only',
    label: '仅对话助手自改（不调用去味引擎）',
    shortLabel: '纯助手',
    description:
      '仅调用文章检测提供问题定位与多轮复检，全程由右侧对话助手在上下文内打磨至达标，不触发自动改写引擎',
  },
});

export const CATEGORY_LABELS: Readonly<Record<DefectCategory, string>> = Object.freeze({
  none: '正常无明显AI味',
  formal_register: '书面化/失口语感',
  stiff_dialogue: '对白书面化/念稿感',
  flat_narrator: '叙述去口吻/语气平淡',
  overembellishment: '修饰过度/套话比喻',
  scene_padding: '场面注水/无效铺陈',
  redundant_explanation: '旁白冗余解释',
  formulaic_summary: '段尾总结升华',
  generic_lyricism: '空泛抒情/情绪贴标签',
  mechanical_pacing: '逐拍播报/机械节奏',
  semantic_repetition: '换说法重复强调',
});

export const MACRO_BLOAT_CATEGORIES = new Set<string>([
  'scene_padding',
  'redundant_explanation',
  'semantic_repetition',
]);

export const STYLE_AI_CATEGORIES = new Set<string>([
  'formal_register',
  'stiff_dialogue',
  'flat_narrator',
  'overembellishment',
  'formulaic_summary',
  'generic_lyricism',
  'mechanical_pacing',
]);

export function categoryLabel(key: string): string {
  if (key in CATEGORY_LABELS) {
    return CATEGORY_LABELS[key as DefectCategory];
  }
  return key;
}

export function defaultDeaiPolicy(
  targetLevel: TargetLevel = 'all-green',
  deaiMode: DeaiMode = 'llm-first',
): DeaiPolicyConfig {
  const preset = DEAI_TARGET_LEVELS[targetLevel].thresholds;
  return {
    targetLevel,
    deaiMode,
    maxLlmAttempts: 2,
    skipThresholdSegment: preset.skipThresholdSegment,
    skipThresholdWindowMax: preset.skipThresholdWindowMax,
    targetWindowPassRate: preset.targetWindowPassRate,
    chunkChars: 1200,
    temperature: preset.temperature ?? 0.65,
    topP: 0.92,
    repetitionPenalty: 1.04,
    surgicalSecondPass: true,
    surgicalThreshold: preset.surgicalThreshold ?? 0.38,
    surgicalTemperature: preset.surgicalTemperature ?? 0.78,
    surgicalMaxRounds: preset.surgicalMaxRounds ?? 3,
    surgicalBestOf: preset.surgicalBestOf ?? 4,
    surgicalMaxBlocks: 12,
    maxElapsedSec: 240,
    coalesceMicroParagraphs: true,
    rejectIneffectiveRewrite: true,
    prevContextChars: 180,
    maxLengthDriftRatio: 0.35,
  };
}

export function applyTargetLevelPreset(
  current: DeaiPolicyConfig,
  nextLevel: TargetLevel,
): DeaiPolicyConfig {
  const preset = DEAI_TARGET_LEVELS[nextLevel].thresholds;
  return {
    ...current,
    targetLevel: nextLevel,
    skipThresholdSegment: preset.skipThresholdSegment,
    skipThresholdWindowMax: preset.skipThresholdWindowMax,
    targetWindowPassRate: preset.targetWindowPassRate,
    ...(preset.temperature !== undefined ? { temperature: preset.temperature } : {}),
    ...(preset.surgicalThreshold !== undefined
      ? { surgicalThreshold: preset.surgicalThreshold }
      : {}),
    ...(preset.surgicalTemperature !== undefined
      ? { surgicalTemperature: preset.surgicalTemperature }
      : {}),
    ...(preset.surgicalMaxRounds !== undefined
      ? { surgicalMaxRounds: preset.surgicalMaxRounds }
      : {}),
    ...(preset.surgicalBestOf !== undefined ? { surgicalBestOf: preset.surgicalBestOf } : {}),
  };
}
