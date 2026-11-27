import { matchesAllowedExtension } from '@deai-studio/core';
import type {
  FsCapabilities,
  FsDirectoryHandle,
  FsFileHandle,
  FsHandleBase,
  FsNode,
  FsPermissionMode,
  FsPermissionState,
} from './types';

interface WindowWithFsPicker extends Window {
  showOpenFilePicker?: (options?: {
    multiple?: boolean;
    types?: Array<{ description?: string; accept: Record<string, string[]> }>;
    excludeAcceptAllOption?: boolean;
  }) => Promise<FsFileHandle[]>;
  showDirectoryPicker?: (options?: { mode?: FsPermissionMode }) => Promise<FsDirectoryHandle>;
}

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  '.svn',
  '.hg',
  '.idea',
  '.vscode',
  'dist',
  'build',
]);
const COLLATOR = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });

export function getFsCapabilities(): FsCapabilities {
  if (typeof window === 'undefined') {
    return { supported: false, isSecureContext: false, reason: '非浏览器运行环境' };
  }
  const win = window as WindowWithFsPicker;
  if (!window.isSecureContext) {
    return {
      supported: false,
      isSecureContext: false,
      reason:
        '当前为非 HTTPS 局域网地址，浏览器禁止直接读写本地目录（可通过 Nginx HTTPS 或 localhost 启用，当前支持导入/导出降级）',
    };
  }
  if (
    typeof win.showDirectoryPicker !== 'function' ||
    typeof win.showOpenFilePicker !== 'function'
  ) {
    return {
      supported: false,
      isSecureContext: true,
      reason:
        '当前浏览器不支持直接读写本地文件系统（建议使用桌面端 Chrome / Edge，当前支持导入/导出降级）',
    };
  }
  return { supported: true, isSecureContext: true };
}

export async function queryHandlePermission(
  handle: FsHandleBase,
  mode: FsPermissionMode = 'readwrite',
): Promise<FsPermissionState> {
  if (typeof handle.queryPermission === 'function') {
    try {
      return await handle.queryPermission({ mode });
    } catch {
      return 'prompt';
    }
  }
  return 'granted';
}

export async function requestHandlePermission(
  handle: FsHandleBase,
  mode: FsPermissionMode = 'readwrite',
): Promise<boolean> {
  const current = await queryHandlePermission(handle, mode);
  if (current === 'granted') return true;
  if (typeof handle.requestPermission === 'function') {
    try {
      const next = await handle.requestPermission({ mode });
      return next === 'granted';
    } catch {
      return false;
    }
  }
  return false;
}

export async function pickLocalTextFile(): Promise<{
  handle: FsFileHandle;
  name: string;
  content: string;
  lastModified: number;
}> {
  const win = window as WindowWithFsPicker;
  if (typeof win.showOpenFilePicker !== 'function') {
    throw new Error(getFsCapabilities().reason ?? '当前浏览器不支持直接关联本地文件');
  }
  const handles = await win.showOpenFilePicker({
    multiple: false,
    types: [
      {
        description: '文本与 Markdown 文稿',
        accept: { 'text/plain': ['.md', '.txt', '.markdown', '.text'] },
      },
    ],
  });
  const handle = handles[0];
  if (!handle) {
    throw new Error('未选择文件');
  }
  const file = await handle.getFile();
  const content = (await file.text()).replace(/\r\n/g, '\n');
  return { handle, name: handle.name, content, lastModified: file.lastModified };
}

export async function pickLocalDirectory(mode: FsPermissionMode = 'readwrite'): Promise<{
  handle: FsDirectoryHandle;
  name: string;
}> {
  const win = window as WindowWithFsPicker;
  if (typeof win.showDirectoryPicker !== 'function') {
    throw new Error(getFsCapabilities().reason ?? '当前浏览器不支持直接关联本地文件夹');
  }
  const handle = await win.showDirectoryPicker({ mode });
  return { handle, name: handle.name };
}

export async function readFromFileHandle(
  handle: FsFileHandle,
): Promise<{ content: string; lastModified: number; size: number }> {
  const file = await handle.getFile();
  const content = (await file.text()).replace(/\r\n/g, '\n');
  return { content, lastModified: file.lastModified, size: file.size };
}

export async function writeToFileHandle(handle: FsFileHandle, content: string): Promise<void> {
  const ok = await requestHandlePermission(handle, 'readwrite');
  if (!ok) {
    throw new Error('未获得写入该本地文件的权限');
  }
  const writable = await handle.createWritable();
  await writable.write(content);
  await writable.close();
}

async function resolveFileHandleInDir(
  root: FsDirectoryHandle,
  relativePath: string,
  create = false,
): Promise<FsFileHandle> {
  const parts = relativePath
    .replace(/\\/g, '/')
    .split('/')
    .map((p) => p.trim())
    .filter(Boolean);
  if (!parts.length) {
    throw new Error('无效的相对文件路径');
  }
  let dir = root;
  for (let i = 0; i < parts.length - 1; i += 1) {
    dir = await dir.getDirectoryHandle(parts[i]!, { create });
  }
  return dir.getFileHandle(parts[parts.length - 1]!, { create });
}

export async function readFileFromDirectory(
  root: FsDirectoryHandle,
  relativePath: string,
): Promise<{ content: string; lastModified: number; size: number }> {
  const fileHandle = await resolveFileHandleInDir(root, relativePath, false);
  return readFromFileHandle(fileHandle);
}

export async function writeFileToDirectory(
  root: FsDirectoryHandle,
  relativePath: string,
  content: string,
): Promise<void> {
  const ok = await requestHandlePermission(root, 'readwrite');
  if (!ok) {
    throw new Error('未获得写入该本地目录的权限');
  }
  const fileHandle = await resolveFileHandleInDir(root, relativePath, true);
  const writable = await fileHandle.createWritable();
  await writable.write(content);
  await writable.close();
}

function fileExtension(name: string): string {
  const idx = name.lastIndexOf('.');
  return idx > 0 ? name.slice(idx).toLowerCase() : '';
}

const CN_DIGITS: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};
const CN_UNITS: Record<string, number> = { 十: 10, 百: 100, 千: 1000, 万: 10000 };

/** Parses a Chinese numeral run such as 十二 / 一百零五 / 两千; returns null if malformed. */
export function parseChineseNumeral(text: string): number | null {
  let total = 0;
  let section = 0;
  let digit: number | null = null;
  for (const ch of text) {
    if (ch in CN_DIGITS) {
      digit = CN_DIGITS[ch]!;
    } else if (ch in CN_UNITS) {
      const unit = CN_UNITS[ch]!;
      if (unit === 10000) {
        total += (section + (digit ?? 0)) * unit;
        section = 0;
      } else {
        section += (digit ?? 1) * unit; // 十二 → 12
      }
      digit = null;
    } else {
      return null;
    }
  }
  return total + section + (digit ?? 0);
}

/** Sort key where Chinese numerals become digits, so 第二卷 < 第十卷 and 第一卷 < 第二卷. */
function naturalKey(name: string): string {
  return name.replace(/[零〇一二两三四五六七八九十百千万]+/g, (run) => {
    const n = parseChineseNumeral(run);
    return n === null ? run : String(n);
  });
}

function sortNodes(nodes: FsNode[]): FsNode[] {
  return [...nodes].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'dir' ? -1 : 1;
    return (
      COLLATOR.compare(naturalKey(a.name), naturalKey(b.name)) || COLLATOR.compare(a.name, b.name)
    );
  });
}

export async function scanLocalDirectoryTree(
  root: FsDirectoryHandle,
  allowedExtensions: string[],
  hiddenWorkspaceDirName = '.deai-studio',
  maxDepth = 6,
): Promise<FsNode[]> {
  async function walk(dir: FsDirectoryHandle, prefix: string, depth: number): Promise<FsNode[]> {
    if (depth > maxDepth) return [];
    const items: FsNode[] = [];
    for await (const [name, entry] of dir.entries()) {
      if (name === hiddenWorkspaceDirName || name.startsWith('.') || IGNORED_DIRS.has(name)) {
        continue;
      }
      const relPath = prefix ? `${prefix}/${name}` : name;
      if (entry.kind === 'directory') {
        const children = await walk(entry, relPath, depth + 1);
        if (children.length > 0) {
          items.push({ kind: 'dir', name, path: relPath, children });
        }
      } else if (matchesAllowedExtension(name, allowedExtensions)) {
        let size: number | undefined;
        let lastModified: number | undefined;
        try {
          const file = await entry.getFile();
          size = file.size;
          lastModified = file.lastModified;
        } catch {
          // Ignore transient stat failure
        }
        items.push({
          kind: 'file',
          name,
          path: relPath,
          extension: fileExtension(name),
          size,
          lastModified,
        });
      }
    }
    return sortNodes(items);
  }
  return walk(root, '', 0);
}

/**
 * Builds an identical `FsNode[]` tree from read-only fallback file snapshots
 * (used when `<input webkitdirectory>` imports a folder on non-HTTPS or non-Chromium browsers).
 */
export function buildTreeFromFileMap(
  files: Record<string, string>,
  allowedExtensions: string[],
): FsNode[] {
  const rootMap = new Map<string, FsNode>();

  const ensureDir = (dirPath: string): FsNode => {
    const existing = rootMap.get(`d:${dirPath}`);
    if (existing) return existing;
    const parts = dirPath.split('/');
    const name = parts[parts.length - 1] ?? dirPath;
    const node: FsNode = { kind: 'dir', name, path: dirPath, children: [] };
    rootMap.set(`d:${dirPath}`, node);
    if (parts.length > 1) {
      const parent = ensureDir(parts.slice(0, -1).join('/'));
      parent.children!.push(node);
    }
    return node;
  };

  const topLevel: FsNode[] = [];
  for (const [rawPath, content] of Object.entries(files)) {
    const clean = rawPath.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!clean) continue;
    const parts = clean.split('/');
    const name = parts[parts.length - 1]!;
    if (!matchesAllowedExtension(name, allowedExtensions)) continue;
    const fileNode: FsNode = {
      kind: 'file',
      name,
      path: clean,
      extension: fileExtension(name),
      size: content.length,
    };
    if (parts.length === 1) {
      topLevel.push(fileNode);
    } else {
      const parentDir = ensureDir(parts.slice(0, -1).join('/'));
      parentDir.children!.push(fileNode);
    }
  }

  for (const [key, node] of rootMap.entries()) {
    if (key.startsWith('d:') && !node.path.includes('/')) {
      topLevel.push(node);
    }
  }

  const sortRecursive = (list: FsNode[]): FsNode[] =>
    sortNodes(
      list.map((n) =>
        n.kind === 'dir' && n.children ? { ...n, children: sortRecursive(n.children) } : n,
      ),
    );

  return sortRecursive(topLevel);
}

export function flattenFilePaths(nodes: FsNode[]): string[] {
  const out: string[] = [];
  for (const node of nodes) {
    if (node.kind === 'file') out.push(node.path);
    else if (node.children) out.push(...flattenFilePaths(node.children));
  }
  return out;
}
