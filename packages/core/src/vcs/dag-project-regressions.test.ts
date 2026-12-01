import { describe, expect, it } from 'vitest';
import {
  attachScanToRevision,
  checkoutRevision,
  commitRevision,
  computeCommitGraphLayout,
  createBranchFromRevision,
  createWorkspaceProject,
  getHeadRevision,
  getRevisionLineage,
  validateProjectDag,
} from './dag.js';
import { createProjectMeta } from './project.js';
import { ProjectMetaSchema, WorkspaceProjectSchema } from '../schemas/vcs.js';
import { alignScanResponse } from '../inkwash/alignment.js';
import { computeRoutingRecommendation } from '../inkwash/routing.js';

describe('persisted document titles and imported DAG operations', () => {
  it.each([
    '章'.repeat(200) + '.txt',
    '😀'.repeat(100) + '.md',
    'a'.repeat(119) + '😀文件.txt',
    'a'.repeat(159) + '😀文件.txt',
  ])('persists long file names while preserving their full file identity (%s)', (fileName) => {
    const relativePath = `目录/${fileName}`;
    const meta = createProjectMeta({
      title: fileName,
      sourceType: 'file',
      sourceLabel: fileName,
      activeFilePath: relativePath,
    });
    const document = createWorkspaceProject({
      title: fileName,
      initialContent: '原文',
      projectId: meta.id,
      relativePath,
    });
    const savedMeta = ProjectMetaSchema.parse(meta);
    const savedDocument = WorkspaceProjectSchema.parse(document);
    expect(savedMeta.title.length).toBeLessThanOrEqual(120);
    expect(savedDocument.title.length).toBeLessThanOrEqual(160);
    expect(savedMeta.title).not.toMatch(/[\uD800-\uDBFF]$/u);
    expect(savedDocument.title).not.toMatch(/[\uD800-\uDBFF]$/u);
    expect(fileName.startsWith(savedMeta.title)).toBe(true);
    expect(fileName.startsWith(savedDocument.title)).toBe(true);
    expect(savedMeta.sourceLabel).toBe(fileName);
    expect(savedMeta.activeFilePath).toBe(relativePath);
    expect(savedDocument.relativePath).toBe(relativePath);
  });

  it('retains short manual titles and existing empty-title fallbacks', () => {
    const meta = createProjectMeta({ title: '  项目名  ', sourceType: 'manual' });
    expect(meta.title).toBe('项目名');
    expect(meta.sourceLabel).toBeUndefined();
    const document = createWorkspaceProject({ title: '  文章名  ', initialContent: '' });
    expect(document.title).toBe('文章名');
    expect(document.relativePath).toBeUndefined();
    expect(createProjectMeta({ title: ' ', sourceType: 'manual' }).title).toBe('未命名项目');
    expect(createWorkspaceProject({ title: ' ', initialContent: '' }).title).toBe('未命名文章');
  });

  it('checks out imported history from a removed branch and forks on the next edit', () => {
    const initial = createWorkspaceProject({ title: '章节', initialContent: '初稿' });
    const rootId = initial.headRevisionId;
    const committed = commitRevision(initial, { content: '续稿', actor: 'user', message: '修改' });
    const imported = WorkspaceProjectSchema.parse({
      ...committed.project,
      revisions: {
        ...committed.project.revisions,
        [rootId]: { ...committed.project.revisions[rootId], branch: 'removed-branch' },
      },
    });
    expect(validateProjectDag(imported).ok).toBe(true);
    const checkedOut = checkoutRevision(imported, rootId);
    expect(checkedOut.currentBranch).toBe('main');
    expect(validateProjectDag(checkedOut).ok).toBe(true);
    const fork = commitRevision(checkedOut, {
      content: '另稿',
      actor: 'user',
      message: '修改旧稿',
    });
    expect(fork.forkedBranch).toBe('main-分叉-1');
    expect(fork.revision.parentId).toBe(rootId);
    expect(fork.project.branches.find((branch) => branch.name === 'main')?.headRevisionId).toBe(
      committed.revision.id,
    );
    expect(validateProjectDag(fork.project).ok).toBe(true);
    expect(WorkspaceProjectSchema.safeParse(fork.project).success).toBe(true);
  });

  it.each(['constructor', '__proto__', 'toString'])('rejects inherited revision key %s', (key) => {
    const project = createWorkspaceProject({ title: '章节', initialContent: '初稿' });
    expect(() => getHeadRevision({ ...project, headRevisionId: key })).toThrow(
      '找不到当前工作节点',
    );
    expect(() => checkoutRevision(project, key)).toThrow('版本节点不存在');
    expect(() => createBranchFromRevision(project, key, 'new-branch')).toThrow('基线版本不存在');
    expect(getRevisionLineage(project, key)).toEqual([]);
    const aligned = alignScanResponse('初稿', { chars: 2, segment_ai_prob: 0.1 });
    const report = {
      ...aligned,
      scannedAt: new Date().toISOString(),
      routing: computeRoutingRecommendation({ ...aligned, policy: project.policy }),
    };
    expect(attachScanToRevision(project, key, report)).toBe(project);
    const malformedParent = {
      ...project,
      revisions: {
        [project.headRevisionId]: { ...getHeadRevision(project), parentId: key },
      },
    };
    expect(getRevisionLineage(malformedParent, project.headRevisionId)).toEqual([
      getHeadRevision(malformedParent),
    ]);
    expect(computeCommitGraphLayout(malformedParent)[0]?.parentLane).toBeNull();
  });
});
