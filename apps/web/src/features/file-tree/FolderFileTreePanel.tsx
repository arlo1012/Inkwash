import { useMemo, useState } from 'react';
import {
  AdjustmentsHorizontalIcon,
  ArrowPathIcon,
  ArrowsPointingInIcon,
  ArrowsPointingOutIcon,
  DocumentTextIcon,
  FolderIcon,
  FolderOpenIcon,
  LockOpenIcon,
  MagnifyingGlassIcon,
} from '@heroicons/react/24/outline';
import { Toolbar } from '@astryxdesign/core/Toolbar';
import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Popover } from '@astryxdesign/core/Popover';
import { Selector } from '@astryxdesign/core/Selector';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { TreeList, type TreeListItemData } from '@astryxdesign/core/TreeList';
import { normalizeExtensions } from '@deai-studio/core';
import type { FsNode } from '../../infra/fs/types';
import type { FileScanBadge } from '../workspace/hooks/useWorkspaceStore';
import type { LocalFsPermissionStatus } from '../workspace/hooks/useLocalFsBridge';
import './FolderFileTreePanel.css';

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

function countFiles(node: FsNode): number {
  if (node.kind === 'file') return 1;
  return (node.children ?? []).reduce((n, c) => n + countFiles(c), 0);
}

function collectDirPaths(nodes: FsNode[], out: string[] = []): string[] {
  for (const n of nodes) {
    if (n.kind === 'dir') {
      out.push(n.path);
      if (n.children) collectDirPaths(n.children, out);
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
  /** TreeList owns per-row expansion; this sets the initial state and remounts it on change. */
  const [expandAll, setExpandAll] = useState(true);
  const [treeEpoch, setTreeEpoch] = useState(0);

  const filteredNodes = useMemo(
    () => filterNodesByQuery(nodes, search.trim().toLowerCase()),
    [nodes, search],
  );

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

  const allDirPaths = useMemo(() => collectDirPaths(nodes), [nodes]);
  const totalFiles = useMemo(() => nodes.reduce((n, c) => n + countFiles(c), 0), [nodes]);
  const isFiltering = Boolean(search.trim());
  const isDefaultFilter = matchedPreset?.key === 'md-txt';
  const filterLabel = matchedPreset ? matchedPreset.label : allowedExtensions.join(', ');

  const toItems = (list: FsNode[]): TreeListItemData[] =>
    list.map((node) => {
      if (node.kind === 'dir') {
        return {
          id: `d:${node.path}`,
          label: (
            <span className="deai-tree-label" title={node.path}>
              {node.name}
            </span>
          ),
          startContent: <Icon icon={FolderIcon} size="sm" color="secondary" />,
          endContent: <span className="deai-tree-count">{countFiles(node)}</span>,
          isExpanded: isFiltering || expandAll,
          children: toItems(node.children ?? []),
        };
      }
      const isActive = node.path === activeFilePath;
      const badge = fileBadges[node.path] ?? 'unscanned';
      const dotVariant = badge === 'clean' ? 'success' : badge === 'warn' ? 'warning' : 'neutral';
      const isLocked = isAgentRunning && !isActive;
      return {
        id: `f:${node.path}`,
        label: (
          <span
            className="deai-tree-label"
            title={
              isLocked ? '当前文件有对话助手正在执行，请等待完成或停止后再切换文件' : node.path
            }
          >
            {node.name}
          </span>
        ),
        startContent: <Icon icon={DocumentTextIcon} size="sm" color="secondary" />,
        endContent: (
          <span className="deai-tree-indicators">
            {isActive && isDirtyActiveFile && (
              <StatusDot
                variant="warning"
                label="工作台修改尚未写回本地磁盘"
                tooltip="工作台修改尚未写回本地磁盘"
              />
            )}
            <StatusDot
              variant={dotVariant}
              label={badge === 'clean' ? '已达标' : badge === 'warn' ? '待优化' : '未检测'}
            />
          </span>
        ),
        isSelected: isActive,
        isDisabled: isLocked,
        onClick: () => onSelectFile(node.path),
      };
    });

  const filterSettings = (
    <VStack gap={2} style={{ width: 260 }}>
      <Text type="body" weight="semibold">
        显示哪些文件
      </Text>
      <Selector
        label="文件后缀过滤"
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
              label="自定义后缀"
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
      <Text type="body" color="secondary">
        已忽略以 . 开头的目录与隐藏工作区；修改后立即重新扫描目录。
      </Text>
    </VStack>
  );

  return (
    <aside className="deai-file-tree-pane" aria-label="项目文件目录">
      <Toolbar
        label="文件树工具栏"
        className="deai-pane-topbar"
        startContent={
          <HStack gap={1.5} vAlign="center" style={{ minWidth: 0, flex: 1 }}>
            <Icon icon={FolderOpenIcon} size="sm" />
            <span className="deai-tree-title" title={folderName}>
              {folderName}
            </span>
          </HStack>
        }
        endContent={
          <HStack gap={0.5} vAlign="center" style={{ flexShrink: 0 }}>
            {permission === 'fallback' && <span className="deai-meta-text">只读</span>}
            <IconButton
              label={expandAll ? '全部折叠' : '全部展开'}
              tooltip={expandAll ? '全部折叠' : '全部展开'}
              variant="ghost"
              size="sm"
              isDisabled={allDirPaths.length === 0}
              icon={
                <Icon icon={expandAll ? ArrowsPointingInIcon : ArrowsPointingOutIcon} size="sm" />
              }
              onClick={() => {
                setExpandAll((v) => !v);
                setTreeEpoch((n) => n + 1);
              }}
            />
            <Popover
              label="文件过滤设置"
              placement="below"
              alignment="end"
              content={filterSettings}
            >
              <span
                className="deai-tree-filter-trigger"
                data-custom={isDefaultFilter ? 'false' : 'true'}
              >
                <IconButton
                  label={`文件过滤：${filterLabel}`}
                  tooltip={`文件过滤：${filterLabel}`}
                  variant="ghost"
                  size="sm"
                  icon={<Icon icon={AdjustmentsHorizontalIcon} size="sm" />}
                />
              </span>
            </Popover>
            <IconButton
              label="刷新本地目录"
              tooltip="刷新本地目录"
              variant="ghost"
              size="sm"
              icon={<Icon icon={ArrowPathIcon} size="sm" />}
              onClick={onRefresh}
            />
          </HStack>
        }
      />

      <div className="deai-tree-search">
        <TextInput
          label="筛选文件名"
          isLabelHidden
          placeholder={`搜索 ${totalFiles} 个文件…`}
          size="sm"
          width="100%"
          hasClear
          startIcon={MagnifyingGlassIcon}
          value={search}
          onChange={setSearch}
        />
      </div>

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
              {isFiltering
                ? `没有文件名包含「${search.trim()}」的文件。`
                : `当前过滤条件（${allowedExtensions.join(', ')}）下暂无匹配文件，可点右上角过滤图标调整。`}
            </Text>
          </VStack>
        ) : (
          <TreeList
            key={`${treeEpoch}:${isFiltering ? 'search' : 'browse'}`}
            aria-label={folderName}
            density="compact"
            items={toItems(filteredNodes)}
          />
        )}
      </div>
    </aside>
  );
}
