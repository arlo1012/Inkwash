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
import { Dialog } from '@astryxdesign/core/Dialog';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Grid } from '@astryxdesign/core/Grid';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Pagination } from '@astryxdesign/core/Pagination';
import { Selector } from '@astryxdesign/core/Selector';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Switch } from '@astryxdesign/core/Switch';
import { pixel, proportional, Table, type TableColumn } from '@astryxdesign/core/Table';
import { Heading, Text } from '@astryxdesign/core/Text';
import { TextArea } from '@astryxdesign/core/TextArea';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useToast } from '@astryxdesign/core/Toast';
import { Token, type TokenColor } from '@astryxdesign/core/Token';
import type {
  SensitiveWordAction,
  SensitiveWordCategory,
  SensitiveWordCheckResult,
  SensitiveWordItem,
  SensitiveWordPolicy,
  SensitiveWordSeverity,
  SensitiveWordStats,
} from '@inkwash/core';
import {
  createAdminSensitiveWord,
  deleteAdminSensitiveWord,
  importAdminSensitiveWords,
  reloadAdminSensitiveWords,
  testAdminSensitiveWords,
  updateAdminSensitiveWord,
  updateAdminSensitiveWordPolicy,
} from '../../infra/api/gateway';

const CATEGORY_LABELS: Record<SensitiveWordCategory, { label: string; color: TokenColor }> = {
  violence: { label: '暴恐违禁', color: 'red' },
  politics: { label: '涉政敏感', color: 'orange' },
  porn: { label: '低俗色情', color: 'purple' },
  ads: { label: '广告引流', color: 'yellow' },
  general: { label: '通用违规', color: 'gray' },
  custom: { label: '自定义', color: 'blue' },
};

const CATEGORY_OPTIONS = [
  { value: 'custom', label: '自定义 (custom)' },
  { value: 'general', label: '通用违规 (general)' },
  { value: 'politics', label: '涉政敏感 (politics)' },
  { value: 'violence', label: '暴恐违禁 (violence)' },
  { value: 'porn', label: '低俗色情 (porn)' },
  { value: 'ads', label: '广告引流 (ads)' },
];

function formatTime(iso: string | null): string {
  if (!iso) return '未加载';
  try {
    return new Date(iso).toLocaleString('zh-CN', { hour12: false });
  } catch {
    return iso;
  }
}

export interface SensitiveWordsSectionProps {
  words: SensitiveWordItem[];
  total: number;
  stats: SensitiveWordStats | null;
  policy: SensitiveWordPolicy | null;
  page: number;
  pageSize: number;
  filterQuery: string;
  filterCategory: string;
  filterEnabled: 'all' | 'true' | 'false';
  onFilterQueryChange: (v: string) => void;
  onFilterCategoryChange: (v: string) => void;
  onFilterEnabledChange: (v: 'all' | 'true' | 'false') => void;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
  onRefresh: () => Promise<void>;
  onResetFilters: () => void;
}

export function SensitiveWordsSection({
  words,
  total,
  stats,
  policy,
  page,
  pageSize,
  filterQuery,
  filterCategory,
  filterEnabled,
  onFilterQueryChange,
  onFilterCategoryChange,
  onFilterEnabledChange,
  onPageChange,
  onPageSizeChange,
  onRefresh,
  onResetFilters,
}: SensitiveWordsSectionProps) {
  const showToast = useToast();
  const confirmDialog = useImperativeAlertDialog();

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

  const updatePolicyField = <K extends keyof SensitiveWordPolicy>(
    key: K,
    val: SensitiveWordPolicy[K],
  ) => {
    if (!effectivePolicy) return;
    setPolicyDraft({ ...effectivePolicy, [key]: val });
  };

  const handleSavePolicy = async () => {
    if (!effectivePolicy) return;
    setSavingPolicy(true);
    try {
      await updateAdminSensitiveWordPolicy(effectivePolicy);
      setPolicyDraft(null);
      setPolicyOpen(false);
      await onRefresh();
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
      await onRefresh();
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
      await onRefresh();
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
      await onRefresh();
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
      await onRefresh();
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
      await onRefresh();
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
            await onRefresh();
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
    <div className="inkwash-admin-pane">
      {/* Compact KPI + Policy/Test Strip */}
      <div className="inkwash-admin-status-strip">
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
                · {formatTime(stats.cache.loadedAt)}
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
      </div>

      {/* Filter Toolbar */}
      <div className="inkwash-admin-toolbar">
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
            onChange={onFilterQueryChange}
            onEnter={() => void onRefresh()}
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
            onChange={(v) => onFilterCategoryChange(String(v ?? 'all'))}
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
            onChange={(v) => onFilterEnabledChange(v as 'all' | 'true' | 'false')}
          />
          <Button size="sm" label="查询" variant="secondary" onClick={() => void onRefresh()} />
          {hasActiveFilters && (
            <Button size="sm" label="重置" variant="ghost" onClick={onResetFilters} />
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
      </div>

      {/* Scrollable Table + Pinned Pagination */}
      <div className="inkwash-admin-table-frame">
        <div className="inkwash-admin-table-scroll">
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
                      onClick={onResetFilters}
                    />
                  ) : undefined
                }
                isCompact
              />
            }
          />
        </div>
        <div className="inkwash-admin-pagination-bar">
          <Text type="supporting" color="secondary">
            共 {total.toLocaleString()} 条敏感词
          </Text>
          <Pagination
            size="sm"
            variant="pages"
            page={page}
            totalItems={total}
            pageSize={pageSize}
            pageSizeOptions={[20, 30, 50, 100]}
            onChange={onPageChange}
            onPageSizeChange={(size) => {
              onPageSizeChange(size);
              onPageChange(1);
            }}
          />
        </div>
      </div>

      {policyOpen && effectivePolicy && (
        <Dialog
          isOpen
          onOpenChange={(open) => {
            if (!open) {
              setPolicyOpen(false);
              setPolicyDraft(null);
            }
          }}
          purpose="form"
          width={520}
          padding={5}
        >
          <VStack gap={4}>
            <VStack gap={0.5}>
              <Heading level={4}>敏感词拦截策略</Heading>
              <Text type="supporting" color="secondary">
                请求在命中拦截规则时将于路由前直接返回 422，不调用上游且不扣除用户积分。
              </Text>
            </VStack>

            <Grid columns={2} gap={3}>
              <Switch
                label="启用敏感词过滤总开关"
                value={effectivePolicy.enabled}
                onChange={(v) => updatePolicyField('enabled', v)}
              />
              <Switch
                label="忽略字间空格/零宽字符"
                value={effectivePolicy.ignoreSpaces}
                onChange={(v) => updatePolicyField('ignoreSpaces', v)}
              />
              <Switch
                label="拦截全文检测 (/scan)"
                value={effectivePolicy.enforceOnScan}
                onChange={(v) => updatePolicyField('enforceOnScan', v)}
              />
              <Switch
                label="拦截精修与整章改写"
                value={effectivePolicy.enforceOnRewrite}
                onChange={(v) => updatePolicyField('enforceOnRewrite', v)}
              />
            </Grid>

            <Selector
              label="默认命中处理动作"
              value={effectivePolicy.action}
              options={[
                { value: 'block', label: 'block — 命中阻断级词条直接拒绝调用' },
                { value: 'warn', label: 'warn — 仅检测接口提示，不阻断正常请求' },
              ]}
              onChange={(v) => updatePolicyField('action', v as SensitiveWordAction)}
            />

            <HStack hAlign="end" gap={2}>
              <Button
                label="取消"
                variant="secondary"
                onClick={() => {
                  setPolicyOpen(false);
                  setPolicyDraft(null);
                }}
              />
              <Button
                label={savingPolicy ? '保存中…' : '保存策略'}
                variant="primary"
                isLoading={savingPolicy}
                isDisabled={savingPolicy}
                onClick={() => void handleSavePolicy()}
              />
            </HStack>
          </VStack>
        </Dialog>
      )}

      {testOpen && (
        <Dialog
          isOpen
          onOpenChange={(open) => {
            if (!open) setTestOpen(false);
          }}
          purpose="form"
          width={520}
          padding={5}
        >
          <VStack gap={4}>
            <VStack gap={0.5}>
              <Heading level={4}>内存缓存实时命中测试</Heading>
              <Text type="supporting" color="secondary">
                直接走网关内存 Aho-Corasick 自动机毫秒级匹配，不消耗积分、不触碰推理节点。
              </Text>
            </VStack>

            <TextArea
              label="待测试文稿片段"
              isLabelHidden
              rows={5}
              placeholder="输入任意文稿片段，检验当前内存敏感词库命中情况…"
              value={testText}
              onChange={setTestText}
            />

            {testResult && (
              <VStack gap={2}>
                <HStack gap={2} vAlign="center" wrap="wrap">
                  <StatusDot
                    variant={testResult.hasMatches ? 'warning' : 'success'}
                    label={testResult.hasMatches ? '命中' : '通过'}
                  />
                  <Text type="supporting">
                    {testResult.hasMatches
                      ? `共命中 ${testResult.totalHits} 处（${testResult.blocked ? '将触发拦截' : '仅提醒'}）`
                      : '未命中任何敏感词'}
                    {' · '}检索词库 {testResult.cacheWordCount.toLocaleString()} 词 · 耗时{' '}
                    {testResult.elapsedMs} ms
                  </Text>
                </HStack>
                {testResult.matches.length > 0 && (
                  <HStack gap={1.5} wrap="wrap">
                    {testResult.matches.map((m) => (
                      <Token
                        key={`${m.category}-${m.word}`}
                        size="sm"
                        color={m.severity === 'block' ? 'red' : 'yellow'}
                        label={`${m.word} (${m.count}次)`}
                      />
                    ))}
                  </HStack>
                )}
              </VStack>
            )}

            <HStack hAlign="end" gap={2}>
              <Button label="关闭" variant="secondary" onClick={() => setTestOpen(false)} />
              <Button
                label={testingText ? '检测中…' : '执行测试'}
                variant="primary"
                isLoading={testingText}
                isDisabled={testingText}
                onClick={() => void handleRunTest()}
              />
            </HStack>
          </VStack>
        </Dialog>
      )}

      {createOpen && (
        <Dialog
          isOpen
          onOpenChange={(open) => {
            if (!open) setCreateOpen(false);
          }}
          purpose="form"
          width={460}
          padding={5}
        >
          <VStack gap={4}>
            <Heading level={4}>新增敏感词条目</Heading>
            <TextInput label="敏感词（至少 2 个字符）" value={newWord} onChange={setNewWord} />
            <Grid columns={2} gap={3}>
              <Selector
                label="所属分类"
                value={newCategory}
                options={CATEGORY_OPTIONS}
                onChange={(v) => setNewCategory(v as SensitiveWordCategory)}
              />
              <Selector
                label="处置级别"
                value={newSeverity}
                options={[
                  { value: 'block', label: 'block — 直接拦截' },
                  { value: 'warn', label: 'warn — 仅告警提示' },
                ]}
                onChange={(v) => setNewSeverity(v as SensitiveWordSeverity)}
              />
            </Grid>
            <TextInput label="备注说明（可选）" value={newNote} onChange={setNewNote} />
            <HStack hAlign="end" gap={2}>
              <Button label="取消" variant="secondary" onClick={() => setCreateOpen(false)} />
              <Button
                label={savingWord ? '保存中…' : '保存'}
                variant="primary"
                isLoading={savingWord}
                isDisabled={savingWord}
                onClick={() => void handleCreateWord()}
              />
            </HStack>
          </VStack>
        </Dialog>
      )}

      {importOpen && (
        <Dialog
          isOpen
          onOpenChange={(open) => {
            if (!open) setImportOpen(false);
          }}
          purpose="form"
          width={520}
          padding={5}
        >
          <VStack gap={4}>
            <Heading level={4}>批量导入敏感词</Heading>
            <Grid columns={2} gap={3}>
              <Selector
                label="统一分类"
                value={importCategory}
                options={CATEGORY_OPTIONS}
                onChange={(v) => setImportCategory(v as SensitiveWordCategory)}
              />
              <Selector
                label="统一级别"
                value={importSeverity}
                options={[
                  { value: 'block', label: 'block — 直接拦截' },
                  { value: 'warn', label: 'warn — 仅告警提示' },
                ]}
                onChange={(v) => setImportSeverity(v as SensitiveWordSeverity)}
              />
            </Grid>
            <TextArea
              label="词条列表（每行一个，单次最多 5000 条，自动去重）"
              rows={8}
              placeholder="每行填写一个敏感词…"
              value={importText}
              onChange={setImportText}
            />
            <HStack hAlign="end" gap={2}>
              <Button label="取消" variant="secondary" onClick={() => setImportOpen(false)} />
              <Button
                label={importing ? '导入中…' : '开始导入'}
                variant="primary"
                isLoading={importing}
                isDisabled={importing}
                onClick={() => void handleImportWords()}
              />
            </HStack>
          </VStack>
        </Dialog>
      )}

      {confirmDialog.element}
    </div>
  );
}
