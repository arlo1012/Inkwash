import type { FidelityDiff } from '../schemas/deai.js';

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let pos = 0;
  while ((pos = haystack.indexOf(needle, pos)) !== -1) {
    count += 1;
    pos += needle.length;
  }
  return count;
}

const NUMBER_TOKEN_RE =
  /(?:\d+(?:\.\d+)?(?:[%％万亿千百十年月日时分秒岁次步里尺丈寸斤两银钱铜文块元个名条只件章回节层阶品级重])?|[零一二三四五六七八九十百千万两半]+(?:年|个月|月|天|日|夜|更|炷香|盏茶|刻钟|时辰|岁|里|丈|尺|寸|步|斤|两|贯|文|钱|成|分|倍|层|重|品|阶|级)|(?:子|丑|寅|卯|辰|巳|午|未|申|酉|戌|亥)时|初[一二三四五六七八九十])/gu;

function extractNumberTokens(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const match of text.matchAll(NUMBER_TOKEN_RE)) {
    const token = match[0];
    if (!token || token.length < 2) continue;
    if (/^(?:十分|一半|一分|两分|三分|一时|一夜|一天|一年|一两|一重|一成)$/u.test(token)) {
      continue;
    }
    counts.set(token, (counts.get(token) ?? 0) + 1);
  }
  return counts;
}

function countDialogueQuotes(text: string): number {
  const matches = text.match(/“[^”\n]{1,300}”|「[^」\n]{1,300}」/gu);
  return matches ? matches.length : 0;
}

const TIME_ANCHOR_GROUPS = [
  ['清晨', '早上', '清早', '上午', '早饭', '早点'],
  ['中午', '正午', '午饭', '晌午'],
  ['下午', '午后'],
  ['傍晚', '黄昏', '日落'],
  ['天黑', '晚上', '夜里', '夜晚', '深夜', '半夜', '晚饭'],
];

function extractTimeAnchors(text: string): Set<string> {
  const found = new Set<string>();
  for (const group of TIME_ANCHOR_GROUPS) {
    for (const token of group) {
      if (text.includes(token)) found.add(token);
    }
  }
  return found;
}

function detectThirdPersonPronounLeak(
  orig: string,
  out: string,
): { count: number; snippets: string[] } | null {
  const stripQuotes = (value: string) =>
    value.replace(/“[^”\n]*”|「[^」\n]*」|『[^』\n]*』|"[^"\n]*"/gu, ' ');
  const origNarration = stripQuotes(orig);
  const outNarration = stripQuotes(out);
  const origFirst = (origNarration.match(/我/gu) ?? []).length;
  if (origFirst > 0) return null;
  const leaks: string[] = [];
  for (const match of outNarration.matchAll(/我/gu)) {
    const idx = match.index ?? 0;
    const snippet = outNarration
      .slice(Math.max(0, idx - 12), Math.min(outNarration.length, idx + 16))
      .replace(/\s+/gu, ' ')
      .trim();
    if (snippet) leaks.push(snippet);
    if (leaks.length >= 4) break;
  }
  return leaks.length
    ? { count: (outNarration.match(/我/gu) ?? []).length, snippets: leaks }
    : null;
}

const COARSE_TERMS = ['扯淡', '卧槽', '我操', '他妈的', '妈的', '傻逼', '牛逼', '老子'];

/**
 * Post-rewrite deterministic fidelity radar (runs purely client-side).
 */
export function computeFidelityDiff(
  originalText: string,
  rewrittenText: string,
  knownEntities: string[] = [],
): FidelityDiff {
  const orig = (originalText ?? '').replace(/\r\n/g, '\n');
  const out = (rewrittenText ?? '').replace(/\r\n/g, '\n');

  const missingEntities: FidelityDiff['missingEntities'] = [];
  const droppedEntities: FidelityDiff['droppedEntities'] = [];
  const seen = new Set<string>();
  for (const rawName of knownEntities) {
    const name = rawName.trim();
    if (name.length < 2 || name.length > 16 || seen.has(name)) continue;
    seen.add(name);
    const before = countOccurrences(orig, name);
    if (before === 0) continue;
    const after = countOccurrences(out, name);
    if (after === 0) {
      missingEntities.push({ name, before, after });
    } else if (before >= 3 && after <= Math.floor(before / 2)) {
      droppedEntities.push({ name, before, after });
    }
  }

  const origNums = extractNumberTokens(orig);
  const outNums = extractNumberTokens(out);
  const missingNumbers: FidelityDiff['missingNumbers'] = [];
  for (const [token, before] of origNums.entries()) {
    if (!outNums.has(token)) {
      missingNumbers.push({ token, before });
    }
  }
  missingNumbers.sort((a, b) => b.before - a.before || b.token.length - a.token.length);

  const origTimes = extractTimeAnchors(orig);
  const outTimes = extractTimeAnchors(out);
  const droppedTimes = [...origTimes].filter((t) => !outTimes.has(t));
  const addedTimes = [...outTimes].filter((t) => !origTimes.has(t));
  const timeShift =
    droppedTimes.length > 0 && addedTimes.length > 0
      ? { dropped: droppedTimes.slice(0, 6), added: addedTimes.slice(0, 6) }
      : null;

  const pronounLeak = detectThirdPersonPronounLeak(orig, out);

  const origQuotes = countDialogueQuotes(orig);
  const outQuotes = countDialogueQuotes(out);
  const quoteDelta = Math.abs(outQuotes - origQuotes);
  const dialogueShift =
    origQuotes >= 4 && quoteDelta >= Math.max(3, Math.round(origQuotes * 0.35))
      ? { before: origQuotes, after: outQuotes }
      : null;

  const injectedCoarse = COARSE_TERMS.filter((term) => !orig.includes(term) && out.includes(term));

  const origLines = orig
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const outLines = out
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const maxOrigLine = origLines.reduce((m, l) => Math.max(m, l.length), 0);
  const maxOutLine = outLines.reduce((m, l) => Math.max(m, l.length), 0);
  const maxOrigCommas = origLines.reduce((m, l) => Math.max(m, (l.match(/，/gu) ?? []).length), 0);
  const maxOutCommas = outLines.reduce((m, l) => Math.max(m, (l.match(/，/gu) ?? []).length), 0);
  const paragraphCollapse =
    (origLines.length >= 8 &&
      outLines.length <= Math.max(2, Math.floor(origLines.length / 3)) &&
      maxOutLine >= 240 &&
      maxOrigLine < 200) ||
    (maxOutLine >= 260 && maxOrigLine < 180 && maxOutLine >= maxOrigLine * 1.9) ||
    (maxOutCommas >= 14 && maxOrigCommas <= 9)
      ? {
          origLines: origLines.length,
          outLines: outLines.length,
          maxOrigLine,
          maxOutLine,
          maxOutCommas,
        }
      : null;

  const summaryLines: string[] = [];
  if (pronounLeak) {
    summaryLines.push(
      `疑似引号吞并/人称串位：第三人称旁白出现未加引号的「我」(${pronounLeak.count}处，如「${pronounLeak.snippets[0] ?? ''}」)`,
    );
  }
  if (injectedCoarse.length) {
    summaryLines.push(`疑似文风窜味：原稿未出现却新增粗口/糙词[${injectedCoarse.join('、')}]`);
  }
  if (paragraphCollapse) {
    summaryLines.push(
      `疑似段落粘连糊墙：最长段由 ${paragraphCollapse.maxOrigLine} 字膨胀至 ${paragraphCollapse.maxOutLine} 字（段数 ${paragraphCollapse.origLines}→${paragraphCollapse.outLines}）`,
    );
  }
  if (timeShift) {
    summaryLines.push(
      `时段锚点变动：消失[${timeShift.dropped.join('、')}] / 新增[${timeShift.added.join('、')}]（请核对时间线是否错乱）`,
    );
  }
  if (missingEntities.length) {
    summaryLines.push(
      `专名/人物消失：${missingEntities
        .slice(0, 8)
        .map((e) => `${e.name}(原${e.before}次→0)`)
        .join('、')}`,
    );
  }
  if (droppedEntities.length) {
    summaryLines.push(
      `专名频次骤降：${droppedEntities
        .slice(0, 6)
        .map((e) => `${e.name}(${e.before}→${e.after})`)
        .join('、')}`,
    );
  }
  if (missingNumbers.length) {
    summaryLines.push(
      `数字/时间词变动：${missingNumbers
        .slice(0, 8)
        .map((n) => n.token)
        .join('、')}`,
    );
  }
  if (dialogueShift) {
    summaryLines.push(
      `对白引号段数变化较大（${dialogueShift.before}→${dialogueShift.after}），请核对有无吞并或拆错对白`,
    );
  }

  return {
    missingEntities: missingEntities.slice(0, 12),
    droppedEntities: droppedEntities.slice(0, 12),
    missingNumbers: missingNumbers.slice(0, 12),
    timeShift,
    pronounLeak,
    injectedCoarse,
    paragraphCollapse,
    dialogueShift,
    summaryLines,
  };
}
