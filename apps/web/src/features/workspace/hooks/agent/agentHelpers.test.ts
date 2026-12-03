import { describe, expect, it } from 'vitest';
import { commitRevision, createWorkspaceProject, type ChatTurn } from '@inkwash/core';
import { buildScopedTurnInput, createScopeTracker, mapRangesToHead } from './scope';
import { buildFailedTurn, isAgentAbortError } from './turnLifecycle';

describe('agent hook helper modules', () => {
  it('builds scoped turn input with sorted unique paragraphs and context notes', () => {
    const { initialScope, modelMessage, userTurn } = buildScopedTurnInput('rev_1', '请润色这两段', {
      contextNums: [4, 2, 2, 3],
      contextNotes: ['保留人物语气'],
    });

    expect(initialScope).toEqual({
      allowedParagraphs: [2, 3, 4],
      baseRevisionId: 'rev_1',
    });
    expect(modelMessage).toContain('第2-4段');
    expect(modelMessage).toContain('保留人物语气');
    expect(userTurn.role).toBe('user');
    expect(userTurn.content).toContain('〔附带所选 第2-4段〕');
  });

  it('tracks and remaps paragraph scope across paragraph splits', () => {
    const base = createWorkspaceProject({
      title: '选区同步',
      initialContent: '第一段。\n\n第二段。\n\n第三段。',
    });
    const tracker = createScopeTracker({
      allowedParagraphs: [2],
      baseRevisionId: base.headRevisionId,
    });

    expect(tracker.inScope(base, [{ from: 2, to: 2 }])).toBe(true);
    expect(tracker.inScope(base, [{ from: 1, to: 1 }])).toBe(false);

    const split = commitRevision(base, {
      content: '第一段。\n\n第二段甲。\n\n第二段乙。\n\n第三段。',
      actor: 'agent-self-fix',
      message: '拆分第二段',
    }).project;

    const notice = tracker.formatScopeShiftNotice([2], split);
    expect(notice).toContain('第2-3段');
    expect(tracker.inScope(split, [{ from: 2, to: 3 }])).toBe(true);
    expect(tracker.inScope(split, [{ from: 4, to: 4 }])).toBe(false);
    expect(mapRangesToHead(split, base.headRevisionId, [{ from: 3, to: 3 }])).toEqual([
      { from: 4, to: 4 },
    ]);
  });

  it('settles open reasoning and in-flight tool calls in buildFailedTurn while preserving parts', () => {
    const live: ChatTurn = {
      id: 'turn_live',
      role: 'assistant',
      content: '先扫描全文。',
      reasoning: '思考中',
      parts: [
        { type: 'reasoning', id: 'r_0_0', text: '完成思考', startedAt: 100, completedAt: 200 },
        { type: 'text', id: 't_0_0', text: '先扫描全文。' },
        { type: 'tool-call', toolCallId: 'tc_done' },
        { type: 'reasoning', id: 'r_1_0', text: '第二步思考', startedAt: 300 },
        { type: 'tool-call', toolCallId: 'tc_running' },
      ],
      toolCalls: [
        {
          id: 'tc_done',
          name: 'scan_article',
          argsJson: '{}',
          status: 'succeeded',
          summary: '完成',
          startedAt: 210,
          completedAt: 280,
        },
        {
          id: 'tc_running',
          name: 'patch_paragraphs',
          argsJson: '{}',
          status: 'running',
          startedAt: 350,
        },
      ],
      linkedRevisionIds: [],
      createdAt: '2026-01-01T00:00:00.000Z',
    };

    const settled = buildFailedTurn({
      liveTurn: live,
      fallbackId: 'fallback',
      message: '已手动中止本轮执行',
      settledAt: 500,
    });

    expect(settled.error).toBe('已手动中止本轮执行');
    expect(settled.parts).toHaveLength(5);
    expect(settled.parts?.[0]).toMatchObject({ completedAt: 200 });
    expect(settled.parts?.[3]).toMatchObject({ completedAt: 500 });
    expect(settled.toolCalls[0]).toMatchObject({ status: 'succeeded', completedAt: 280 });
    expect(settled.toolCalls[1]).toMatchObject({
      status: 'failed',
      error: '已手动中止本轮执行',
      completedAt: 500,
    });

    const fallback = buildFailedTurn({
      liveTurn: null,
      fallbackId: 'turn_err',
      message: '网络异常',
    });
    expect(fallback.id).toBe('turn_err');
    expect(fallback.parts).toEqual([]);
    expect(fallback.error).toBe('网络异常');
  });

  it('detects abort errors via signal or AbortError exception', () => {
    const ctrl = new AbortController();
    expect(isAgentAbortError(new Error('network'), ctrl.signal)).toBe(false);
    expect(isAgentAbortError(new DOMException('aborted', 'AbortError'), ctrl.signal)).toBe(true);
    ctrl.abort();
    expect(isAgentAbortError(new Error('anything'), ctrl.signal)).toBe(true);
  });
});
