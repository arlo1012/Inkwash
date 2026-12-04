import { useCallback, useMemo, useState } from 'react';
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
import { Button } from '@astryxdesign/core/Button';
import { Divider } from '@astryxdesign/core/Divider';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Popover } from '@astryxdesign/core/Popover';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Selector } from '@astryxdesign/core/Selector';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Toolbar } from '@astryxdesign/core/Toolbar';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { TreeList, type TreeListItemData } from '@astryxdesign/core/TreeList';
import { normalizeExtensions } from '@inkwash/core';
import type { FsNode } from '../../infra/fs/types';
import type { FileScanBadge } from '../workspace/hooks/useWorkspaceStore';
import type { LocalFsPermissionStatus } from '../workspace/hooks/useLocalFsBridge';
import {
  collectDirPaths,
  countFiles,
  countTreeStatuses,
  filterTreeNodes,
  getFileBadge,
  sortTreeNodes,
  type FileSortMode,
  type FileStatusFilter,
} from './treeUtils';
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
const DEFAULT_EXTENSIONS = ['.md', '.txt'];

const PRESET_FILTER_GROUPS: Array<{ key: string; label: string; exts: string[] }> = [
  { key: 'md-txt', label: 'MD + TXT', exts: DEFAULT_EXTENSIONS },
  { key: 'md', label: '仅 .md', exts: ['.md'] },
  { key: 'txt', label: '仅 .txt', exts: ['.txt'] },
  { key: 'all', label: '全部文本', exts: ['*'] },
];

const FILTER_OPTIONS = [
  ...PRESET_FILTER_GROUPS.map((g) => ({ value: g.key, label: g.label })),
  { value: CUSTOM_FILTER_KEY, label: '自定义后缀…' },
];

const STATUS_FILTER_LABELS: Record<FileStatusFilter, string> = {
  all: '全部',
  warn: '待优化',
  unscanned: '未检测',
  clean: '已达标',
};

const FOOTER_BUCKETS: Array<{ key: FileScanBadge; label: string }> = [
  { key: 'warn', label: '待优化' },
  { key: 'clean', label: '已达标' },
  { key: 'unscanned', label: '未检测' },
];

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
  const [statusFilter, setStatusFilter] = useState<FileStatusFilter>('all');
  const [sortMode, setSortMode] = useState<FileSortMode>('natural');
  const [customExtInput, setCustomExtInput] = useState('');
  const [isCustomSelected, setIsCustomSelected] = useState(false);

  /** Browse tree owns per-row expansion; changing epoch resets it on Expand/Collapse All. */
  const [expandAll, setExpandAll] = useState(true);
  const [treeEpoch, setTreeEpoch] = useState(0);
  /** Separate expand toggle state while search/status filtering so browse expansion stays intact. */
  const [filteredExpandOverride, setFilteredExpandOverride] = useState<boolean | null>(null);
  const [filteredTreeEpoch, setFilteredTreeEpoch] = useState(0);

  const trimmedSearch = search.trim();
  const isFiltering = trimmedSearch.length > 0 || statusFilter !== 'all';
  const effectiveFilteredExpand = filteredExpandOverride ?? true;
  const effectiveExpandAll = isFiltering ? effectiveFilteredExpand : expandAll;

  const statusCounts = useMemo(() => countTreeStatuses(nodes, fileBadges), [nodes, fileBadges]);
  const totalFiles = statusCounts.total;
  const allDirPaths = useMemo(() => collectDirPaths(nodes), [nodes]);

  const sortedBrowseNodes = useMemo(
    () => sortTreeNodes(nodes, sortMode, fileBadges),
    [nodes, sortMode, fileBadges],
  );

  const filteredVisibleNodes = useMemo(() => {
    if (!isFiltering) return [];
    const matched = filterTreeNodes(nodes, {
      query: trimmedSearch,
      statusFilter,
      fileBadges,
    });
    return sortTreeNodes(matched, sortMode, fileBadges);
  }, [isFiltering, nodes, trimmedSearch, statusFilter, sortMode, fileBadges]);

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

  const handleSearchChange = (nextValue: string) => {
    setSearch(nextValue);
    setFilteredExpandOverride(null);
  };

  const handleStatusFilterChange = (nextStatus: FileStatusFilter) => {
    setStatusFilter(nextStatus);
    setFilteredExpandOverride(null);
  };

  const toggleStatusFilter = (target: FileScanBadge) => {
    setStatusFilter((prev) => (prev === target ? 'all' : target));
    setFilteredExpandOverride(null);
  };

  const handleResetFilters = () => {
    setSearch('');
    setStatusFilter('all');
    setFilteredExpandOverride(null);
  };

  const handleResetAllViewSettings = () => {
    setStatusFilter('all');
    setSortMode('natural');
    setFilteredExpandOverride(null);
    if (!isDefaultExtFilter) {
      setIsCustomSelected(false);
      setCustomExtInput('');
      onChangeAllowedExtensions(DEFAULT_EXTENSIONS);
    }
  };

  const handleToggleExpandAll = () => {
    if (isFiltering) {
      setFilteredExpandOverride(!effectiveFilteredExpand);
      setFilteredTreeEpoch((n) => n + 1);
      return;
    }
    setExpandAll((v) => !v);
    setTreeEpoch((n) => n + 1);
  };

  const isDefaultExtFilter = matchedPreset?.key === 'md-txt';
  const isDefaultView = isDefaultExtFilter && statusFilter === 'all' && sortMode === 'natural';
  const extFilterLabel = matchedPreset ? matchedPreset.label : allowedExtensions.join(', ');

  const filterTriggerDescription = useMemo(() => {
    const parts = [extFilterLabel];
    if (statusFilter !== 'all') {
      parts.push(`状态：${STATUS_FILTER_LABELS[statusFilter]}`);
    }
    if (sortMode === 'priority') {
      parts.push('待优化优先');
    }
    return `筛选与排序：${parts.join(' · ')}`;
  }, [extFilterLabel, statusFilter, sortMode]);

  const buildTreeItems = useCallback(
    (list: FsNode[], defaultExpanded: boolean): TreeListItemData[] =>
      list.map((node) => {
        if (node.kind === 'dir') {
          return {
            id: `d:${node.path}`,
            label: (
              <span className="inkwash-tree-label" title={node.path}>
                {node.name}
              </span>
            ),
            startContent: <Icon icon={FolderIcon} size="sm" color="secondary" />,
            endContent: <span className="inkwash-tree-count">{countFiles(node)}</span>,
            isExpanded: defaultExpanded,
            children: buildTreeItems(node.children ?? [], defaultExpanded),
          };
        }

        const isActive = node.path === activeFilePath;
        const badge = getFileBadge(node.path, fileBadges);
        const isDirty = isActive && isDirtyActiveFile;
        const isLocked = isAgentRunning && !isActive;
        const hasScanDot = badge === 'clean' || badge === 'warn';
        const hasIndicators = isDirty || hasScanDot;

        return {
          id: `f:${node.path}`,
          label: (
            <span
              className="inkwash-tree-label"
              title={
                isLocked ? '当前文件有对话助手正在执行，请等待完成或停止后再切换文件' : node.path
              }
            >
              {node.name}
            </span>
          ),
          startContent: <Icon icon={DocumentTextIcon} size="sm" color="secondary" />,
          endContent: hasIndicators ? (
            <span className="inkwash-tree-indicators">
              {isDirty && (
                <Tooltip content="工作台修改尚未写回本地磁盘">
                  <span
                    className="inkwash-tree-dirty-dot"
                    role="img"
                    aria-label="工作台修改尚未写回本地磁盘"
                  />
                </Tooltip>
              )}
              {badge === 'clean' && <StatusDot variant="success" label="已达标" tooltip="已达标" />}
              {badge === 'warn' && <StatusDot variant="warning" label="待优化" tooltip="待优化" />}
            </span>
          ) : undefined,
          isSelected: isActive,
          isDisabled: isLocked,
          onClick: () => onSelectFile(node.path),
        };
      }),
    [activeFilePath, fileBadges, isDirtyActiveFile, isAgentRunning, onSelectFile],
  );

  const browseItems = useMemo(
    () => buildTreeItems(sortedBrowseNodes, expandAll),
    [buildTreeItems, sortedBrowseNodes, expandAll],
  );

  const filteredItems = useMemo(
    () => (isFiltering ? buildTreeItems(filteredVisibleNodes, effectiveFilteredExpand) : []),
    [isFiltering, buildTreeItems, filteredVisibleNodes, effectiveFilteredExpand],
  );

  const isPermissionBlocked = permission === 'prompt' || permission === 'denied';
  const showFooter = !isPermissionBlocked && totalFiles > 0;

  const visibleFooterBuckets = useMemo(
    () =>
      FOOTER_BUCKETS.map((bucket) => ({
        ...bucket,
        count: statusCounts[bucket.key],
      })).filter((bucket) => bucket.count > 0 || statusFilter === bucket.key),
    [statusCounts, statusFilter],
  );

  const filterEmptyMessage = useMemo(() => {
    if (trimmedSearch && statusFilter !== 'all') {
      return `没有状态为「${STATUS_FILTER_LABELS[statusFilter]}」且包含「${trimmedSearch}」的文件。`;
    }
    if (trimmedSearch) {
      return `没有文件名包含「${trimmedSearch}」的文件。`;
    }
    return `当前没有状态为「${STATUS_FILTER_LABELS[statusFilter]}」的文件。`;
  }, [trimmedSearch, statusFilter]);

  const filterSettings = (
    <VStack gap={2} className="inkwash-tree-filter-popover">
      <VStack gap={1.5}>
        <HStack vAlign="center" hAlign="between">
          <span className="inkwash-section-kicker">文件后缀</span>
          {!isDefaultView && (
            <Button
              label="恢复默认"
              size="sm"
              variant="ghost"
              onClick={handleResetAllViewSettings}
            />
          )}
        </HStack>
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
            <div className="inkwash-tree-custom-ext-field">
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
        <Text type="supporting" color="secondary">
          已忽略以 . 开头的目录与隐藏工作区；修改后立即重新扫描。
        </Text>
      </VStack>

      <Divider variant="subtle" />

      <VStack gap={1.5}>
        <span className="inkwash-section-kicker">检测状态</span>
        <SegmentedControl
          label="按检测状态筛选"
          size="sm"
          layout="fill"
          value={statusFilter}
          onChange={(v) => handleStatusFilterChange(v as FileStatusFilter)}
        >
          <SegmentedControlItem value="all" label="全部" />
          <SegmentedControlItem value="warn" label="待优化" />
          <SegmentedControlItem value="unscanned" label="未检测" />
          <SegmentedControlItem value="clean" label="已达标" />
        </SegmentedControl>
      </VStack>

      <Divider variant="subtle" />

      <VStack gap={1.5}>
        <span className="inkwash-section-kicker">排序方式</span>
        <SegmentedControl
          label="文件排序方式"
          size="sm"
          layout="fill"
          value={sortMode}
          onChange={(v) => setSortMode(v as FileSortMode)}
        >
          <SegmentedControlItem value="natural" label="名称自然排序" />
          <SegmentedControlItem value="priority" label="待优化优先" />
        </SegmentedControl>
      </VStack>
    </VStack>
  );

  return (
    <aside className="inkwash-file-tree-pane" aria-label="项目文件目录">
      <Toolbar
        label="文件树工具栏"
        size="sm"
        className="inkwash-pane-topbar"
        startContent={
          <HStack gap={1.5} vAlign="center" className="inkwash-tree-header-title">
            <Icon icon={FolderOpenIcon} size="sm" />
            <span className="inkwash-tree-title" title={folderName}>
              {folderName}
            </span>
          </HStack>
        }
        endContent={
          <HStack gap={0.5} vAlign="center" className="inkwash-tree-header-actions">
            {permission === 'fallback' && <span className="inkwash-meta-text">只读</span>}
            {allDirPaths.length > 0 && (
              <IconButton
                label={effectiveExpandAll ? '全部折叠' : '全部展开'}
                tooltip={effectiveExpandAll ? '全部折叠' : '全部展开'}
                variant="ghost"
                size="sm"
                icon={
                  <Icon
                    icon={effectiveExpandAll ? ArrowsPointingInIcon : ArrowsPointingOutIcon}
                    size="sm"
                  />
                }
                onClick={handleToggleExpandAll}
              />
            )}
            <Popover
              label="文件筛选与排序设置"
              placement="below"
              alignment="end"
              width={304}
              content={filterSettings}
            >
              <span
                className="inkwash-tree-filter-trigger"
                data-custom={isDefaultView ? 'false' : 'true'}
              >
                <IconButton
                  label={filterTriggerDescription}
                  tooltip={filterTriggerDescription}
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

      <div className="inkwash-tree-search">
        <TextInput
          label="筛选文件名"
          isLabelHidden
          placeholder={`搜索 ${totalFiles} 个文件…`}
          size="sm"
          width="100%"
          hasClear
          enterKeyHint="search"
          startIcon={MagnifyingGlassIcon}
          value={search}
          onChange={handleSearchChange}
        />
      </div>

      <div className="inkwash-tree-scroll">
        {isPermissionBlocked ? (
          <VStack gap={2} padding={3} hAlign="center">
            <Text type="body" color="secondary" justify="center">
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
        ) : totalFiles === 0 ? (
          <VStack gap={2} padding={3} className="inkwash-tree-empty">
            <Text type="body" color="secondary">
              {`当前后缀过滤（${allowedExtensions.join(', ')}）下暂无匹配文件，可点右上角筛选图标调整。`}
            </Text>
            {!isDefaultExtFilter && (
              <div>
                <Button
                  label="恢复默认后缀"
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setIsCustomSelected(false);
                    setCustomExtInput('');
                    onChangeAllowedExtensions(DEFAULT_EXTENSIONS);
                  }}
                />
              </div>
            )}
          </VStack>
        ) : (
          <>
            {/* Keep browse TreeList mounted (hidden while filtering) so manual folder expand/collapse state survives search/status filtering. */}
            <div hidden={isFiltering}>
              <TreeList
                key={`browse:${folderName}:${treeEpoch}`}
                aria-label={folderName}
                density="compact"
                items={browseItems}
              />
            </div>

            {isFiltering &&
              (filteredItems.length === 0 ? (
                <VStack gap={2} padding={3} className="inkwash-tree-empty">
                  <Text type="body" color="secondary">
                    {filterEmptyMessage}
                  </Text>
                  <div>
                    <Button
                      label="重置筛选"
                      size="sm"
                      variant="secondary"
                      onClick={handleResetFilters}
                    />
                  </div>
                </VStack>
              ) : (
                <TreeList
                  key={`filtered:${folderName}:${filteredTreeEpoch}`}
                  aria-label={`${folderName}（筛选结果）`}
                  density="compact"
                  items={filteredItems}
                />
              ))}
          </>
        )}
      </div>

      {showFooter && (
        <div className="inkwash-tree-footer">
          {statusCounts.scanned === 0 ? (
            <span className="inkwash-tree-footer-summary">
              共 {statusCounts.total} 个文件 · 尚未检测
            </span>
          ) : (
            <div className="inkwash-tree-footer-chips" role="group" aria-label="按检测状态筛选">
              {visibleFooterBuckets.map((bucket) => {
                const isPressed = statusFilter === bucket.key;
                return (
                  <button
                    key={bucket.key}
                    type="button"
                    className="inkwash-tree-status-chip"
                    data-status={bucket.key}
                    aria-pressed={isPressed}
                    onClick={() => toggleStatusFilter(bucket.key)}
                  >
                    <span className="inkwash-tree-status-chip-dot" aria-hidden="true" />
                    <span>{bucket.label}</span>
                    <span className="inkwash-tree-status-chip-count">{bucket.count}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </aside>
  );
}
