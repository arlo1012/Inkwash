import type {
  InkwashMode,
  InkwashPolicyConfig,
  DefectCategory,
  TargetLevel,
} from '../schemas/inkwash.js';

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

export const INKWASH_TARGET_LEVELS: Readonly<Record<TargetLevel, TargetLevelPreset>> =
  Object.freeze({
    'all-green': {
      id: 'all-green',
      label: '全绿（严苛）',
      shortLabel: '严苛',
      description:
        '追求全篇全绿通透：整段异味指数 < 0.08 且全部 265 字短窗 < 0.18（recommended 滑窗 4 轮 × 4 选 1 深度精修）',
      thresholds: {
        skipThresholdSegment: 0.08,
        skipThresholdWindowMax: 0.18,
        targetWindowPassRate: 1.0,
        temperature: 0.72,
        surgicalThreshold: 0.3,
        surgicalTemperature: 0.76,
        surgicalMaxRounds: 4,
        surgicalBestOf: 4,
      },
    },
    balanced: {
      id: 'balanced',
      label: '均衡（推荐）',
      shortLabel: '均衡',
      description: '整段异味指数 < 0.15、短窗过检率 >= 92% 且最高窗 < 0.28（recommended 甜点滑窗精修，兼顾效率与原味质感）',
      thresholds: {
        skipThresholdSegment: 0.15,
        skipThresholdWindowMax: 0.28,
        targetWindowPassRate: 0.92,
        temperature: 0.72,
        surgicalThreshold: 0.35,
        surgicalTemperature: 0.76,
        surgicalMaxRounds: 4,
        surgicalBestOf: 4,
      },
    },
    relaxed: {
      id: 'relaxed',
      label: '宽松（轻修）',
      shortLabel: '宽松',
      description:
        '整段异味指数 < 0.28、短窗过检率 >= 80% 且最高窗 < 0.42（仅针对明显异味介入，最大程度保留原句）',
      thresholds: {
        skipThresholdSegment: 0.28,
        skipThresholdWindowMax: 0.42,
        targetWindowPassRate: 0.8,
        temperature: 0.68,
        surgicalThreshold: 0.45,
        surgicalTemperature: 0.74,
        surgicalMaxRounds: 2,
        surgicalBestOf: 3,
      },
    },
    off: {
      id: 'off',
      label: '关闭自动精修（仅体检）',
      shortLabel: '仅体检',
      description: '仅按需执行文稿体检与异味定位，不自动推荐或执行改写',
      thresholds: {
        skipThresholdSegment: 1.0,
        skipThresholdWindowMax: 1.0,
        targetWindowPassRate: 0.0,
      },
    },
  });

export interface InkwashModePreset {
  id: InkwashMode;
  label: string;
  shortLabel: string;
  description: string;
}

export const INKWASH_MODES: Readonly<Record<InkwashMode, InkwashModePreset>> = Object.freeze({
  'engine-auto': {
    id: 'engine-auto',
    label: '引擎自动处理',
    shortLabel: '引擎自动',
    description:
      '体检未达标时自动由专用去味引擎处理（少量孤立热点定点精修，大面积或整章异味直通整章精修与滑窗补刀），不强制转交对话助手',
  },
  'llm-first': {
    id: 'llm-first',
    label: '优先审校助手自改，兜底调引擎',
    shortLabel: '助手优先',
    description:
      '先通过文稿体检定位异味段落与病灶，交由审校助手针对性修改并多轮复检；超过设定自改轮次仍未达标时自动转精修引擎兜底',
  },
  'llm-only': {
    id: 'llm-only',
    label: '仅审校助手自改（不调用精修引擎）',
    shortLabel: '纯助手',
    description:
      '仅调用体检定位异味段落并支持多轮复检，全程由右侧审校助手在上下文内打磨至达标，不触发自动改写引擎',
  },
});

export const CATEGORY_LABELS: Readonly<Record<DefectCategory, string>> = Object.freeze({
  none: '正常无明显异味',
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
  if (Object.hasOwn(CATEGORY_LABELS, key)) {
    return CATEGORY_LABELS[key as DefectCategory];
  }
  return key;
}

export function defaultInkwashPolicy(
  targetLevel: TargetLevel = 'all-green',
  inkwashMode: InkwashMode = 'engine-auto',
): InkwashPolicyConfig {
  const preset = INKWASH_TARGET_LEVELS[targetLevel].thresholds;
  return {
    targetLevel,
    inkwashMode,
    maxLlmAttempts: 2,
    skipThresholdSegment: preset.skipThresholdSegment,
    skipThresholdWindowMax: preset.skipThresholdWindowMax,
    targetWindowPassRate: preset.targetWindowPassRate,
    chunkChars: 750,
    temperature: preset.temperature ?? 0.72,
    topP: 0.92,
    repetitionPenalty: 1.04,
    surgicalSecondPass: true,
    surgicalThreshold: preset.surgicalThreshold ?? 0.35,
    surgicalTemperature: preset.surgicalTemperature ?? 0.76,
    surgicalMaxRounds: preset.surgicalMaxRounds ?? 4,
    surgicalBestOf: preset.surgicalBestOf ?? 4,
    surgicalMaxBlocks: 16,
    maxElapsedSec: 300,
    coalesceMicroParagraphs: false,
    rejectIneffectiveRewrite: true,
    prevContextChars: 180,
    maxLengthDriftRatio: 0.35,
  };
}

export function applyTargetLevelPreset(
  current: InkwashPolicyConfig,
  nextLevel: TargetLevel,
): InkwashPolicyConfig {
  const preset = INKWASH_TARGET_LEVELS[nextLevel].thresholds;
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

/**
 * Resets rewrite engine parameters to the current target level's recommended recommended defaults
 * while keeping the user's chosen `inkwashMode`, `targetLevel`, and `maxLlmAttempts`.
 */
export function resetPolicyToRecommended(current: InkwashPolicyConfig): InkwashPolicyConfig {
  const base = defaultInkwashPolicy(current.targetLevel, current.inkwashMode);
  return {
    ...base,
    maxLlmAttempts: current.maxLlmAttempts,
    rejectIneffectiveRewrite: current.rejectIneffectiveRewrite,
  };
}

const LEGACY_V4_SURGICAL_THRESHOLDS = new Set([0.22, 0.28, 0.42]);
const LEGACY_V4_TEMPERATURES = new Set([0.58, 0.62, 0.65]);

/**
 * Smoothly upgrades uncustomized legacy v1 engine defaults stored in IndexedDB
 * (`chunkChars=1200, coalesceMicroParagraphs=true, surgicalMaxBlocks=12, surgicalMaxRounds<=2`)
 * to the Inkwash recommended sliding-window sweet-spot parameters, preserving user-chosen mode and gates.
 */
export function migrateLegacyPolicyDefaults(policy: InkwashPolicyConfig): {
  policy: InkwashPolicyConfig;
  changed: boolean;
} {
  const looksLikeLegacyV4 =
    policy.chunkChars === 1200 &&
    policy.coalesceMicroParagraphs === true &&
    policy.surgicalMaxBlocks === 12;
  if (!looksLikeLegacyV4) {
    return { policy, changed: false };
  }
  const preset = INKWASH_TARGET_LEVELS[policy.targetLevel].thresholds;
  return {
    changed: true,
    policy: {
      ...policy,
      chunkChars: 750,
      coalesceMicroParagraphs: false,
      surgicalMaxBlocks: 16,
      maxElapsedSec: policy.maxElapsedSec === 240 ? 300 : policy.maxElapsedSec,
      temperature: LEGACY_V4_TEMPERATURES.has(policy.temperature)
        ? (preset.temperature ?? 0.72)
        : policy.temperature,
      surgicalThreshold: LEGACY_V4_SURGICAL_THRESHOLDS.has(policy.surgicalThreshold)
        ? (preset.surgicalThreshold ?? 0.35)
        : policy.surgicalThreshold,
      surgicalTemperature: preset.surgicalTemperature ?? 0.76,
      surgicalMaxRounds:
        policy.surgicalMaxRounds <= 2
          ? (preset.surgicalMaxRounds ?? 4)
          : policy.surgicalMaxRounds,
      surgicalBestOf:
        policy.surgicalBestOf <= 3 ? (preset.surgicalBestOf ?? 4) : policy.surgicalBestOf,
    },
  };
}
