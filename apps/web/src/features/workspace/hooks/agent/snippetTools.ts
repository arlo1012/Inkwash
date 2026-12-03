import {
  applySnippetEdits,
  commitRevision,
  computeFidelityDiff,
  detectAiOriginalRevert,
  formatParagraphRanges,
  getHeadRevision,
  getParagraphScoreMap,
  GREEN_PARAGRAPH_AI_THRESHOLD,
  mergeParagraphNumbers,
  type AgentToolExecutor,
  type FidelityDiff,
  type RevisionNode,
} from '@inkwash/core';
import { resolveEditActor } from './patchTools';
import { findPreEngineContent, mapRangesToHead } from './scope';
import type { AgentToolRuntime, ToolCtx } from './types';

export function createReplaceSnippetsTool(
  rt: AgentToolRuntime,
): AgentToolExecutor['replace_snippets'] {
  return async (args, ctx?: ToolCtx) => {
    const cur = await rt.resolveScopedDoc();
    if (!cur) {
      return {
        ok: false,
        summary: '目标文稿已不存在，修改已取消',
        contentForModel: '目标文稿已不存在或已被移除，无法写入修改。',
        error: '文稿不存在',
      };
    }
    const expectedBaseId = ctx?.stepBaseRevisionId ?? cur.headRevisionId;
    const rawEditRanges = args.edits.map((e) => ({ from: e.paragraph, to: e.paragraph }));
    const preMapped = mapRangesToHead(cur, expectedBaseId, rawEditRanges);
    if (!preMapped) {
      return {
        ok: false,
        summary: '正文已变化，段号无法对应',
        contentForModel:
          '正文在你读取之后发生了变化，原段号已无法对应。请重新调用 get_article_state 读取最新段号后再替换。',
        error: '段号已失效',
      };
    }
    const prevAllowed = rt.syncScopeToDoc(cur)?.allowedParagraphs ?? null;
    if (!rt.inScope(cur, preMapped)) {
      return {
        ok: false,
        summary: '超出用户限定的段落范围，已拦截',
        contentForModel: `用户本轮只允许修改 ${rt.formatCurrentScopeLabel(cur)}，你的替换超出了范围，已被拦截。`,
        error: '超出范围',
      };
    }
    const preSnippetScoreMap = getParagraphScoreMap(getHeadRevision(cur).scanReport);
    const touchedGreenNums = [
      ...new Set(
        preMapped
          .map((r) => r.from)
          .filter((n) => {
            const s = preSnippetScoreMap.get(n);
            return Boolean(s && s.aiProb < GREEN_PARAGRAPH_AI_THRESHOLD);
          }),
      ),
    ].sort((a, b) => a - b);

    let staleConflict = false;
    let outOfScope = false;
    const snippetErr: { message: string | null } = { message: null };
    let baseHeadId = '';
    let createdRevision: RevisionNode | null = null;
    let editedRangesOut: Array<{ from: number; to: number }> = [];
    let appliedCountOut = 0;
    let maxRatioOut = 0;
    let fidelityDiffOut: FidelityDiff | null = null;
    let revertWarningsOut: string[] = [];
    let revertedParagraphsOut: number[] = [];
    let hadPreEngineOut = false;
    let modeOut = cur.policy.inkwashMode;

    const actor = resolveEditActor(args.kind);

    const saved = await rt.applyScopedMutation((latest) => {
      const mapped = mapRangesToHead(latest, expectedBaseId, rawEditRanges);
      if (!mapped) {
        staleConflict = true;
        return null;
      }
      if (!rt.inScope(latest, mapped)) {
        outOfScope = true;
        return null;
      }
      const head = getHeadRevision(latest);
      baseHeadId = head.id;
      modeOut = latest.policy.inkwashMode;
      const mappedEdits = args.edits.map((edit, idx) => ({
        paragraph: mapped[idx]!.from,
        oldText: edit.oldText,
        newText: edit.newText,
      }));
      let applied: ReturnType<typeof applySnippetEdits>;
      try {
        applied = applySnippetEdits(head.content, mappedEdits);
      } catch (err) {
        snippetErr.message = err instanceof Error ? err.message : String(err);
        return null;
      }
      const fidelityDiff = computeFidelityDiff(head.content, applied.content, latest.knownEntities);
      const preEngineContent = findPreEngineContent(latest, head);
      hadPreEngineOut = Boolean(preEngineContent);
      const revertCheck = preEngineContent
        ? detectAiOriginalRevert({
            currentContent: head.content,
            nextContent: applied.content,
            preEngineContent,
            touchedParagraphs: applied.touchedParagraphs,
          })
        : { revertedParagraphs: [], warnings: [] };
      const committed = commitRevision(latest, {
        content: applied.content,
        actor,
        message: args.summary,
        linkedTurnId: rt.getCurrentTurnId() || null,
        fidelityDiff,
        warnings: [...fidelityDiff.summaryLines, ...revertCheck.warnings],
        attempt: (head.modeSnapshot?.attempt ?? 0) + (args.kind === 'self-fix' ? 1 : 0),
      });
      createdRevision = committed.revision;
      editedRangesOut = applied.editedRanges;
      appliedCountOut = applied.appliedCount;
      maxRatioOut = applied.maxParagraphChangeRatio;
      fidelityDiffOut = fidelityDiff;
      revertWarningsOut = revertCheck.warnings;
      revertedParagraphsOut = revertCheck.revertedParagraphs;
      return committed.project;
    });

    if (staleConflict) {
      return {
        ok: false,
        summary: '正文已变化，段号无法对应',
        contentForModel:
          '正文在你读取之后发生了变化，原段号已无法对应。请重新调用 get_article_state 读取最新段号后再替换。',
        error: '段号已失效',
      };
    }
    if (outOfScope) {
      return {
        ok: false,
        summary: '超出用户限定的段落范围，已拦截',
        contentForModel: `用户本轮只允许修改 ${rt.formatCurrentScopeLabel(rt.getLatestScopedDoc())}，你的替换超出了范围，已被拦截。`,
        error: '超出范围',
      };
    }
    if (snippetErr.message) {
      return {
        ok: false,
        summary: '局部精准替换未命中',
        contentForModel: `替换未执行：${snippetErr.message}。请先调用 get_article_state 核对目标段精确原文（或在 oldText 中补充前后 2–6 字上下文）后再试。`,
        error: snippetErr.message,
      };
    }
    if (!createdRevision || !fidelityDiffOut) {
      return {
        ok: false,
        summary: '局部精准替换保存失败',
        contentForModel: '局部精准替换未能写入本地版本库。',
        error: '保存失败',
      };
    }

    const rev = createdRevision as RevisionNode;
    const fid = fidelityDiffOut as FidelityDiff;
    if (saved) rt.selectRevisionDiff(baseHeadId, rev.id);
    const scopeShiftNotice = saved
      ? rt.formatScopeShiftNotice(prevAllowed, rt.getLatestScopedDoc())
      : null;

    const rangeDesc = formatParagraphRanges(editedRangesOut);
    const fidSummary = fid.summaryLines.length
      ? `保真预警：${fid.summaryLines.join('；')}`
      : '本地保真检查无硬伤告警。';
    const feedbackLines = [
      `已精准替换 ${appliedCountOut} 处（${rangeDesc}），其余字符与段落字节级原样保留并记录为新版本。${fidSummary}`,
    ];
    if (scopeShiftNotice) {
      feedbackLines.push(scopeShiftNotice);
    }
    if (touchedGreenNums.length > 0 && maxRatioOut >= 0.55) {
      feedbackLines.push(
        `⚠️ 注意：本次在原绿段（${formatParagraphRanges(mergeParagraphNumbers(touchedGreenNums))}）中的替换比例较高（约 ${Math.round(maxRatioOut * 100)}%），有重新引入高 AI 味的风险。建议立即调用 scan_article 复扫确认；若出现退化，请调用 revert_paragraphs 复原后仅替换最小出错词句。`,
      );
    }
    if (revertWarningsOut.length) {
      const targetDesc = formatParagraphRanges(mergeParagraphNumbers(revertedParagraphsOut));
      feedbackLines.push(`⚠️ ${revertWarningsOut.join('；')}`);
      if (modeOut !== 'llm-only') {
        feedbackLines.push(
          `若这 ${revertedParagraphsOut.length} 段属于缺失整句事实/因果的大修，请确认事实 100% 正确后，仅针对 ${targetDesc} 调用 1 次 run_inkwash_patch（自动携带 source_reference 锁死事实）洗回全绿后直接停机汇报。`,
        );
      }
    } else if (args.kind === 'verify-fix') {
      if (hadPreEngineOut && modeOut !== 'llm-only' && maxRatioOut >= 0.35) {
        feedbackLines.push(
          `本次 verify-fix 在 ${rangeDesc} 的单段改动比例较高（约 ${Math.round(maxRatioOut * 100)}%）：若属于中/大事实硬伤修补且事实已 100% 准确，可仅对这 1–3 个段号调用 1 次 run_inkwash_patch（自动附带 source_reference）洗回全绿后停机汇报；若仅局部纠偏则可直接向用户汇报收工。`,
        );
      } else {
        feedbackLines.push(
          '本次为极小范围原地替换，未改写段落骨架，可直接向用户汇报收工（无需重复调用引擎）。',
        );
      }
    } else {
      feedbackLines.push(
        `请调用 scan_article(attempt=${rev.modeSnapshot?.attempt ?? 1}) 复检验证。`,
      );
    }

    return {
      ok: saved,
      summary: saved
        ? `精准替换 ${appliedCountOut} 处 (${rangeDesc})`
        : `精准替换 ${rangeDesc}（本地保存失败）`,
      createdRevisionId: rev.id,
      contentForModel: feedbackLines.join('\n'),
    };
  };
}
