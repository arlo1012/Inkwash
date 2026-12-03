import { getHeadRevision, parseParagraphs, type AgentToolExecutor } from '@inkwash/core';
import type { EnginePatchSegment } from '../useInkwashActions';
import { mapRangesToHead } from './scope';
import type { AgentToolRuntime, ToolCtx } from './types';

export function createRunInkwashRewriteTool(
  rt: AgentToolRuntime,
): AgentToolExecutor['run_inkwash_rewrite'] {
  return async (args) => {
    if (rt.getLatestScope()) {
      return {
        ok: false,
        summary: '本轮限定了段落范围，禁止整章改写',
        contentForModel:
          '用户本轮限定了段落范围，禁止整章改写。请改用 run_inkwash_patch 或 patch_paragraphs 处理所选段落。',
        error: '超出范围',
      };
    }
    try {
      const res = await rt.executeEngineRewrite({
        docId: rt.docKey,
        force: args.force,
        linkedTurnId: rt.getCurrentTurnId() || undefined,
        signal: rt.signal,
      });
      await rt.resolveScopedDoc();
      return {
        ok: res.ok,
        summary: res.summary,
        contentForModel: res.notes,
        createdRevisionId: res.revisionId,
        ...(res.ok ? {} : { error: res.summary }),
      };
    } catch (err) {
      const msg = rt.handleGatewayError(err);
      return { ok: false, summary: msg, contentForModel: `整章精修失败：${msg}`, error: msg };
    }
  };
}

export function createRunInkwashPatchTool(
  rt: AgentToolRuntime,
): AgentToolExecutor['run_inkwash_patch'] {
  return async (args, ctx?: ToolCtx) => {
    const cur = await rt.resolveScopedDoc();
    if (!cur) {
      return {
        ok: false,
        summary: '目标文稿已不存在，精修已取消',
        contentForModel: '目标文稿已不存在或已被移除，无法执行局部精修。',
        error: '文稿不存在',
      };
    }
    const mapped = mapRangesToHead(cur, ctx?.stepBaseRevisionId, args.segments);
    if (!mapped) {
      return {
        ok: false,
        summary: '正文已变化，段号无法对应',
        contentForModel: '正文在你读取之后发生了变化，请重新 get_article_state 后再调用。',
        error: '段号已失效',
      };
    }
    const prevAllowed = rt.syncScopeToDoc(cur)?.allowedParagraphs ?? null;
    if (!rt.inScope(cur, mapped)) {
      return {
        ok: false,
        summary: '超出用户限定的段落范围，已拦截',
        contentForModel: `用户本轮只允许处理 ${rt.formatCurrentScopeLabel(cur)}。`,
        error: '超出范围',
      };
    }
    const headForPatch = getHeadRevision(cur);
    const totalParasForPatch = parseParagraphs(headForPatch.content).length;
    const requestedParaCount = mapped.reduce((acc, r) => acc + (r.to - r.from + 1), 0);
    if (
      headForPatch.actor === 'agent-verify' &&
      totalParasForPatch >= 4 &&
      requestedParaCount > Math.floor(totalParasForPatch / 2)
    ) {
      return {
        ok: false,
        summary: '定点洗味范围过大（超过半数篇幅），已拦截',
        contentForModel: `保真修复后的定点洗味仅允许针对刚大改过事实的少量问题段（禁止把全章或超过半数篇幅送进 run_inkwash_patch，当前请求 ${requestedParaCount}/${totalParasForPatch} 段）。请仅传入刚大改事实的 1–3 个段号。`,
        error: '洗味范围过大',
      };
    }
    const enrichedSegments: EnginePatchSegment[] = mapped.map((range, idx) => {
      const seg = args.segments[idx];
      return {
        ...range,
        ...(seg?.repairNotes ? { repairNotes: seg.repairNotes } : {}),
        ...(seg?.sourceReference ? { sourceReference: seg.sourceReference } : {}),
      };
    });
    try {
      const res = await rt.executeEnginePatch(enrichedSegments, {
        docId: rt.docKey,
        aggressive: args.aggressive,
        bestOf: args.bestOf,
        linkedTurnId: rt.getCurrentTurnId() || undefined,
        signal: rt.signal,
      });
      const afterDoc = await rt.resolveScopedDoc();
      const scopeShiftNotice =
        res.ok && res.revisionId && !res.forkedBranch && afterDoc
          ? rt.formatScopeShiftNotice(prevAllowed, afterDoc)
          : null;
      return {
        ok: res.ok,
        summary: res.summary,
        contentForModel: scopeShiftNotice ? `${res.notes}\n${scopeShiftNotice}` : res.notes,
        createdRevisionId: res.revisionId,
        ...(res.ok ? {} : { error: res.summary }),
      };
    } catch (err) {
      const msg = rt.handleGatewayError(err);
      return { ok: false, summary: msg, contentForModel: `局部精修失败：${msg}`, error: msg };
    }
  };
}
