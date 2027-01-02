import { describe, expect, it } from 'vitest';
import {
  buildEditTracePayload,
  computeRoutingRecommendation,
  defaultInkwashPolicy,
  EditTraceCreatePayloadSchema,
  type ChatTurn,
  type RevisionNode,
  type ScanSummary,
  type WorkspaceProject,
} from '../index.js';

function makeRevision(overrides: Partial<RevisionNode> & { id: string }): RevisionNode {
  const content = overrides.content ?? '第一段正文。\n\n第二段正文。';
  return {
    shortHash: overrides.id.slice(0, 7),
    parentId: null,
    branch: 'main',
    actor: 'import',
    message: '初始化',
    content,
    charCount: content.replace(/\s+/g, '').length,
    paragraphCount: content.split(/\n\n+/).filter(Boolean).length,
    linkedTurnId: null,
    scanReport: null,
    fidelityDiff: null,
    similarityFromParent: null,
    warnings: [],
    createdAt: '2026-12-04T08:00:00.000Z',
    ...overrides,
  };
}

describe('buildEditTracePayload', () => {
  const policy = defaultInkwashPolicy('all-green', 'engine-auto');

  const initialSummary: ScanSummary = {
    chars: 1200,
    segmentAiProb: 0.89,
    segmentAiMax: 0.94,
    speakerErrorProb: 0.08,
    sentLenMedian: 16,
    sentLenStd: 9,
    windowCount: 4,
    windowAvgAiProb: 0.85,
    windowMaxAiProb: 0.96,
    windowPassRateLt05: 0.25,
  };

  const finalSummary: ScanSummary = {
    ...initialSummary,
    segmentAiProb: 0.24,
    windowMaxAiProb: 0.42,
    windowPassRateLt05: 1,
  };

  const root = makeRevision({
    id: 'rev-root-001',
    actor: 'import',
    message: '粘贴正文',
    createdAt: '2026-12-04T08:00:00.000Z',
    scanReport: {
      scannedAt: '2026-12-04T08:00:10.000Z',
      totalParagraphs: 2,
      summary: initialSummary,
      windows: [],
      paragraphs: [],
      speakerHotspots: [],
      routing: computeRoutingRecommendation({
        summary: initialSummary,
        windows: [],
        paragraphs: [],
        policy,
      }),
    },
  });

  const sideCandidate = makeRevision({
    id: 'rev-side-002',
    parentId: 'rev-root-001',
    branch: '引擎候选',
    actor: 'engine-rewrite',
    message: '引擎整章改写候选',
    content: '候选改写第一段。\n\n候选改写第二段。',
    createdAt: '2026-12-04T08:02:00.000Z',
  });

  const head = makeRevision({
    id: 'rev-head-003',
    parentId: 'rev-root-001',
    branch: 'main',
    actor: 'agent-self-fix',
    message: '局部替换片段',
    content: '终稿第一段。\n\n终稿第二段。',
    createdAt: '2026-12-04T08:15:00.000Z',
    scanReport: {
      scannedAt: '2026-12-04T08:15:10.000Z',
      totalParagraphs: 2,
      summary: finalSummary,
      windows: [],
      paragraphs: [],
      speakerHotspots: [],
      routing: computeRoutingRecommendation({
        summary: finalSummary,
        windows: [],
        paragraphs: [],
        policy,
      }),
    },
  });

  const project: WorkspaceProject = {
    id: 'proj-1',
    title: '第 12 章 雨夜对白',
    headRevisionId: head.id,
    currentBranch: 'main',
    branches: [
      {
        name: 'main',
        headRevisionId: head.id,
        createdAt: '2026-12-04T08:00:00.000Z',
        updatedAt: '2026-12-04T08:15:10.000Z',
      },
      {
        name: '引擎候选',
        headRevisionId: sideCandidate.id,
        createdAt: '2026-12-04T08:02:00.000Z',
        updatedAt: '2026-12-04T08:02:00.000Z',
      },
    ],
    revisions: {
      [root.id]: root,
      [sideCandidate.id]: sideCandidate,
      [head.id]: head,
    },
    policy,
    hasPolicyOverride: false,
    knownEntities: ['林砚', '青阳城'],
    fileEntities: [],
    notes: [],
    createdAt: '2026-12-04T08:00:00.000Z',
    updatedAt: '2026-12-04T08:15:10.000Z',
  };

  const turns: ChatTurn[] = [
    {
      id: 'turn-1',
      role: 'user',
      content: '帮我把对白改自然点',
      toolCalls: [],
      linkedRevisionIds: [],
      createdAt: '2026-12-04T08:01:00.000Z',
    },
    {
      id: 'turn-2',
      role: 'assistant',
      content: '已完成局部替换并复检。',
      toolCalls: [
        {
          id: 'tc-1',
          name: 'scan_article',
          argsJson: '{}',
          status: 'succeeded',
          summary: '段均值 0.89',
          durationMs: 2400,
        },
        {
          id: 'tc-2',
          name: 'replace_snippets',
          argsJson: '{"edits":[{"old":"a","new":"b"}]}',
          status: 'succeeded',
          createdRevisionId: head.id,
          durationMs: 1100,
        },
      ],
      linkedRevisionIds: [head.id],
      usage: {
        inputTokens: 1500,
        outputTokens: 420,
        cachedInputTokens: 1200,
        cacheCreationInputTokens: 200,
      },
      createdAt: '2026-12-04T08:15:05.000Z',
    },
  ];

  it('builds a validated multi-round payload including main lineage, side branches, and tool stats', () => {
    const payload = buildEditTracePayload({
      project,
      turns,
      modelId: 'inkwash-v2',
      assistantModel: 'claude-sonnet-4-6',
      verdict: 'internal_green_external_fail',
      zhuqueResult: '2处黄 / 68% AI',
      tags: ['密集对白改不动', '密集对白改不动', '朱雀与内部检测分歧'],
      note: '第 12-15 段对白始终难降分',
    });

    const parsed = EditTraceCreatePayloadSchema.parse(payload);
    expect(parsed.stats.revisionCount).toBe(3);
    expect(parsed.stats.mainLineCount).toBe(2);
    expect(parsed.stats.sideBranchCount).toBe(1);
    expect(parsed.stats.turnCount).toBe(2);
    expect(parsed.stats.toolCallCount).toBe(2);
    expect(parsed.stats.totalToolDurationMs).toBe(3500);
    expect(parsed.stats.totalInputTokens).toBe(1500);
    expect(parsed.stats.totalOutputTokens).toBe(420);
    expect(parsed.stats.totalCachedInputTokens).toBe(1200);
    expect(parsed.stats.totalCacheCreationInputTokens).toBe(200);
    expect(parsed.chatTurns[1]?.cachedInputTokens).toBe(1200);
    expect(parsed.chatTurns[1]?.cacheCreationInputTokens).toBe(200);
    expect(parsed.stats.durationSec).toBe(905);
    expect(parsed.stats.initialSegAi).toBe(0.89);
    expect(parsed.stats.finalSegAi).toBe(0.24);
    expect(parsed.stats.initialWinMax).toBe(0.96);
    expect(parsed.stats.finalWinMax).toBe(0.42);
    expect(parsed.stats.actorCounts).toEqual({
      import: 1,
      'agent-self-fix': 1,
      'engine-rewrite': 1,
    });
    expect(parsed.stats.toolCounts).toEqual({
      scan_article: 1,
      replace_snippets: 1,
    });
    expect(parsed.tags).toEqual(['密集对白改不动', '朱雀与内部检测分歧']);
    expect(parsed.revisions.map((r) => [r.id, r.isOnMainLine])).toEqual([
      ['rev-root-001', true],
      ['rev-head-003', true],
      ['rev-side-002', false],
    ]);
  });

  it('respects includeSideBranches=false and includeChatTurns=false', () => {
    const payload = buildEditTracePayload({
      project,
      turns,
      includeSideBranches: false,
      includeChatTurns: false,
    });

    expect(payload.revisions).toHaveLength(2);
    expect(payload.revisions.every((r) => r.isOnMainLine)).toBe(true);
    expect(payload.stats.sideBranchCount).toBe(0);
    expect(payload.chatTurns).toEqual([]);
    expect(payload.stats.turnCount).toBe(0);
    expect(payload.stats.toolCallCount).toBe(0);
  });
});
