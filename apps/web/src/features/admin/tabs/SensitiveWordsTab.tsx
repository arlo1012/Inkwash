import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AdjustmentsHorizontalIcon,
  ArrowPathIcon,
  BeakerIcon,
  ExclamationTriangleIcon,
  NoSymbolIcon,
  PlayCircleIcon,
  PlusIcon,
  ShieldExclamationIcon,
  TrashIcon,
} from '@heroicons/react/24/outline';
import { useImperativeAlertDialog } from '@astryxdesign/core/AlertDialog';
import { Button } from '@astryxdesign/core/Button';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Selector } from '@astryxdesign/core/Selector';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { pixel, proportional, Table, type TableColumn } from '@astryxdesign/core/Table';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useToast } from '@astryxdesign/core/Toast';
import { Token, type TokenColor } from '@astryxdesign/core/Token';
import type {
  SensitiveWordCategory,
  SensitiveWordCheckResult,
  SensitiveWordItem,
  SensitiveWordPolicy,
  SensitiveWordSeverity,
  SensitiveWordStats,
} from '@inkwash/core';
import { DataTableFrame } from '../../../components/DataTableFrame';
import {
  createAdminSensitiveWord,
  deleteAdminSensitiveWord,
  fetchAdminSensitiveWords,
  importAdminSensitiveWords,
  reloadAdminSensitiveWords,
  testAdminSensitiveWords,
  updateAdminSensitiveWord,
  updateAdminSensitiveWordPolicy,
} from '../../../infra/api/admin';
import { isAbortError, useDebouncedValue } from '../../../shared/async';
import { formatTime } from '../../../shared/format';
import { AdminTabHeader, useAdminRefreshToken } from '../AdminLayout';
import {
  SensitiveWordCreateDialog,
  SensitiveWordImportDialog,
  SensitiveWordPolicyDialog,
  SensitiveWordTestDialog,
} from '../modals/SensitiveWordDialogs';

const CATEGORY_LABELS: Record<SensitiveWordCategory, { label: string; color: TokenColor }> = {
  violence: { label: '暴恐违禁', color: 'red' },
  politics: { label: '涉政敏感', color: 'orange' },
  porn: { label: '低俗色情', color: 'purple' },
  ads: { label: '广告引流', color: 'yellow' },
  general: { label: '通用违规', color: 'gray' },
  custom: { label: '自定义', color: 'blue' },
};

export function SensitiveWordsTab() {
  const showToast = useToast();
  const confirmDialog = useImperativeAlertDialog();
  const refreshToken = useAdminRefreshToken();

  const [words, setWords] = useState<SensitiveWordItem[]>([]);
  const [total, setTotal] = useState(0);
  const [stats, setStats] = useState<SensitiveWordStats | null>(null);
  const [policy, setPolicy] = useState<SensitiveWordPolicy | null>(null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(30);
  const [filterQuery, setFilterQuery] = useState('');
  const [filterCategory, setFilterCategory] = useState('all');
  const [filterEnabled, setFilterEnabled] = useState<'all' | 'true' | 'false'>('all');

  const [policyOpen, setPolicyOpen] = useState(false);
  const [policyDraft, setPolicyDraft] = useState<SensitiveWordPolicy | null>(null);
  const effectivePolicy = policyDraft ?? policy;
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [reloadingCache, setReloadingCache] = useState(false);

  const [testOpen, setTestOpen] = useState(false);
  const [testText, setTestText] = useState('');
  const [testingText, setTestingText] = useState(false);
  const [testResult, setTestResult] = useState<SensitiveWordCheckResult | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [newWord, setNewWord] = useState('');
  const [newCategory, setNewCategory] = useState<SensitiveWordCategory>('custom');
  const [newSeverity, setNewSeverity] = useState<SensitiveWordSeverity>('block');
  const [newNote, setNewNote] = useState('');
  const [savingWord, setSavingWord] = useState(false);

  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState('');
  const [importCategory, setImportCategory] = useState<SensitiveWordCategory>('custom');
  const [importSeverity, setImportSeverity] = useState<SensitiveWordSeverity>('block');
  const [importing, setImporting] = useState(false);

  const debouncedQuery = useDebouncedValue(filterQuery, 300);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => abortRef.current?.abort();
  }, []);

  const loadWords = useCallback(
    async (
      nextPage = page,
      nextPageSize = pageSize,
      filters?: { query?: string; category?: string; enabled?: 'all' | 'true' | 'false' },
    ) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      try {
        const res = await fetchAdminSensitiveWords({
          query: (filters?.query ?? debouncedQuery).trim() || undefined,
          category: filters?.category ?? filterCategory,
          enabled: filters?.enabled ?? filterEnabled,
          limit: nextPageSize,
          offset: (Math.max(1, nextPage) - 1) * nextPageSize,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setWords(res.items);
        setTotal(res.total);
        setStats(res.stats);
        setPolicy(res.policy);
      } catch (err) {
        if (isAbortError(err) || controller.signal.aborted) return;
        showToast({
          body: err instanceof Error ? err.message : '加载敏感词库失败',
          uniqueID: 'adm-sw-err',
        });
      }
    },
    [debouncedQuery, filterCategory, filterEnabled, page, pageSize, showToast],
  );

  useEffect(() => {
    void loadWords(page, pageSize);
  }, [loadWords, page, pageSize, refreshToken]);

  const refreshNow = () =>
    loadWords(page, pageSize, {
      query: filterQuery,
      category: filterCategory,
      enabled: filterEnabled,
    });

  const handleResetFilters = () => {
    setFilterQuery('');
    setFilterCategory('all');
    setFilterEnabled('all');
    setPage(1);
    void loadWords(1, pageSize, { query: '', category: 'all', enabled: 'all' });
  };

  const handleSavePolicy = async () => {
    if (!effectivePolicy) return;
    setSavingPolicy(true);
    try {
      await updateAdminSensitiveWordPolicy(effectivePolicy);
      setPolicyDraft(null);
      setPolicyOpen(false);
      await refreshNow();
      showToast({ body: '敏感词检测策略已保存并刷新内存缓存', uniqueID: 'adm-sw-pol-ok' });
    } catch (err) {
      showToast({
        body: err instanceof Error ? err.message : '保存敏感词策略失败',
        uniqueID: 'adm-sw-pol-err',
      });
    } finally {
      setSavingPolicy(false);
    }
  };

  const handleReloadCache = async () => {
    setReloadingCache(true);
    try {
      const res = await reloadAdminSensitiveWords();
      await refreshNow();
      showToast({
        body: `内存敏感词库已重建：${res.cache.cachedWordCount.toLocaleString()} 词 (v${res.cache.version})`,
        uniqueID: 'adm-sw-reload-ok',
      });
    } catch (err) {
      showToast({
        body: err instanceof Error ? err.message : '刷新缓存失败',
        uniqueID: 'adm-sw-reload-err',
      });
    } finally {
      setReloadingCache(false);
    }
  };

  const handleRunTest = async () => {
    if (!testText.trim()) {
      showToast({ body: '请输入待测文本内容', uniqueID: 'adm-sw-test-empty' });
      return;
    }
    setTestingText(true);
    try {
      setTestResult(await testAdminSensitiveWords(testText));
    } catch (err) {
      showToast({
        body: err instanceof Error ? err.message : '敏感词命中测试失败',
        uniqueID: 'adm-sw-test-err',
      });
    } finally {
      setTestingText(false);
    }
  };

  const handleCreateWord = async () => {
    if (!newWord.trim()) {
      showToast({ body: '请输入敏感词词条', uniqueID: 'adm-sw-new-val' });
      return;
    }
    setSavingWord(true);
    try {
      await createAdminSensitiveWord({
        word: newWord.trim(),
        category: newCategory,
        severity: newSeverity,
        enabled: true,
        note: newNote.trim(),
      });
      setCreateOpen(false);
      setNewWord('');
      setNewNote('');
      await refreshNow();
      showToast({ body: '已新增敏感词并同步至内存缓存', uniqueID: 'adm-sw-new-ok' });
    } catch (err) {
      showToast({
        body: err instanceof Error ? err.message : '新增失败',
        uniqueID: 'adm-sw-new-err',
      });
    } finally {
      setSavingWord(false);
    }
  };

  const handleImportWords = async () => {
    const lines = importText
      .split(/[\r\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (lines.length === 0) {
      showToast({ body: '请至少输入 1 个敏感词条（每行一个）', uniqueID: 'adm-sw-imp-val' });
      return;
    }
    setImporting(true);
    try {
      const res = await importAdminSensitiveWords({
        words: lines.slice(0, 5000),
        category: importCategory,
        severity: importSeverity,
        source: 'admin-import',
      });
      setImportOpen(false);
      setImportText('');
      await refreshNow();
      showToast({
        body: `导入完成：新增 ${res.inserted} 词、去重跳过 ${res.skipped} 词，当前缓存 ${res.cache.cachedWordCount.toLocaleString()} 词`,
        uniqueID: 'adm-sw-imp-ok',
      });
    } catch (err) {
      showToast({
        body: err instanceof Error ? err.message : '批量导入失败',
        uniqueID: 'adm-sw-imp-err',
      });
    } finally {
      setImporting(false);
    }
  };

  const handleToggleWord = async (item: SensitiveWordItem) => {
    try {
      await updateAdminSensitiveWord(item.id, { enabled: !item.enabled });
      await refreshNow();
      showToast({
        body: `已${item.enabled ? '停用' : '启用'}词条并更新内存缓存`,
        uniqueID: `adm-sw-tg-${item.id}`,
      });
    } catch (err) {
      showToast({
        body: err instanceof Error ? err.message : '状态切换失败',
        uniqueID: 'adm-sw-tg-err',
      });
    }
  };

  const handleToggleSeverity = async (item: SensitiveWordItem) => {
    const next: SensitiveWordSeverity = item.severity === 'block' ? 'warn' : 'block';
    try {
      await updateAdminSensitiveWord(item.id, { severity: next });
      await refreshNow();
      showToast({
        body: `已将级别切换为${next === 'block' ? '直接拦截' : '仅提示'}`,
        uniqueID: `adm-sw-sev-${item.id}`,
      });
    } catch (err) {
      showToast({
        body: err instanceof Error ? err.message : '级别修改失败',
        uniqueID: 'adm-sw-sev-err',
      });
    }
  };

  const handleDeleteWord = (item: SensitiveWordItem) => {
    confirmDialog.show({
      title: `删除敏感词「${item.word}」？`,
      description: '删除后将同步移出 PostgreSQL 与网关内存 AC 自动机缓存。',
      actionLabel: '确认删除',
      onAction: () => {
        confirmDialog.hide();
        void (async () => {
          try {
            await deleteAdminSensitiveWord(item.id);
            await refreshNow();
            showToast({ body: `已删除敏感词「${item.word}」`, uniqueID: 'adm-sw-del-ok' });
          } catch (err) {
            showToast({
              body: err instanceof Error ? err.message : '删除失败',
              uniqueID: 'adm-sw-del-err',
            });
          }
        })();
      },
    });
  };

  const hasActiveFilters =
    Boolean(filterQuery.trim()) || filterCategory !== 'all' || filterEnabled !== 'all';

  const columns: TableColumn<SensitiveWordItem>[] = [
    {
      key: 'word',
      header: '词条内容',
      width: proportional(1.6, { minWidth: 200 }),
      renderCell: (row) => (
        <VStack gap={0}>
          <HStack gap={1.5} vAlign="center">
            <StatusDot
              variant={row.enabled ? 'success' : 'neutral'}
              label={row.enabled ? '已启用' : '已停用'}
            />
            <Text type="supporting" weight="semibold" maxLines={1}>
              {row.word}
            </Text>
          </HStack>
          {row.note && (
            <Text type="supporting" color="secondary" maxLines={1}>
              {row.note}
            </Text>
          )}
        </VStack>
      ),
    },
    {
      key: 'category',
      header: '分类',
      width: pixel(104),
      renderCell: (row) => {
        const meta = CATEGORY_LABELS[row.category];
        return <Token size="sm" color={meta.color} label={meta.label} />;
      },
    },
    {
      key: 'severity',
      header: '处置级别',
      width: pixel(104),
      renderCell: (row) => (
        <Token
          size="sm"
          color={row.severity === 'block' ? 'red' : 'yellow'}
          label={row.severity === 'block' ? '直接拦截' : '仅警告'}
        />
      ),
    },
    {
      key: 'source',
      header: '词库来源',
      width: proportional(1.2, { minWidth: 150 }),
      renderCell: (row) => (
        <Text type="supporting" color="secondary" maxLines={1}>
          {row.source}
        </Text>
      ),
    },
    {
      key: 'actions',
      header: '操作',
      width: pixel(108),
      align: 'end',
      resizable: false,
      renderCell: (row) => (
        <div className="inkwash-action-cell">
          <IconButton
            size="sm"
            variant="ghost"
            label={row.enabled ? `停用「${row.word}」` : `启用「${row.word}」`}
            tooltip={row.enabled ? '停用词条' : '启用词条'}
            icon={<Icon icon={row.enabled ? NoSymbolIcon : PlayCircleIcon} size="sm" />}
            onClick={() => void handleToggleWord(row)}
          />
          <IconButton
            size="sm"
            variant="ghost"
            label={row.severity === 'block' ? '切换为仅警告' : '切换为直接拦截'}
            tooltip={row.severity === 'block' ? '改为仅警告' : '改为直接拦截'}
            icon={
              <Icon
                icon={row.severity === 'block' ? ExclamationTriangleIcon : ShieldExclamationIcon}
                size="sm"
              />
            }
            onClick={() => void handleToggleSeverity(row)}
          />
          <IconButton
            size="sm"
            variant="ghost"
            label={`删除「${row.word}」`}
            tooltip="删除词条"
            icon={<Icon icon={TrashIcon} size="sm" />}
            onClick={() => handleDeleteWord(row)}
          />
        </div>
      ),
    },
  ];

  return (
    <>
      <AdminTabHeader
        title="敏感词库与缓存"
        description="基于 PostgreSQL 持久化词库与网关内存 Aho-Corasick 自动机，实现毫秒级内容预检与路由拦截。"
      />

      <DataTableFrame
        statusStrip={
          <>
            <div className="inkwash-admin-stat-group">
              <span className="inkwash-admin-stat-item">
                <Text type="supporting" color="secondary">
                  词库
                </Text>
                <Text type="supporting" weight="semibold">
                  {stats
                    ? `${stats.enabledWords.toLocaleString()} / ${stats.totalWords.toLocaleString()}`
                    : '…'}
                </Text>
              </span>
              <span className="inkwash-admin-stat-item">
                <Text type="supporting" color="secondary">
                  AC 缓存
                </Text>
                <Text type="supporting" weight="semibold">
                  {stats
                    ? `${stats.cache.cachedWordCount.toLocaleString()} 词 (v${stats.cache.version})`
                    : '…'}
                </Text>
                {stats?.cache.loadedAt && (
                  <Text type="supporting" color="secondary">
                    · {formatTime(stats.cache.loadedAt, '未加载')}
                  </Text>
                )}
              </span>
              <span className="inkwash-admin-stat-item">
                <StatusDot
                  variant={effectivePolicy?.enabled ? 'success' : 'neutral'}
                  label={effectivePolicy?.enabled ? '门禁已开启' : '门禁已关闭'}
                />
                <Text type="supporting" weight="semibold">
                  {effectivePolicy
                    ? effectivePolicy.enabled
                      ? effectivePolicy.action === 'block'
                        ? '严格拦截'
                        : '仅检测提示'
                      : '门禁已关闭'
                    : '…'}
                </Text>
              </span>
            </div>

            <HStack gap={1.5} vAlign="center" wrap="wrap">
              <Button
                size="sm"
                variant="ghost"
                label={reloadingCache ? '刷新中…' : '刷新缓存'}
                icon={<Icon icon={ArrowPathIcon} size="sm" />}
                isLoading={reloadingCache}
                isDisabled={reloadingCache}
                onClick={() => void handleReloadCache()}
              />
              <Button
                size="sm"
                variant="secondary"
                label="拦截策略"
                icon={<Icon icon={AdjustmentsHorizontalIcon} size="sm" />}
                onClick={() => setPolicyOpen(true)}
              />
              <Button
                size="sm"
                variant="secondary"
                label="命中测试"
                icon={<Icon icon={BeakerIcon} size="sm" />}
                onClick={() => setTestOpen(true)}
              />
              <Button
                size="sm"
                variant="secondary"
                label="批量导入"
                onClick={() => setImportOpen(true)}
              />
              <Button
                size="sm"
                variant="primary"
                label="新增词条"
                icon={<Icon icon={PlusIcon} size="sm" />}
                onClick={() => setCreateOpen(true)}
              />
            </HStack>
          </>
        }
        toolbar={
          <>
            <HStack gap={2} vAlign="center" wrap="wrap">
              <TextInput
                size="sm"
                type="search"
                label="搜索敏感词"
                isLabelHidden
                startIcon="search"
                hasClear
                placeholder="搜索敏感词或备注…"
                value={filterQuery}
                onChange={(v) => {
                  setFilterQuery(v);
                  setPage(1);
                }}
                onEnter={() => void refreshNow()}
                width={210}
              />
              <Selector
                size="sm"
                label="按分类筛选"
                isLabelHidden
                width={136}
                value={filterCategory}
                options={[
                  { value: 'all', label: '全部分类' },
                  { value: 'violence', label: '暴恐违禁' },
                  { value: 'politics', label: '涉政敏感' },
                  { value: 'porn', label: '低俗色情' },
                  { value: 'ads', label: '广告引流' },
                  { value: 'general', label: '通用违规' },
                  { value: 'custom', label: '自定义' },
                ]}
                onChange={(v) => {
                  setFilterCategory(String(v ?? 'all'));
                  setPage(1);
                }}
              />
              <Selector
                size="sm"
                label="按状态筛选"
                isLabelHidden
                width={116}
                value={filterEnabled}
                options={[
                  { value: 'all', label: '全部状态' },
                  { value: 'true', label: '已启用' },
                  { value: 'false', label: '已停用' },
                ]}
                onChange={(v) => {
                  setFilterEnabled(v as 'all' | 'true' | 'false');
                  setPage(1);
                }}
              />
              <Button
                size="sm"
                label="查询"
                variant="secondary"
                onClick={() => void refreshNow()}
              />
              {hasActiveFilters && (
                <Button size="sm" label="重置" variant="ghost" onClick={handleResetFilters} />
              )}
            </HStack>

            {stats && stats.byCategory.length > 0 && (
              <HStack gap={1} vAlign="center" wrap="wrap">
                {stats.byCategory.slice(0, 6).map((c) => {
                  const meta = CATEGORY_LABELS[c.category as SensitiveWordCategory] ?? {
                    label: c.category,
                    color: 'gray',
                  };
                  return (
                    <Token
                      key={c.category}
                      size="sm"
                      color={meta.color}
                      label={`${meta.label} ${c.enabled.toLocaleString()}`}
                    />
                  );
                })}
              </HStack>
            )}
          </>
        }
        footerSummary={`共 ${total.toLocaleString()} 条敏感词`}
        pagination={{
          page,
          pageSize,
          totalItems: total,
          pageSizeOptions: [20, 30, 50, 100],
          onPageChange: setPage,
          onPageSizeChange: setPageSize,
        }}
        overlays={
          <>
            {policyOpen && effectivePolicy && (
              <SensitiveWordPolicyDialog
                policy={effectivePolicy}
                saving={savingPolicy}
                onUpdateField={(key, val) => setPolicyDraft({ ...effectivePolicy, [key]: val })}
                onClose={() => {
                  setPolicyOpen(false);
                  setPolicyDraft(null);
                }}
                onSave={() => void handleSavePolicy()}
              />
            )}
            {testOpen && (
              <SensitiveWordTestDialog
                text={testText}
                testing={testingText}
                result={testResult}
                onTextChange={setTestText}
                onRun={() => void handleRunTest()}
                onClose={() => setTestOpen(false)}
              />
            )}
            {createOpen && (
              <SensitiveWordCreateDialog
                word={newWord}
                category={newCategory}
                severity={newSeverity}
                note={newNote}
                saving={savingWord}
                onWordChange={setNewWord}
                onCategoryChange={setNewCategory}
                onSeverityChange={setNewSeverity}
                onNoteChange={setNewNote}
                onSave={() => void handleCreateWord()}
                onClose={() => setCreateOpen(false)}
              />
            )}
            {importOpen && (
              <SensitiveWordImportDialog
                text={importText}
                category={importCategory}
                severity={importSeverity}
                importing={importing}
                onTextChange={setImportText}
                onCategoryChange={setImportCategory}
                onSeverityChange={setImportSeverity}
                onImport={() => void handleImportWords()}
                onClose={() => setImportOpen(false)}
              />
            )}
            {confirmDialog.element}
          </>
        }
      >
        <Table
          data={words}
          columns={columns}
          idKey="id"
          density="compact"
          dividers="rows"
          hasHover
          emptyState={
            <EmptyState
              title={hasActiveFilters ? '没有匹配的敏感词' : '敏感词库为空'}
              description={
                hasActiveFilters
                  ? '可调整搜索关键词或分类筛选。'
                  : '可通过「新增词条」或「批量导入」填充词库。'
              }
              actions={
                hasActiveFilters ? (
                  <Button
                    label="重置筛选"
                    variant="secondary"
                    size="sm"
                    onClick={handleResetFilters}
                  />
                ) : undefined
              }
              isCompact
            />
          }
        />
      </DataTableFrame>
    </>
  );
}

export default SensitiveWordsTab;
