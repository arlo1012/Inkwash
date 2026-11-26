import { describe, expect, it } from 'vitest';
import {
  applyHunkRevert,
  buildDocumentKey,
  commitRevision,
  computeArticleDiff,
  computeCommitGraphLayout,
  computeContentFingerprint,
  createBranchFromRevision,
  createVirtualDiskRevision,
  createWorkspaceProject,
  getHeadRevision,
  hiddenDocStorageId,
  matchesAllowedExtension,
  mergeKnownEntities,
} from '../index.js';

describe('Git-style revision DAG and Chinese char-level diff', () => {
  it('supports branching, cross-branch diff, and single-paragraph hunk revert', () => {
    let proj = createWorkspaceProject({
      title: '测试章节',
      initialContent: '第一段雨下得很大。\n\n第二段林晚舟推开木门。\n\n第三段周掌柜点了点头。',
      knownEntities: ['林晚舟', '周掌柜'],
    });
    const rootRev = getHeadRevision(proj);

    // Commit on main
    const c1 = commitRevision(proj, {
      content: '第一段雨点砸在青石板上。\n\n第二段林晚舟推开那扇旧木门。\n\n第三段周掌柜点了点头。',
      actor: 'agent-self-fix',
      message: '改写第1-2段',
    });
    proj = c1.project;

    // Fork a new branch from v0
    proj = createBranchFromRevision(proj, rootRev.id, 'exp-engine');
    const c2 = commitRevision(proj, {
      content: '第一段雨下得很大。\n\n第二段林晚舟一把推开了木门。\n\n第三段周掌柜微微颔首。',
      actor: 'engine-rewrite',
      message: '整章分支实验',
    });
    proj = c2.project;

    const layout = computeCommitGraphLayout(proj);
    expect(layout.length).toBe(3);
    expect(new Set(layout.map((r) => r.lane)).size).toBe(2);

    const diff = computeArticleDiff(rootRev, c1.revision, proj.knownEntities);
    expect(diff.stats.modifiedHunks).toBe(2);
    expect(diff.stats.unchangedHunks).toBe(1);

    // Revert only the first hunk back to rootRev while keeping second hunk modified
    const firstHunk = diff.hunks[0]!;
    const reverted = applyHunkRevert(diff, [firstHunk.id]);
    expect(reverted).toBe(
      '第一段雨下得很大。\n\n第二段林晚舟推开那扇旧木门。\n\n第三段周掌柜点了点头。',
    );
  });

  it('isolates per-file document keys, hidden workspace slugs, extension filters, and disk diffing', () => {
    expect(buildDocumentKey('proj_1', 'chapters/01.md')).toBe('proj_1::chapters/01.md');
    expect(buildDocumentKey('proj_1', null)).toBe('proj_1');
    expect(hiddenDocStorageId('卷一/第01章.md')).not.toBe(hiddenDocStorageId('卷一/第02章.md'));
    expect(hiddenDocStorageId('卷一/第01章.md')).toMatch(/^[a-zA-Z0-9._-]+$/);

    expect(matchesAllowedExtension('chapter01.md', ['.md', '.txt'])).toBe(true);
    expect(matchesAllowedExtension('notes.TXT', ['.md', '.txt'])).toBe(true);
    expect(matchesAllowedExtension('image.png', ['.md', '.txt'])).toBe(false);
    expect(matchesAllowedExtension('anything.rst', ['*'])).toBe(true);

    expect(computeContentFingerprint('第一行\r\n第二行')).toBe(
      computeContentFingerprint('第一行\n第二行'),
    );
    expect(mergeKnownEntities(['林晚舟', '周掌柜'], ['周掌柜', '青石巷'])).toEqual([
      '林晚舟',
      '周掌柜',
      '青石巷',
    ]);

    const diskRev = createVirtualDiskRevision('磁盘上的旧正文。');
    const doc = createWorkspaceProject({
      title: '测试',
      initialContent: '工作台里的新正文。',
    });
    const diff = computeArticleDiff(diskRev, getHeadRevision(doc));
    expect(diff.stats.modifiedHunks).toBe(1);
  });
});
