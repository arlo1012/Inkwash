import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ChatTurn, InkwashPolicyConfig, ProviderProfile } from '@inkwash/core';
import { AgentChatPanel } from './AgentChatPanel';
import { createChatBook } from './chatThreads';

const mockProfile: ProviderProfile = {
  id: 'p1',
  name: 'DeepSeek',
  wireFormat: 'openai-chat',
  baseUrl: 'https://api.example.com/v1',
  apiKey: 'sk-test',
  model: 'deepseek-v4.1-flash',
  availableModels: [{ id: 'deepseek-v4.1-flash', label: 'deepseek-v4.1-flash' }],
  parameters: { temperature: 0.7, maxTokens: 4096, reasoningEffort: 'none' },
};

const mockPolicy: InkwashPolicyConfig = {
  inkwashMode: 'engine-auto',
  targetLevel: 'balanced',
  maxLlmAttempts: 2,
  prevContextChars: 300,
  singleChapterMaxChars: 12000,
  autoScanOnRewrite: true,
  fidelityMode: 'preserve',
  lora2GateMode: 'soft',
  knownEntities: [],
};

describe('AgentChatPanel', () => {
  it('renders full multi-part assistant turn with markdown table, reasoning, grouped tools & composer without OOM', () => {
    const turns: ChatTurn[] = [
      {
        id: 'u1',
        role: 'user',
        content: '请严格按照当前模式执行多轮检测与优化',
        createdAt: new Date().toISOString(),
        toolCalls: [],
        linkedRevisionIds: [],
      },
      {
        id: 'a1',
        role: 'assistant',
        content: '## 执行汇报（第 2 轮 · 已达标）\n\n- 整段异味：**0.0005**\n\n| 段 | 问题 | 处理 |\n|---|---|---|\n| P58 | **语义反转** | 改回原文 |',
        createdAt: new Date().toISOString(),
        linkedRevisionIds: ['rev1', 'rev2', 'rev3'],
        toolCalls: [
          {
            id: 'tc1',
            name: 'replace_snippets',
            argsJson: '{}',
            status: 'succeeded',
            summary: '精准替换 3 处',
            createdRevisionId: 'rev1',
          },
          {
            id: 'tc2',
            name: 'run_inkwash_patch',
            argsJson: '{}',
            status: 'succeeded',
            summary: '精修第 54-63 段',
            createdRevisionId: 'rev2',
          },
          {
            id: 'tc3',
            name: 'scan_article',
            argsJson: '{}',
            status: 'succeeded',
            summary: '整段 0.00 · 最高窗 0.21',
          },
        ],
        parts: [
          { type: 'reasoning', id: 'r1', text: '核查原稿差异', startedAt: 1000, completedAt: 1800 },
          { type: 'tool-call', toolCallId: 'tc1' },
          { type: 'text', id: 't1', text: '先做最小修词。' },
          { type: 'tool-call', toolCallId: 'tc2' },
          { type: 'tool-call', toolCallId: 'tc3' },
          {
            type: 'text',
            id: 't2',
            text: '## 执行汇报（第 2 轮 · 已达标）\n\n- 整段异味：**0.0005** · 路由 `keep`\n\n| 段 | 问题 | 处理 |\n|---|---|---|\n| P58 | **语义反转** | 改回原文 |',
          },
        ],
      },
    ];

    const html = renderToStaticMarkup(
      <AgentChatPanel
        turns={turns}
        book={createChatBook(turns)}
        hasActiveDocument
        isRunning={false}
        isBusy={false}
        policy={mockPolicy}
        executionMode="auto"
        activeProfile={mockProfile}
        profiles={[mockProfile]}
        pendingApproval={null}
        draft=""
        onDraftChange={vi.fn()}
        contextNums={[]}
        onClearContext={vi.fn()}
        focusToken={0}
        isHistoryOpen={false}
        onCloseHistory={vi.fn()}
        getOriginalText={() => ''}
        onSendMessage={vi.fn()}
        onRerun={vi.fn()}
        onStop={vi.fn()}
        onNewThread={vi.fn()}
        onSwitchThread={vi.fn()}
        onRenameThread={vi.fn()}
        onDeleteThread={vi.fn()}
        onSelectModel={vi.fn()}
        onChangeProfileParameters={vi.fn()}
        onOpenProviderSettings={vi.fn()}
        onOpenPolicySettings={vi.fn()}
        onToggleExecutionMode={vi.fn()}
        onInspectRevisionDiff={vi.fn()}
        onResolveApproval={vi.fn()}
      />,
    );

    expect(html).toContain('已思考');
    expect(html).toContain('查看对比');
    expect(html).toContain('已执行 2 项操作');
    expect(html).toContain('<h2 class="iw-md-h iw-md-h2">执行汇报（第 2 轮 · 已达标）</h2>');
    expect(html).toContain('<table class="iw-md-table">');
    expect(html).toContain('<code class="iw-md-code">keep</code>');
    expect(html).toContain('查看改动 3');
    expect(html).toContain('deepseek-v4.1-flash');
    expect(html).toContain('自动执行');
  });
});
