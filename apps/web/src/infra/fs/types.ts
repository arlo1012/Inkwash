export type FsPermissionMode = 'read' | 'readwrite';
export type FsPermissionState = 'granted' | 'denied' | 'prompt';

export interface FsWritableFileStream {
  write(data: string | Blob | BufferSource): Promise<void>;
  close(): Promise<void>;
}

export interface FsHandleBase {
  readonly kind: 'file' | 'directory';
  readonly name: string;
  queryPermission?: (descriptor?: { mode?: FsPermissionMode }) => Promise<FsPermissionState>;
  requestPermission?: (descriptor?: { mode?: FsPermissionMode }) => Promise<FsPermissionState>;
}

export interface FsFileHandle extends FsHandleBase {
  readonly kind: 'file';
  getFile(): Promise<File>;
  createWritable(): Promise<FsWritableFileStream>;
}

export interface FsDirectoryHandle extends FsHandleBase {
  readonly kind: 'directory';
  entries(): AsyncIterableIterator<[string, FsFileHandle | FsDirectoryHandle]>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<FsFileHandle>;
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<FsDirectoryHandle>;
}

export interface FsNode {
  kind: 'dir' | 'file';
  name: string;
  /** POSIX-style relative path from project root, e.g. `chapters/01.md` */
  path: string;
  extension?: string;
  size?: number;
  lastModified?: number;
  children?: FsNode[];
}

export interface StoredHandleBundle {
  projectId: string;
  fileHandle?: FsFileHandle;
  dirHandle?: FsDirectoryHandle;
  /** Optional companion directory handle for Type 2 single-file projects to store `.deai-studio/` */
  workspaceDirHandle?: FsDirectoryHandle;
  /** Read-only fallback map when opened on non-HTTPS or browsers without File System Access API */
  fallbackFiles?: Record<string, string>;
  updatedAt: string;
}

export interface FsCapabilities {
  supported: boolean;
  isSecureContext: boolean;
  reason?: string;
}
