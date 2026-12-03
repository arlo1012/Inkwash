import type { FidelityDiff } from '../schemas/inkwash.js';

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

const QUOTE_PAIR_STRIP_RE = /“[^“”\n]*”|‘[^‘’\n]*’|「[^「」\n]*」|『[^『』\n]*』|"[^"\n]*"/gu;

const BRACKET_STRIP_RE = /【[^】\n]*】|《[^》\n]*》|（[^）\n]*）|\([^)\n]*\)/gu;

const COMPOUND_WO_RE =
  /(?:自我|忘我|无我|本我|超我|敌我|物我|大我|小我|故我|你我|我方|我国|我军|我校|我院|我司|我部|我等|我辈|我朝|我宗|我派|我门|我族|我家|非我|唯我|舍我|顺我|逆我|你死我活|你争我吵|你追我赶|你来我往|你一言我一语|你推我搡|你侬我侬|尔虞我诈|我行我素|卿卿我我|时不我待|依然故我|不分彼此)/gu;

const UNQUOTED_INNER_SPEECH_RE =
  /(?:(?:仿佛|好像|像是|似乎)(?:在|正)?(?:对[^：:，,\n]{0,8})?(?:告诉|提醒|警告|暗示|表明|说)[^：:，,\n]{0,8}[：:，,][^。！？!?\n]*(?:[。！？!?]|$)|(?:(?:心里|心中|心底|暗自|暗暗|私下)(?:想道|心想|暗想|暗道|寻思|嘀咕|念叨|默念|盘算)|(?:心想|暗想|暗道|寻思))[：:，,]?[^。！？!?\n]{0,52}(?:[。！？!?]|$)|意思(?:很明白|再明白不过|很清楚)[：:，,][^。！？!?\n]*(?:[。！？!?]|$))/gu;

function stripForNarration(value: string): string {
  return value
    .replace(QUOTE_PAIR_STRIP_RE, ' ')
    .replace(BRACKET_STRIP_RE, ' ')
    .replace(UNQUOTED_INNER_SPEECH_RE, ' ')
    .replace(COMPOUND_WO_RE, ' ');
}

function detectThirdPersonPronounLeak(
  orig: string,
  out: string,
): { count: number; snippets: string[] } | null {
  const origNarration = stripForNarration(orig);
  const outNarration = stripForNarration(out);
  const origFirst = (origNarration.match(/我/gu) ?? []).length;
  if (origFirst > 0) return null;
  const allMatches = outNarration.match(/我/gu) ?? [];
  if (allMatches.length === 0) return null;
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
  return leaks.length ? { count: allMatches.length, snippets: leaks } : null;
}

function detectFirstPersonDrop(
  orig: string,
  out: string,
): { before: number; after: number } | null {
  const origNarr = stripForNarration(orig);
  const outNarr = stripForNarration(out);
  const origFirst = (origNarr.match(/我/gu) ?? []).length;
  const outFirst = (outNarr.match(/我/gu) ?? []).length;
  const narrationChars = origNarr.replace(/\s+/gu, '').length;
  // Scale threshold with narration length so a 3rd-person long chapter with 2-3 stray unquoted
  // inner thoughts does not falsely fire as a 1st-person POV chapter.
  const minCount = narrationChars <= 500 ? 2 : Math.max(4, Math.ceil(narrationChars / 250));
  if (origFirst >= minCount && outFirst === 0) {
    return { before: origFirst, after: 0 };
  }
  return null;
}

function checkQuotePairing(text: string): { valid: boolean; reason: string } {
  let depth = 0;
  for (const ch of text) {
    if (ch === '“') {
      if (depth !== 0) {
        return { valid: false, reason: '中文左双引号嵌套未闭合' };
      }
      depth = 1;
    } else if (ch === '”') {
      if (depth !== 1) {
        return { valid: false, reason: '中文右双引号出现在左双引号之前或重复闭合' };
      }
      depth = 0;
    }
  }
  if (depth !== 0) {
    const openCount = (text.match(/“/gu) ?? []).length;
    const closeCount = (text.match(/”/gu) ?? []).length;
    return { valid: false, reason: `中文双引号未闭合(“=${openCount} vs ”=${closeCount})` };
  }
  const straightCount = (text.match(/"/gu) ?? []).length;
  if (straightCount % 2 !== 0) {
    return { valid: false, reason: `英文直双引号数量为奇数(${straightCount})` };
  }
  return { valid: true, reason: 'ok' };
}

function detectQuoteStructureBreak(orig: string, out: string): { reason: string } | null {
  const origCheck = checkQuotePairing(orig);
  if (!origCheck.valid) return null;
  const outCheck = checkQuotePairing(out);
  if (!outCheck.valid) {
    return { reason: outCheck.reason };
  }
  return null;
}

const PAUSE_TIC_RE =
  /没有立刻|没有出声|静了一瞬|静了片刻|停了一下|顿了一下|低头看了看|没有追问|没有接话|只是看着/gu;

function detectPauseTicSpike(
  orig: string,
  out: string,
): { before: number; after: number; terms: string[] } | null {
  const origMatches = orig.match(PAUSE_TIC_RE) ?? [];
  const outMatches = out.match(PAUSE_TIC_RE) ?? [];
  if (outMatches.length >= 3 && outMatches.length >= origMatches.length + 2) {
    const terms = [...new Set(outMatches)].slice(0, 6);
    return { before: origMatches.length, after: outMatches.length, terms };
  }
  return null;
}

const CONCRETE_CONTAINER_RE =
  /(?<noun>衣柜|木柜|铁柜|药柜|柜子|柜|抽屉|桌面|桌子|木桌|石桌|书桌|案几|床底|床头|床铺|枕头|枕|箱子|木箱|皮箱|铁箱|木盒|铁盒|锦盒|玉盒|纸盒|盒子|钱袋|布袋|麻袋|口袋|衣兜|帆布包|包裹|背包|书包|药罐|陶罐|瓦罐|铁罐|小罐|罐子|酒坛|坛子|瓷瓶|玉瓶|药瓶|瓶子|碗架|书架|货架|木架|架子|竹筐|背篓|药篓|铁锅|砂锅|灶台|水桶|木桶|脸盆|木盆|花盆|车厢|马车|船舱)(?<loc>里面|里头|当中|之内|上面|上头|之上|下面|底下|之下|外面|外头|之外|里|内|中|上|顶|下|底|外)(?![去来])/gu;

function locativePole(loc: string): string {
  if (['里', '内', '中', '里面', '里头', '当中', '之内'].includes(loc)) return 'IN';
  if (['上', '顶', '上面', '上头', '之上'].includes(loc)) return 'ON';
  if (['下', '底', '下面', '底下', '之下'].includes(loc)) return 'UNDER';
  if (['外', '外面', '外头', '之外'].includes(loc)) return 'OUT';
  return loc;
}

function collectContainerPoles(text: string): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>();
  for (const match of text.matchAll(CONCRETE_CONTAINER_RE)) {
    const noun = match.groups?.noun;
    const loc = match.groups?.loc;
    if (!noun || !loc) continue;
    let set = map.get(noun);
    if (!set) {
      set = new Set<string>();
      map.set(noun, set);
    }
    set.add(locativePole(loc));
  }
  return map;
}

function detectLocativeShift(
  orig: string,
  out: string,
): Array<{ noun: string; before: string; after: string }> {
  const origPoles = collectContainerPoles(orig);
  const outPoles = collectContainerPoles(out);
  const shifts: Array<{ noun: string; before: string; after: string }> = [];
  for (const [noun, beforeSet] of origPoles.entries()) {
    const afterSet = outPoles.get(noun);
    if (!afterSet || beforeSet.size !== 1 || afterSet.size !== 1) continue;
    const before = [...beforeSet][0]!;
    const after = [...afterSet][0]!;
    if (before !== after) {
      shifts.push({ noun, before, after });
    }
  }
  return shifts.slice(0, 6);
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
  const firstPersonDrop = detectFirstPersonDrop(orig, out);
  const quoteStructureBreak = detectQuoteStructureBreak(orig, out);
  const pauseTicSpike = detectPauseTicSpike(orig, out);
  const locativeShift = detectLocativeShift(orig, out);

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
  if (quoteStructureBreak) {
    summaryLines.push(`对白引号结构破损：${quoteStructureBreak.reason}（请检查是否漏闭/吞并引号）`);
  }
  if (firstPersonDrop) {
    summaryLines.push(
      `疑似第一人称视角丢失：原稿旁白含「我」${firstPersonDrop.before} 处，改写后降至 0 处`,
    );
  }
  if (pronounLeak) {
    summaryLines.push(
      `疑似引号吞并/人称串位：第三人称旁白出现未加引号的「我」(${pronounLeak.count}处，如「${pronounLeak.snippets[0] ?? ''}」)`,
    );
  }
  if (injectedCoarse.length) {
    summaryLines.push(`疑似文风窜味：原稿未出现却新增粗口/糙词[${injectedCoarse.join('、')}]`);
  }
  if (locativeShift.length) {
    summaryLines.push(
      `空间方位极性翻转：${locativeShift.map((s) => `${s.noun}(${s.before}→${s.after})`).join('、')}`,
    );
  }
  if (pauseTicSpike) {
    summaryLines.push(
      `停顿套话激增（${pauseTicSpike.before}→${pauseTicSpike.after}处）：${pauseTicSpike.terms.join('、')}`,
    );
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
    firstPersonDrop,
    quoteStructureBreak,
    pauseTicSpike,
    ...(locativeShift.length ? { locativeShift } : {}),
    summaryLines,
  };
}
