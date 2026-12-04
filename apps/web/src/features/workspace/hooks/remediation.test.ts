import { describe, expect, it, vi } from 'vitest';
import { commitRevision, createWorkspaceProject, getHeadRevision } from '@inkwash/core';
import {
  parseEagerInRangeNumber,
  resolveCommittedNumber,
} from '../../../components/DraftNumberInput';
import { mergeScopedEntities, parseEntityInputList } from '../../history/DiagnosticsDashboard';
import {
  validateProviderBaseUrl,
  validateProviderModel,
  validateProviderName,
} from '../../settings/ProviderProfileForm';
import { fetchAdminUsers, type GatewayApiError } from '../../../infra/api/gateway';
import { mapRangesToHead } from './useAgentLoop';
import { commitOnBase, commitToSideBranch } from './useInkwashActions';

describe('BUG-03 provider form validators', () => {
  it('validates name, baseUrl, and model drafts without throwing', () => {
    expect(validateProviderName('   ')).toBeTruthy();
    expect(validateProviderName('OpenAI')).toBeNull();

    expect(validateProviderBaseUrl('')).toBeTruthy();
    expect(validateProviderBaseUrl('https://')).toBeTruthy();
    expect(validateProviderBaseUrl('ftp://example.com')).toBeTruthy();
    expect(validateProviderBaseUrl('https://api.openai.com/v1')).toBeNull();

    expect(validateProviderModel('')).toBeTruthy();
    expect(validateProviderModel('gpt-4.1')).toBeNull();
  });
});

describe('BUG-04 concurrency & baseRevisionId mapping', () => {
  it('maps paragraph ranges onto shifted HEAD and rejects modified/missing base paragraphs', () => {
    const baseProj = createWorkspaceProject({
      title: '测试章节',
      initialContent: '第一段原文内容足够长。\n\n第二段原文内容足够长。\n\n第三段原文内容足够长。',
    });
    const baseId = baseProj.headRevisionId;

    // Insert a new paragraph at the top on HEAD
    const moved = commitRevision(baseProj, {
      content:
        '新增序言段。\n\n第一段原文内容足够长。\n\n第二段原文内容足够长。\n\n第三段原文内容足够长。',
      actor: 'user',
      message: '插入序言',
    }).project;

    expect(mapRangesToHead(moved, baseId, [{ from: 2, to: 3 }])).toEqual([{ from: 3, to: 4 }]);
    expect(mapRangesToHead(moved, 'non_existent_rev', [{ from: 1 }])).toBeNull();

    // Modify paragraph 2 on HEAD so baseId paragraph 2 no longer matches
    const conflicted = commitRevision(moved, {
      content:
        '新增序言段。\n\n第一段原文内容足够长。\n\n第二段已被作者手工改写。\n\n第三段原文内容足够长。',
      actor: 'user',
      message: '改写第二段',
    }).project;

    expect(mapRangesToHead(conflicted, baseId, [{ from: 2, to: 2 }])).toBeNull();
  });

  it('commits on side branch when HEAD moved concurrently (commitOnBase)', () => {
    const initial = createWorkspaceProject({
      title: '并发测试',
      initialContent: '初始第一段。\n\n初始第二段。',
    });
    const baseRevId = initial.headRevisionId;
    const userUpdated = commitRevision(initial, {
      content: '用户新改第一段。\n\n初始第二段。',
      actor: 'user',
      message: '用户并发编辑',
    });

    const forked = commitOnBase(userUpdated.project, baseRevId, {
      content: '初始第一段。\n\n引擎改写第二段。',
      actor: 'engine-patch',
      message: '后台局部精修',
    });

    expect(forked.forkedBranch).toBe('引擎结果');
    // User's HEAD remains intact
    expect(forked.project.headRevisionId).toBe(userUpdated.revision.id);
    expect(getHeadRevision(forked.project).content).toContain('用户新改第一段');
    // Engine result is preserved on the side branch
    expect(forked.project.revisions[forked.revisionId]?.content).toContain('引擎改写第二段');
  });

  it('preserves ineffective rewrite candidates on a capped side branch without advancing HEAD (commitToSideBranch)', () => {
    let proj = createWorkspaceProject({
      title: '候选分支测试',
      initialContent: '原始第一段。\n\n原始第二段。',
    });
    const headBefore = proj.headRevisionId;

    const branchNames: string[] = [];
    for (let i = 1; i <= 5; i += 1) {
      const saved = commitToSideBranch(
        proj,
        headBefore,
        {
          content: `候选改写第 ${i} 版。\n\n原始第二段。`,
          actor: 'engine-rewrite',
          message: `候选 #${i}`,
        },
        {
          prefix: '引擎候选',
          maxBranches: 3,
        },
      );
      proj = saved.project;
      branchNames.push(saved.branchName);
      // HEAD never moves
      expect(proj.headRevisionId).toBe(headBefore);
      expect(getHeadRevision(proj).content).toContain('原始第一段');
      expect(proj.revisions[saved.revisionId]?.content).toContain(`候选改写第 ${i} 版`);
    }

    const candidateBranches = proj.branches.filter((branch) => branch.name.startsWith('引擎候选'));
    expect(candidateBranches.length).toBeLessThanOrEqual(3);
    expect(branchNames[0]).toBe('引擎候选');
  });
});

describe('BUG-09 numeric draft input helpers', () => {
  it('allows intermediate drafts like "0.", "", and below-min prefixes while clamping on commit', () => {
    const tempBounds = { min: 0, max: 2, integer: false };
    expect(parseEagerInRangeNumber('', tempBounds)).toBeNull();
    expect(parseEagerInRangeNumber('0.', tempBounds)).toBeNull();
    expect(parseEagerInRangeNumber('0.85', tempBounds)).toBe(0.85);
    expect(resolveCommittedNumber('', 0.7, tempBounds)).toBe(0.7);
    expect(resolveCommittedNumber('3.5', 0.7, tempBounds)).toBe(2);

    const tokenBounds = { min: 256, max: 65536, integer: true };
    // Typing "800" digit-by-digit: "8" and "80" stay as draft without premature clamp to 256
    expect(parseEagerInRangeNumber('8', tokenBounds)).toBeNull();
    expect(parseEagerInRangeNumber('80', tokenBounds)).toBeNull();
    expect(parseEagerInRangeNumber('800', tokenBounds)).toBe(800);
    // Blurring on "100" clamps to min 256
    expect(resolveCommittedNumber('100', 4096, tokenBounds)).toBe(256);
    expect(resolveCommittedNumber('100000', 4096, tokenBounds)).toBe(65536);
  });
});

describe('BUG-10 scoped entity helpers', () => {
  it('parses entity tokens and keeps shared entities out of file-only additions', () => {
    const shared = ['林晚舟', '城南码头'];
    const file = ['沈掌柜'];
    const parsed = parseEntityInputList('林晚舟， 周老先生、阿青, x');
    expect(parsed).toEqual(['林晚舟', '周老先生', '阿青']);

    const sharedSet = new Set(shared);
    const onlyFileNew = parsed.filter((e) => !sharedSet.has(e));
    const nextFile = mergeScopedEntities(file, onlyFileNew);
    expect(nextFile).toEqual(['沈掌柜', '周老先生', '阿青']);
    expect(nextFile).not.toContain('林晚舟');
  });
});

describe('BUG-11 gateway AbortSignal cancellation', () => {
  it('propagates ABORTED GatewayApiError when signal is aborted', async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      return new Promise<Response>((_resolve, reject) => {
        if (init?.signal?.aborted) {
          reject(new DOMException('Aborted', 'AbortError'));
          return;
        }
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'));
        });
      });
    });

    try {
      const controller = new AbortController();
      const pending = fetchAdminUsers({ query: 'alice', signal: controller.signal });
      controller.abort();
      await expect(pending).rejects.toMatchObject({
        name: 'GatewayApiError',
        code: 'ABORTED',
      } satisfies Partial<GatewayApiError>);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
