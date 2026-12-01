import { describe, expect, it } from 'vitest';
import {
  checkoutRevision,
  commitRevision,
  createWorkspaceProject,
  getHeadRevision,
  validateProjectDag,
} from './dag.js';
import { applyHunkRevert, computeArticleDiff } from './diff.js';
import {
  buildDocumentKey,
  computeLosslessFingerprint,
  createVirtualDiskRevision,
  hiddenDocStorageId,
} from './project.js';
import { parseParagraphs, spliceParagraphPatches } from '../inkwash/paragraphs.js';
import { ParagraphPatchItemSchema, ReplaceArticleArgsSchema } from '../schemas/agent.js';

function makeHistory(initial = '原稿') {
  const initialProject = createWorkspaceProject({ title: '回归用稿', initialContent: initial });
  const root = getHeadRevision(initialProject);
  const first = commitRevision(initialProject, {
    content: '第一稿',
    actor: 'user',
    message: '第一次修改',
  });
  const second = commitRevision(first.project, {
    content: '第二稿',
    actor: 'user',
    message: '第二次修改',
  });
  return { project: second.project, root, first: first.revision, second: second.revision };
}

describe('lossless document edits and history safety', () => {
  it('preserves source text in initial and later revisions', () => {
    const text = '\r\n　　原稿。  \r\n';
    const project = createWorkspaceProject({ title: '原格式', initialContent: text });
    expect(getHeadRevision(project).content).toBe(text);
    const next = commitRevision(project, {
      content: text + '\r\n',
      actor: 'user',
      message: '保留换行',
    });
    expect(next.revision.content).toBe(text + '\r\n');
  });

  it('splices raw CRLF intervals and inherits indentation without reformatting other paragraphs', () => {
    const text = '　　甲段。  \r\n　　乙段。\r\n　　丙段。\r\n';
    expect(spliceParagraphPatches(text, [{ from: 2, newText: '新乙段。' }]).content).toBe(
      '　　甲段。  \r\n　　新乙段。\r\n　　丙段。\r\n',
    );
    expect(spliceParagraphPatches(text, [{ from: 2, newText: '\t新乙段。' }]).content).toBe(
      '　　甲段。  \r\n\t新乙段。\r\n　　丙段。\r\n',
    );
    expect(spliceParagraphPatches(text, []).content).toBe(text);
    const blocks = parseParagraphs(text);
    expect(text.slice(blocks[1]!.sourceStart, blocks[1]!.sourceEnd)).toBe('乙段。');
  });

  it('keeps mixed separators, trailing whitespace and replacement line-ending style', () => {
    const text = '\n　　甲段。 \r\n \r\n\r\n　　乙段。\r\n\r\n　　丙段。 \r\n';
    expect(spliceParagraphPatches(text, [{ from: 2, newText: '新乙。\n续行。' }]).content).toBe(
      '\n　　甲段。 \r\n \r\n\r\n　　新乙。\r\n续行。\r\n\r\n　　丙段。 \r\n',
    );
  });

  it('rejects blank patch and replacement arguments before any mutation', () => {
    expect(ParagraphPatchItemSchema.safeParse({ from: 1, newText: '　 \r\n' }).success).toBe(false);
    expect(
      ReplaceArticleArgsSchema.safeParse({ content: ' '.repeat(20), summary: '空稿' }).success,
    ).toBe(false);
    expect(() => spliceParagraphPatches('甲\n乙', [{ from: 2, newText: '\t' }])).toThrow();
    expect(() =>
      spliceParagraphPatches('甲\n乙', [{ from: Number.NaN, newText: '新稿' }]),
    ).toThrow();
  });

  it('restores a modified hunk while retaining untouched raw formatting', () => {
    const initial = createWorkspaceProject({
      title: '原稿',
      initialContent: '　　甲\r\n\r\n　　旧乙\r\n\r\n　　丙\r\n',
    });
    const base = getHeadRevision(initial);
    const next = commitRevision(initial, {
      content: '　　甲\r\n\r\n\r\n　　新乙  \r\n\r\n　　丙\r\n',
      actor: 'user',
      message: '改乙',
    });
    const diff = computeArticleDiff(base, next.revision);
    const hunk = diff.hunks.find((item) => item.status === 'modified')!;
    expect(applyHunkRevert(diff, [hunk.id])).toBe('　　甲\r\n\r\n\r\n　　旧乙  \r\n\r\n　　丙\r\n');
    expect(applyHunkRevert(diff, [])).toBe(next.revision.content);
  });

  it('restores deleted paragraphs and removes inserted paragraphs with raw neighbours intact', () => {
    const original = createWorkspaceProject({
      title: '原稿',
      initialContent: '　　甲\r\n　　乙\r\n　　丙\r\n',
    });
    const base = getHeadRevision(original);
    const shortened = commitRevision(original, {
      content: '　　甲\r\n　　丙\r\n',
      actor: 'user',
      message: '删乙',
    }).revision;
    const deletion = computeArticleDiff(base, shortened);
    expect(
      applyHunkRevert(
        deletion,
        deletion.hunks.filter((item) => item.status === 'removed').map((item) => item.id),
      ),
    ).toBe(base.content);
    const insertion = computeArticleDiff(shortened, base);
    expect(
      applyHunkRevert(
        insertion,
        insertion.hunks.filter((item) => item.status === 'added').map((item) => item.id),
      ),
    ).toBe(shortened.content);
    const blank = getHeadRevision(createWorkspaceProject({ title: '空稿', initialContent: '' }));
    const allRemoved = computeArticleDiff(base, blank);
    expect(
      applyHunkRevert(
        allRemoved,
        allRemoved.hunks.map((item) => item.id),
      ),
    ).toBe(base.content);
  });

  it.each(['\n', '\r\n'])(
    'keeps trailing whitespace with its owner when reverting a paragraph (%j)',
    (eol) => {
      const base = createVirtualDiskRevision(['甲  ', '　乙\t', '丙', ''].join(eol));
      const short = createVirtualDiskRevision(['甲  ', '丙', ''].join(eol));
      const insertion = computeArticleDiff(short, base);
      const added = insertion.hunks.find((hunk) => hunk.status === 'added')!;
      expect(applyHunkRevert(insertion, [added.id])).toBe(short.content);

      const before = createVirtualDiskRevision(['甲  ', '　乙\t', ''].join(eol));
      const after = createVirtualDiskRevision(['甲 \t', ''].join(eol));
      const deletion = computeArticleDiff(before, after);
      const removed = deletion.hunks.find((hunk) => hunk.status === 'removed')!;
      // Keep the current first paragraph's formatting, and restore the deleted last paragraph's tab.
      expect(applyHunkRevert(deletion, [removed.id])).toBe(['甲 \t', '　乙\t', ''].join(eol));
    },
  );

  it('uses a whole-paragraph replacement when a rewrite exceeds the inline diff budget', () => {
    const before = '甲'.repeat(500) + '。' + '乙'.repeat(500);
    const after = '丙'.repeat(500) + '。' + '丁'.repeat(500);
    const diff = computeArticleDiff(
      createVirtualDiskRevision(before),
      createVirtualDiskRevision(after),
    );
    expect(diff.hunks[0]!.inlineTokens).toEqual([
      { kind: 'delete', value: before },
      { kind: 'insert', value: after },
    ]);
    expect(applyHunkRevert(diff, [diff.hunks[0]!.id])).toBe(before);
  });

  it('creates a new branch when committing from a historical non-tip revision', () => {
    const { project, root, second } = makeHistory();
    const restored = checkoutRevision(project, root.id);
    const fork = commitRevision(restored, {
      content: '另一路修改',
      actor: 'user',
      message: '从原稿分叉',
    });
    expect(fork.forkedBranch).toBe('main-分叉-1');
    expect(fork.project.currentBranch).toBe(fork.forkedBranch);
    expect(fork.revision.branch).toBe(fork.forkedBranch);
    expect(fork.project.branches.find((branch) => branch.name === 'main')!.headRevisionId).toBe(
      second.id,
    );
    expect(fork.revision.parentId).toBe(root.id);
    expect(validateProjectDag(fork.project)).toEqual({ ok: true, errors: [] });
    const continuation = commitRevision(fork.project, {
      content: '继续分叉',
      actor: 'user',
      message: '继续',
    });
    expect(continuation.forkedBranch).toBeUndefined();
  });

  it('allocates the next available fork name and retains imported Unicode branch names', () => {
    const { project, root, second } = makeHistory();
    const named = {
      ...project,
      currentBranch: '试验✨',
      revisions: { ...project.revisions, [root.id]: { ...root, branch: '试验✨' } },
      branches: [
        { ...project.branches[0]!, name: '试验✨' },
        { ...project.branches[0]!, name: '试验✨-分叉-1', headRevisionId: second.id },
      ],
    };
    const restored = checkoutRevision(named, root.id);
    const fork = commitRevision(restored, { content: '新路径', actor: 'user', message: '分叉' });
    expect(fork.forkedBranch).toBe('试验✨-分叉-2');
    expect(fork.project.currentBranch).toBe('试验✨-分叉-2');
  });

  it('rejects dangling references, duplicate branches, cycles and multiple roots', () => {
    const { project, root, first } = makeHistory();
    expect(validateProjectDag(project).ok).toBe(true);
    expect(validateProjectDag({ ...project, headRevisionId: 'missing' }).ok).toBe(false);
    expect(
      validateProjectDag({ ...project, branches: [...project.branches, project.branches[0]!] }).ok,
    ).toBe(false);
    expect(
      validateProjectDag({
        ...project,
        revisions: { ...project.revisions, [first.id]: { ...first, parentId: first.id } },
      }).ok,
    ).toBe(false);
    expect(
      validateProjectDag({
        ...project,
        revisions: { ...project.revisions, [first.id]: { ...first, parentId: null } },
      }).ok,
    ).toBe(false);
    expect(
      validateProjectDag({
        ...project,
        revisions: { ...project.revisions, [root.id]: { ...root, id: 'different-id' } },
      }).ok,
    ).toBe(false);
    expect(
      validateProjectDag({
        ...project,
        revisions: { ...project.revisions, [first.id]: { ...first, parentId: 'missing' } },
      }).ok,
    ).toBe(false);
    expect(validateProjectDag({ ...project, revisions: {} }).ok).toBe(false);
    expect(
      validateProjectDag({
        ...project,
        branches: [{ ...project.branches[0]!, headRevisionId: 'missing' }],
      }).ok,
    ).toBe(false);
  });

  it('distinguishes raw whitespace and line endings and preserves filename identity', () => {
    expect(computeLosslessFingerprint('甲\r\n')).not.toBe(computeLosslessFingerprint('甲\n'));
    expect(computeLosslessFingerprint('　甲')).not.toBe(computeLosslessFingerprint('甲'));
    expect(computeLosslessFingerprint('甲\n')).not.toBe(computeLosslessFingerprint('甲'));
    expect(buildDocumentKey('p', ' 章.md')).not.toBe(buildDocumentKey('p', '章.md'));
    expect(buildDocumentKey('p', '章.md ')).not.toBe(buildDocumentKey('p', '章.md'));
    expect(hiddenDocStorageId(' 章.md')).not.toBe(hiddenDocStorageId('章.md'));
    expect(buildDocumentKey('p', 'chapters/01.md')).toBe('p::chapters/01.md');
    expect(buildDocumentKey('p', 'chapters\\01.md')).not.toBe(
      buildDocumentKey('p', 'chapters/01.md'),
    );
    expect(hiddenDocStorageId('chapters\\01.md')).not.toBe(hiddenDocStorageId('chapters/01.md'));
    expect(buildDocumentKey('p', '/章.md')).not.toBe(buildDocumentKey('p', '章.md'));
  });
});
