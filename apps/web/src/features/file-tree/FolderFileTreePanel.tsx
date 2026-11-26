import { useMemo, useState } from 'react';
import {
  ArrowPathIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  DocumentTextIcon,
  FolderIcon,
  FolderOpenIcon,
  LockOpenIcon,
  MagnifyingGlassIcon,
} from '@heroicons/react/24/outline';
import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Selector } from '@astryxdesign/core/Selector';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { normalizeExtensions } from '@deai-studio/core';
import type { FsNode } from '../../infra/fs/types';
import type { FileScanBadge } from '../workspace/hooks/useWorkspaceStore';
import type { LocalFsPermissionStatus } from '../workspace/hooks/useLocalFsBridge';

export interface FolderFileTreePanelProps {
  folderName: string;
  nodes: FsNode[];
  activeFilePath: string | null;
  allowedExtensions: string[];
  permission: LocalFsPermissionStatus;
  fileBadges: Record<string, FileScanBadge>;
  isDirtyActiveFile: boolean;
  isAgentRunning: boolean;
  onSelectFile: (relativePath: string) => void;
  onRefresh: () => void;
  onGrantPermission: () => void;
  onChangeAllowedExtensions: (exts: string[]) => void;
}

const CUSTOM_FILTER_KEY = '__custom__';

const PRESET_FILTER_GROUPS: Array<{ key: string; label: string; exts: string[] }> = [
  { key: 'md-txt', label: 'MD + TXT', exts: ['.md', '.txt'] },
  { key: 'md', label: '仅 .md', exts: ['.md'] },
  { key: 'txt', label: '仅 .txt', exts: ['.txt'] },
  { key: 'all', label: '全部文本', exts: ['*'] },
];

const FILTER_OPTIONS = [
  ...PRESET_FILTER_GROUPS.map((g) => ({ value: g.key, label: g.label })),
  { value: CUSTOM_FILTER_KEY, label: '自定义后缀…' },
];

function filterNodesByQuery(nodes: FsNode[], q: string): FsNode[] {
  if (!q) return nodes;
  const out: FsNode[] = [];
  for (const node of nodes) {
    if (node.kind === 'file') {
      if (node.name.toLowerCase().includes(q) || node.path.toLowerCase().includes(q)) {
        out.push(node);
      }
    } else if (node.children) {
      const sub = filterNodesByQuery(node.children, q);
      if (sub.length > 0) out.push({ ...node, children: sub });
    }
  }
  return out;
}

export function FolderFileTreePanel({
  folderName,
  nodes,
  activeFilePath,
  allowedExtensions,
  permission,
  fileBadges,
  isDirtyActiveFile,
  isAgentRunning,
  onSelectFile,
  onRefresh,
  onGrantPermission,
  onChangeAllowedExtensions,
}: FolderFileTreePanelProps) {
  const [search, setSearch] = useState('');
  const [customExtInput, setCustomExtInput] = useState('');
  const [isCustomSelected, setIsCustomSelected] = useState(false);
  const [collapsedDirs, setCollapsedDirs] = useState<Set<string>>(() => new Set());

  const filteredNodes = useMemo(
    () => filterNodesByQuery(nodes, search.trim().toLowerCase()),
    [nodes, search],
  );

  const toggleDir = (dirPath: string) => {
    setCollapsedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(dirPath)) next.delete(dirPath);
      else next.add(dirPath);
      return next;
    });
  };

  const matchedPreset = PRESET_FILTER_GROUPS.find(
    (g) =>
      g.exts.length === allowedExtensions.length &&
      g.exts.every((e) => allowedExtensions.includes(e)),
  );
  const selectedFilterKey =
    isCustomSelected || !matchedPreset ? CUSTOM_FILTER_KEY : matchedPreset.key;
  const showCustomInput = selectedFilterKey === CUSTOM_FILTER_KEY;

  const handleFilterChange = (nextKey: string) => {
    if (nextKey === CUSTOM_FILTER_KEY) {
      setIsCustomSelected(true);
      return;
    }
    const preset = PRESET_FILTER_GROUPS.find((g) => g.key === nextKey);
    if (preset) {
      setIsCustomSelected(false);
      onChangeAllowedExtensions(preset.exts);
    }
  };

  const applyCustomExts = () => {
    const parsed = normalizeExtensions(customExtInput.split(/[,，\s]+/));
    if (parsed.length > 0) {
      const matchesPreset = PRESET_FILTER_GROUPS.some(
        (g) => g.exts.length === parsed.length && g.exts.every((e) => parsed.includes(e)),
      );
      if (matchesPreset) {
        setIsCustomSelected(false);
      }
      onChangeAllowedExtensions(parsed);
      setCustomExtInput('');
    }
  };

  const renderTree = (list: FsNode[], depth: number) =>
    list.map((node) => {
      if (node.kind === 'dir') {
        const isCollapsed = collapsedDirs.has(node.path) && !search.trim();
        return (
          <div key={node.path}>
            <button
              type="button"
              className="deai-tree-row"
              style={{ paddingInlineStart: 8 + depth * 14 }}
              onClick={() => toggleDir(node.path)}
            >
              <Icon icon={isCollapsed ? ChevronRightIcon : ChevronDownIcon} size="sm" />
              <Icon icon={isCollapsed ? FolderIcon : FolderOpenIcon} size="sm" />
              <span className="deai-tree-label">{node.name}</span>
            </button>
            {!isCollapsed && node.children && renderTree(node.children, depth + 1)}
          </div>
        );
      }

      const isActive = node.path === activeFilePath;
      const badge = fileBadges[node.path] ?? 'unscanned';
      const dotVariant =
        badge === 'clean' ? 'success' : badge === 'warn' ? 'warning' : 'neutral';

      return (
        <button
          key={node.path}
          type="button"
          className="deai-tree-row"
          data-active={isActive ? 'true' : 'false'}
          disabled={isAgentRunning && !isActive}
          title={
            isAgentRunning && !isActive
              ? '当前文件有对话助手正在执行，请等待完成或停止后再切换文件'
              : node.path
          }
          style={{ paddingInlineStart: 22 + depth * 14 }}
          onClick={() => onSelectFile(node.path)}
        >
          <Icon icon={DocumentTextIcon} size="sm" />
          <span className="deai-tree-label">{node.name}</span>
          <span className="deai-tree-indicators">
            {isActive && isDirtyActiveFile && (
              <span className="deai-unsynced-dot" title="工作台修改尚未写回本地磁盘" />
            )}
            <StatusDot
              variant={dotVariant}
              label={badge === 'clean' ? '已达标' : badge === 'warn' ? '待优化' : '未检测'}
            />
          </span>
        </button>
      );
    });

  return (
    <aside className="deai-file-tree-pane" aria-label="项目文件目录">
      <div className="deai-pane-topbar" style={{ paddingInline: 12 }}>
        <HStack gap={1.5} vAlign="center" style={{ minWidth: 0, flex: 1 }}>
          <Icon icon={FolderOpenIcon} size="sm" />
          <span className="deai-tree-title" title={folderName}>
            {folderName}
          </span>
        </HStack>
        <HStack gap={1} vAlign="center" style={{ flexShrink: 0 }}>
          {permission === 'fallback' && <span className="deai-meta-text">只读</span>}
          <IconButton
            label="刷新本地目录"
            variant="ghost"
            size="sm"
            icon={<Icon icon={ArrowPathIcon} size="sm" />}
            onClick={onRefresh}
          />
        </HStack>
      </div>

      <VStack
        gap={1.5}
        style={{
          padding: '10px 12px',
          borderBottom: '1px solid var(--color-border-subtle)',
          flexShrink: 0,
        }}
      >
        <TextInput
          label="筛选文件名"
          isLabelHidden
          placeholder="搜索文件…"
          size="sm"
          width="100%"
          hasClear
          startIcon={MagnifyingGlassIcon}
          value={search}
          onChange={setSearch}
        />

        <Selector
          label="筛选文件后缀"
          isLabelHidden
          size="sm"
          width="100%"
          value={selectedFilterKey}
          options={FILTER_OPTIONS}
          onChange={handleFilterChange}
        />

        {showCustomInput && (
          <HStack gap={1} vAlign="center">
            <div style={{ flex: 1, minWidth: 0 }}>
              <TextInput
                label="自定义后缀过滤"
                isLabelHidden
                size="sm"
                width="100%"
                placeholder={
                  !matchedPreset ? `当前：${allowedExtensions.join(', ')}` : '如 .md, .rst'
                }
                value={customExtInput}
                onChange={setCustomExtInput}
                onEnter={applyCustomExts}
              />
            </div>
            <Button
              label="应用"
              size="sm"
              variant="secondary"
              isDisabled={!customExtInput.trim()}
              onClick={applyCustomExts}
            />
          </HStack>
        )}
      </VStack>

      <div className="deai-tree-scroll">
        {permission === 'prompt' || permission === 'denied' ? (
          <VStack gap={2} padding={3} hAlign="center">
            <Text type="body" color="secondary" style={{ textAlign: 'center' }}>
              页面刷新后需重新确认一次本地目录读写权限。
            </Text>
            <Button
              label="恢复目录读写授权"
              size="sm"
              variant="primary"
              icon={<Icon icon={LockOpenIcon} size="sm" />}
              onClick={onGrantPermission}
            />
          </VStack>
        ) : filteredNodes.length === 0 ? (
          <VStack gap={1} padding={3}>
            <Text type="body" color="secondary">
              当前过滤条件（{allowedExtensions.join(', ')}）下暂无匹配文件。
            </Text>
          </VStack>
        ) : (
          renderTree(filteredNodes, 0)
        )}
      </div>
    </aside>
  );
}
