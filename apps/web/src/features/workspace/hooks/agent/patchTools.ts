import {
  commitRevision,
  computeFidelityDiff,
  detectAiOriginalRevert,
  formatParagraphRanges,
  getHeadRevision,
  getParagraphScoreMap,
  GREEN_PARAGRAPH_AI_THRESHOLD,
  mergeParagraphNumbers,
  parseParagraphs,
  spliceParagraphPatches,
  type AgentToolExecutor,
  type FidelityDiff,
  type RevisionNode,
} from '@inkwash/core';
import { findPreEngineContent, mapRangesToHead } from './scope';
import type { AgentToolRuntime, ToolCtx } from './types';

export function resolveEditActor(kind: 'trim' | 'verify-fix' | 'self-fix') {
  if (kind === 'trim') return 'agent-trim' as const;
  if (kind === 'verify-fix') return 'agent-verify' as const;
  return 'agent-self-fix' as const;
}

export function createPatchParagraphsTool(
  rt: AgentToolRuntime,
): AgentToolExecutor['patch_paragraphs'] {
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
    const preMapped = mapRangesToHead(cur, expectedBaseId, args.patches);
    if (!preMapped) {
      return {
        ok: false,
        summary: '正文已变化，段号无法对应',
        contentForModel:
          '正文在你读取之后发生了变化，原段号已无法对应。请重新调用 get_article_state 读取最新段号后再修改。',
        error: '段号已失效',
      };
    }
    const prevAllowed = rt.syncScopeToDoc(cur)?.allowedParagraphs ?? null;
    if (!rt.inScope(cur, preMapped)) {
      return {
        ok: false,
        summary: '超出用户限定的段落范围，已拦截',
        contentForModel: `用户本轮只允许修改 ${rt.formatCurrentScopeLabel(cur)}，你的修改超出了范围，已被拦截。`,
        error: '超出范围',
      };
    }
    const preHead = getHeadRevision(cur);
    const preScoreMap = getParagraphScoreMap(preHead.scanReport);
    const greenHits: Array<{ num: number; aiProb: number }> = [];
    for (const r of preMapped) {
      for (let n = r.from; n <= r.to; n += 1) {
        const s = preScoreMap.get(n);
        if (s && s.aiProb < GREEN_PARAGRAPH_AI_THRESHOLD) {
          greenHits.push({ num: n, aiProb: s.aiProb });
        }
      }
    }
    if (greenHits.length > 0 && !args.allowGreenRewrite) {
      const greenDesc = greenHits.map((g) => `第${g.num}段(${g.aiProb.toFixed(2)})`).join('、');
      return {
        ok: false,
        summary: `已拦截覆写绿段：${greenDesc}`,
        contentForModel: `以下段落当前已是低 AI 味绿段（< ${GREEN_PARAGRAPH_AI_THRESHOLD.toFixed(2)}）：${greenDesc}。为防止整段重写把绿段改爆成高 AI 味，系统默认拦截 patch_paragraphs 整段覆写！请改用 replace_snippets 仅对出错词句做最小原地替换；仅当该段确属缺失整句核心剧情或因果颠倒不得不重写时，才可显式传 allowGreenRewrite=true，并在改后复扫（若退化须立刻调用 revert_paragraphs 复原或仅对该段调用 1 次 run_inkwash_patch 洗回绿段）。`,
        error: '绿段防覆写保护',
      };
    }

    let staleConflict = false;
    let outOfScope = false;
    let baseHeadId = '';
    let createdRevision: RevisionNode | null = null;
    let patchedRangesOut: Array<{ from: number; to: number }> = [];
    let fidelityDiffOut: FidelityDiff | null = null;
    let revertWarningsOut: string[] = [];
    let revertedParagraphsOut: number[] = [];
    let hadPreEngineOut = false;
    let modeOut = cur.policy.inkwashMode;

    const actor = resolveEditActor(args.kind);

    const saved = await rt.applyScopedMutation((latest) => {
      const mapped = mapRangesToHead(latest, expectedBaseId, args.patches);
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
      const patches = args.patches.map((p, i) => ({
        from: mapped[i]!.from,
        to: mapped[i]!.to,
        newText: p.newText,
      }));
      const { content, patchedRanges } = spliceParagraphPatches(head.content, patches);
      const fidelityDiff = computeFidelityDiff(head.content, content, latest.knownEntities);
      const preEngineContent = findPreEngineContent(latest, head);
      hadPreEngineOut = Boolean(preEngineContent);
      const postTouched: number[] = [];
      const sortedPatches = [...patches].sort((a, b) => a.from - b.from || a.to - b.to);
      let delta = 0;
      for (const item of sortedPatches) {
        const newCount = Math.max(1, parseParagraphs(item.newText).length);
        const startNum = item.from + delta;
        for (let k = 0; k < newCount; k += 1) {
          postTouched.push(startNum + k);
        }
        delta += newCount - (item.to - item.from + 1);
      }
      const revertCheck = preEngineContent
        ? detectAiOriginalRevert({
            currentContent: head.content,
            nextContent: content,
            preEngineContent,
            touchedParagraphs: postTouched,
          })
        : { revertedParagraphs: [], warnings: [] };
      const committed = commitRevision(latest, {
        content,
        actor,
        message: args.summary,
        linkedTurnId: rt.getCurrentTurnId() || null,
        fidelityDiff,
        warnings: [...fidelityDiff.summaryLines, ...revertCheck.warnings],
        attempt: (head.modeSnapshot?.attempt ?? 0) + (args.kind === 'self-fix' ? 1 : 0),
      });
      createdRevision = committed.revision;
      patchedRangesOut = patchedRanges;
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
          '正文在你读取之后发生了变化，原段号已无法对应。请重新调用 get_article_state 读取最新段号后再修改。',
        error: '段号已失效',
      };
    }
    if (outOfScope) {
      return {
        ok: false,
        summary: '超出用户限定的段落范围，已拦截',
        contentForModel: `用户本轮只允许修改 ${rt.formatCurrentScopeLabel(rt.getLatestScopedDoc())}，你的修改超出了范围，已被拦截。`,
        error: '超出范围',
      };
    }
    if (!createdRevision || !fidelityDiffOut) {
      return {
        ok: false,
        summary: '局部修改保存失败',
        contentForModel: '局部修改未能写入本地版本库。',
        error: '保存失败',
      };
    }

    const rev = createdRevision as RevisionNode;
    const fid = fidelityDiffOut as FidelityDiff;
    if (saved) rt.selectRevisionDiff(baseHeadId, rev.id);
    const scopeShiftNotice = saved
      ? rt.formatScopeShiftNotice(prevAllowed, rt.getLatestScopedDoc())
      : null;

    const rangeDesc = formatParagraphRanges(patchedRangesOut);
    const fidSummary = fid.summaryLines.length
      ? `保真预警：${fid.summaryLines.join('；')}`
      : '本地保真检查无硬伤告警。';
    const feedbackLines = [
      `已按段局部修改 ${rangeDesc}（其余段落逐字保留）并记录为新版本。${fidSummary}`,
    ];
    if (greenHits.length > 0 && args.allowGreenRewrite) {
      const greenDesc = greenHits.map((g) => `第${g.num}段`).join('、');
      feedbackLines.push(
        `注意：本次以 allowGreenRewrite=true 改写了原绿段（${greenDesc}），请务必调用 scan_article 复扫检查是否退化；若出现退化，请立刻调用 revert_paragraphs 复原后改用 replace_snippets，或仅对退化段调用 1 次 run_inkwash_patch 洗回绿段。`,
      );
    }
    if (scopeShiftNotice) {
      feedbackLines.push(scopeShiftNotice);
    }
    if (revertWarningsOut.length) {
      feedbackLines.push(`⚠️ ${revertWarningsOut.join('；')}`);
    }
    if (args.kind === 'verify-fix' && hadPreEngineOut && modeOut !== 'llm-only') {
      const washHintTarget = revertedParagraphsOut.length
        ? formatParagraphRanges(mergeParagraphNumbers(revertedParagraphsOut))
        : rangeDesc;
      feedbackLines.push(
        `【双通道闭环指引】这批段落已修对事实。若属于中/大事实硬伤的大段改写，请紧接着仅针对刚大改过事实的少量段号（${washHintTarget}，建议 1–3 段）调用 1 次 run_inkwash_patch（系统将自动把刚修对事实的段落透传为 source_reference 锁死保真）洗回全绿后直接停机汇报；最多只洗味 1 轮，严禁将超过半数篇幅送入精修。`,
      );
    } else {
      feedbackLines.push(
        `请调用 scan_article(attempt=${rev.modeSnapshot?.attempt ?? 1}) 复检验证。`,
      );
    }
    return {
      ok: saved,
      summary: saved ? `改写 ${rangeDesc}` : `改写 ${rangeDesc}（本地保存失败）`,
      createdRevisionId: rev.id,
      contentForModel: feedbackLines.join('\n'),
    };
  };
}
