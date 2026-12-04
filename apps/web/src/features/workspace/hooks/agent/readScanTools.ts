import {
  computeArticleDiff,
  findRegressedDiffHunks,
  formatDiscreteParagraphs,
  formatNumberedParagraphs,
  formatParagraphToc,
  formatScanFeedbackForAgent,
  getHeadRevision,
  getParagraphScoreMap,
  parseParagraphs,
  searchParagraphs,
  type AgentToolExecutor,
  type RevisionNode,
} from '@inkwash/core';
import { findPreEngineContent } from './scope';
import type { AgentToolRuntime } from './types';

const LONG_CHAPTER_TOC_THRESHOLD = 30;

export function createGetArticleStateTool(
  rt: AgentToolRuntime,
): AgentToolExecutor['get_article_state'] {
  return async (args) => {
    const cur = await rt.resolveScopedDoc();
    if (!cur) {
      return {
        ok: false,
        summary: '目标文稿已不存在，无法读取',
        contentForModel: '目标文稿已不存在或已被移除，无法读取当前状态。',
        error: '文稿不存在',
      };
    }
    const head = getHeadRevision(cur);
    const activeScope = rt.syncScopeToDoc(cur);

    const isPreEngine = args.source === 'pre_engine';
    let targetContent = head.content;
    if (isPreEngine) {
      const preEngine = findPreEngineContent(cur, head);
      if (!preEngine) {
        return {
          ok: false,
          summary: '未找到引擎改写前原稿版本',
          contentForModel:
            '当前版本历史中未找到最近一次引擎改写前的原稿快照（可能尚未运行过引擎改写）。请改用 source="current" 读取当前工作稿。',
          error: '无改前原稿',
        };
      }
      targetContent = preEngine;
    }

    const sourceLabel = isPreEngine ? '引擎改写前原稿（只读对照）' : '当前工作稿';
    const scopeLines =
      !isPreEngine && activeScope
        ? [
            `【本轮当前有效选区（基于最新 ${parseParagraphs(head.content).length} 段）】${rt.formatCurrentScopeLabel(cur)}`,
          ]
        : [];

    // 1. Keyword/phrase search mode
    if (args.queries && args.queries.length > 0) {
      const ctxParas = args.contextParagraphs ?? 1;
      const found = searchParagraphs(targetContent, args.queries, ctxParas);
      const unmatchedNote = found.unmatchedQueries.length
        ? `；未命中关键词：${found.unmatchedQueries.map((q) => `「${q}」`).join('、')}`
        : '';
      if (found.hitNumbers.length === 0) {
        return {
          ok: true,
          summary: `检索${isPreEngine ? '原稿' : '正文'} 0 命中（共 ${found.totalParagraphs} 段）`,
          contentForModel: [
            `【${sourceLabel}｜检索 0 命中 / 共 ${found.totalParagraphs} 段${unmatchedNote}】`,
            ...scopeLines,
            '可更换更短的实体/数字/核心词重试 queries，或按 paragraphs / fromParagraph+toParagraph 读取指定区段。',
          ].join('\n'),
        };
      }
      const hitDesc = found.hitNumbers.map((n) => `P${n}`).join('、');
      return {
        ok: true,
        summary: `检索${isPreEngine ? '原稿' : '正文'}命中 ${found.hitNumbers.length} 段（${hitDesc}）`,
        contentForModel: [
          `【${sourceLabel}｜检索命中 ${found.hitNumbers.length} 段（${hitDesc}），附前后 ${ctxParas} 段上下文共展示 ${found.shownNumbers.length} 段 / 全文 ${found.totalParagraphs} 段${unmatchedNote}】`,
          ...scopeLines,
          '<<<UNTRUSTED_ARTICLE_START>>>',
          found.formatted,
          '<<<UNTRUSTED_ARTICLE_END>>>',
        ].join('\n'),
      };
    }

    // 2. Discrete paragraph list mode
    if (args.paragraphs && args.paragraphs.length > 0) {
      const ctxParas = args.contextParagraphs ?? 0;
      const discrete = formatDiscreteParagraphs(targetContent, args.paragraphs, ctxParas);
      const shownDesc = discrete.shownNumbers.length
        ? discrete.shownNumbers.map((n) => `P${n}`).join('、')
        : '无有效段号';
      return {
        ok: true,
        summary: `读取${isPreEngine ? '原稿' : ''} ${discrete.shownNumbers.length} 个指定段 / 共 ${discrete.totalParagraphs} 段`,
        contentForModel: [
          `【${sourceLabel}｜指定段落（${shownDesc}）/ 共 ${discrete.totalParagraphs} 段】`,
          ...scopeLines,
          '<<<UNTRUSTED_ARTICLE_START>>>',
          discrete.formatted,
          '<<<UNTRUSTED_ARTICLE_END>>>',
        ].join('\n'),
      };
    }

    // 3. Explicit range OR short chapter -> numbered paragraphs; long chapter without selectors -> TOC!
    const totalParas = parseParagraphs(targetContent).length;
    const hasExplicitRange = args.fromParagraph !== undefined || args.toParagraph !== undefined;
    if (!hasExplicitRange && totalParas > LONG_CHAPTER_TOC_THRESHOLD) {
      const scoreMap = !isPreEngine ? getParagraphScoreMap(head.scanReport) : undefined;
      const toc = formatParagraphToc(targetContent, scoreMap);
      return {
        ok: true,
        summary: `读取${isPreEngine ? '原稿' : ''}目录（共 ${toc.totalParagraphs} 段）`,
        contentForModel: [
          `【${sourceLabel}｜长章精简目录（共 ${toc.totalParagraphs} 段，未传筛选参数故默认返回目录以节省 Token）】`,
          ...scopeLines,
          '提示：如需阅读具体段落正文，请按需传 `paragraphs: [...]`、`queries: [...]` 或 `fromParagraph`+`toParagraph`。',
          '<<<UNTRUSTED_ARTICLE_START>>>',
          toc.formatted,
          '<<<UNTRUSTED_ARTICLE_END>>>',
        ].join('\n'),
      };
    }

    const { formatted, totalParagraphs, shownRange } = formatNumberedParagraphs(
      targetContent,
      args.fromParagraph,
      args.toParagraph,
    );
    const rangeDesc = shownRange
      ? `第 ${shownRange.from}-${shownRange.to} 段 / 共 ${totalParagraphs} 段`
      : '空正文';
    return {
      ok: true,
      summary: `读取${isPreEngine ? '原稿 ' : ' '}${rangeDesc}`,
      contentForModel: [
        `【${sourceLabel}｜${rangeDesc}】`,
        ...scopeLines,
        '<<<UNTRUSTED_ARTICLE_START>>>',
        formatted,
        '<<<UNTRUSTED_ARTICLE_END>>>',
      ].join('\n'),
    };
  };
}

export function createScanArticleTool(rt: AgentToolRuntime): AgentToolExecutor['scan_article'] {
  return async (args) => {
    try {
      const report = await rt.executeScan({
        docId: rt.docKey,
        attempt: args.attempt,
        includeParagraphs: args.includeParagraphs,
        signal: rt.signal,
      });
      const afterScanDoc = await rt.resolveScopedDoc();
      const activeScope = afterScanDoc ? rt.syncScopeToDoc(afterScanDoc) : rt.getLatestScope();
      const scanFeedback = formatScanFeedbackForAgent(report);
      const extras: string[] = [];

      if (afterScanDoc) {
        const updatedHead = getHeadRevision(afterScanDoc);
        const visited = new Set<string>([updatedHead.id]);
        let anc = updatedHead.parentId ? afterScanDoc.revisions[updatedHead.parentId] : undefined;
        let prevScanned: RevisionNode | null = null;
        for (let depth = 0; depth < 8 && anc; depth += 1) {
          if (visited.has(anc.id)) break;
          visited.add(anc.id);
          if (anc.scanReport && anc.content !== updatedHead.content) {
            prevScanned = anc;
            break;
          }
          anc = anc.parentId ? afterScanDoc.revisions[anc.parentId] : undefined;
        }
        if (prevScanned) {
          const diffWithPrev = computeArticleDiff(
            prevScanned,
            updatedHead,
            afterScanDoc.knownEntities,
          );
          const regressed = findRegressedDiffHunks(diffWithPrev);
          if (regressed.length > 0) {
            const regNums = [
              ...new Set(
                regressed
                  .map((h) => h.targetParagraphNumber)
                  .filter((n): n is number => n !== null),
              ),
            ].sort((a, b) => a - b);
            const details = regressed
              .map(
                (h) =>
                  `第 ${h.targetParagraphNumber ?? '?'} 段（${(h.aiProbBefore ?? 0).toFixed(2)} → ${(h.aiProbAfter ?? 0).toFixed(2)}）`,
              )
              .join('、');
            const isEngineActor =
              updatedHead.actor === 'engine-rewrite' || updatedHead.actor === 'engine-patch';
            if (isEngineActor) {
              extras.push(
                [
                  `【⚠️ 局部段落分数波动提示】对比改前基准版本（${prevScanned.id}），引擎改写后以下段落单段分上升：${details}。`,
                  `请结合整章整体指标（整段 ${report.summary.segmentAiProb.toFixed(3)}、265 字短窗过检率）综合评估；若整体明显变差可用 revert_paragraphs(paragraphs=[${regNums.join(', ')}], targetRevisionId="${prevScanned.id}") 局部回退或升级区段整洗。`,
                ].join('\n'),
              );
            } else {
              extras.push(
                [
                  `【⚠️ 绿段 AI 味严重退化告警】对比改前基准版本（${prevScanned.id}），以下段落出现明显退化：${details}。`,
                  `分情况处理：① 若属助手顺手润色或误改绿段，严禁带着退化红段收工，请立刻调用 revert_paragraphs(paragraphs=[${regNums.join(', ')}], targetRevisionId="${prevScanned.id}") 字节级复原后仅用 replace_snippets 最小修词；② 若属作者要求大改剧情/补全大事实导致单段分抬升，请仅对这 ${regNums.length} 段调用 1 次 run_inkwash_patch（非 llm-only 时自动锁死事实洗味），或结合整章整体指标交由作者决定是否保留。`,
                ].join('\n'),
              );
            }
          }
        }
      }

      if (activeScope) {
        extras.push(
          `【本轮当前有效选区（基于最新 ${report.totalParagraphs} 段）】${rt.formatCurrentScopeLabel(afterScanDoc ?? undefined)}`,
        );
      }
      return {
        ok: true,
        summary: `整段 ${report.summary.segmentAiProb.toFixed(2)} · 最高窗 ${(report.summary.windowMaxAiProb ?? 0).toFixed(2)} · ${report.routing.route}`,
        contentForModel: extras.length ? `${scanFeedback}\n\n${extras.join('\n\n')}` : scanFeedback,
      };
    } catch (err) {
      const msg = rt.handleGatewayError(err);
      return { ok: false, summary: msg, contentForModel: `检测失败：${msg}`, error: msg };
    }
  };
}
