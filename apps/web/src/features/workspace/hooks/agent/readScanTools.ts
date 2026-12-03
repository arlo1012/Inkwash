import {
  computeArticleDiff,
  findRegressedDiffHunks,
  formatNumberedParagraphs,
  formatScanFeedbackForAgent,
  getHeadRevision,
  type AgentToolExecutor,
  type RevisionNode,
} from '@inkwash/core';
import type { AgentToolRuntime } from './types';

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
    const { formatted, totalParagraphs, shownRange } = formatNumberedParagraphs(
      head.content,
      args.fromParagraph,
      args.toParagraph,
    );
    const rangeDesc = shownRange
      ? `第 ${shownRange.from}-${shownRange.to} 段 / 共 ${totalParagraphs} 段`
      : '空正文';
    return {
      ok: true,
      summary: `读取 ${rangeDesc}`,
      contentForModel: [
        `【当前工作稿｜${rangeDesc}】`,
        ...(activeScope
          ? [
              `【本轮当前有效选区（基于最新 ${totalParagraphs} 段）】${rt.formatCurrentScopeLabel(cur)}`,
            ]
          : []),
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
            extras.push(
              [
                `【⚠️ 绿段 AI 味严重退化告警】对比改前基准版本（${prevScanned.id}），以下段落出现明显退化：${details}。`,
                `严禁带着退化红段收工！请立刻调用 revert_paragraphs(paragraphs=[${regNums.join(', ')}], targetRevisionId="${prevScanned.id}") 将退化段落字节级复原，再仅用 replace_snippets 最小修正出错词句；或（仅当确属大段补事实且非 llm-only 时）仅对这 ${regNums.length} 个段号调用 1 次 run_inkwash_patch 洗回绿段。`,
              ].join('\n'),
            );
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
