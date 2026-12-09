import type { FidelityDiff, FidelityIssue, RawFidelityAudit } from '../schemas/inkwash.js';
import type { CoarseRegister } from './physical-metrics.js';
import { paragraphBigramSimilarity, parseParagraphs, type ParagraphBlock } from './paragraphs.js';

export interface QuotePairingIssue {
  paragraph: number;
  reason: string;
  snippet: string;
}

export interface FidelityDiffOptions {
  coarseRegister?: CoarseRegister;
  extraRules?: readonly FidelityRule[];
}

export interface FidelityRuleContext {
  orig: string;
  out: string;
  origBlocks: readonly ParagraphBlock[];
  outBlocks: readonly ParagraphBlock[];
  origNarration: string;
  outNarration: string;
  knownEntities: readonly string[];
  coarseRegister?: CoarseRegister;
}

export interface FidelityRule {
  id: string;
  run: (ctx: FidelityRuleContext) => FidelityIssue[];
}

const CUSTOM_FIDELITY_RULES: FidelityRule[] = [];

/** Register a custom horizontal fidelity rule plugin executed by `computeFidelityDiff`. */
export function registerFidelityRule(rule: FidelityRule): () => void {
  CUSTOM_FIDELITY_RULES.push(rule);
  return () => {
    const idx = CUSTOM_FIDELITY_RULES.indexOf(rule);
    if (idx !== -1) CUSTOM_FIDELITY_RULES.splice(idx, 1);
  };
}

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

function excerptAround(text: string, idx: number, before = 10, after = 14): string {
  const start = Math.max(0, idx - before);
  const end = Math.min(text.length, idx + after);
  const core = text.slice(start, end).replace(/\s+/gu, ' ').trim();
  return `${start > 0 ? '…' : ''}${core}${end < text.length ? '…' : ''}`;
}

function findFirstTokenLocation(
  blocks: readonly ParagraphBlock[],
  token: string,
): { paragraph: number; snippet: string } | null {
  for (const block of blocks) {
    const idx = block.text.indexOf(token);
    if (idx !== -1) {
      return { paragraph: block.number, snippet: excerptAround(block.text, idx, 8, token.length + 10) };
    }
  }
  return null;
}

const NUMBER_TOKEN_RE =
  /(?:\d+(?:\.\d+)?(?:[%％万亿千百十年月日时分秒岁次步里尺丈寸斤两银钱铜文块元个名条只件章回节层阶品级重])?|[零一二三四五六七八九十百千万两半]+(?:年|个月|月|天|日|夜|更|炷香|盏茶|刻钟|时辰|岁|里|丈|尺|寸|步|斤|两|贯|文|钱|成|分|倍|层|重|品|阶|级)|(?:子|丑|寅|卯|辰|巳|午|未|申|酉|戌|亥)时|初[一二三四五六七八九十])/gu;
const COMMON_VAGUE_NUM_RE = /^(?:十分|一半|一分|两分|三分|一时|一夜|一天|一年|一两|一重|一成)$/u;

function extractNumberTokens(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const match of text.matchAll(NUMBER_TOKEN_RE)) {
    const token = match[0];
    if (!token || token.length < 2 || COMMON_VAGUE_NUM_RE.test(token)) continue;
    counts.set(token, (counts.get(token) ?? 0) + 1);
  }
  return counts;
}

const DIALOGUE_QUOTE_RE = /“[^”\n]{1,300}”|「[^」\n]{1,300}」/gu;
const TIME_ANCHOR_GROUPS: readonly (readonly string[])[] = [
  ['清晨', '早上', '清早', '上午', '早饭', '早点'],
  ['中午', '正午', '午饭', '晌午'],
  ['下午', '午后'],
  ['傍晚', '黄昏', '日落'],
  ['天黑', '晚上', '夜里', '夜晚', '深夜', '半夜', '晚饭'],
];

const TIME_TOKEN_GROUP = new Map<string, number>();
TIME_ANCHOR_GROUPS.forEach((group, gIdx) => {
  for (const t of group) TIME_TOKEN_GROUP.set(t, gIdx);
});

function extractTimeAnchors(text: string): Set<string> {
  const found = new Set<string>();
  for (const [token] of TIME_TOKEN_GROUP) {
    if (text.includes(token)) found.add(token);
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

function scanPairedDelimKind(
  blocks: readonly ParagraphBlock[],
  openChar: string,
  closeChar: string,
  label: string,
  allowMultiParaContinuation: boolean,
): QuotePairingIssue[] {
  const issues: QuotePairingIssue[] = [];
  for (let idx = 0; idx < blocks.length; idx += 1) {
    const block = blocks[idx]!;
    const text = block.text;
    if (!text.includes(openChar) && !text.includes(closeChar)) continue;
    let depth = 0;
    let openPos = -1;
    let reportedInPara = false;

    for (let pos = 0; pos < text.length; pos += 1) {
      const ch = text[pos]!;
      if (ch === openChar) {
        if (depth !== 0) {
          issues.push({ paragraph: block.number, reason: `${label}左引号嵌套未闭合`, snippet: excerptAround(text, pos) });
          reportedInPara = true;
        }
        depth = 1;
        openPos = pos;
      } else if (ch === closeChar) {
        if (depth !== 1) {
          issues.push({
            paragraph: block.number,
            reason: `${label}右引号多余或出现在左引号前`,
            snippet: excerptAround(text, pos),
          });
          reportedInPara = true;
        }
        depth = 0;
        openPos = -1;
      }
    }

    if (depth !== 0 && !reportedInPara) {
      const nextBlock = blocks[idx + 1];
      const validContinuation =
        allowMultiParaContinuation &&
        text.startsWith(openChar) &&
        Boolean(nextBlock && nextBlock.text.startsWith(openChar));
      if (!validContinuation) {
        issues.push({
          paragraph: block.number,
          reason: `${label}未闭合`,
          snippet: excerptAround(text, openPos >= 0 ? openPos : Math.max(0, text.length - 12)),
        });
      }
    }
  }
  return issues;
}

function findQuotePairingIssuesFromBlocks(
  blocks: readonly ParagraphBlock[],
  maxIssues = 8,
  includeBrackets = false,
): QuotePairingIssue[] {
  if (!blocks.length) return [];
  const allIssues: QuotePairingIssue[] = [
    ...scanPairedDelimKind(blocks, '“', '”', '中文双引号', true),
    ...scanPairedDelimKind(blocks, '「', '」', '直角引号', true),
  ];
  if (includeBrackets) {
    allIssues.push(
      ...scanPairedDelimKind(blocks, '【', '】', '方头括号【】', false),
      ...scanPairedDelimKind(blocks, '《', '》', '书名号《》', false),
      ...scanPairedDelimKind(blocks, '（', '）', '中文括号（）', false),
    );
  }
  for (const block of blocks) {
    if (!block.text.includes('"')) continue;
    const straightCount = (block.text.match(/"/gu) ?? []).length;
    if (straightCount % 2 !== 0) {
      allIssues.push({
        paragraph: block.number,
        reason: `英文直双引号数量为奇数(${straightCount})`,
        snippet: excerptAround(block.text, block.text.indexOf('"')),
      });
    }
  }
  const seen = new Set<string>();
  const deduped: QuotePairingIssue[] = [];
  for (const issue of allIssues.sort((a, b) => a.paragraph - b.paragraph)) {
    const key = `${issue.paragraph}:${issue.reason}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(issue);
    if (deduped.length >= maxIssues) break;
  }
  return deduped;
}

/**
 * Paragraph-aware quote pairing checker supporting standard Chinese multi-paragraph continuation quotes.
 */
export function findQuotePairingIssues(text: string, maxIssues = 8): QuotePairingIssue[] {
  return findQuotePairingIssuesFromBlocks(parseParagraphs(text), maxIssues, false);
}

function detectQuoteStructureBreakFromBlocks(
  origBlocks: readonly ParagraphBlock[],
  outBlocks: readonly ParagraphBlock[],
): { reason: string; issues: QuotePairingIssue[] } | null {
  const outIssues = findQuotePairingIssuesFromBlocks(outBlocks, 16, true);
  if (!outIssues.length) return null;

  const origIssues = findQuotePairingIssuesFromBlocks(origBlocks, 32, true);
  let newIssues = outIssues;
  if (origIssues.length > 0) {
    const origSnippets = new Set(origIssues.map((item) => item.snippet));
    const origReasonBudget = new Map<string, number>();
    for (const item of origIssues) {
      origReasonBudget.set(item.reason, (origReasonBudget.get(item.reason) ?? 0) + 1);
    }
    newIssues = outIssues.filter((item) => {
      const left = origReasonBudget.get(item.reason) ?? 0;
      if (origSnippets.has(item.snippet) || left > 0) {
        if (left > 0) origReasonBudget.set(item.reason, left - 1);
        return false;
      }
      return true;
    });
  }
  if (!newIssues.length) return null;
  const top = newIssues.slice(0, 8);
  const formatted = top.map((item) => `[P${item.paragraph}] ${item.reason}「${item.snippet}」`).join('；');
  const suffix = newIssues.length > top.length ? `（共 ${newIssues.length} 处）` : '';
  return { reason: `${formatted}${suffix}`, issues: top };
}

const PAUSE_TIC_RE =
  /没有立刻|没有出声|静了一瞬|静了片刻|停了一下|顿了一下|低头看了看|没有追问|没有接话|只是看着/gu;
const CONCRETE_CONTAINER_RE =
  /(?<noun>衣柜|木柜|铁柜|药柜|柜子|柜|抽屉|桌面|桌子|木桌|石桌|书桌|案几|床底|床头|床铺|枕头|枕|箱子|木箱|皮箱|铁箱|木盒|铁盒|锦盒|玉盒|纸盒|盒子|钱袋|布袋|麻袋|口袋|衣兜|帆布包|包裹|背包|书包|药罐|陶罐|瓦罐|铁罐|小罐|罐子|酒坛|坛子|瓷瓶|玉瓶|药瓶|瓶子|碗架|书架|货架|木架|架子|竹筐|背篓|药篓|铁锅|砂锅|灶台|水桶|木桶|脸盆|木盆|花盆|车厢|马车|船舱)(?<loc>里面|里头|当中|之内|上面|上头|之上|下面|底下|之下|外面|外头|之外|里|内|中|上|顶|下|底|外)(?![去来])/gu;

const LOC_POLE: Record<string, string> = {
  里: 'IN', 内: 'IN', 中: 'IN', 里面: 'IN', 里头: 'IN', 当中: 'IN', 之内: 'IN',
  上: 'ON', 顶: 'ON', 上面: 'ON', 上头: 'ON', 之上: 'ON',
  下: 'UNDER', 底: 'UNDER', 下面: 'UNDER', 底下: 'UNDER', 之下: 'UNDER',
  外: 'OUT', 外面: 'OUT', 外头: 'OUT', 之外: 'OUT',
};

function collectContainerPoles(blocks: readonly ParagraphBlock[]) {
  const map = new Map<string, { poles: Set<string>; firstParagraph: number; firstSnippet: string }>();
  for (const block of blocks) {
    for (const match of block.text.matchAll(CONCRETE_CONTAINER_RE)) {
      const noun = match.groups?.noun;
      const loc = match.groups?.loc;
      if (!noun || !loc) continue;
      let entry = map.get(noun);
      if (!entry) {
        entry = {
          poles: new Set<string>(),
          firstParagraph: block.number,
          firstSnippet: excerptAround(block.text, match.index ?? 0, 8, match[0].length + 10),
        };
        map.set(noun, entry);
      }
      entry.poles.add(LOC_POLE[loc] ?? loc);
    }
  }
  return map;
}

const COARSE_TERMS_BASE = ['扯淡', '卧槽', '我操', '他妈的', '妈的', '傻逼', '牛逼', '老子'];
const COARSE_TERMS_RESTRAINED = [...COARSE_TERMS_BASE, '玩意儿', '扯犊子', '糊弄', '屁话'];
const COARSE_TERMS_LIGHT = ['卧槽', '我操', '他妈的', '妈的', '傻逼', '牛逼'];
const SCRIPT_DIALOGUE_LINE_RE = /^\s*[\u4e00-\u9fff]{1,4}[：:]\s*[“「]/u;
const MARKDOWN_BOLD_RE = /\*\*[^*\n]{1,120}\*\*/gu;
const NEGATION_STRONG_RE = /(?:没有|并未|并非|不是|不能|不会|不敢|不想|不要|不再|绝不|从未|别再|并未)/gu;

function getCoarseTerms(register?: CoarseRegister): readonly string[] {
  if (register === 'restrained') return COARSE_TERMS_RESTRAINED;
  if (register === 'light') return COARSE_TERMS_LIGHT;
  return COARSE_TERMS_BASE;
}

function detectNegationFlips(
  origBlocks: readonly ParagraphBlock[],
  outBlocks: readonly ParagraphBlock[],
): NonNullable<FidelityDiff['negationFlips']> {
  if (origBlocks.length !== outBlocks.length || !origBlocks.length) return [];
  const flips: NonNullable<FidelityDiff['negationFlips']> = [];
  for (let i = 0; i < origBlocks.length && flips.length < 6; i += 1) {
    const a = origBlocks[i]!.text;
    const b = outBlocks[i]!.text;
    if (a === b || a.length < 12 || b.length < 12) continue;
    const aNeg = (a.match(NEGATION_STRONG_RE) ?? []).length;
    const bNeg = (b.match(NEGATION_STRONG_RE) ?? []).length;
    if (Math.abs(aNeg - bNeg) === 0 || (aNeg > 0 && bNeg > 0)) continue;
    // Only flag when paragraphs clearly correspond to the same sentence/action (high lexical overlap).
    if (paragraphBigramSimilarity(a, b) >= 0.48) {
      flips.push({
        paragraph: outBlocks[i]!.number,
        direction: aNeg > 0 ? 'dropped' : 'added',
        snippet: b.slice(0, 40),
      });
    }
  }
  return flips;
}

function findSentenceParagraph(blocks: readonly ParagraphBlock[], sentence: string): number | undefined {
  const probe = sentence.trim().slice(0, 18);
  if (!probe) return undefined;
  for (const b of blocks) if (b.text.includes(probe)) return b.number;
  const compactProbe = probe.replace(/\s+/gu, '');
  for (const b of blocks) if (b.text.replace(/\s+/gu, '').includes(compactProbe)) return b.number;
  return undefined;
}

/**
 * Deterministic zero-LLM repair for mechanical formatting defects injected during rewriting
 * (stray `**bold**` markers, script-style `名字：“` prefixes) when absent from `originalText`.
 */
export function autoFixMechanicalFidelity(
  originalText: string,
  rewrittenText: string,
): { content: string; fixes: string[] } {
  let content = rewrittenText;
  const fixes: string[] = [];
  if (!originalText.includes('**') && content.includes('**')) {
    const next = content.replace(/\*\*([^*\n]{1,120})\*\*/gu, '$1');
    if (next !== content) {
      content = next;
      fixes.push('移除误插 Markdown 粗体标记 **');
    }
  }
  const origHasScript = SCRIPT_DIALOGUE_LINE_RE.test(originalText);
  if (!origHasScript) {
    const lines = content.split('\n');
    let fixedLines = 0;
    const repaired = lines.map((ln) => {
      const m = ln.match(/^(\s*)([\u4e00-\u9fff]{1,4})[：:]\s*([“「].*)$/u);
      if (m) {
        fixedLines += 1;
        return `${m[1]}${m[2]}说，${m[3]}`;
      }
      return ln;
    });
    if (fixedLines >= 2) {
      content = repaired.join('\n');
      fixes.push(`修复 ${fixedLines} 处剧本式对白前缀`);
    }
  }
  return { content, fixes };
}

/**
 * Post-rewrite fidelity radar: single-pass pre-parsed context + structured issues + extensible rules.
 */
export function computeFidelityDiff(
  originalText: string,
  rewrittenText: string,
  knownEntities: string[] = [],
  serverFidelityAudit?: RawFidelityAudit | null,
  paragraphOffset = 0,
  options: FidelityDiffOptions = {},
): FidelityDiff {
  const orig = (originalText ?? '').includes('\r') ? (originalText ?? '').replace(/\r\n/g, '\n') : (originalText ?? '');
  const out = (rewrittenText ?? '').includes('\r') ? (rewrittenText ?? '').replace(/\r\n/g, '\n') : (rewrittenText ?? '');
  const origBlocks = parseParagraphs(orig);
  const outBlocks = parseParagraphs(out);

  // 1. Entities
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
      const loc = findFirstTokenLocation(origBlocks, name);
      missingEntities.push({ name, before, after, ...(loc ? { origParagraph: loc.paragraph, origSnippet: loc.snippet } : {}) });
    } else if (before >= 3 && after <= Math.floor(before / 2)) {
      droppedEntities.push({ name, before, after });
    }
  }

  // 2. Numbers
  const origNums = extractNumberTokens(orig);
  const outNums = extractNumberTokens(out);
  const missingNumbers: FidelityDiff['missingNumbers'] = [];
  for (const [token, before] of origNums.entries()) {
    if (!outNums.has(token)) {
      const loc = findFirstTokenLocation(origBlocks, token);
      missingNumbers.push({ token, before, ...(loc ? { origParagraph: loc.paragraph, origSnippet: loc.snippet } : {}) });
    }
  }
  missingNumbers.sort((a, b) => b.before - a.before || b.token.length - a.token.length);

  // 3. Cross-group time shift (within-group synonyms like 清晨→清早 do NOT false-positive)
  const origTimes = extractTimeAnchors(orig);
  const outTimes = extractTimeAnchors(out);
  const origTimeGroups = new Set([...origTimes].map((t) => TIME_TOKEN_GROUP.get(t)));
  const outTimeGroups = new Set([...outTimes].map((t) => TIME_TOKEN_GROUP.get(t)));
  const droppedTimes = [...origTimes].filter((t) => !outTimes.has(t) && !outTimeGroups.has(TIME_TOKEN_GROUP.get(t)));
  const addedTimes = [...outTimes].filter((t) => !origTimes.has(t) && !origTimeGroups.has(TIME_TOKEN_GROUP.get(t)));
  const timeShift =
    droppedTimes.length > 0 && addedTimes.length > 0
      ? {
          dropped: droppedTimes.slice(0, 6),
          added: addedTimes.slice(0, 6),
          droppedDetails: droppedTimes
            .slice(0, 6)
            .map((token) => {
              const loc = findFirstTokenLocation(origBlocks, token);
              return loc ? { token, origParagraph: loc.paragraph } : null;
            })
            .filter((x): x is { token: string; origParagraph: number } => x !== null),
          addedDetails: addedTimes
            .slice(0, 6)
            .map((token) => {
              const loc = findFirstTokenLocation(outBlocks, token);
              return loc ? { token, paragraph: loc.paragraph } : null;
            })
            .filter((x): x is { token: string; paragraph: number } => x !== null),
        }
      : null;

  // 4. Narration POV (single stripForNarration pass!)
  const origNarration = stripForNarration(orig);
  const origFirst = (origNarration.match(/我/gu) ?? []).length;
  let outNarration = '';
  let outFirst = 0;
  let pronounLeak: FidelityDiff['pronounLeak'] = null;
  if (origFirst === 0) {
    let totalCount = 0;
    const snippets: string[] = [];
    const locations: Array<{ paragraph: number; snippet: string }> = [];
    for (const block of outBlocks) {
      if (!block.text.includes('我')) continue;
      const bn = stripForNarration(block.text);
      for (const match of bn.matchAll(/我/gu)) {
        totalCount += 1;
        if (locations.length < 4) {
          const idx = match.index ?? 0;
          const snippet = bn.slice(Math.max(0, idx - 12), Math.min(bn.length, idx + 16)).replace(/\s+/gu, ' ').trim();
          if (snippet) {
            snippets.push(snippet);
            locations.push({ paragraph: block.number, snippet });
          }
        }
      }
    }
    if (totalCount > 0) pronounLeak = { count: totalCount, snippets, locations };
    outFirst = totalCount;
  } else {
    outNarration = stripForNarration(out);
    outFirst = (outNarration.match(/我/gu) ?? []).length;
  }
  const narrationChars = origNarration.replace(/\s+/gu, '').length;
  const minFirstCount = narrationChars <= 500 ? 2 : Math.max(4, Math.ceil(narrationChars / 250));
  const firstPersonDrop = origFirst >= minFirstCount && outFirst === 0 ? { before: origFirst, after: 0 } : null;

  // 5. Quotes & brackets (reuses pre-parsed blocks!)
  const quoteStructureBreak = detectQuoteStructureBreakFromBlocks(origBlocks, outBlocks);

  // 6. Pause tic spike
  const origPauseCount = (orig.match(PAUSE_TIC_RE) ?? []).length;
  const outPauseMatches: string[] = [];
  const pauseParas: number[] = [];
  for (const block of outBlocks) {
    const m = block.text.match(PAUSE_TIC_RE);
    if (m?.length) {
      outPauseMatches.push(...m);
      if (pauseParas.length < 8) pauseParas.push(block.number);
    }
  }
  const pauseTicSpike =
    outPauseMatches.length >= 3 && outPauseMatches.length >= origPauseCount + 2
      ? { before: origPauseCount, after: outPauseMatches.length, terms: [...new Set(outPauseMatches)].slice(0, 6), paragraphs: pauseParas }
      : null;

  // 7. Locative shift
  const origPoles = collectContainerPoles(origBlocks);
  const outPoles = collectContainerPoles(outBlocks);
  const locativeShift: NonNullable<FidelityDiff['locativeShift']> = [];
  for (const [noun, beforeEntry] of origPoles.entries()) {
    const afterEntry = outPoles.get(noun);
    if (!afterEntry || beforeEntry.poles.size !== 1 || afterEntry.poles.size !== 1) continue;
    const before = [...beforeEntry.poles][0]!;
    const after = [...afterEntry.poles][0]!;
    if (before !== after && locativeShift.length < 6) {
      locativeShift.push({ noun, before, after, paragraph: afterEntry.firstParagraph, snippet: afterEntry.firstSnippet });
    }
  }

  // 8. Dialogue shift, coarse terms (register-aware), markdown bold, script dialogue
  const origQuotes = (orig.match(DIALOGUE_QUOTE_RE) ?? []).length;
  const outQuotes = (out.match(DIALOGUE_QUOTE_RE) ?? []).length;
  const dialogueShift =
    origQuotes >= 4 && Math.abs(outQuotes - origQuotes) >= Math.max(3, Math.round(origQuotes * 0.35))
      ? { before: origQuotes, after: outQuotes }
      : null;

  const injectedCoarse = getCoarseTerms(options.coarseRegister).filter((t) => !orig.includes(t) && out.includes(t));
  const injectedCoarseLocations = injectedCoarse
    .map((term) => {
      const loc = findFirstTokenLocation(outBlocks, term);
      return loc ? { term, paragraph: loc.paragraph, snippet: loc.snippet } : null;
    })
    .filter((x): x is { term: string; paragraph: number; snippet: string } => x !== null);

  const injectedMarkdownBold: Array<{ paragraph: number; snippet: string }> = [];
  if (!orig.includes('**') && out.includes('**')) {
    for (const block of outBlocks) {
      if (!block.text.includes('**')) continue;
      for (const m of block.text.matchAll(MARKDOWN_BOLD_RE)) {
        injectedMarkdownBold.push({ paragraph: block.number, snippet: m[0].slice(0, 40) });
        if (injectedMarkdownBold.length >= 6) break;
      }
      if (injectedMarkdownBold.length >= 6) break;
    }
  }

  let origScriptCount = 0;
  for (const b of origBlocks) {
    for (const ln of b.text.split('\n')) if (SCRIPT_DIALOGUE_LINE_RE.test(ln)) origScriptCount += 1;
  }
  let outScriptCount = 0;
  const outScriptParas: number[] = [];
  for (const b of outBlocks) {
    let hits = 0;
    for (const ln of b.text.split('\n')) if (SCRIPT_DIALOGUE_LINE_RE.test(ln)) hits += 1;
    if (hits > 0) {
      outScriptCount += hits;
      if (outScriptParas.length < 8) outScriptParas.push(b.number);
    }
  }
  const scriptDialogueInjected =
    outScriptCount > origScriptCount && outScriptCount >= 2
      ? { before: origScriptCount, after: outScriptCount, paragraphs: outScriptParas }
      : null;

  // 9. Model fidelity issues + negation polarity flips + paragraph collapse
  const modelFidelityIssues: NonNullable<FidelityDiff['modelFidelityIssues']> = (serverFidelityAudit?.issues ?? [])
    .slice(0, 12)
    .map((item) => {
      const alignedPara =
        findSentenceParagraph(outBlocks, item.sentence) ??
        (typeof item.paragraph === 'number' ? item.paragraph + paragraphOffset : undefined);
      return {
        label: item.label,
        ...(alignedPara !== undefined ? { paragraph: alignedPara } : {}),
        sentence: item.sentence.slice(0, 120),
        ...(typeof item.p_fabricated_or_flipped === 'number' ? { pFabricated: item.p_fabricated_or_flipped } : {}),
        ...(typeof item.p_dropped_or_altered === 'number' ? { pAltered: item.p_dropped_or_altered } : {}),
      };
    });

  const negationFlips = detectNegationFlips(origBlocks, outBlocks);

  let maxOrigLine = 0;
  let maxOrigCommas = 0;
  for (const b of origBlocks) {
    if (b.text.length > maxOrigLine) maxOrigLine = b.text.length;
    const c = (b.text.match(/，/gu) ?? []).length;
    if (c > maxOrigCommas) maxOrigCommas = c;
  }
  let maxOutLine = 0;
  let maxOutCommas = 0;
  const collapsedParas: number[] = [];
  for (const b of outBlocks) {
    if (b.text.length > maxOutLine) maxOutLine = b.text.length;
    const c = (b.text.match(/，/gu) ?? []).length;
    if (c > maxOutCommas) maxOutCommas = c;
    if (collapsedParas.length < 6 && (b.text.length >= 240 || (maxOrigCommas <= 9 && c >= 14))) {
      collapsedParas.push(b.number);
    }
  }
  const paragraphCollapse =
    (origBlocks.length >= 8 && outBlocks.length <= Math.max(2, Math.floor(origBlocks.length / 3)) && maxOutLine >= 240 && maxOrigLine < 200) ||
    (maxOutLine >= 260 && maxOrigLine < 180 && maxOutLine >= maxOrigLine * 1.9) ||
    (maxOutCommas >= 14 && maxOrigCommas <= 9)
      ? {
          origLines: origBlocks.length,
          outLines: outBlocks.length,
          maxOrigLine,
          maxOutLine,
          maxOutCommas,
          ...(collapsedParas.length ? { paragraphs: collapsedParas } : {}),
        }
      : null;

  // 10. Structured issues + summary lines + custom plugins
  const issues: FidelityIssue[] = [];
  const summaryLines: string[] = [];
  const pushIssue = (code: string, severity: FidelityIssue['severity'], message: string, paragraph?: number, autoFixable?: boolean) => {
    summaryLines.push(message);
    issues.push({ code, severity, message, ...(paragraph !== undefined ? { paragraph } : {}), ...(autoFixable ? { autoFixable } : {}) });
  };

  if (quoteStructureBreak) {
    pushIssue('quote_break', 'hard', `对白引号结构破损：${quoteStructureBreak.reason}（请检查是否漏闭/吞并引号）`, quoteStructureBreak.issues[0]?.paragraph);
  }
  if (firstPersonDrop) {
    pushIssue('first_person_drop', 'hard', `疑似第一人称视角丢失：原稿旁白含「我」${firstPersonDrop.before} 处，改写后降至 0 处`);
  }
  if (pronounLeak) {
    const locs = pronounLeak.locations ?? [];
    const locPreview = locs.length
      ? locs.slice(0, 4).map((l) => `[P${l.paragraph}]「${l.snippet}」`).join('、')
      : `「${pronounLeak.snippets[0] ?? ''}」`;
    pushIssue('pronoun_leak', 'hard', `疑似引号吞并/人称串位：第三人称旁白出现未加引号的「我」(${pronounLeak.count}处：${locPreview})`, locs[0]?.paragraph);
  }
  if (injectedCoarse.length) {
    const locText = injectedCoarseLocations.length
      ? injectedCoarseLocations.map((l) => `[P${l.paragraph}]${l.term}「${l.snippet}」`).join('、')
      : injectedCoarse.join('、');
    pushIssue('injected_coarse', 'hard', `疑似文风窜味：原稿未出现却新增粗口/糙词[${locText}]`, injectedCoarseLocations[0]?.paragraph);
  }
  if (injectedMarkdownBold.length) {
    pushIssue(
      'markdown_bold',
      'hard',
      `Markdown粗体注入：${injectedMarkdownBold.slice(0, 4).map((m) => `[P${m.paragraph}]「${m.snippet}」`).join('、')}`,
      injectedMarkdownBold[0]?.paragraph,
      true,
    );
  }
  if (scriptDialogueInjected) {
    const pList = scriptDialogueInjected.paragraphs.length ? `（见 ${scriptDialogueInjected.paragraphs.map((n) => `P${n}`).join('/')}）` : '';
    pushIssue('script_dialogue', 'hard', `剧本式对白注入：新增「名字：“……”」格式（${scriptDialogueInjected.before}→${scriptDialogueInjected.after}处${pList}）`, scriptDialogueInjected.paragraphs[0], true);
  }
  const modelFabIssues = modelFidelityIssues.filter((i) => i.label === 'fabricated_or_flipped');
  if (modelFabIssues.length) {
    pushIssue(
      'model_fabricated',
      'hard',
      `LoRA-2语义反转/杜撰预警（${modelFabIssues.length}处）：${modelFabIssues.slice(0, 5).map((i) => `${i.paragraph ? `[P${i.paragraph}]` : ''}「${i.sentence.slice(0, 36)}」`).join('、')}`,
      modelFabIssues[0]?.paragraph,
    );
  }
  const modelAltIssues = modelFidelityIssues.filter((i) => i.label === 'dropped_or_altered');
  if (modelAltIssues.length) {
    pushIssue(
      'model_altered',
      'warn',
      `LoRA-2细节改动/遗漏提示（${modelAltIssues.length}处）：${modelAltIssues.slice(0, 4).map((i) => `${i.paragraph ? `[P${i.paragraph}]` : ''}「${i.sentence.slice(0, 32)}」`).join('、')}`,
      modelAltIssues[0]?.paragraph,
    );
  }
  if (locativeShift.length) {
    pushIssue(
      'locative_shift',
      'hard',
      `空间方位极性翻转：${locativeShift.map((s) => `[P${s.paragraph}]${s.noun}(${s.before}→${s.after}「${s.snippet}」)`).join('、')}`,
      locativeShift[0]?.paragraph,
    );
  }
  if (negationFlips.length) {
    pushIssue(
      'negation_flip',
      'hard',
      `肯定否定极性疑似翻转（${negationFlips.length}处）：${negationFlips.slice(0, 4).map((f) => `[P${f.paragraph}]${f.direction === 'dropped' ? '丢失否定' : '新增否定'}「${f.snippet}」`).join('、')}`,
      negationFlips[0]?.paragraph,
    );
  }
  if (pauseTicSpike) {
    const pList = pauseTicSpike.paragraphs.length ? `，见 ${pauseTicSpike.paragraphs.map((n) => `P${n}`).join('/')}` : '';
    pushIssue('pause_tic_spike', 'warn', `停顿套话激增（${pauseTicSpike.before}→${pauseTicSpike.after}处${pList}）：${pauseTicSpike.terms.join('、')}`, pauseTicSpike.paragraphs[0]);
  }
  if (paragraphCollapse) {
    const pList = collapsedParas.length ? `，见 ${collapsedParas.map((n) => `P${n}`).join('/')}` : '';
    pushIssue('paragraph_collapse', 'hard', `疑似段落粘连糊墙：最长段由 ${paragraphCollapse.maxOrigLine} 字膨胀至 ${paragraphCollapse.maxOutLine} 字（段数 ${paragraphCollapse.origLines}→${paragraphCollapse.outLines}${pList}）`, collapsedParas[0]);
  }
  if (timeShift) {
    const dropLabel = timeShift.droppedDetails.length ? timeShift.droppedDetails.map((d) => `${d.token}(原P${d.origParagraph})`).join('、') : timeShift.dropped.join('、');
    const addLabel = timeShift.addedDetails.length ? timeShift.addedDetails.map((a) => `${a.token}(P${a.paragraph})`).join('、') : timeShift.added.join('、');
    pushIssue('time_shift', 'warn', `时段锚点变动：消失[${dropLabel}] / 新增[${addLabel}]（请核对时间线是否错乱）`);
  }
  if (missingEntities.length) {
    pushIssue('missing_entity', 'hard', `专名/人物消失：${missingEntities.slice(0, 8).map((e) => `${e.name}(原${e.before}次→0${e.origParagraph ? `, 原P${e.origParagraph}` : ''})`).join('、')}`);
  }
  if (droppedEntities.length) {
    pushIssue('dropped_entity', 'warn', `专名频次骤降：${droppedEntities.slice(0, 6).map((e) => `${e.name}(${e.before}→${e.after})`).join('、')}`);
  }
  if (missingNumbers.length) {
    pushIssue('missing_number', 'warn', `数字/时间词变动：${missingNumbers.slice(0, 8).map((n) => (n.origParagraph ? `${n.token}(原P${n.origParagraph})` : n.token)).join('、')}`);
  }
  if (dialogueShift) {
    pushIssue('dialogue_shift', 'warn', `对白引号段数变化较大（${dialogueShift.before}→${dialogueShift.after}），请核对有无吞并或拆错对白`);
  }

  const allExtraRules = [...CUSTOM_FIDELITY_RULES, ...(options.extraRules ?? [])];
  if (allExtraRules.length) {
    const ctx: FidelityRuleContext = {
      orig,
      out,
      origBlocks,
      outBlocks,
      origNarration,
      outNarration: outNarration || stripForNarration(out),
      knownEntities,
      ...(options.coarseRegister ? { coarseRegister: options.coarseRegister } : {}),
    };
    for (const rule of allExtraRules) {
      for (const issue of rule.run(ctx)) {
        issues.push(issue);
        summaryLines.push(issue.message);
      }
    }
  }

  return {
    missingEntities: missingEntities.slice(0, 12),
    droppedEntities: droppedEntities.slice(0, 12),
    missingNumbers: missingNumbers.slice(0, 12),
    timeShift,
    pronounLeak,
    injectedCoarse,
    ...(injectedCoarseLocations.length ? { injectedCoarseLocations } : {}),
    paragraphCollapse,
    dialogueShift,
    firstPersonDrop,
    quoteStructureBreak,
    pauseTicSpike,
    ...(locativeShift.length ? { locativeShift } : {}),
    ...(injectedMarkdownBold.length ? { injectedMarkdownBold } : {}),
    ...(scriptDialogueInjected ? { scriptDialogueInjected } : {}),
    ...(modelFidelityIssues.length ? { modelFidelityIssues } : {}),
    ...(negationFlips.length ? { negationFlips } : {}),
    ...(issues.length ? { issues } : {}),
    summaryLines,
  };
}
