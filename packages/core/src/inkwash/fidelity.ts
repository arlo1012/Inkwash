import type { FidelityDiff, RawFidelityAudit } from '../schemas/inkwash.js';
import { parseParagraphs, type ParagraphBlock } from './paragraphs.js';

export interface QuotePairingIssue {
  paragraph: number;
  reason: string;
  snippet: string;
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
  const prefix = start > 0 ? '…' : '';
  const suffix = end < text.length ? '…' : '';
  return `${prefix}${core}${suffix}`;
}

function findFirstTokenLocation(
  blocks: readonly ParagraphBlock[],
  token: string,
): { paragraph: number; snippet: string } | null {
  for (const block of blocks) {
    const idx = block.text.indexOf(token);
    if (idx !== -1) {
      return {
        paragraph: block.number,
        snippet: excerptAround(block.text, idx, 8, token.length + 10),
      };
    }
  }
  return null;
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
  outBlocks: readonly ParagraphBlock[],
): {
  count: number;
  snippets: string[];
  locations: Array<{ paragraph: number; snippet: string }>;
} | null {
  const origNarration = stripForNarration(orig);
  const origFirst = (origNarration.match(/我/gu) ?? []).length;
  if (origFirst > 0) return null;

  let totalCount = 0;
  const snippets: string[] = [];
  const locations: Array<{ paragraph: number; snippet: string }> = [];
  for (const block of outBlocks) {
    const outNarration = stripForNarration(block.text);
    for (const match of outNarration.matchAll(/我/gu)) {
      totalCount += 1;
      if (locations.length < 4) {
        const idx = match.index ?? 0;
        const snippet = outNarration
          .slice(Math.max(0, idx - 12), Math.min(outNarration.length, idx + 16))
          .replace(/\s+/gu, ' ')
          .trim();
        if (snippet) {
          snippets.push(snippet);
          locations.push({ paragraph: block.number, snippet });
        }
      }
    }
  }
  return totalCount > 0 ? { count: totalCount, snippets, locations } : null;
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

function scanPairedQuoteKind(
  blocks: readonly ParagraphBlock[],
  openChar: string,
  closeChar: string,
  label: string,
): QuotePairingIssue[] {
  const issues: QuotePairingIssue[] = [];
  for (let idx = 0; idx < blocks.length; idx += 1) {
    const block = blocks[idx]!;
    const text = block.text;
    let depth = 0;
    let openPos = -1;
    let reportedInPara = false;

    for (let pos = 0; pos < text.length; pos += 1) {
      const ch = text[pos]!;
      if (ch === openChar) {
        if (depth !== 0) {
          issues.push({
            paragraph: block.number,
            reason: `${label}左引号嵌套未闭合`,
            snippet: excerptAround(text, pos),
          });
          reportedInPara = true;
          openPos = pos;
          depth = 1;
        } else {
          depth = 1;
          openPos = pos;
        }
      } else if (ch === closeChar) {
        if (depth !== 1) {
          issues.push({
            paragraph: block.number,
            reason: `${label}右引号多余或出现在左引号前`,
            snippet: excerptAround(text, pos),
          });
          reportedInPara = true;
          depth = 0;
          openPos = -1;
        } else {
          depth = 0;
          openPos = -1;
        }
      }
    }

    if (depth !== 0 && !reportedInPara) {
      // Standard Chinese multi-paragraph continuation quote:
      // paragraph starts with openChar, remains open at paragraph end, and next paragraph starts with openChar.
      const nextBlock = blocks[idx + 1];
      const validContinuation =
        text.startsWith(openChar) && Boolean(nextBlock && nextBlock.text.startsWith(openChar));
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

/**
 * Paragraph-aware quote pairing checker supporting standard Chinese multi-paragraph continuation quotes
 * (`“...` followed by a paragraph starting with `“` until final closing `”`).
 */
export function findQuotePairingIssues(text: string, maxIssues = 8): QuotePairingIssue[] {
  const blocks = parseParagraphs(text);
  if (!blocks.length) return [];
  const allIssues: QuotePairingIssue[] = [
    ...scanPairedQuoteKind(blocks, '“', '”', '中文双引号'),
    ...scanPairedQuoteKind(blocks, '「', '」', '直角引号'),
  ];

  for (const block of blocks) {
    const straightCount = (block.text.match(/"/gu) ?? []).length;
    if (straightCount % 2 !== 0) {
      const pos = block.text.indexOf('"');
      allIssues.push({
        paragraph: block.number,
        reason: `英文直双引号数量为奇数(${straightCount})`,
        snippet: excerptAround(block.text, pos >= 0 ? pos : 0),
      });
    }
  }

  // Deduplicate by (paragraph, reason) and sort by paragraph number.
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

function detectQuoteStructureBreak(
  orig: string,
  out: string,
): { reason: string; issues: QuotePairingIssue[] } | null {
  const outIssues = findQuotePairingIssues(out, 16);
  if (!outIssues.length) return null;

  const origIssues = findQuotePairingIssues(orig, 32);
  let newIssues = outIssues;
  if (origIssues.length > 0) {
    // Only suppress issues whose exact snippet (or identical reason budget) already existed in orig,
    // so a single broken quote in orig NEVER mutes newly introduced quote breaks in out.
    const origSnippets = new Set(origIssues.map((item) => item.snippet));
    const origReasonBudget = new Map<string, number>();
    for (const item of origIssues) {
      origReasonBudget.set(item.reason, (origReasonBudget.get(item.reason) ?? 0) + 1);
    }
    const filtered: QuotePairingIssue[] = [];
    for (const item of outIssues) {
      if (origSnippets.has(item.snippet)) {
        const left = origReasonBudget.get(item.reason) ?? 0;
        if (left > 0) origReasonBudget.set(item.reason, left - 1);
        continue;
      }
      const left = origReasonBudget.get(item.reason) ?? 0;
      if (left > 0) {
        origReasonBudget.set(item.reason, left - 1);
        continue;
      }
      filtered.push(item);
    }
    newIssues = filtered;
  }

  if (!newIssues.length) return null;
  const top = newIssues.slice(0, 8);
  const formatted = top
    .map((item) => `[P${item.paragraph}] ${item.reason}「${item.snippet}」`)
    .join('；');
  const suffix = newIssues.length > top.length ? `（共 ${newIssues.length} 处）` : '';
  return {
    reason: `${formatted}${suffix}`,
    issues: top,
  };
}

const PAUSE_TIC_RE =
  /没有立刻|没有出声|静了一瞬|静了片刻|停了一下|顿了一下|低头看了看|没有追问|没有接话|只是看着/gu;

function detectPauseTicSpike(
  orig: string,
  outBlocks: readonly ParagraphBlock[],
): { before: number; after: number; terms: string[]; paragraphs: number[] } | null {
  const origMatches = orig.match(PAUSE_TIC_RE) ?? [];
  const outMatches: string[] = [];
  const hitParagraphs: number[] = [];
  for (const block of outBlocks) {
    const m = block.text.match(PAUSE_TIC_RE);
    if (m && m.length > 0) {
      outMatches.push(...m);
      if (hitParagraphs.length < 8) hitParagraphs.push(block.number);
    }
  }
  if (outMatches.length >= 3 && outMatches.length >= origMatches.length + 2) {
    const terms = [...new Set(outMatches)].slice(0, 6);
    return {
      before: origMatches.length,
      after: outMatches.length,
      terms,
      paragraphs: hitParagraphs,
    };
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

function collectContainerPoles(
  blocks: readonly ParagraphBlock[],
): Map<string, { poles: Set<string>; firstParagraph: number; firstSnippet: string }> {
  const map = new Map<
    string,
    { poles: Set<string>; firstParagraph: number; firstSnippet: string }
  >();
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
      entry.poles.add(locativePole(loc));
    }
  }
  return map;
}

function detectLocativeShift(
  origBlocks: readonly ParagraphBlock[],
  outBlocks: readonly ParagraphBlock[],
): Array<{ noun: string; before: string; after: string; paragraph: number; snippet: string }> {
  const origPoles = collectContainerPoles(origBlocks);
  const outPoles = collectContainerPoles(outBlocks);
  const shifts: Array<{
    noun: string;
    before: string;
    after: string;
    paragraph: number;
    snippet: string;
  }> = [];
  for (const [noun, beforeEntry] of origPoles.entries()) {
    const afterEntry = outPoles.get(noun);
    if (!afterEntry || beforeEntry.poles.size !== 1 || afterEntry.poles.size !== 1) continue;
    const before = [...beforeEntry.poles][0]!;
    const after = [...afterEntry.poles][0]!;
    if (before !== after) {
      shifts.push({
        noun,
        before,
        after,
        paragraph: afterEntry.firstParagraph,
        snippet: afterEntry.firstSnippet,
      });
    }
  }
  return shifts.slice(0, 6);
}

const COARSE_TERMS = ['扯淡', '卧槽', '我操', '他妈的', '妈的', '傻逼', '牛逼', '老子'];
const SCRIPT_DIALOGUE_LINE_RE = /^\s*[\u4e00-\u9fff]{1,4}[：:]\s*[“「]/u;
const MARKDOWN_BOLD_RE = /\*\*[^*\n]{1,120}\*\*/gu;

function findSentenceParagraph(blocks: readonly ParagraphBlock[], sentence: string): number | undefined {
  const probe = sentence.trim().slice(0, 18);
  if (!probe) return undefined;
  for (const b of blocks) {
    if (b.text.includes(probe)) return b.number;
  }
  const compactProbe = probe.replace(/\s+/gu, '');
  for (const b of blocks) {
    if (b.text.replace(/\s+/gu, '').includes(compactProbe)) return b.number;
  }
  return undefined;
}

/**
 * Post-rewrite fidelity radar (runs client-side deterministic checks and optionally merges
 * server-side LoRA-2 sentence fidelity audit issues with 1-based [Pn] coordinates).
 */
export function computeFidelityDiff(
  originalText: string,
  rewrittenText: string,
  knownEntities: string[] = [],
  serverFidelityAudit?: RawFidelityAudit | null,
  paragraphOffset = 0,
): FidelityDiff {
  const orig = (originalText ?? '').replace(/\r\n/g, '\n');
  const out = (rewrittenText ?? '').replace(/\r\n/g, '\n');
  const origBlocks = parseParagraphs(orig);
  const outBlocks = parseParagraphs(out);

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
      missingEntities.push({
        name,
        before,
        after,
        ...(loc ? { origParagraph: loc.paragraph, origSnippet: loc.snippet } : {}),
      });
    } else if (before >= 3 && after <= Math.floor(before / 2)) {
      droppedEntities.push({ name, before, after });
    }
  }

  const origNums = extractNumberTokens(orig);
  const outNums = extractNumberTokens(out);
  const missingNumbers: FidelityDiff['missingNumbers'] = [];
  for (const [token, before] of origNums.entries()) {
    if (!outNums.has(token)) {
      const loc = findFirstTokenLocation(origBlocks, token);
      missingNumbers.push({
        token,
        before,
        ...(loc ? { origParagraph: loc.paragraph, origSnippet: loc.snippet } : {}),
      });
    }
  }
  missingNumbers.sort((a, b) => b.before - a.before || b.token.length - a.token.length);

  const origTimes = extractTimeAnchors(orig);
  const outTimes = extractTimeAnchors(out);
  const droppedTimes = [...origTimes].filter((t) => !outTimes.has(t));
  const addedTimes = [...outTimes].filter((t) => !origTimes.has(t));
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

  const pronounLeak = detectThirdPersonPronounLeak(orig, outBlocks);
  const firstPersonDrop = detectFirstPersonDrop(orig, out);
  const quoteStructureBreak = detectQuoteStructureBreak(orig, out);
  const pauseTicSpike = detectPauseTicSpike(orig, outBlocks);
  const locativeShift = detectLocativeShift(origBlocks, outBlocks);

  const origQuotes = countDialogueQuotes(orig);
  const outQuotes = countDialogueQuotes(out);
  const quoteDelta = Math.abs(outQuotes - origQuotes);
  const dialogueShift =
    origQuotes >= 4 && quoteDelta >= Math.max(3, Math.round(origQuotes * 0.35))
      ? { before: origQuotes, after: outQuotes }
      : null;

  const injectedCoarse = COARSE_TERMS.filter((term) => !orig.includes(term) && out.includes(term));
  const injectedCoarseLocations: Array<{ term: string; paragraph: number; snippet: string }> = [];
  for (const term of injectedCoarse) {
    const loc = findFirstTokenLocation(outBlocks, term);
    if (loc) {
      injectedCoarseLocations.push({ term, paragraph: loc.paragraph, snippet: loc.snippet });
    }
  }

  const injectedMarkdownBold: Array<{ paragraph: number; snippet: string }> = [];
  if (!orig.includes('**') && out.includes('**')) {
    for (const block of outBlocks) {
      for (const m of block.text.matchAll(MARKDOWN_BOLD_RE)) {
        injectedMarkdownBold.push({ paragraph: block.number, snippet: m[0].slice(0, 40) });
        if (injectedMarkdownBold.length >= 6) break;
      }
      if (injectedMarkdownBold.length >= 6) break;
    }
  }

  const origScriptCount = orig
    .split('\n')
    .filter((ln) => SCRIPT_DIALOGUE_LINE_RE.test(ln)).length;
  let outScriptCount = 0;
  const outScriptParas: number[] = [];
  for (const b of outBlocks) {
    const hits = b.text.split('\n').filter((ln) => SCRIPT_DIALOGUE_LINE_RE.test(ln)).length;
    if (hits > 0) {
      outScriptCount += hits;
      if (outScriptParas.length < 8) outScriptParas.push(b.number);
    }
  }
  const scriptDialogueInjected =
    outScriptCount > origScriptCount && outScriptCount >= 2
      ? {
          before: origScriptCount,
          after: outScriptCount,
          paragraphs: outScriptParas,
        }
      : null;

  const modelFidelityIssues: NonNullable<FidelityDiff['modelFidelityIssues']> = [];
  if (serverFidelityAudit?.issues?.length) {
    for (const item of serverFidelityAudit.issues.slice(0, 12)) {
      const alignedPara =
        findSentenceParagraph(outBlocks, item.sentence) ??
        (typeof item.paragraph === 'number' ? item.paragraph + paragraphOffset : undefined);
      modelFidelityIssues.push({
        label: item.label,
        ...(alignedPara !== undefined ? { paragraph: alignedPara } : {}),
        sentence: item.sentence.slice(0, 120),
        ...(typeof item.p_fabricated_or_flipped === 'number'
          ? { pFabricated: item.p_fabricated_or_flipped }
          : {}),
        ...(typeof item.p_dropped_or_altered === 'number'
          ? { pAltered: item.p_dropped_or_altered }
          : {}),
      });
    }
  }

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
  const collapsedParas = outBlocks
    .filter(
      (b) =>
        b.text.length >= 240 || (maxOrigCommas <= 9 && (b.text.match(/，/gu) ?? []).length >= 14),
    )
    .slice(0, 6)
    .map((b) => b.number);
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
          ...(collapsedParas.length ? { paragraphs: collapsedParas } : {}),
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
    const locPreview = pronounLeak.locations.length
      ? pronounLeak.locations
          .slice(0, 4)
          .map((l) => `[P${l.paragraph}]「${l.snippet}」`)
          .join('、')
      : `「${pronounLeak.snippets[0] ?? ''}」`;
    summaryLines.push(
      `疑似引号吞并/人称串位：第三人称旁白出现未加引号的「我」(${pronounLeak.count}处：${locPreview})`,
    );
  }
  if (injectedCoarse.length) {
    const locText = injectedCoarseLocations.length
      ? injectedCoarseLocations.map((l) => `[P${l.paragraph}]${l.term}「${l.snippet}」`).join('、')
      : injectedCoarse.join('、');
    summaryLines.push(`疑似文风窜味：原稿未出现却新增粗口/糙词[${locText}]`);
  }
  if (injectedMarkdownBold.length) {
    summaryLines.push(
      `Markdown粗体注入：${injectedMarkdownBold
        .slice(0, 4)
        .map((m) => `[P${m.paragraph}]「${m.snippet}」`)
        .join('、')}`,
    );
  }
  if (scriptDialogueInjected) {
    const pList = scriptDialogueInjected.paragraphs.length
      ? `（见 ${scriptDialogueInjected.paragraphs.map((n) => `P${n}`).join('/')}）`
      : '';
    summaryLines.push(
      `剧本式对白注入：新增「名字：“……”」格式（${scriptDialogueInjected.before}→${scriptDialogueInjected.after}处${pList}）`,
    );
  }
  const modelFabIssues = modelFidelityIssues.filter((i) => i.label === 'fabricated_or_flipped');
  if (modelFabIssues.length) {
    summaryLines.push(
      `LoRA-2语义反转/杜撰预警（${modelFabIssues.length}处）：${modelFabIssues
        .slice(0, 5)
        .map((i) => `${i.paragraph ? `[P${i.paragraph}]` : ''}「${i.sentence.slice(0, 36)}」`)
        .join('、')}`,
    );
  }
  const modelAltIssues = modelFidelityIssues.filter((i) => i.label === 'dropped_or_altered');
  if (modelAltIssues.length) {
    summaryLines.push(
      `LoRA-2细节改动/遗漏提示（${modelAltIssues.length}处）：${modelAltIssues
        .slice(0, 4)
        .map((i) => `${i.paragraph ? `[P${i.paragraph}]` : ''}「${i.sentence.slice(0, 32)}」`)
        .join('、')}`,
    );
  }
  if (locativeShift.length) {
    summaryLines.push(
      `空间方位极性翻转：${locativeShift
        .map((s) => `[P${s.paragraph}]${s.noun}(${s.before}→${s.after}「${s.snippet}」)`)
        .join('、')}`,
    );
  }
  if (pauseTicSpike) {
    const pList = pauseTicSpike.paragraphs.length
      ? `，见 ${pauseTicSpike.paragraphs.map((n) => `P${n}`).join('/')}`
      : '';
    summaryLines.push(
      `停顿套话激增（${pauseTicSpike.before}→${pauseTicSpike.after}处${pList}）：${pauseTicSpike.terms.join('、')}`,
    );
  }
  if (paragraphCollapse) {
    const pList = collapsedParas.length
      ? `，见 ${collapsedParas.map((n) => `P${n}`).join('/')}`
      : '';
    summaryLines.push(
      `疑似段落粘连糊墙：最长段由 ${paragraphCollapse.maxOrigLine} 字膨胀至 ${paragraphCollapse.maxOutLine} 字（段数 ${paragraphCollapse.origLines}→${paragraphCollapse.outLines}${pList}）`,
    );
  }
  if (timeShift) {
    const dropLabel = timeShift.droppedDetails.length
      ? timeShift.droppedDetails.map((d) => `${d.token}(原P${d.origParagraph})`).join('、')
      : timeShift.dropped.join('、');
    const addLabel = timeShift.addedDetails.length
      ? timeShift.addedDetails.map((a) => `${a.token}(P${a.paragraph})`).join('、')
      : timeShift.added.join('、');
    summaryLines.push(
      `时段锚点变动：消失[${dropLabel}] / 新增[${addLabel}]（请核对时间线是否错乱）`,
    );
  }
  if (missingEntities.length) {
    summaryLines.push(
      `专名/人物消失：${missingEntities
        .slice(0, 8)
        .map(
          (e) => `${e.name}(原${e.before}次→0${e.origParagraph ? `, 原P${e.origParagraph}` : ''})`,
        )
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
        .map((n) => (n.origParagraph ? `${n.token}(原P${n.origParagraph})` : n.token))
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
    summaryLines,
  };
}
