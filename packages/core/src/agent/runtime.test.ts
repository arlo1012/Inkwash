import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  commitRevision,
  createProfileFromPreset,
  createWorkspaceProject,
  defaultInkwashPolicy,
  getAgentToolSpecs,
  resolveScopeToHead,
  runAgentTurn,
  type AgentToolExecutor,
} from '../index.js';

function testProfile() {
  return { ...createProfileFromPreset('custom', 'p1'), model: 'test-model', apiKey: 'k' };
}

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

  it('hard-blocks run_inkwash_rewrite when inkwashMode is llm-only even if model tries to invoke it', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        makeChatSse([
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"run_inkwash_rewrite","arguments":"{}"}}]}}]}\n\n',
          'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n',
          'data: [DONE]\n\n',
        ]),
      )
      .mockResolvedValueOnce(
        makeChatSse([
          'data: {"choices":[{"delta":{"content":"明白，已改为纯 Agent 自改。"}}]}\n\n',
          'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
          'data: [DONE]\n\n',
        ]),
      );
    vi.stubGlobal('fetch', fetchMock);

    const project = createWorkspaceProject({
      title: 't',
      initialContent: '这是一段用于测试纯 Agent 模式的中文示例段落。',
      policy: defaultInkwashPolicy('all-green', 'llm-only'),
    });
    const rewriteSpy = vi.fn();
    const executor: AgentToolExecutor = {
      get_article_state: vi.fn(),
      scan_article: vi.fn(),
      patch_paragraphs: vi.fn(),
      replace_snippets: vi.fn(),
      revert_paragraphs: vi.fn(),
      replace_article: vi.fn(),
      run_inkwash_rewrite: rewriteSpy,
      run_inkwash_patch: vi.fn(),
    };

    const turn = await runAgentTurn({
      profile: testProfile(),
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
          'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n',
          'data: [DONE]\n\n',
        ]),
      )
      .mockResolvedValueOnce(
        makeChatSse([
          'data: {"choices":[{"delta":{"content":"好的，已保留原文第一句。"}}]}\n\n',
          'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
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
      replace_snippets: vi.fn(),
      revert_paragraphs: vi.fn(),
      replace_article: vi.fn(),
      run_inkwash_rewrite: vi.fn(),
      run_inkwash_patch: vi.fn(),
    };

    const turn = await runAgentTurn({
      profile: testProfile(),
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

function toolResponse(calls: Array<{ name: string; args: unknown }>): Response {
  const toolCalls = calls.map((call, index) => ({
    index,
    id: `call-${index}`,
    function: { name: call.name, arguments: JSON.stringify(call.args) },
  }));
  return makeChatSse([
    `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: toolCalls } }] })}\n\n`,
    'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n',
    'data: [DONE]\n\n',
  ]);
}

function successfulExecutor(): AgentToolExecutor {
  const outcome = { ok: true, summary: '完成', contentForModel: '完成' };
  return {
    get_article_state: vi.fn().mockResolvedValue(outcome),
    scan_article: vi.fn().mockResolvedValue(outcome),
    patch_paragraphs: vi.fn().mockResolvedValue(outcome),
    replace_snippets: vi.fn().mockResolvedValue(outcome),
    revert_paragraphs: vi.fn().mockResolvedValue(outcome),
    replace_article: vi.fn().mockResolvedValue(outcome),
    run_inkwash_rewrite: vi.fn().mockResolvedValue(outcome),
    run_inkwash_patch: vi.fn().mockResolvedValue(outcome),
  };
}

describe('Agent execution scope and per-step context', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each([
    {
      name: 'patch_paragraphs' as const,
      args: { patches: [{ from: 1, to: 3, newText: '修改' }], summary: '修改' },
    },
    {
      name: 'replace_snippets' as const,
      args: {
        edits: [{ paragraph: 2, oldText: '第二段', newText: '修改段' }],
        summary: '精准替换',
      },
    },
    {
      name: 'revert_paragraphs' as const,
      args: {
        paragraphs: [2],
        summary: '复原第二段',
      },
    },
    { name: 'run_inkwash_patch' as const, args: { segments: [{ from: 2 }] } },
    {
      name: 'replace_article' as const,
      args: { content: '这是一段超过十字的替换正文内容。', summary: '替换' },
    },
    { name: 'run_inkwash_rewrite' as const, args: {} },
  ])(
    'rejects $name outside the selected scope before approval or execution',
    async ({ name, args }) => {
      const fetchMock = vi.fn().mockResolvedValueOnce(toolResponse([{ name, args }]));
      vi.stubGlobal('fetch', fetchMock);
      const project = createWorkspaceProject({
        title: '范围',
        initialContent: '第一段正文。\n\n第二段正文。\n\n第三段正文。',
      });
      const executor = successfulExecutor();
      const approval = vi.fn();
      const turn = await runAgentTurn({
        profile: testProfile(),
        getProject: () => project,
        history: [],
        userMessage: '只改所选段',
        executionMode: 'step',
        scope: { allowedParagraphs: [1, 3], baseRevisionId: project.headRevisionId },
        maxLoopSteps: 1,
        executor,
        requestApproval: approval,
        onTurnUpdate: () => undefined,
      });
      expect(executor[name]).not.toHaveBeenCalled();
      expect(approval).not.toHaveBeenCalled();
      expect(turn.toolCalls[0]?.status).toBe('rejected');
    },
  );

  it('keeps a shared step baseline after the first tool changes the head', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      toolResponse([
        {
          name: 'patch_paragraphs',
          args: { patches: [{ from: 1, newText: '改第一段' }], summary: '修改一' },
        },
        {
          name: 'patch_paragraphs',
          args: { patches: [{ from: 2, newText: '改第二段' }], summary: '修改二' },
        },
      ]),
    );
    vi.stubGlobal('fetch', fetchMock);
    let project = createWorkspaceProject({
      title: '基线',
      initialContent: '第一段正文。\n\n第二段正文。',
    });
    const baseRevisionId = project.headRevisionId;
    const executor = successfulExecutor();
    const patch = vi.fn().mockImplementation(() => {
      project = commitRevision(project, {
        content: '修改后的第一段。\n\n第二段正文。',
        actor: 'agent-self-fix',
        message: '第一次工具提交',
      }).project;
      return Promise.resolve({ ok: true, summary: '完成', contentForModel: '完成' });
    });
    executor.patch_paragraphs = patch;
    await runAgentTurn({
      profile: testProfile(),
      getProject: () => project,
      history: [],
      userMessage: '修改两段',
      executionMode: 'auto',
      scope: { allowedParagraphs: [1, 2], baseRevisionId },
      maxLoopSteps: 1,
      executor,
      onTurnUpdate: () => undefined,
    });
    expect(patch).toHaveBeenCalledTimes(2);
    expect(patch.mock.calls[0]?.[1]).toEqual({
      stepBaseRevisionId: baseRevisionId,
      scope: { allowedParagraphs: [1, 2], baseRevisionId },
    });
    expect(patch.mock.calls[1]?.[1]).toEqual(patch.mock.calls[0]?.[1]);
  });

  it('reads the latest execution mode before each write tool', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(
        toolResponse([
          {
            name: 'patch_paragraphs',
            args: { patches: [{ from: 1, newText: '第一次修改' }], summary: '修改一' },
          },
          {
            name: 'patch_paragraphs',
            args: { patches: [{ from: 1, newText: '第二次修改' }], summary: '修改二' },
          },
        ]),
      ),
    );
    const project = createWorkspaceProject({
      title: '模式',
      initialContent: '这是一段用于检查即时切换模式的正文。',
    });
    let mode: 'auto' | 'step' = 'auto';
    const executor = successfulExecutor();
    executor.patch_paragraphs = vi.fn().mockImplementation(() => {
      mode = 'step';
      return Promise.resolve({ ok: true, summary: '完成', contentForModel: '完成' });
    });
    const approval = vi.fn().mockResolvedValue({ approved: false });
    const turn = await runAgentTurn({
      profile: testProfile(),
      getProject: () => project,
      history: [],
      userMessage: '两次修改',
      executionMode: 'auto',
      getExecutionMode: () => mode,
      maxLoopSteps: 1,
      executor,
      requestApproval: approval,
      onTurnUpdate: () => undefined,
    });
    expect(executor.patch_paragraphs).toHaveBeenCalledTimes(1);
    expect(approval).toHaveBeenCalledTimes(1);
    expect(turn.toolCalls[1]?.status).toBe('rejected');
  });

  it('does not execute a tool when cancellation arrives during approval', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(
        toolResponse([
          {
            name: 'patch_paragraphs',
            args: { patches: [{ from: 1, newText: '不应写入' }], summary: '修改' },
          },
        ]),
      ),
    );
    const project = createWorkspaceProject({
      title: '取消',
      initialContent: '审批等待期间取消本轮执行的正文。',
    });
    const controller = new AbortController();
    const executor = successfulExecutor();
    const turn = await runAgentTurn({
      profile: testProfile(),
      getProject: () => project,
      history: [],
      userMessage: '修改',
      executionMode: 'step',
      signal: controller.signal,
      maxLoopSteps: 1,
      executor,
      requestApproval: () => {
        controller.abort();
        return Promise.resolve({ approved: true });
      },
      onTurnUpdate: () => undefined,
    });
    expect(executor.patch_paragraphs).not.toHaveBeenCalled();
    expect(turn.error).toContain('中止');
  });
});

function anthropicResponse(events: Array<Record<string, unknown>>): Response {
  return makeChatSse(events.map((event) => `data: ${JSON.stringify(event)}\n\n`));
}

describe('Agent provider continuation', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('preserves signed thinking and redacted blocks in the next tool round', async () => {
    const thinking = { type: 'thinking', thinking: '先读取正文。', signature: 'signed-thinking' };
    const redacted = { type: 'redacted_thinking', data: 'opaque-encrypted-block' };
    const text = { type: 'text', text: '我先确认正文。' };
    const tool = { type: 'tool_use', id: 'read-1', name: 'get_article_state', input: {} };
    const blocks = [thinking, redacted, text, tool];
    const first = anthropicResponse([
      { type: 'message_start', message: { usage: { input_tokens: 10 } } },
      ...blocks.flatMap((block, index) => [
        { type: 'content_block_start', index, content_block: block },
        { type: 'content_block_stop', index },
      ]),
      { type: 'message_delta', delta: { stop_reason: 'tool_use' } },
      { type: 'message_stop' },
    ]);
    const second = anthropicResponse([
      { type: 'message_start', message: { usage: { input_tokens: 20 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '读取完成。' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
      { type: 'message_stop' },
    ]);
    const fetchMock = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    vi.stubGlobal('fetch', fetchMock);
    const project = createWorkspaceProject({
      title: '思考续轮',
      initialContent: '用于检查供应商思考协议续轮的正文。',
    });
    const executor = successfulExecutor();
    await runAgentTurn({
      profile: { ...createProfileFromPreset('anthropic', 'p1'), apiKey: 'k' },
      getProject: () => project,
      history: [],
      userMessage: '读取正文',
      executionMode: 'auto',
      executor,
      onTurnUpdate: () => undefined,
    });
    expect(executor.get_article_state).toHaveBeenCalledTimes(1);
    const requestOptions = fetchMock.mock.calls[1]?.[1] as RequestInit | undefined;
    const secondRequest = JSON.parse(requestOptions?.body as string) as {
      messages: Array<{ role: string; content: unknown }>;
    };
    expect(secondRequest.messages.find((message) => message.role === 'assistant')?.content).toEqual(
      blocks,
    );
  });

  it('never executes tools from an interrupted response', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(
          makeChatSse([
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"get_article_state","arguments":"{}"}}]}}]}\n\n',
          ]),
        ),
    );
    const project = createWorkspaceProject({
      title: '截断',
      initialContent: '用于检查截断响应不会执行工具的正文。',
    });
    const executor = successfulExecutor();
    await expect(
      runAgentTurn({
        profile: testProfile(),
        getProject: () => project,
        history: [],
        userMessage: '读取正文',
        executionMode: 'auto',
        executor,
        onTurnUpdate: () => undefined,
      }),
    ).rejects.toThrow();
    expect(executor.get_article_state).not.toHaveBeenCalled();
  });
});

describe('Agent baseline refresh and approval defaults', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('refreshes the baseline for the next completion after a committed tool result', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(
          toolResponse([
            {
              name: 'patch_paragraphs',
              args: { patches: [{ from: 1, newText: '改后正文。' }], summary: '修改' },
            },
          ]),
        )
        .mockResolvedValueOnce(toolResponse([{ name: 'get_article_state', args: {} }])),
    );
    let project = createWorkspaceProject({ title: '下一步', initialContent: '原始的正文内容。' });
    const initialBase = project.headRevisionId;
    const executor = successfulExecutor();
    executor.patch_paragraphs = vi.fn().mockImplementation(() => {
      const committed = commitRevision(project, {
        content: '改后正文。',
        actor: 'agent-self-fix',
        message: '修改',
      });
      project = committed.project;
      return Promise.resolve({
        ok: true,
        summary: '完成',
        contentForModel: '完成',
        createdRevisionId: committed.revision.id,
      });
    });
    await runAgentTurn({
      profile: testProfile(),
      getProject: () => project,
      history: [],
      userMessage: '修改后读取',
      executionMode: 'auto',
      maxLoopSteps: 2,
      executor,
      onTurnUpdate: () => undefined,
    });
    expect(executor.patch_paragraphs).toHaveBeenCalledWith(expect.anything(), {
      stepBaseRevisionId: initialBase,
      scope: null,
    });
    expect(executor.get_article_state).toHaveBeenCalledWith(expect.anything(), {
      stepBaseRevisionId: project.headRevisionId,
      scope: null,
    });
    expect(project.headRevisionId).not.toBe(initialBase);
  });

  it('rejects a write in step mode when no approval handler is installed', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(
        toolResponse([
          {
            name: 'patch_paragraphs',
            args: { patches: [{ from: 1, newText: '不应写入。' }], summary: '修改' },
          },
        ]),
      ),
    );
    const project = createWorkspaceProject({
      title: '审批',
      initialContent: '没有审批处理器时应保留的正文。',
    });
    const executor = successfulExecutor();
    const turn = await runAgentTurn({
      profile: testProfile(),
      getProject: () => project,
      history: [],
      userMessage: '修改',
      executionMode: 'step',
      maxLoopSteps: 1,
      executor,
      onTurnUpdate: () => undefined,
    });
    expect(executor.patch_paragraphs).not.toHaveBeenCalled();
    expect(turn.toolCalls[0]?.status).toBe('rejected');
  });

  it('exposes replace_snippets across modes, validates run_inkwash_patch sourceReference/repairNotes, and runs replace_snippets', async () => {
    expect(getAgentToolSpecs('llm-only').some((t) => t.name === 'replace_snippets')).toBe(true);
    expect(getAgentToolSpecs('engine-auto').some((t) => t.name === 'replace_snippets')).toBe(true);

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(
        toolResponse([
          {
            name: 'replace_snippets',
            args: {
              edits: [{ paragraph: 1, oldText: '不想要命了', newText: '不想死' }],
              summary: '修复生死极性',
            },
          },
          {
            name: 'run_inkwash_patch',
            args: {
              segments: [
                {
                  from: 1,
                  sourceReference: '事实真值：23:45 他不想死。',
                  repairNotes: '保留 23:45 与不想死极性',
                },
              ],
            },
          },
        ]),
      ),
    );
    const project = createWorkspaceProject({
      title: '双通道测试',
      initialContent: '23:45，他不想要命了，转身走出走廊。',
    });
    const executor = successfulExecutor();
    const turn = await runAgentTurn({
      profile: testProfile(),
      getProject: () => project,
      history: [],
      userMessage: '修正保真硬伤并洗味',
      executionMode: 'auto',
      maxLoopSteps: 1,
      executor,
      onTurnUpdate: () => undefined,
    });
    expect(turn.toolCalls[0]?.status).toBe('succeeded');
    expect(turn.toolCalls[1]?.status).toBe('succeeded');
    expect(executor.replace_snippets).toHaveBeenCalledWith(
      {
        edits: [{ paragraph: 1, oldText: '不想要命了', newText: '不想死' }],
        summary: '修复生死极性',
        kind: 'verify-fix',
      },
      expect.anything(),
    );
    expect(executor.run_inkwash_patch).toHaveBeenCalledWith(
      expect.objectContaining({
        segments: [
          {
            from: 1,
            sourceReference: '事实真值：23:45 他不想死。',
            repairNotes: '保留 23:45 与不想死极性',
          },
        ],
      }),
      expect.anything(),
    );
  });

  it('remaps active turn scope onto new HEAD across multi-step paragraph splits and still blocks shifted unselected paragraphs', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(
          toolResponse([
            {
              name: 'patch_paragraphs',
              args: {
                patches: [
                  { from: 2, newText: '改后第二段甲。\n\n改后第二段乙。\n\n改后第二段丙。' },
                ],
                summary: '拆分第二段',
              },
            },
          ]),
        )
        .mockResolvedValueOnce(
          toolResponse([
            {
              // Old unselected P3 shifted to P5 -> MUST be rejected!
              name: 'patch_paragraphs',
              args: {
                patches: [{ from: 5, newText: '越界篡改原第三段。' }],
                summary: '尝试越界',
              },
            },
            {
              // Old selected P4 shifted to P6 -> MUST be allowed!
              name: 'patch_paragraphs',
              args: {
                patches: [{ from: 6, newText: '安全改写移位后的原第四段。' }],
                summary: '修改移位后选区',
              },
            },
          ]),
        )
        .mockResolvedValueOnce(
          makeChatSse([
            'data: {"choices":[{"delta":{"content":"已完成选区内修改，未触碰选区外段落。"}}]}\n\n',
            'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
            'data: [DONE]\n\n',
          ]),
        ),
    );

    let project = createWorkspaceProject({
      title: '多步选区同步',
      initialContent: '第一段未选。\n\n第二段已选。\n\n第三段未选关键句。\n\n第四段已选。',
    });
    const initialBaseId = project.headRevisionId;
    const executor = successfulExecutor();
    executor.patch_paragraphs = vi
      .fn<AgentToolExecutor['patch_paragraphs']>()
      .mockImplementation((args) => {
        const target = args.patches[0];
        if (target?.from === 2) {
          const committed = commitRevision(project, {
            content:
              '第一段未选。\n\n改后第二段甲。\n\n改后第二段乙。\n\n改后第二段丙。\n\n第三段未选关键句。\n\n第四段已选。',
            actor: 'agent-self-fix',
            message: '拆分第二段',
          });
          project = committed.project;
          return Promise.resolve({
            ok: true,
            summary: '拆分第二段',
            contentForModel: '已拆分第二段',
            createdRevisionId: committed.revision.id,
          });
        }
        const committed = commitRevision(project, {
          content:
            '第一段未选。\n\n改后第二段甲。\n\n改后第二段乙。\n\n改后第二段丙。\n\n第三段未选关键句。\n\n安全改写移位后的原第四段。',
          actor: 'agent-self-fix',
          message: '改第六段',
        });
        project = committed.project;
        return Promise.resolve({
          ok: true,
          summary: '改第六段',
          contentForModel: '已改第六段',
          createdRevisionId: committed.revision.id,
        });
      });

    const turn = await runAgentTurn({
      profile: testProfile(),
      getProject: () => project,
      history: [],
      userMessage: '只改第2、4段',
      executionMode: 'auto',
      scope: { allowedParagraphs: [2, 4], baseRevisionId: initialBaseId },
      maxLoopSteps: 4,
      executor,
      onTurnUpdate: () => undefined,
    });

    expect(turn.toolCalls).toHaveLength(3);
    expect(turn.toolCalls[0]?.status).toBe('succeeded');
    expect(turn.toolCalls[1]?.status).toBe('rejected');
    expect(turn.toolCalls[1]?.error).toContain('第 5 段不在本轮允许修改的选区内');
    expect(turn.toolCalls[1]?.error).toContain('第2-4段、第6段');
    expect(turn.toolCalls[2]?.status).toBe('succeeded');
    expect(executor.patch_paragraphs).toHaveBeenCalledTimes(2);
    expect(
      resolveScopeToHead(project, { allowedParagraphs: [2, 4], baseRevisionId: initialBaseId }),
    ).toEqual({
      allowedParagraphs: [2, 3, 4, 6],
      baseRevisionId: project.headRevisionId,
    });
  });

  it('exposes revert_paragraphs across modes and validates allowGreenRewrite on patch_paragraphs', async () => {
    expect(getAgentToolSpecs('llm-only').some((t) => t.name === 'revert_paragraphs')).toBe(true);
    expect(getAgentToolSpecs('engine-auto').some((t) => t.name === 'revert_paragraphs')).toBe(true);

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(
        toolResponse([
          {
            name: 'revert_paragraphs',
            args: { paragraphs: [2], targetRevisionId: 'rev_base', summary: '复原退化第2段' },
          },
          {
            name: 'patch_paragraphs',
            args: {
              patches: [{ from: 2, newText: '明确允许重写绿段的新正文。' }],
              summary: '补全整句核心事实',
              allowGreenRewrite: true,
            },
          },
        ]),
      ),
    );
    const project = createWorkspaceProject({
      title: '复原与绿段锁',
      initialContent: '第一段。\n\n第二段。',
    });
    const executor = successfulExecutor();
    const turn = await runAgentTurn({
      profile: testProfile(),
      getProject: () => project,
      history: [],
      userMessage: '复原第2段',
      executionMode: 'auto',
      scope: { allowedParagraphs: [2], baseRevisionId: project.headRevisionId },
      maxLoopSteps: 1,
      executor,
      onTurnUpdate: () => undefined,
    });

    expect(turn.toolCalls[0]?.status).toBe('succeeded');
    expect(turn.toolCalls[1]?.status).toBe('succeeded');
    expect(executor.revert_paragraphs).toHaveBeenCalledWith(
      { paragraphs: [2], targetRevisionId: 'rev_base', summary: '复原退化第2段' },
      expect.anything(),
    );
    expect(executor.patch_paragraphs).toHaveBeenCalledWith(
      expect.objectContaining({ allowGreenRewrite: true }),
      expect.anything(),
    );
  });

  it('records chronological interleaved reasoning, text, and tool-call parts across multi-step runs', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(
          makeChatSse([
            'data: {"choices":[{"delta":{"reasoning_content":"第一步先扫描全文。"}}]}\n\n',
            'data: {"choices":[{"delta":{"content":"我先检测全文。"}}]}\n\n',
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c_scan","function":{"name":"scan_article","arguments":"{}"}}]}}]}\n\n',
            'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n',
            'data: [DONE]\n\n',
          ]),
        )
        .mockResolvedValueOnce(
          makeChatSse([
            'data: {"choices":[{"delta":{"reasoning_content":"检测到第 1 段需要修改。"}}]}\n\n',
            'data: {"choices":[{"delta":{"content":"正在修改第 1 段。"}}]}\n\n',
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c_patch","function":{"name":"patch_paragraphs","arguments":"{\\"patches\\":[{\\"from\\":1,\\"newText\\":\\"改后正文。\\"}],\\"summary\\":\\"润色第一段\\"}"}}]}}]}\n\n',
            'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n',
            'data: [DONE]\n\n',
          ]),
        )
        .mockResolvedValueOnce(
          makeChatSse([
            'data: {"choices":[{"delta":{"reasoning_content":"整理最终说明。"}}]}\n\n',
            'data: {"choices":[{"delta":{"content":"已完成第 1 段优化。"}}]}\n\n',
            'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
            'data: [DONE]\n\n',
          ]),
        ),
    );

    const project = createWorkspaceProject({
      title: '多步时序测试',
      initialContent: '原始第一段正文。',
    });
    const executor = successfulExecutor();
    const snapshots: number[] = [];

    const turn = await runAgentTurn({
      profile: testProfile(),
      getProject: () => project,
      history: [],
      userMessage: '帮我检测并优化',
      executionMode: 'auto',
      executor,
      onTurnUpdate: (live) => {
        snapshots.push(live.parts?.length ?? 0);
      },
    });

    expect(snapshots.length).toBeGreaterThan(5);
    expect(turn.parts?.map((p) => p.type)).toEqual([
      'reasoning',
      'text',
      'tool-call',
      'reasoning',
      'text',
      'tool-call',
      'reasoning',
      'text',
    ]);
    expect(turn.parts?.[0]).toMatchObject({ type: 'reasoning', text: '第一步先扫描全文。' });
    expect(turn.parts?.[1]).toMatchObject({ type: 'text', text: '我先检测全文。' });
    expect(turn.parts?.[2]).toEqual({ type: 'tool-call', toolCallId: 'c_scan' });
    expect(turn.parts?.[3]).toMatchObject({
      type: 'reasoning',
      text: '检测到第 1 段需要修改。',
    });
    expect(turn.parts?.[4]).toMatchObject({ type: 'text', text: '正在修改第 1 段。' });
    expect(turn.parts?.[5]).toEqual({ type: 'tool-call', toolCallId: 'c_patch' });
    expect(turn.parts?.[6]).toMatchObject({ type: 'reasoning', text: '整理最终说明。' });
    expect(turn.parts?.[7]).toMatchObject({ type: 'text', text: '已完成第 1 段优化。' });

    for (const part of turn.parts ?? []) {
      if (part.type === 'reasoning') {
        expect(typeof part.startedAt).toBe('number');
        expect(typeof part.completedAt).toBe('number');
      }
    }
    for (const tc of turn.toolCalls) {
      expect(typeof tc.startedAt).toBe('number');
      expect(typeof tc.completedAt).toBe('number');
    }
  });
});
