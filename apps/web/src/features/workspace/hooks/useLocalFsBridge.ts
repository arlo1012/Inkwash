import type { ChatBook } from '../../chat/chatThreads';
import { useCallback, useRef, useState } from 'react';
import {
  computeLosslessFingerprint,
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
  const loadSeqRef = useRef(0);
  const writeChainsRef = useRef(new Map<string, Promise<unknown>>());

  /** Serialises writes per target so a slower older write can never land after a newer one. */
  const serialized = useCallback(<T>(key: string, task: () => Promise<T>): Promise<T> => {
    const chains = writeChainsRef.current;
    const prev = chains.get(key) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(task);
    chains.set(
      key,
      next
        .catch(() => undefined)
        .finally(() => {
          if (chains.get(key) === next) chains.delete(key);
        }),
    );
    return next;
  }, []);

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
    const seq = ++loadSeqRef.current;
    if (meta.sourceType === 'manual') {
      bundleRef.current = null;
      setBundle(null);
      setPermission('none');
      setFileTree([]);
      setDiskContent(null);
      return {
        bundle: null as StoredHandleBundle | null,
        tree: [] as FsNode[],
        permission: 'none' as LocalFsPermissionStatus,
      };
    }

    const loaded = await loadHandleBundle(meta.id);
    if (seq !== loadSeqRef.current) {
      return { bundle: null, tree: [], permission: 'none' as LocalFsPermissionStatus, stale: true };
    }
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
    if (seq !== loadSeqRef.current) {
      return { bundle: null, tree: [], permission: 'none' as LocalFsPermissionStatus, stale: true };
    }
    setPermission(state);
    if (state === 'granted' && meta.sourceType === 'folder' && loaded.dirHandle) {
      const tree = await scanLocalDirectoryTree(
        loaded.dirHandle,
        meta.allowedExtensions,
        meta.hiddenWorkspaceDirName,
      );
      if (seq !== loadSeqRef.current) {
        return {
          bundle: null,
          tree: [],
          permission: 'none' as LocalFsPermissionStatus,
          stale: true,
        };
      }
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

  const grantPermission = useCallback(
    async (meta: ProjectMeta): Promise<boolean> => {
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
    },
    [refreshTree],
  );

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

  /** Reads the linked file without touching UI state (used for pre-write conflict checks). */
  const peekDiskFile = useCallback(
    async (meta: ProjectMeta, relativePath: string | null): Promise<string | null> => {
      const cur = bundleRef.current;
      if (!cur || meta.sourceType === 'manual') return null;
      try {
        if (meta.sourceType === 'file' && cur.fileHandle) {
          if ((await queryHandlePermission(cur.fileHandle, 'read')) !== 'granted') return null;
          return (await readFromFileHandle(cur.fileHandle)).content;
        }
        if (meta.sourceType === 'folder' && relativePath && cur.dirHandle) {
          if ((await queryHandlePermission(cur.dirHandle, 'read')) !== 'granted') return null;
          return (await readFileFromDirectory(cur.dirHandle, relativePath)).content;
        }
      } catch {
        return null;
      }
      return null;
    },
    [],
  );

  const writeDiskFileNow = useCallback(
    async (
      meta: ProjectMeta,
      relativePath: string | null,
      content: string,
    ): Promise<{ contentHash: string; syncedAt: string }> => {
      const cur = bundleRef.current;
      if (!cur || meta.sourceType === 'manual') {
        throw new Error('当前项目未关联本地磁盘文件');
      }
      // Write exactly what the revision holds (line endings included, W12).
      const normalized = content;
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
        contentHash: computeLosslessFingerprint(normalized),
        syncedAt: new Date().toISOString(),
      };
    },
    [],
  );

  const writeDiskFile = useCallback(
    (
      meta: ProjectMeta,
      relativePath: string | null,
      content: string,
    ): Promise<{ contentHash: string; syncedAt: string }> =>
      serialized(`disk:${meta.id}:${relativePath ?? ''}`, () =>
        writeDiskFileNow(meta, relativePath, content),
      ),
    [serialized, writeDiskFileNow],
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
      await serialized(`vcs:${meta.id}:${relativePath}`, () =>
        saveHiddenDocumentVcs(dir, relativePath, doc, meta.hiddenWorkspaceDirName),
      );
    },
    [getWorkspaceDir, serialized],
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
    async (meta: ProjectMeta, relativePath: string, book: ChatBook) => {
      const dir = getWorkspaceDir(meta, bundleRef.current);
      if (!dir) return;
      await serialized(`chat:${meta.id}:${relativePath}`, () =>
        saveHiddenDocumentChat(dir, relativePath, book, meta.hiddenWorkspaceDirName),
      );
    },
    [getWorkspaceDir, serialized],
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
    peekDiskFile,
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
