import { useCallback, useRef, useState } from 'react';
import {
  computeContentFingerprint,
  type ChatTurn,
  type ProjectMeta,
  type WorkspaceProject,
} from '@deai-studio/core';
import {
  buildTreeFromFileMap,
  pickLocalDirectory,
  queryHandlePermission,
  readFileFromDirectory,
  readFromFileHandle,
  requestHandlePermission,
  scanLocalDirectoryTree,
  writeFileToDirectory,
  writeToFileHandle,
} from '../../../infra/fs/localFs';
import {
  loadHiddenDocumentChat,
  loadHiddenDocumentVcs,
  loadHiddenProjectConfig,
  saveHiddenDocumentChat,
  saveHiddenDocumentVcs,
  saveHiddenProjectConfig,
} from '../../../infra/fs/hiddenWorkspace';
import type { FsDirectoryHandle, FsNode, StoredHandleBundle } from '../../../infra/fs/types';
import { loadHandleBundle, saveHandleBundle } from '../../../infra/storage/db';

export type LocalFsPermissionStatus = 'none' | 'granted' | 'prompt' | 'denied' | 'fallback';

export function useLocalFsBridge() {
  const [bundle, setBundle] = useState<StoredHandleBundle | null>(null);
  const bundleRef = useRef<StoredHandleBundle | null>(null);
  bundleRef.current = bundle;

  const [permission, setPermission] = useState<LocalFsPermissionStatus>('none');
  const [fileTree, setFileTree] = useState<FsNode[]>([]);
  const [diskContent, setDiskContent] = useState<string | null>(null);

  const getWorkspaceDir = useCallback(
    (meta: ProjectMeta, currentBundle: StoredHandleBundle | null): FsDirectoryHandle | null => {
      if (!meta.useHiddenWorkspace || !currentBundle) return null;
      if (meta.sourceType === 'folder') return currentBundle.dirHandle ?? null;
      if (meta.sourceType === 'file') return currentBundle.workspaceDirHandle ?? null;
      return null;
    },
    [],
  );

  const loadForProject = useCallback(async (meta: ProjectMeta) => {
    if (meta.sourceType === 'manual') {
      bundleRef.current = null;
      setBundle(null);
      setPermission('none');
      setFileTree([]);
      setDiskContent(null);
      return { bundle: null as StoredHandleBundle | null, tree: [] as FsNode[], permission: 'none' as LocalFsPermissionStatus };
    }

    const loaded = await loadHandleBundle(meta.id);
    bundleRef.current = loaded;
    setBundle(loaded);

    if (!loaded) {
      setPermission('denied');
      setFileTree([]);
      setDiskContent(null);
      return { bundle: null, tree: [], permission: 'denied' as LocalFsPermissionStatus };
    }

    const primaryHandle = meta.sourceType === 'folder' ? loaded.dirHandle : loaded.fileHandle;
    if (!primaryHandle) {
      if (loaded.fallbackFiles) {
        const tree =
          meta.sourceType === 'folder'
            ? buildTreeFromFileMap(loaded.fallbackFiles, meta.allowedExtensions)
            : [];
        setPermission('fallback');
        setFileTree(tree);
        return { bundle: loaded, tree, permission: 'fallback' as LocalFsPermissionStatus };
      }
      setPermission('denied');
      setFileTree([]);
      return { bundle: loaded, tree: [], permission: 'denied' as LocalFsPermissionStatus };
    }

    const state = await queryHandlePermission(primaryHandle, 'readwrite');
    setPermission(state);
    if (state === 'granted' && meta.sourceType === 'folder' && loaded.dirHandle) {
      const tree = await scanLocalDirectoryTree(
        loaded.dirHandle,
        meta.allowedExtensions,
        meta.hiddenWorkspaceDirName,
      );
      setFileTree(tree);
      return { bundle: loaded, tree, permission: state as LocalFsPermissionStatus };
    }
    setFileTree([]);
    return { bundle: loaded, tree: [], permission: state as LocalFsPermissionStatus };
  }, []);

  const refreshTree = useCallback(async (meta: ProjectMeta): Promise<FsNode[]> => {
    const cur = bundleRef.current;
    if (meta.sourceType !== 'folder' || !cur) {
      setFileTree([]);
      return [];
    }
    if (cur.dirHandle) {
      const state = await queryHandlePermission(cur.dirHandle, 'readwrite');
      setPermission(state);
      if (state !== 'granted') return [];
      const tree = await scanLocalDirectoryTree(
        cur.dirHandle,
        meta.allowedExtensions,
        meta.hiddenWorkspaceDirName,
      );
      setFileTree(tree);
      return tree;
    }
    if (cur.fallbackFiles) {
      const tree = buildTreeFromFileMap(cur.fallbackFiles, meta.allowedExtensions);
      setFileTree(tree);
      return tree;
    }
    return [];
  }, []);

  const grantPermission = useCallback(async (meta: ProjectMeta): Promise<boolean> => {
    const cur = bundleRef.current;
    if (!cur) return false;
    const target = meta.sourceType === 'folder' ? cur.dirHandle : cur.fileHandle;
    if (!target) return false;
    const ok = await requestHandlePermission(target, 'readwrite');
    setPermission(ok ? 'granted' : 'denied');
    if (ok && cur.workspaceDirHandle) {
      await requestHandlePermission(cur.workspaceDirHandle, 'readwrite');
    }
    if (ok && meta.sourceType === 'folder') {
      await refreshTree(meta);
    }
    return ok;
  }, [refreshTree]);

  const readDiskFile = useCallback(
    async (meta: ProjectMeta, relativePath: string | null): Promise<string | null> => {
      const cur = bundleRef.current;
      if (!cur || meta.sourceType === 'manual') {
        setDiskContent(null);
        return null;
      }
      try {
        if (meta.sourceType === 'file') {
          if (cur.fileHandle) {
            const state = await queryHandlePermission(cur.fileHandle, 'read');
            if (state !== 'granted') return null;
            const res = await readFromFileHandle(cur.fileHandle);
            setDiskContent(res.content);
            return res.content;
          }
          const fallback = cur.fallbackFiles?.['__single__'] ?? null;
          setDiskContent(fallback);
          return fallback;
        }
        if (meta.sourceType === 'folder' && relativePath) {
          if (cur.dirHandle) {
            const state = await queryHandlePermission(cur.dirHandle, 'read');
            if (state !== 'granted') return null;
            const res = await readFileFromDirectory(cur.dirHandle, relativePath);
            setDiskContent(res.content);
            return res.content;
          }
          const fallback = cur.fallbackFiles?.[relativePath] ?? null;
          setDiskContent(fallback);
          return fallback;
        }
      } catch {
        return null;
      }
      return null;
    },
    [],
  );

  const writeDiskFile = useCallback(
    async (
      meta: ProjectMeta,
      relativePath: string | null,
      content: string,
    ): Promise<{ contentHash: string; syncedAt: string }> => {
      const cur = bundleRef.current;
      if (!cur || meta.sourceType === 'manual') {
        throw new Error('当前项目未关联本地磁盘文件');
      }
      const normalized = content.replace(/\r\n/g, '\n');
      if (meta.sourceType === 'file') {
        if (!cur.fileHandle) {
          throw new Error('当前环境处于只读导入模式，请使用「导出 MD」保存文件');
        }
        await writeToFileHandle(cur.fileHandle, normalized);
      } else if (meta.sourceType === 'folder') {
        if (!cur.dirHandle || !relativePath) {
          throw new Error('当前环境处于只读导入模式，请使用「导出 MD」保存文件');
        }
        await writeFileToDirectory(cur.dirHandle, relativePath, normalized);
      }
      setDiskContent(normalized);
      return {
        contentHash: computeContentFingerprint(normalized),
        syncedAt: new Date().toISOString(),
      };
    },
    [],
  );

  const attachCompanionDir = useCallback(async (meta: ProjectMeta): Promise<boolean> => {
    const cur = bundleRef.current;
    if (!cur) return false;
    const { handle } = await pickLocalDirectory('readwrite');
    const next: StoredHandleBundle = {
      ...cur,
      workspaceDirHandle: handle,
      updatedAt: new Date().toISOString(),
    };
    await saveHandleBundle(next);
    bundleRef.current = next;
    setBundle(next);
    await saveHiddenProjectConfig(
      handle,
      {
        schemaVersion: 1,
        updatedAt: new Date().toISOString(),
        allowedExtensions: meta.allowedExtensions,
        syncWriteMode: meta.syncWriteMode,
        defaultPolicy: meta.defaultPolicy,
        sharedEntities: meta.sharedEntities,
      },
      meta.hiddenWorkspaceDirName,
    );
    return true;
  }, []);

  const readHiddenConfig = useCallback(
    async (meta: ProjectMeta) => {
      const dir = getWorkspaceDir(meta, bundleRef.current);
      if (!dir) return null;
      return loadHiddenProjectConfig(dir, meta.hiddenWorkspaceDirName);
    },
    [getWorkspaceDir],
  );

  const writeHiddenConfig = useCallback(
    async (meta: ProjectMeta) => {
      const dir = getWorkspaceDir(meta, bundleRef.current);
      if (!dir) return;
      await saveHiddenProjectConfig(
        dir,
        {
          schemaVersion: 1,
          updatedAt: new Date().toISOString(),
          allowedExtensions: meta.allowedExtensions,
          syncWriteMode: meta.syncWriteMode,
          defaultPolicy: meta.defaultPolicy,
          sharedEntities: meta.sharedEntities,
        },
        meta.hiddenWorkspaceDirName,
      );
    },
    [getWorkspaceDir],
  );

  const readHiddenDoc = useCallback(
    async (meta: ProjectMeta, relativePath: string) => {
      const dir = getWorkspaceDir(meta, bundleRef.current);
      if (!dir) return null;
      return loadHiddenDocumentVcs(dir, relativePath, meta.hiddenWorkspaceDirName);
    },
    [getWorkspaceDir],
  );

  const writeHiddenDoc = useCallback(
    async (meta: ProjectMeta, relativePath: string, doc: WorkspaceProject) => {
      const dir = getWorkspaceDir(meta, bundleRef.current);
      if (!dir) return;
      await saveHiddenDocumentVcs(dir, relativePath, doc, meta.hiddenWorkspaceDirName);
    },
    [getWorkspaceDir],
  );

  const readHiddenChat = useCallback(
    async (meta: ProjectMeta, relativePath: string) => {
      const dir = getWorkspaceDir(meta, bundleRef.current);
      if (!dir) return null;
      return loadHiddenDocumentChat(dir, relativePath, meta.hiddenWorkspaceDirName);
    },
    [getWorkspaceDir],
  );

  const writeHiddenChat = useCallback(
    async (meta: ProjectMeta, relativePath: string, turns: ChatTurn[]) => {
      const dir = getWorkspaceDir(meta, bundleRef.current);
      if (!dir) return;
      await saveHiddenDocumentChat(dir, relativePath, turns, meta.hiddenWorkspaceDirName);
    },
    [getWorkspaceDir],
  );

  return {
    bundle,
    bundleRef,
    permission,
    fileTree,
    diskContent,
    setDiskContent,
    hasWorkspaceDir: Boolean(bundle?.dirHandle || bundle?.workspaceDirHandle),
    loadForProject,
    refreshTree,
    grantPermission,
    readDiskFile,
    writeDiskFile,
    attachCompanionDir,
    readHiddenConfig,
    writeHiddenConfig,
    readHiddenDoc,
    writeHiddenDoc,
    readHiddenChat,
    writeHiddenChat,
  };
}
