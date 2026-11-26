import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createProfileFromPreset,
  createWorkspaceProject,
  defaultDeaiPolicy,
  runAgentTurn,
  type AgentToolExecutor,
} from '../index.js';

function makeChatSse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(c) {
        for (const s of chunks) c.enqueue(encoder.encode(s));
        c.close();
      },
    }),
    { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
  );
}

describe('Agent runtime guardrails & step-approval loop', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('hard-blocks run_deai_rewrite when deaiMode is llm-only even if model tries to invoke it', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        makeChatSse([
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"run_deai_rewrite","arguments":"{}"}}]}}]}\n\n',
          'data: [DONE]\n\n',
        ]),
      )
      .mockResolvedValueOnce(
        makeChatSse([
          'data: {"choices":[{"delta":{"content":"明白，已改为纯 Agent 自改。"}}]}\n\n',
          'data: [DONE]\n\n',
        ]),
      );
    vi.stubGlobal('fetch', fetchMock);

    const project = createWorkspaceProject({
      title: 't',
      initialContent: '这是一段用于测试纯 Agent 模式的中文示例段落。',
      policy: defaultDeaiPolicy('all-green', 'llm-only'),
    });
    const rewriteSpy = vi.fn();
    const executor: AgentToolExecutor = {
      get_article_state: vi.fn(),
      scan_article: vi.fn(),
      patch_paragraphs: vi.fn(),
      replace_article: vi.fn(),
      run_deai_rewrite: rewriteSpy,
      run_deai_patch: vi.fn(),
    };

    const turn = await runAgentTurn({
      profile: { ...createProfileFromPreset('custom-proxy', 'p1'), apiKey: 'k' },
      getProject: () => project,
      history: [],
      userMessage: '帮我优化',
      executionMode: 'auto',
      executor,
      onTurnUpdate: () => undefined,
    });

    expect(rewriteSpy).not.toHaveBeenCalled();
    expect(turn.toolCalls[0]?.status).toBe('rejected');
    expect(turn.content).toContain('纯 Agent 自改');
  });

  it('pauses mutating tools for user approval in step mode and forwards rejection notes', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        makeChatSse([
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"patch_paragraphs","arguments":"{\\"patches\\":[{\\"from\\":1,\\"newText\\":\\"改后文本\\"}],\\"summary\\":\\"改第一段\\"}"}}]}}]}\n\n',
          'data: [DONE]\n\n',
        ]),
      )
      .mockResolvedValueOnce(
        makeChatSse([
          'data: {"choices":[{"delta":{"content":"好的，已保留原文第一句。"}}]}\n\n',
          'data: [DONE]\n\n',
        ]),
      );
    vi.stubGlobal('fetch', fetchMock);

    const project = createWorkspaceProject({
      title: 't',
      initialContent: '这是一段用于测试步进审批的中文正文内容。',
    });
    const patchSpy = vi.fn();
    const executor: AgentToolExecutor = {
      get_article_state: vi.fn(),
      scan_article: vi.fn(),
      patch_paragraphs: patchSpy,
      replace_article: vi.fn(),
      run_deai_rewrite: vi.fn(),
      run_deai_patch: vi.fn(),
    };

    const turn = await runAgentTurn({
      profile: { ...createProfileFromPreset('custom-proxy', 'p1'), apiKey: 'k' },
      getProject: () => project,
      history: [],
      userMessage: '优化一下',
      executionMode: 'step',
      executor,
      requestApproval: () => Promise.resolve({ approved: false, userNote: '保留原文第一句' }),
      onTurnUpdate: () => undefined,
    });

    expect(patchSpy).not.toHaveBeenCalled();
    expect(turn.toolCalls[0]?.status).toBe('rejected');
    expect(turn.toolCalls[0]?.summary).toContain('保留原文第一句');
  });
});
