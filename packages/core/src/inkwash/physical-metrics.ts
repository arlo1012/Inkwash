/**
 * Zero-cost physical rhythm, sensory-camera, translationese, and dialogue metrics
 * (parity-aligned with backend `inkwash_deploy/core/physical_metrics.py`).
 *
 * Derived from 2M-char local corpus analysis (published human novels vs modern native AI drafts).
 */

export type CoarseRegister = 'restrained' | 'everyday' | 'light';
export type DraftCondition = 'clean_or_light' | 'heavy_ai_bloat';

export interface PhysicalProfile {
  chars: number;
  paras: number;
  sentMean: number;
  sentStd: number;
  commaPerSent: number;
  paraMed: number;
  shortParaRatio: number;
  dePct: number;
  jiang1k: number;
  jiangCount: number;
  notBut10k: number;
  tempTouch10k: number;
  lightScene10k: number;
  microBody10k: number;
  smell10k: number;
  spatialCamera10k: number;
  sensoryCamera10k: number;
  pauseBeat10k: number;
  quoteCount: number;
  quoteLenMean: number;
  quoteLenStd: number;
  pingpongRuns10k: number;
  quoteColloq10k: number;
}

export interface CoarseRegisterAdvice {
  register: CoarseRegister;
  label: string;
  maxQuoteColloq10k: number;
  guidance: string;
}

export interface DraftDiagnosis {
  condition: DraftCondition;
  recommendedFidelityMode: 'preserve' | 'reconstruct';
  recommendedWorkflow: 'engine_direct' | 'surgical_director_then_engine';
  coarseRegister: CoarseRegisterAdvice;
  profile: PhysicalProfile;
  signals: string[];
  falseGreenRisk: boolean;
}

const TEMP_TOUCH_RE = /(?:冰凉|微凉|温热|炙热|滚烫|寒意|凉意|暖意|潮湿|湿冷|干燥|发凉|发烫|刺骨|冰冷)/g;
const LIGHT_SCENE_RE =
  /(?:阳光|月光|灯光|光影|阴影|余晖|暮色|夜色|晨雾|薄雾|雾气|风声|微风|冷风|空气中|空气里|空气仿佛|光线|昏黄|惨白|斑驳|洒在|笼罩|映出|拉长)/g;
const MICRO_BODY_RE =
  /(?:目光|眼神|眉头|嘴角|指尖|喉结|呼吸|心跳|瞳孔|眼底|眼眸|眉心|唇角|下颌|胸口|脊背|太阳穴|肩头)/g;
const SMELL_RE =
  /(?:味道|气息|气味|弥漫|扑鼻|飘着|带着一股|闻起来|闻到|铁锈味|血腥味|霉味|焦香|腥味|清香|余味|烟味|呛人|刺鼻)/g;
const SPATIAL_CAMERA_RE = /(?:贴着|扫过|顺着|隔着|在半空|半空中|落在|停在)/g;
const JIANG_TRANS_RE = /将[^，。！？\n“”]{1,16}(?:了|着|过|住|掉|出|起|进|下|上|去|回|来|成|至|向|入|在)/g;
const NOT_BUT_RE = /(?:不是|并非|不再|没有)[^。！？\n]{2,22}[，,]\s*(?:而是|却|只是|反而)/g;
const PAUSE_BEAT_RE = /(?:顿了顿|顿了一下|停顿了|沉默了|静了一瞬|没有立刻|没有马上|没有接话|沉默不语)/g;
const COLLOQ_QUOTE_RE =
  /(?:嘛|呗|啊|呀|呢|吧|咧|咋|啥|咱|甭|嘿|哼|切|喂|哎|哟|滚|屁|扯|行了|得了|拉倒|算了|别介|哪儿|这儿|玩意|劲儿)/g;
const CJK_CHAR_RE = /[\u4e00-\u9fff]/g;
const QUOTE_RE = /“([^”]*)”|「([^」]*)」/g;

const RESTRAINED_CUES_RE =
  /(?:陛下|殿下|大人|宗门|道友|掌柜|东家|洋行|巡捕|公署|战舰|轨道|阵列|灵气|真气|剑意|衙门|朝堂|长老|师尊|旧街|栈房)/g;
const LIGHT_CUES_RE =
  /(?:系统|面板|属性|叮咚|分期贷|外卖|社畜|打工|吐槽|离谱|好家伙|卧槽|氪金|签到|攻略|副本|魔导|弹幕)/g;

function countMatches(text: string, re: RegExp): number {
  const m = text.match(re);
  return m ? m.length : 0;
}

function mean(nums: number[]): number {
  if (!nums.length) return 0;
  return nums.reduce((a, b) => a + b, 0) / nums.length;
}

function median(nums: number[]): number {
  if (!nums.length) return 0;
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

function pstdev(nums: number[]): number {
  if (nums.length <= 1) return 0;
  const avg = mean(nums);
  const variance = nums.reduce((acc, v) => acc + (v - avg) ** 2, 0) / nums.length;
  return Math.sqrt(variance);
}

function round(v: number, digits = 2): number {
  const p = 10 ** digits;
  return Math.round(v * p) / p;
}

export function computePhysicalProfile(text: string): PhysicalProfile {
  const raw = (text || '').trim();
  const nChars = Math.max(1, raw.length);
  const paras = raw
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean);
  const sents = raw
    .split(/[。！？!?]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2);
  const slens = sents.length ? sents.map((s) => s.length) : [0];
  const plens = paras.length ? paras.map((p) => p.length) : [0];

  const cjkN = Math.max(1, countMatches(raw, CJK_CHAR_RE));
  const sentMean = mean(slens);
  const sentStd = pstdev(slens);
  const commaCount = countMatches(raw, /，/g);
  const commaPerSent = commaCount / Math.max(1, sents.length);
  const paraMed = median(plens);
  const shortParaRatio = plens.filter((x) => x <= 28).length / Math.max(1, plens.length);

  const tempN = countMatches(raw, TEMP_TOUCH_RE);
  const lightN = countMatches(raw, LIGHT_SCENE_RE);
  const bodyN = countMatches(raw, MICRO_BODY_RE);
  const smellN = countMatches(raw, SMELL_RE);
  const camN = countMatches(raw, SPATIAL_CAMERA_RE);
  const sensoryTot = tempN + lightN + bodyN + smellN + camN;

  const dePct = (countMatches(raw, /的/g) / cjkN) * 100;
  const jiangN = countMatches(raw, JIANG_TRANS_RE);
  const notButN = countMatches(raw, NOT_BUT_RE);
  const pauseN = countMatches(raw, PAUSE_BEAT_RE);

  const quotes: string[] = [];
  let pingpongRuns = 0;
  let run = 0;
  for (const p of paras) {
    const qs: string[] = [];
    for (const m of p.matchAll(QUOTE_RE)) {
      const q = m[1] ?? m[2] ?? '';
      qs.push(q);
    }
    if (qs.length > 0) {
      if (p.length <= 45) {
        run += 1;
        if (run === 4) pingpongRuns += 1;
      } else {
        run = 0;
      }
      for (const q of qs) {
        if (q.length >= 4) quotes.push(q);
      }
    } else {
      run = 0;
    }
  }

  const qChars = quotes.reduce((acc, q) => acc + q.length, 0);
  const qlens = quotes.length ? quotes.map((q) => q.length) : [0];
  const qColloq = quotes.reduce((acc, q) => acc + countMatches(q, COLLOQ_QUOTE_RE), 0);

  const scale10k = 10000 / nChars;
  return {
    chars: raw.length,
    paras: paras.length,
    sentMean: round(sentMean, 2),
    sentStd: round(sentStd, 2),
    commaPerSent: round(commaPerSent, 3),
    paraMed: round(paraMed, 1),
    shortParaRatio: round(shortParaRatio, 4),
    dePct: round(dePct, 3),
    jiang1k: round((jiangN / nChars) * 1000, 3),
    jiangCount: jiangN,
    notBut10k: round(notButN * scale10k, 2),
    tempTouch10k: round(tempN * scale10k, 2),
    lightScene10k: round(lightN * scale10k, 2),
    microBody10k: round(bodyN * scale10k, 2),
    smell10k: round(smellN * scale10k, 2),
    spatialCamera10k: round(camN * scale10k, 2),
    sensoryCamera10k: round(sensoryTot * scale10k, 2),
    pauseBeat10k: round(pauseN * scale10k, 2),
    quoteCount: quotes.length,
    quoteLenMean: quotes.length ? round(mean(qlens), 2) : 0,
    quoteLenStd: quotes.length > 1 ? round(pstdev(qlens), 2) : 0,
    pingpongRuns10k: round(pingpongRuns * scale10k, 2),
    quoteColloq10k: qChars > 0 ? round((qColloq / qChars) * 10000, 1) : 0,
  };
}

export function detectCoarseRegister(text: string): CoarseRegisterAdvice {
  const raw = (text || '').trim();
  const n = Math.max(1, raw.length);
  const restrainedScore = (countMatches(raw, RESTRAINED_CUES_RE) / n) * 1000;
  const lightScore = (countMatches(raw, LIGHT_CUES_RE) / n) * 1000;

  if (restrainedScore >= 1.2 && restrainedScore > lightScore * 1.4) {
    return {
      register: 'restrained',
      label: '克制 / 严肃 / 古风民国',
      maxQuoteColloq10k: 110,
      guidance: '保持克制与年代/设定质感，压低油滑口语助词（嘛/呗/拉倒/玩意儿），避免洗成现代相声腔。',
    };
  }
  if (lightScore >= 0.9 && lightScore >= restrainedScore) {
    return {
      register: 'light',
      label: '轻快 / 爽文 / 吐槽',
      maxQuoteColloq10k: 185,
      guidance: '保持干脆利落与鲜活声口，允许自然口语与短促反问，但避免过度油滑和刻意玩梗。',
    };
  }
  return {
    register: 'everyday',
    label: '现代日常 / 都市叙事',
    maxQuoteColloq10k: 150,
    guidance: '自然平实、呼吸错落，口语贴合角色身份，去书面公文腔与翻译腔。',
  };
}

export function classifyDraftCondition(
  text: string,
  scanSummary?: { segmentAiProb?: number | null; windowMaxAiProb?: number | null } | null,
): DraftDiagnosis {
  const profile = computePhysicalProfile(text);
  const coarseRegister = detectCoarseRegister(text);
  const signals: string[] = [];
  let severity = 0;

  if (profile.sensoryCamera10k >= 55) {
    signals.push(`五感/镜头介词打卡偏高 (${profile.sensoryCamera10k}/万字)`);
    severity += profile.sensoryCamera10k >= 80 ? 2 : 1;
  }
  if (profile.dePct >= 4.0) {
    signals.push(`“的”字修饰密度偏高 (${profile.dePct.toFixed(2)}%)`);
    severity += 1;
  }
  if (profile.jiang1k >= 1.2) {
    signals.push(`书面“将字句”翻译腔偏多 (${profile.jiang1k}/千字)`);
    severity += 1;
  }
  if (profile.pingpongRuns10k >= 5.5) {
    signals.push(`连续碎乒乓对白密集 (${profile.pingpongRuns10k}/万字)`);
    severity += 1;
  }
  if (profile.chars >= 400 && profile.sentStd <= 13.5 && profile.commaPerSent <= 1.55) {
    signals.push(`句长节拍器电报体 (std=${profile.sentStd}, 逗号/句=${profile.commaPerSent})`);
    severity += 1;
  }
  if (profile.pauseBeat10k >= 3.0) {
    signals.push(`微停顿报幕口癖偏多 (${profile.pauseBeat10k}/万字)`);
    severity += 1;
  }

  const isHeavy = severity >= 2;
  const segAi = scanSummary?.segmentAiProb ?? null;
  const winMax = scanSummary?.windowMaxAiProb ?? null;
  const falseGreenRisk =
    isHeavy && segAi !== null && segAi < 0.25 && (winMax === null || winMax < 0.35);

  return {
    condition: isHeavy ? 'heavy_ai_bloat' : 'clean_or_light',
    recommendedFidelityMode: isHeavy ? 'reconstruct' : 'preserve',
    recommendedWorkflow: isHeavy ? 'surgical_director_then_engine' : 'engine_direct',
    coarseRegister,
    profile,
    signals,
    falseGreenRisk,
  };
}
