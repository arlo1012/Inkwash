import {
  commitRevision,
  computeArticleDiff,
  computeFidelityDiff,
  formatParagraphRanges,
  getHeadRevision,
  GREEN_PARAGRAPH_AI_THRESHOLD,
  mergeParagraphNumbers,
  revertParagraphsFromRevision,
  type AgentToolExecutor,
  type FidelityDiff,
  type RevisionNode,
} from '@inkwash/core';
import { resolveEditActor } from './patchTools';
import { mapRangesToHead } from './scope';
import type { AgentToolRuntime, ToolCtx } from './types';

export function createRevertParagraphsTool(
  rt: AgentToolRuntime,
): AgentToolExecutor['revert_paragraphs'] {
  return async (args, ctx?: ToolCtx) => {
    const cur = await rt.resolveScopedDoc();
    if (!cur) {
      return {
        ok: false,
        summary: '目标文稿已不存在，复原已取消',
        contentForModel: '目标文稿已不存在或已被移除，无法执行段落复原。',
        error: '文稿不存在',
      };
    }
    const expectedBaseId = ctx?.stepBaseRevisionId ?? cur.headRevisionId;
    const uniqueRaw = [...new Set(args.paragraphs)].sort((a, b) => a - b);
    const preMapped = mapRangesToHead(
      cur,
      expectedBaseId,
      uniqueRaw.map((p) => ({ from: p, to: p })),
    );
    if (!preMapped) {
      return {
        ok: false,
        summary: '正文已变化，段号无法对应',
        contentForModel:
          '正文在你读取之后发生了变化，原段号已无法对应。请重新调用 get_article_state 读取最新段号后再复原。',
        error: '段号已失效',
      };
    }
    const prevAllowed = rt.syncScopeToDoc(cur)?.allowedParagraphs ?? null;
    if (!rt.inScope(cur, preMapped)) {
      return {
        ok: false,
        summary: '超出用户限定的段落范围，已拦截',
        contentForModel: `用户本轮只允许操作 ${rt.formatCurrentScopeLabel(cur)}，你的复原请求超出了范围，已被拦截。`,
        error: '超出范围',
      };
    }

    let staleConflict = false;
    let outOfScope = false;
    let missingTargetRev = false;
    let noDiffToRevert = false;
    let baseHeadId = '';
    let restoredFromRevId = '';
    let createdRevision: RevisionNode | null = null;
    let revertedNumsOut: number[] = [];

    const saved = await rt.applyScopedMutation((latest) => {
      const mapped = mapRangesToHead(
        latest,
        expectedBaseId,
        uniqueRaw.map((p) => ({ from: p, to: p })),
      );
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
      const targetNums = [...new Set(mapped.map((r) => r.from))].sort((a, b) => a - b);

      let baseRev: RevisionNode | null = null;
      if (args.targetRevisionId) {
        baseRev = latest.revisions[args.targetRevisionId] ?? null;
        if (!baseRev) {
          missingTargetRev = true;
          return null;
        }
      } else {
        // Walk parent chain to find the nearest ancestor where these paragraphs differed,
        // preferring an ancestor whose scanReport shows green (< 0.20) on those paragraphs.
        const visited = new Set<string>([head.id]);
        let curAnc = head.parentId ? latest.revisions[head.parentId] : undefined;
        let firstDiffering: RevisionNode | null = null;
        for (let depth = 0; depth < 16 && curAnc; depth += 1) {
          if (visited.has(curAnc.id)) break;
          visited.add(curAnc.id);
          const probe = revertParagraphsFromRevision(curAnc, head, targetNums);
          if (probe.matchedHunkIds.length > 0) {
            if (!firstDiffering) firstDiffering = curAnc;
            if (curAnc.scanReport) {
              const diffProbe = computeArticleDiff(curAnc, head);
              const hasGreenBase = diffProbe.hunks.some(
                (h) =>
                  h.targetParagraphNumber !== null &&
                  targetNums.includes(h.targetParagraphNumber) &&
                  h.aiProbBefore !== null &&
                  h.aiProbBefore < GREEN_PARAGRAPH_AI_THRESHOLD,
              );
              if (hasGreenBase) {
                baseRev = curAnc;
                break;
              }
            }
          }
          curAnc = curAnc.parentId ? latest.revisions[curAnc.parentId] : undefined;
        }
        baseRev = baseRev ?? firstDiffering;
      }

      if (!baseRev) {
        noDiffToRevert = true;
        return null;
      }
      const applied = revertParagraphsFromRevision(baseRev, head, targetNums);
      if (applied.matchedHunkIds.length === 0 || applied.content === head.content) {
        noDiffToRevert = true;
        return null;
      }
      const fidelityDiff = computeFidelityDiff(head.content, applied.content, latest.knownEntities);
      const committed = commitRevision(latest, {
        content: applied.content,
        actor: 'hunk-revert',
        message: args.summary,
        linkedTurnId: rt.getCurrentTurnId() || null,
        fidelityDiff,
        warnings: fidelityDiff.summaryLines,
      });
      createdRevision = committed.revision;
      revertedNumsOut = applied.revertedNumbers;
      restoredFromRevId = baseRev.id;
      return committed.project;
    });

    if (staleConflict) {
      return {
        ok: false,
        summary: '正文已变化，段号无法对应',
        contentForModel: '正文在你读取之后发生了变化，请重新调用 get_article_state 后再复原。',
        error: '段号已失效',
      };
    }
    if (outOfScope) {
      return {
        ok: false,
        summary: '超出用户限定的段落范围，已拦截',
        contentForModel: `用户本轮只允许操作 ${rt.formatCurrentScopeLabel(rt.getLatestScopedDoc())}，你的复原请求超出了范围，已被拦截。`,
        error: '超出范围',
      };
    }
    if (missingTargetRev) {
      return {
        ok: false,
        summary: '指定的历史版本不存在',
        contentForModel: `未找到目标历史版本 ${args.targetRevisionId}，请省略 targetRevisionId 让系统自动定位最近祖先版本。`,
        error: '版本不存在',
      };
    }
    if (noDiffToRevert) {
      return {
        ok: false,
        summary: '目标段落与历史版本无差异，无需复原',
        contentForModel:
          '指定段落在历史祖先版本中没有可恢复的差异（可能未曾被修改或已与基准一致）。',
        error: '无可复原差异',
      };
    }
    if (!createdRevision) {
      return {
        ok: false,
        summary: '段落复原保存失败',
        contentForModel: '段落复原未能写入本地版本库。',
        error: '保存失败',
      };
    }

    const rev = createdRevision as RevisionNode;
    if (saved) rt.selectRevisionDiff(baseHeadId, rev.id);
    const scopeShiftNotice = saved
      ? rt.formatScopeShiftNotice(prevAllowed, rt.getLatestScopedDoc())
      : null;
    const rangeDesc = formatParagraphRanges(mergeParagraphNumbers(revertedNumsOut));
    const feedbackLines = [
      `已将 ${rangeDesc} 从历史版本（${restoredFromRevId}）字节级复原，其余段落保持最新改动不变并已提交新版本。`,
      ...(scopeShiftNotice ? [scopeShiftNotice] : []),
      '若该段仍存在局部事实硬伤，请先 get_article_state 核对复原后的句子，再仅使用 replace_snippets 做最小词级替换后复扫验证。',
    ];
    return {
      ok: saved,
      summary: saved ? `复原 ${rangeDesc}` : `复原 ${rangeDesc}（本地保存失败）`,
      createdRevisionId: rev.id,
      contentForModel: feedbackLines.join('\n'),
    };
  };
}

export function createReplaceArticleTool(
  rt: AgentToolRuntime,
): AgentToolExecutor['replace_article'] {
  return async (args, ctx?: ToolCtx) => {
    if (rt.getLatestScope()) {
      return {
        ok: false,
        summary: '本轮限定了段落范围，禁止全篇替换',
        contentForModel:
          '用户本轮限定了段落范围，禁止全篇替换。请改用 patch_paragraphs 只修改所选段落。',
        error: '超出范围',
      };
    }
    const cur = await rt.resolveScopedDoc();
    if (!cur) {
      return {
        ok: false,
        summary: '目标文稿已不存在，替换已取消',
        contentForModel: '目标文稿已不存在或已被移除，无法写入全篇替换。',
        error: '文稿不存在',
      };
    }
    const expectedBaseId = ctx?.stepBaseRevisionId ?? cur.headRevisionId;
    if (cur.headRevisionId !== expectedBaseId) {
      return {
        ok: false,
        summary: '正文已有并发新版本，已拦截全篇覆盖',
        contentForModel:
          '正文在你读取之后发生了变更（基准版本已更新），为防止覆盖最新内容已拒绝 replace_article。请重新调用 get_article_state 读取最新版本后再处理。',
        error: '并发版本冲突',
      };
    }

    let staleConflict = false;
    let baseHead: RevisionNode | null = null;
    let createdRevision: RevisionNode | null = null;
    let fidelityDiffOut: FidelityDiff | null = null;

    const actor = resolveEditActor(args.kind);

    const saved = await rt.applyScopedMutation((latest) => {
      if (latest.headRevisionId !== expectedBaseId) {
        staleConflict = true;
        return null;
      }
      const head = getHeadRevision(latest);
      baseHead = head;
      const fidelityDiff = computeFidelityDiff(head.content, args.content, latest.knownEntities);
      const committed = commitRevision(latest, {
        content: args.content,
        actor,
        message: args.summary,
        linkedTurnId: rt.getCurrentTurnId() || null,
        fidelityDiff,
        warnings: fidelityDiff.summaryLines,
      });
      createdRevision = committed.revision;
      fidelityDiffOut = fidelityDiff;
      return committed.project;
    });

    if (staleConflict) {
      return {
        ok: false,
        summary: '正文已有并发新版本，已拦截全篇覆盖',
        contentForModel:
          '正文在你读取之后发生了变更（基准版本已更新），为防止覆盖最新内容已拒绝 replace_article。请重新调用 get_article_state 读取最新版本后再处理。',
        error: '并发版本冲突',
      };
    }
    if (!createdRevision || !baseHead || !fidelityDiffOut) {
      return {
        ok: false,
        summary: '全篇更新保存失败',
        contentForModel: '全篇更新未能写入本地版本库。',
        error: '保存失败',
      };
    }

    const prevRev = baseHead as RevisionNode;
    const rev = createdRevision as RevisionNode;
    const fid = fidelityDiffOut as FidelityDiff;
    if (saved) rt.selectRevisionDiff(prevRev.id, rev.id);
    return {
      ok: saved,
      summary: `全篇更新 (${rev.charCount}字)`,
      createdRevisionId: rev.id,
      contentForModel: `已保存为新版本（${prevRev.charCount}→${rev.charCount} 字）。${fid.summaryLines.length ? `保真预警：${fid.summaryLines.join('；')}` : '保真检查正常。'}`,
    };
  };
}
