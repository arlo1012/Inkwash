import { describe, expect, it } from 'vitest';
import type { ChatTurn } from '@inkwash/core';
import { toThreadMessage } from './useInkwashChatRuntime';

describe('toThreadMessage chronological part mapping', () => {
  it('preserves interleaved reasoning, text, and tool-call order without concatenating text', () => {
    const turn: ChatTurn = {
      id: 'turn_1',
      role: 'assistant',
      content: '先检测全文。\n\n已修改第 2 段。\n\n全部优化完成。',
      reasoning: '思考一\n\n思考二\n\n思考三',
      parts: [
        { type: 'reasoning', id: 'r_0_0', text: '思考一', startedAt: 1000, completedAt: 2500 },
        { type: 'text', id: 't_0_0', text: '先检测全文。' },
        { type: 'tool-call', toolCallId: 'tc_1' },
        { type: 'reasoning', id: 'r_1_0', text: '思考二', startedAt: 3000, completedAt: 4200 },
        { type: 'text', id: 't_1_0', text: '已修改第 2 段。' },
        { type: 'tool-call', toolCallId: 'tc_2' },
        { type: 'reasoning', id: 'r_2_0', text: '思考三', startedAt: 5000, completedAt: 5800 },
        { type: 'text', id: 't_2_0', text: '全部优化完成。' },
      ],
      toolCalls: [
        {
          id: 'tc_1',
          name: 'scan_article',
          argsJson: '{}',
          status: 'succeeded',
          summary: '整段 0.65',
          resultJson: 'ok',
          startedAt: 2600,
          completedAt: 2950,
        },
        {
          id: 'tc_2',
          name: 'patch_paragraphs',
          argsJson: '{"patches":[{"from":2,"newText":"新段落"}],"summary":"改第二段"}',
          status: 'succeeded',
          summary: '改写 第2段',
          resultJson: 'ok',
          startedAt: 4300,
          completedAt: 4900,
        },
      ],
      linkedRevisionIds: [],
      createdAt: '2026-01-01T00:00:00.000Z',
    };

    const msg = toThreadMessage(turn, false);
    expect(Array.isArray(msg.content)).toBe(true);
    const parts = msg.content as unknown as readonly Record<string, unknown>[];
    expect(parts.map((p) => p.type)).toEqual([
      'reasoning',
      'text',
      'tool-call',
      'reasoning',
      'text',
      'tool-call',
      'reasoning',
      'text',
    ]);
    expect(parts[0]).toMatchObject({
      type: 'reasoning',
      id: 'r_0_0',
      text: '思考一',
      timing: { startedAt: 1000, completedAt: 2500 },
    });
    expect(parts[1]).toMatchObject({ type: 'text', id: 't_0_0', text: '先检测全文。' });
    expect(parts[2]).toMatchObject({
      type: 'tool-call',
      toolCallId: 'tc_1',
      toolName: 'scan_article',
      timing: { startedAt: 2600, completedAt: 2950 },
      isError: false,
    });
    expect(parts[4]).toMatchObject({ type: 'text', id: 't_1_0', text: '已修改第 2 段。' });
    expect(parts[7]).toMatchObject({ type: 'text', id: 't_2_0', text: '全部优化完成。' });
  });

  it('marks finished reasoning complete and active reasoning running during live streaming', () => {
    const liveTurn: ChatTurn = {
      id: 'turn_live',
      role: 'assistant',
      content: '准备扫描',
      reasoning: '第一步思考\n\n第二步思考中',
      parts: [
        { type: 'reasoning', id: 'r_0_0', text: '第一步思考', startedAt: 1000, completedAt: 2000 },
        { type: 'text', id: 't_0_0', text: '准备扫描' },
        { type: 'tool-call', toolCallId: 'tc_1' },
        { type: 'reasoning', id: 'r_1_0', text: '第二步思考中', startedAt: 3000 },
      ],
      toolCalls: [
        {
          id: 'tc_1',
          name: 'scan_article',
          argsJson: '{}',
          status: 'succeeded',
          summary: '完成',
          startedAt: 2100,
          completedAt: 2900,
        },
      ],
      linkedRevisionIds: [],
      createdAt: '2026-01-01T00:00:00.000Z',
    };

    const msg = toThreadMessage(liveTurn, true);
    const parts = msg.content as unknown as readonly Record<string, unknown>[];
    expect(msg.status).toEqual({ type: 'running' });
    expect(parts[0]).toMatchObject({ type: 'reasoning', status: { type: 'complete' } });
    expect(parts[1]).toMatchObject({ type: 'text', status: { type: 'complete' } });
    expect(parts[3]).toMatchObject({
      type: 'reasoning',
      status: { type: 'running' },
      timing: { startedAt: 3000 },
    });
  });

  it('falls back cleanly for legacy turns without parts', () => {
    const legacyTurn: ChatTurn = {
      id: 'turn_legacy',
      role: 'assistant',
      content: '旧版回复正文',
      reasoning: '旧版思考内容',
      toolCalls: [
        {
          id: 'tc_old',
          name: 'get_article_state',
          argsJson: '{}',
          status: 'succeeded',
          summary: '读取全文',
        },
      ],
      linkedRevisionIds: [],
      createdAt: '2026-01-01T00:00:00.000Z',
    };

    const msg = toThreadMessage(legacyTurn, false);
    const parts = msg.content as unknown as readonly Record<string, unknown>[];
    expect(parts.map((p) => p.type)).toEqual(['reasoning', 'tool-call', 'text']);
    expect(parts[2]).toMatchObject({ type: 'text', text: '旧版回复正文' });
  });
});
