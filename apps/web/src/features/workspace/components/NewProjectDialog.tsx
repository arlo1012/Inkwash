import { useRef, useState } from 'react';
import {
  DocumentArrowUpIcon,
  DocumentTextIcon,
  FolderOpenIcon,
  PlusIcon,
} from '@heroicons/react/24/outline';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Icon } from '@astryxdesign/core/Icon';
import { HStack, Layout, LayoutContent, LayoutFooter, VStack } from '@astryxdesign/core/Layout';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Switch } from '@astryxdesign/core/Switch';
import { Text } from '@astryxdesign/core/Text';
import { TextArea } from '@astryxdesign/core/TextArea';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useToast } from '@astryxdesign/core/Toast';
import { normalizeExtensions, type DiskSyncWriteMode, type ProjectSourceType } from '@inkwash/core';
import {
  getFsCapabilities,
  pickLocalDirectory,
  pickLocalTextFile,
} from '../../../infra/fs/localFs';
import type { FsDirectoryHandle, FsFileHandle } from '../../../infra/fs/types';

export interface NewProjectDialogProps {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  /** Creates a named manual project container with an initial session inside it. */
  onCreateManualProject: (params: {
    projectName: string;
    sessionTitle: string;
    initialContent: string;
  }) => Promise<void>;
  onCreateLinkedFile: (params: {
    title: string;
    fileName: string;
    content: string;
    fileHandle?: FsFileHandle;
    workspaceDirHandle?: FsDirectoryHandle;
    useHiddenWorkspace: boolean;
    syncWriteMode: DiskSyncWriteMode;
  }) => Promise<void>;
  onCreateLinkedFolder: (params: {
    title: string;
    dirName: string;
    dirHandle?: FsDirectoryHandle;
    fallbackFiles?: Record<string, string>;
    allowedExtensions: string[];
    useHiddenWorkspace: boolean;
    syncWriteMode: DiskSyncWriteMode;
  }) => Promise<void>;
}

export function NewProjectDialog({
  isOpen,
  onOpenChange,
  onCreateManualProject,
  onCreateLinkedFile,
  onCreateLinkedFolder,
}: NewProjectDialogProps) {
  const showToast = useToast();
  const fsCaps = getFsCapabilities();
  const fallbackFileRef = useRef<HTMLInputElement | null>(null);
  const fallbackFolderRef = useRef<HTMLInputElement | null>(null);

  const [sourceType, setSourceType] = useState<ProjectSourceType>('manual');
  const [title, setTitle] = useState('');
  const [sessionTitle, setSessionTitle] = useState('');
  const [manualContent, setManualContent] = useState('');

  // Type 2: Linked file state
  const [pickedFile, setPickedFile] = useState<{
    name: string;
    content: string;
    handle?: FsFileHandle;
  } | null>(null);
  const [companionDir, setCompanionDir] = useState<FsDirectoryHandle | null>(null);

  // Type 3: Linked folder state
  const [pickedFolder, setPickedFolder] = useState<{
    name: string;
    handle?: FsDirectoryHandle;
    fallbackFiles?: Record<string, string>;
    fileCount?: number;
  } | null>(null);
  const [extensionsInput, setExtensionsInput] = useState('.md, .txt');

  // Shared local sync options
  const [useHiddenWorkspace, setUseHiddenWorkspace] = useState(true);
  const [syncWriteMode, setSyncWriteMode] = useState<DiskSyncWriteMode>('manual');

  const resetForm = () => {
    setSourceType('manual');
    setTitle('');
    setSessionTitle('');
    setManualContent('');
    setPickedFile(null);
    setCompanionDir(null);
    setPickedFolder(null);
    setExtensionsInput('.md, .txt');
    setUseHiddenWorkspace(true);
    setSyncWriteMode('manual');
  };

  const handlePickNativeFile = async () => {
    try {
      const res = await pickLocalTextFile();
      setPickedFile({ name: res.name, content: res.content, handle: res.handle });
      if (!title.trim()) setTitle(res.name.replace(/\.[^.]+$/, ''));
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      showToast({
        body: err instanceof Error ? err.message : '选择本地文件失败',
        uniqueID: 'pick-file-err',
      });
    }
  };

  const handlePickCompanionDir = async () => {
    try {
      const res = await pickLocalDirectory('readwrite');
      setCompanionDir(res.handle);
      showToast({ body: `已授权目录「${res.name}」用于存放 .inkwash/`, uniqueID: 'pick-comp' });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      showToast({
        body: err instanceof Error ? err.message : '选择目录失败',
        uniqueID: 'pick-comp-err',
      });
    }
  };

  const handlePickNativeFolder = async () => {
    try {
      const res = await pickLocalDirectory('readwrite');
      setPickedFolder({ name: res.name, handle: res.handle });
      if (!title.trim()) setTitle(res.name);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      showToast({
        body: err instanceof Error ? err.message : '选择本地文件夹失败',
        uniqueID: 'pick-dir-err',
      });
    }
  };

  const handleFallbackFolderInput = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    // M03: filter by extension / hidden segments / size *before* reading any file.
    const exts = normalizeExtensions(extensionsInput.split(/[,，\s]+/));
    const allowed = exts.length ? exts : ['.md', '.txt'];
    const MAX_FILE = 2 * 1024 * 1024;
    const MAX_TOTAL = 40 * 1024 * 1024;
    const map: Record<string, string> = {};
    let rootName = '导入文件夹';
    let total = 0;
    let skippedForSize = 0;
    for (const file of Array.from(fileList)) {
      const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
      const parts = rel.split('/');
      if (parts.length > 1) rootName = parts[0]!;
      const inner = parts.length > 1 ? parts.slice(1) : parts;
      if (inner.some((seg) => seg.startsWith('.') || seg === 'node_modules')) continue;
      const lower = file.name.toLowerCase();
      if (!allowed.some((ext) => lower.endsWith(ext))) continue;
      if (file.size > MAX_FILE || total + file.size > MAX_TOTAL) {
        skippedForSize += 1;
        continue;
      }
      total += file.size;
      map[inner.join('/')] = await file.text();
    }
    if (skippedForSize > 0) {
      showToast({
        body: `有 ${skippedForSize} 个文件因超过大小上限未导入（单文件 2MB，总计 40MB）`,
        uniqueID: 'fallback-skip',
      });
    }
    setPickedFolder({ name: rootName, fallbackFiles: map, fileCount: Object.keys(map).length });
    if (!title.trim()) setTitle(rootName);
  };

  const handleSubmit = async () => {
    if (sourceType === 'manual') {
      const projectName = title.trim();
      if (!projectName) {
        showToast({ body: '请先输入手动项目名称', uniqueID: 'need-project-name' });
        return;
      }
      await onCreateManualProject({
        projectName,
        sessionTitle: sessionTitle.trim() || '会话 1',
        initialContent: manualContent,
      });
      resetForm();
      return;
    }
    if (sourceType === 'file') {
      if (!pickedFile) {
        showToast({ body: '请先选择一个本地文件', uniqueID: 'need-file' });
        return;
      }
      await onCreateLinkedFile({
        title: title || pickedFile.name,
        fileName: pickedFile.name,
        content: pickedFile.content,
        fileHandle: pickedFile.handle,
        workspaceDirHandle: companionDir ?? undefined,
        useHiddenWorkspace: Boolean(useHiddenWorkspace && companionDir),
        syncWriteMode,
      });
      resetForm();
      return;
    }
    if (!pickedFolder) {
      showToast({ body: '请先选择一个本地文件夹', uniqueID: 'need-folder' });
      return;
    }
    const exts = normalizeExtensions(extensionsInput.split(/[,，\s]+/));
    await onCreateLinkedFolder({
      title: title || pickedFolder.name,
      dirName: pickedFolder.name,
      dirHandle: pickedFolder.handle,
      fallbackFiles: pickedFolder.fallbackFiles,
      allowedExtensions: exts.length ? exts : ['.md', '.txt'],
      useHiddenWorkspace: Boolean(useHiddenWorkspace && pickedFolder.handle),
      syncWriteMode,
    });
    resetForm();
  };

  return (
    <Dialog
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) resetForm();
        onOpenChange(open);
      }}
      purpose="form"
      width={660}
      maxHeight="min(760px, calc(100dvh - 2rem))"
      padding={0}
    >
      <Layout
        header={
          <DialogHeader
            title="新建项目"
            subtitle="支持手动项目（多会话）、关联本地文件或关联本地文件夹（带目录文件树）"
            hasDivider
            onOpenChange={(open) => {
              if (!open) resetForm();
              onOpenChange(open);
            }}
          />
        }
        content={
          <LayoutContent padding={4}>
            <VStack gap={4} hAlign="stretch">
              <SegmentedControl
                label="项目类型"
                value={sourceType}
                onChange={(v) => {
                  if (v === 'manual' || v === 'file' || v === 'folder') {
                    setSourceType(v);
                  }
                }}
              >
                <SegmentedControlItem
                  value="manual"
                  label="手动项目"
                  icon={<Icon icon={DocumentTextIcon} size="sm" />}
                />
                <SegmentedControlItem
                  value="file"
                  label="关联文件"
                  icon={<Icon icon={DocumentArrowUpIcon} size="sm" />}
                />
                <SegmentedControlItem
                  value="folder"
                  label="关联文件夹"
                  icon={<Icon icon={FolderOpenIcon} size="sm" />}
                />
              </SegmentedControl>

              <TextInput
                label="项目名称"
                placeholder={
                  sourceType === 'folder'
                    ? '自定义名称（留空则自动使用文件夹名）'
                    : sourceType === 'file'
                      ? '自定义名称（留空则自动使用文件名）'
                      : '输入手动项目名称，如：长篇连载、公众号合集'
                }
                value={title}
                onChange={setTitle}
              />

              {sourceType === 'manual' && (
                <VStack gap={3} hAlign="stretch">
                  <TextInput
                    label="首个会话名称（可选，创建后可在项目下继续新增多个会话）"
                    placeholder="留空默认「会话 1」"
                    value={sessionTitle}
                    onChange={setSessionTitle}
                  />
                  <TextArea
                    label="首个会话初始正文（可选，也可进入工作台后再粘贴或导入）"
                    rows={8}
                    placeholder="粘贴待优化的中文文章（以空行分段）..."
                    value={manualContent}
                    onChange={setManualContent}
                  />
                </VStack>
              )}

              {sourceType === 'file' && (
                <VStack gap={3} hAlign="stretch">
                  {!fsCaps.supported && (
                    <Banner
                      status="warning"
                      title="当前环境不支持直接写回本地文件"
                      description={fsCaps.reason}
                    />
                  )}
                  <Card padding={3} variant="muted">
                    <HStack gap={2} vAlign="center" hAlign="between" style={{ flexWrap: 'wrap' }}>
                      <VStack gap={0.5}>
                        <Text type="label">
                          {pickedFile ? `已选文件：${pickedFile.name}` : '尚未选择本地文件'}
                        </Text>
                        <span className="inkwash-meta-text">
                          {pickedFile
                            ? `共 ${pickedFile.content.length} 字 · ${pickedFile.handle ? '支持读写同步' : '只读导入模式'}`
                            : '支持 .md / .txt 等纯文本文件'}
                        </span>
                      </VStack>
                      <HStack gap={1.5}>
                        <input
                          ref={fallbackFileRef}
                          type="file"
                          accept=".md,.txt,.markdown,text/plain,text/markdown"
                          hidden
                          onChange={async (e) => {
                            const f = e.target.files?.[0];
                            if (!f) return;
                            const content = (await f.text()).replace(/\r\n/g, '\n');
                            setPickedFile({ name: f.name, content });
                            if (!title.trim()) setTitle(f.name.replace(/\.[^.]+$/, ''));
                            e.target.value = '';
                          }}
                        />
                        {fsCaps.supported ? (
                          <Button
                            label="选择本地文件"
                            variant="secondary"
                            icon={<Icon icon={DocumentArrowUpIcon} size="sm" />}
                            onClick={() => void handlePickNativeFile()}
                          />
                        ) : (
                          <Button
                            label="导入本地文件"
                            variant="secondary"
                            icon={<Icon icon={DocumentArrowUpIcon} size="sm" />}
                            onClick={() => fallbackFileRef.current?.click()}
                          />
                        )}
                      </HStack>
                    </HStack>
                  </Card>

                  {fsCaps.supported && (
                    <Card padding={3} variant="muted">
                      <VStack gap={2} hAlign="stretch">
                        <Switch
                          label="同时在所在目录建立 .inkwash 隐藏工作区（需额外授权一次目录）"
                          value={useHiddenWorkspace}
                          onChange={setUseHiddenWorkspace}
                        />
                        {useHiddenWorkspace && (
                          <HStack
                            gap={2}
                            vAlign="center"
                            hAlign="between"
                            style={{ flexWrap: 'wrap' }}
                          >
                            <span className="inkwash-meta-text" style={{ flex: 1, minWidth: 220 }}>
                              {companionDir
                                ? `已授权工作区目录：${companionDir.name}/.inkwash/`
                                : '单文件授权无法自动访问上级目录；不授权时版本历史将保存在本机浏览器中。'}
                            </span>
                            <Button
                              label={companionDir ? '重新选择目录' : '授权所在目录'}
                              variant="secondary"
                              onClick={() => void handlePickCompanionDir()}
                            />
                          </HStack>
                        )}
                      </VStack>
                    </Card>
                  )}
                </VStack>
              )}

              {sourceType === 'folder' && (
                <VStack gap={3} hAlign="stretch">
                  {!fsCaps.supported && (
                    <Banner
                      status="warning"
                      title="当前环境不支持直接写回本地目录"
                      description={fsCaps.reason}
                    />
                  )}
                  <Card padding={3} variant="muted">
                    <HStack gap={2} vAlign="center" hAlign="between" style={{ flexWrap: 'wrap' }}>
                      <VStack gap={0.5}>
                        <Text type="label">
                          {pickedFolder ? `已选文件夹：${pickedFolder.name}` : '尚未选择项目文件夹'}
                        </Text>
                        <span className="inkwash-meta-text">
                          {pickedFolder
                            ? pickedFolder.handle
                              ? '已获得本地目录读写权限，文件夹内各文档独立管理版本与对话'
                              : `已导入 ${pickedFolder.fileCount ?? 0} 个文件（只读导入模式）`
                            : '关联后在内容区左侧展示目录树，每个文件独立管理版本与对话'}
                        </span>
                      </VStack>
                      <HStack gap={1.5}>
                        <input
                          ref={fallbackFolderRef}
                          type="file"
                          multiple
                          hidden
                          {...{ webkitdirectory: '' }}
                          onChange={(e) => {
                            void handleFallbackFolderInput(e.target.files);
                            e.target.value = '';
                          }}
                        />
                        {fsCaps.supported ? (
                          <Button
                            label="选择本地文件夹"
                            variant="secondary"
                            icon={<Icon icon={FolderOpenIcon} size="sm" />}
                            onClick={() => void handlePickNativeFolder()}
                          />
                        ) : (
                          <Button
                            label="导入本地文件夹"
                            variant="secondary"
                            icon={<Icon icon={FolderOpenIcon} size="sm" />}
                            onClick={() => fallbackFolderRef.current?.click()}
                          />
                        )}
                      </HStack>
                    </HStack>
                  </Card>

                  <TextInput
                    label="目录树显示的文件后缀过滤（逗号分隔，填 * 显示全部）"
                    value={extensionsInput}
                    onChange={setExtensionsInput}
                    placeholder=".md, .txt"
                  />

                  {fsCaps.supported && (
                    <Switch
                      label="在项目目录下建立 .inkwash 隐藏工作区（保存各文件版本历史、检测、对话与词表）"
                      value={useHiddenWorkspace}
                      onChange={setUseHiddenWorkspace}
                    />
                  )}
                </VStack>
              )}

              {sourceType !== 'manual' && fsCaps.supported && (
                <HStack gap={2} vAlign="center" hAlign="between" style={{ flexWrap: 'wrap' }}>
                  <span className="inkwash-meta-text">磁盘写回时机（可在业务设置随时修改）</span>
                  <SegmentedControl
                    label="磁盘写回时机"
                    size="sm"
                    value={syncWriteMode}
                    onChange={(v) => {
                      if (v === 'manual' || v === 'auto') setSyncWriteMode(v);
                    }}
                  >
                    <SegmentedControlItem value="manual" label="手动一键写回（默认）" />
                    <SegmentedControlItem value="auto" label="保存版本时自动写回" />
                  </SegmentedControl>
                </HStack>
              )}
            </VStack>
          </LayoutContent>
        }
        footer={
          <LayoutFooter hasDivider padding={3}>
            <HStack gap={2} hAlign="end">
              <Button
                label="取消"
                variant="secondary"
                onClick={() => {
                  resetForm();
                  onOpenChange(false);
                }}
              />
              <Button
                label="创建项目"
                variant="primary"
                icon={<Icon icon={PlusIcon} size="sm" />}
                onClick={() => void handleSubmit()}
              />
            </HStack>
          </LayoutFooter>
        }
      />
    </Dialog>
  );
}
