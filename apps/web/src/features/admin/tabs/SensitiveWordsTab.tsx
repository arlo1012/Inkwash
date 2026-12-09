import { useState } from 'react';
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
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Selector } from '@astryxdesign/core/Selector';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { pixel, proportional, type TableColumn } from '@astryxdesign/core/Table';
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
import { PagedTableView, usePagedTable, useToastAction } from '../../../components/PagedTableView';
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
import { useDebouncedValue } from '../../../shared/async';
import { formatTime } from '../../../shared/format';
import { invalidateSwrCache } from '../../../shared/swrCache';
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

const CATEGORY_OPTIONS = [
  { value: 'all', label: '全部分类' },
  ...(Object.keys(CATEGORY_LABELS) as SensitiveWordCategory[]).map((k) => ({
    value: k,
    label: CATEGORY_LABELS[k].label,
  })),
];

export function SensitiveWordsTab() {
  const showToast = useToast();
  const runAction = useToastAction();
  const confirmDialog = useImperativeAlertDialog();
  const refreshToken = useAdminRefreshToken();

  const [filterQuery, setFilterQuery] = useState('');
  const [filterCategory, setFilterCategory] = useState('all');
  const [filterEnabled, setFilterEnabled] = useState<'all' | 'true' | 'false'>('all');

  const [policyOpen, setPolicyOpen] = useState(false);
  const [policyDraft, setPolicyDraft] = useState<SensitiveWordPolicy | null>(null);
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

  const trimmedQuery = useDebouncedValue(filterQuery, 300).trim();
  const table = usePagedTable<
    SensitiveWordItem,
    { items: SensitiveWordItem[]; total: number; stats: SensitiveWordStats; policy: SensitiveWordPolicy }
  >({
    cacheKeyPrefix: 'admin:sensitive-words',
    filterKey: `${trimmedQuery}:${filterCategory}:${filterEnabled}`,
    defaultPageSize: 30,
    deps: [refreshToken],
    errorMessage: '加载敏感词库失败',
    errorToastId: 'adm-sw-err',
    fetcher: ({ limit, offset, signal }) =>
      fetchAdminSensitiveWords({
        query: trimmedQuery || undefined,
        category: filterCategory,
        enabled: filterEnabled,
        limit,
        offset,
        signal,
      }),
  });

  const stats = table.rawData?.stats ?? null;
  const effectivePolicy = policyDraft ?? table.rawData?.policy ?? null;
  const refreshNow = () => {
    invalidateSwrCache('admin:sensitive-words:');
    return table.reload();
  };

  const handleResetFilters = () => {
    setFilterQuery('');
    setFilterCategory('all');
    setFilterEnabled('all');
    table.setPage(1);
  };

  const handleSavePolicy = () => {
    if (!effectivePolicy) return;
    void runAction(
      async () => {
        await updateAdminSensitiveWordPolicy(effectivePolicy);
        setPolicyDraft(null);
        setPolicyOpen(false);
        await refreshNow();
      },
      { id: 'adm-sw-pol', setBusy: setSavingPolicy, ok: '敏感词检测策略已保存并刷新内存缓存', err: '保存敏感词策略失败' },
    );
  };

  const handleReloadCache = () =>
    void runAction(
      async () => {
        const res = await reloadAdminSensitiveWords();
        await refreshNow();
        return res;
      },
      {
        id: 'adm-sw-reload',
        setBusy: setReloadingCache,
        ok: (res) => `内存敏感词库已重建：${res.cache.cachedWordCount.toLocaleString()} 词 (v${res.cache.version})`,
        err: '刷新缓存失败',
      },
    );

  const handleRunTest = () => {
    if (!testText.trim()) return showToast({ body: '请输入待测文本内容', uniqueID: 'adm-sw-test-empty' });
    void runAction(async () => setTestResult(await testAdminSensitiveWords(testText)), {
      id: 'adm-sw-test',
      setBusy: setTestingText,
      err: '敏感词命中测试失败',
    });
  };

  const handleCreateWord = () => {
    if (!newWord.trim()) return showToast({ body: '请输入敏感词词条', uniqueID: 'adm-sw-new-val' });
    void runAction(
      async () => {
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
      },
      { id: 'adm-sw-new', setBusy: setSavingWord, ok: '已新增敏感词并同步至内存缓存', err: '新增失败' },
    );
  };

  const handleImportWords = () => {
    const lines = importText.split(/[\r\n]+/).map((s) => s.trim()).filter(Boolean);
    if (!lines.length) return showToast({ body: '请至少输入 1 个敏感词条（每行一个）', uniqueID: 'adm-sw-imp-val' });
    void runAction(
      async () => {
        const res = await importAdminSensitiveWords({
          words: lines.slice(0, 5000),
          category: importCategory,
          severity: importSeverity,
          source: 'admin-import',
        });
        setImportOpen(false);
        setImportText('');
        await refreshNow();
        return res;
      },
      {
        id: 'adm-sw-imp',
        setBusy: setImporting,
        ok: (res) => `导入完成：新增 ${res.inserted} 词、去重跳过 ${res.skipped} 词，当前缓存 ${res.cache.cachedWordCount.toLocaleString()} 词`,
        err: '批量导入失败',
      },
    );
  };

  const handleDeleteWord = (item: SensitiveWordItem) =>
    confirmDialog.show({
      title: `删除敏感词「${item.word}」？`,
      description: '删除后将同步移出 PostgreSQL 与网关内存 AC 自动机缓存。',
      actionLabel: '确认删除',
      onAction: () => {
        confirmDialog.hide();
        void runAction(
          async () => {
            await deleteAdminSensitiveWord(item.id);
            await refreshNow();
          },
          { id: 'adm-sw-del', ok: `已删除敏感词「${item.word}」`, err: '删除失败' },
        );
      },
    });

  const hasActiveFilters = Boolean(filterQuery.trim()) || filterCategory !== 'all' || filterEnabled !== 'all';

  const columns: TableColumn<SensitiveWordItem>[] = [
    {
      key: 'word',
      header: '词条内容',
      width: proportional(1.6, { minWidth: 200 }),
      renderCell: (row) => (
        <VStack gap={0}>
          <HStack gap={1.5} vAlign="center">
            <StatusDot variant={row.enabled ? 'success' : 'neutral'} label={row.enabled ? '已启用' : '已停用'} />
            <Text type="supporting" weight="semibold" maxLines={1}>{row.word}</Text>
          </HStack>
          {row.note && <Text type="supporting" color="secondary" maxLines={1}>{row.note}</Text>}
        </VStack>
      ),
    },
    {
      key: 'category',
      header: '分类',
      width: pixel(104),
      renderCell: (row) => <Token size="sm" color={CATEGORY_LABELS[row.category].color} label={CATEGORY_LABELS[row.category].label} />,
    },
    {
      key: 'severity',
      header: '处置级别',
      width: pixel(104),
      renderCell: (row) => (
        <Token size="sm" color={row.severity === 'block' ? 'red' : 'yellow'} label={row.severity === 'block' ? '直接拦截' : '仅警告'} />
      ),
    },
    {
      key: 'source',
      header: '词库来源',
      width: proportional(1.2, { minWidth: 150 }),
      renderCell: (row) => <Text type="supporting" color="secondary" maxLines={1}>{row.source}</Text>,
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
            onClick={() =>
              void runAction(
                async () => { await updateAdminSensitiveWord(row.id, { enabled: !row.enabled }); await refreshNow(); },
                { id: `adm-sw-tg-${row.id}`, ok: `已${row.enabled ? '停用' : '启用'}词条并更新内存缓存`, err: '状态切换失败' },
              )
            }
          />
          <IconButton
            size="sm"
            variant="ghost"
            label={row.severity === 'block' ? '切换为仅警告' : '切换为直接拦截'}
            tooltip={row.severity === 'block' ? '改为仅警告' : '改为直接拦截'}
            icon={<Icon icon={row.severity === 'block' ? ExclamationTriangleIcon : ShieldExclamationIcon} size="sm" />}
            onClick={() => {
              const next: SensitiveWordSeverity = row.severity === 'block' ? 'warn' : 'block';
              void runAction(
                async () => { await updateAdminSensitiveWord(row.id, { severity: next }); await refreshNow(); },
                { id: `adm-sw-sev-${row.id}`, ok: `已将级别切换为${next === 'block' ? '直接拦截' : '仅提示'}`, err: '级别修改失败' },
              );
            }}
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
      <PagedTableView
        items={table.items}
        total={table.total}
        columns={columns}
        idKey="id"
        page={table.page}
        pageSize={table.pageSize}
        onPageChange={table.setPage}
        onPageSizeChange={table.setPageSize}
        isInitialLoading={table.isInitialLoading}
        footerSummary={`共 ${table.total.toLocaleString()} 条敏感词`}
        emptyTitle={hasActiveFilters ? '没有匹配的敏感词' : '敏感词库为空'}
        emptyDescription={hasActiveFilters ? '可调整搜索关键词或分类筛选。' : '可通过「新增词条」或「批量导入」填充词库。'}
        emptyActions={hasActiveFilters ? <Button label="重置筛选" variant="secondary" size="sm" onClick={handleResetFilters} /> : undefined}
        statusStrip={
          <>
            <div className="inkwash-admin-stat-group">
              <span className="inkwash-admin-stat-item">
                <Text type="supporting" color="secondary">词库</Text>
                <Text type="supporting" weight="semibold">
                  {stats ? `${stats.enabledWords.toLocaleString()} / ${stats.totalWords.toLocaleString()}` : '…'}
                </Text>
              </span>
              <span className="inkwash-admin-stat-item">
                <Text type="supporting" color="secondary">AC 缓存</Text>
                <Text type="supporting" weight="semibold">
                  {stats ? `${stats.cache.cachedWordCount.toLocaleString()} 词 (v${stats.cache.version})` : '…'}
                </Text>
                {stats?.cache.loadedAt && (
                  <Text type="supporting" color="secondary">· {formatTime(stats.cache.loadedAt, '未加载')}</Text>
                )}
              </span>
              <span className="inkwash-admin-stat-item">
                <StatusDot variant={effectivePolicy?.enabled ? 'success' : 'neutral'} label={effectivePolicy?.enabled ? '门禁已开启' : '门禁已关闭'} />
                <Text type="supporting" weight="semibold">
                  {effectivePolicy ? (effectivePolicy.enabled ? (effectivePolicy.action === 'block' ? '严格拦截' : '仅检测提示') : '门禁已关闭') : '…'}
                </Text>
              </span>
            </div>
            <HStack gap={1.5} vAlign="center" wrap="wrap">
              <Button size="sm" variant="ghost" label={reloadingCache ? '刷新中…' : '刷新缓存'} icon={<Icon icon={ArrowPathIcon} size="sm" />} isLoading={reloadingCache} isDisabled={reloadingCache} onClick={handleReloadCache} />
              <Button size="sm" variant="secondary" label="拦截策略" icon={<Icon icon={AdjustmentsHorizontalIcon} size="sm" />} onClick={() => setPolicyOpen(true)} />
              <Button size="sm" variant="secondary" label="命中测试" icon={<Icon icon={BeakerIcon} size="sm" />} onClick={() => setTestOpen(true)} />
              <Button size="sm" variant="secondary" label="批量导入" onClick={() => setImportOpen(true)} />
              <Button size="sm" variant="primary" label="新增词条" icon={<Icon icon={PlusIcon} size="sm" />} onClick={() => setCreateOpen(true)} />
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
                onChange={(v) => { setFilterQuery(v); table.setPage(1); }}
                onEnter={() => void refreshNow()}
                width={210}
              />
              <Selector
                size="sm"
                label="按分类筛选"
                isLabelHidden
                width={136}
                value={filterCategory}
                options={CATEGORY_OPTIONS}
                onChange={(v) => { setFilterCategory(String(v ?? 'all')); table.setPage(1); }}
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
                onChange={(v) => { setFilterEnabled(v as 'all' | 'true' | 'false'); table.setPage(1); }}
              />
              <Button size="sm" label="查询" variant="secondary" onClick={() => void refreshNow()} />
              {hasActiveFilters && <Button size="sm" label="重置" variant="ghost" onClick={handleResetFilters} />}
            </HStack>
            {stats && stats.byCategory.length > 0 && (
              <HStack gap={1} vAlign="center" wrap="wrap">
                {stats.byCategory.slice(0, 6).map((c) => {
                  const meta = CATEGORY_LABELS[c.category as SensitiveWordCategory] ?? { label: c.category, color: 'gray' as const };
                  return <Token key={c.category} size="sm" color={meta.color} label={`${meta.label} ${c.enabled.toLocaleString()}`} />;
                })}
              </HStack>
            )}
          </>
        }
        overlays={
          <>
            {policyOpen && effectivePolicy && (
              <SensitiveWordPolicyDialog
                policy={effectivePolicy}
                saving={savingPolicy}
                onUpdateField={(key, val) => setPolicyDraft({ ...effectivePolicy, [key]: val })}
                onClose={() => { setPolicyOpen(false); setPolicyDraft(null); }}
                onSave={handleSavePolicy}
              />
            )}
            {testOpen && (
              <SensitiveWordTestDialog
                text={testText}
                testing={testingText}
                result={testResult}
                onTextChange={setTestText}
                onRun={handleRunTest}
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
                onSave={handleCreateWord}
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
                onImport={handleImportWords}
                onClose={() => setImportOpen(false)}
              />
            )}
            {confirmDialog.element}
          </>
        }
      />
    </>
  );
}

export default SensitiveWordsTab;
