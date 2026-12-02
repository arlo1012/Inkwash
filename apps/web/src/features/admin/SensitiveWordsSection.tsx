import { useState } from 'react';
import { PlusIcon, ArrowPathIcon } from '@heroicons/react/24/outline';
import { useImperativeAlertDialog } from '@astryxdesign/core/AlertDialog';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Dialog } from '@astryxdesign/core/Dialog';
import { Divider } from '@astryxdesign/core/Divider';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Grid } from '@astryxdesign/core/Grid';
import { Icon } from '@astryxdesign/core/Icon';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Selector } from '@astryxdesign/core/Selector';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Switch } from '@astryxdesign/core/Switch';
import {
  pixel,
  proportional,
  Table,
  useTablePagination,
  type TableColumn,
} from '@astryxdesign/core/Table';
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

  const [policyDraft, setPolicyDraft] = useState<SensitiveWordPolicy | null>(null);
  const effectivePolicy = policyDraft ?? policy;
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [reloadingCache, setReloadingCache] = useState(false);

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

  const pagination = useTablePagination<SensitiveWordItem>({
    page,
    onPageChange,
    totalItems: total,
    pageSize,
    onPageSizeChange: (size) => {
      onPageSizeChange(size);
      onPageChange(1);
    },
    pageSizeOptions: [20, 50, 100],
    variant: 'pages',
    position: 'below',
    align: 'end',
    label: '敏感词列表分页',
  });

  const hasActiveFilters =
    Boolean(filterQuery.trim()) || filterCategory !== 'all' || filterEnabled !== 'all';

  const columns: TableColumn<SensitiveWordItem>[] = [
    {
      key: 'word',
      header: '词条内容',
      width: proportional(1.5, { minWidth: 200 }),
      renderCell: (row) => (
        <VStack gap={0.5}>
          <HStack gap={1.5} vAlign="center">
            <StatusDot
              variant={row.enabled ? 'success' : 'neutral'}
              label={row.enabled ? '已启用' : '已停用'}
            />
            <Text type="body" weight="semibold" maxLines={1}>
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
      width: pixel(116),
      renderCell: (row) => {
        const meta = CATEGORY_LABELS[row.category];
        return <Token size="sm" color={meta.color} label={meta.label} />;
      },
    },
    {
      key: 'severity',
      header: '处置级别',
      width: pixel(116),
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
      width: proportional(1.3, { minWidth: 180 }),
      renderCell: (row) => (
        <Text type="supporting" color="secondary" maxLines={1}>
          {row.source}
        </Text>
      ),
    },
    {
      key: 'actions',
      header: '操作',
      width: pixel(210),
      align: 'end',
      renderCell: (row) => (
        <HStack gap={1.5} hAlign="end" vAlign="center" wrap="nowrap">
          <Button
            label={row.enabled ? '停用' : '启用'}
            size="sm"
            variant="secondary"
            onClick={() => void handleToggleWord(row)}
          />
          <Button
            label={row.severity === 'block' ? '改警告' : '改拦截'}
            size="sm"
            variant="ghost"
            onClick={() => void handleToggleSeverity(row)}
          />
          <Button label="删除" size="sm" variant="ghost" onClick={() => handleDeleteWord(row)} />
        </HStack>
      ),
    },
  ];

  return (
    <VStack gap={5}>
      <Grid columns={{ minWidth: 230, max: 4, repeat: 'fit' }} gap={4}>
        <Card>
          <VStack gap={2}>
            <Text type="supporting" color="secondary">
              数据库敏感词总数
            </Text>
            {stats ? (
              <>
                <Heading level={2} accessibilityLevel={3}>
                  {stats.totalWords.toLocaleString()}
                </Heading>
                <Text type="supporting" color="secondary">
                  已启用 {stats.enabledWords.toLocaleString()} 条
                </Text>
              </>
            ) : (
              <>
                <Skeleton height={32} width="50%" />
                <Skeleton height={16} width="70%" />
              </>
            )}
          </VStack>
        </Card>

        <Card>
          <VStack gap={2}>
            <HStack hAlign="between" vAlign="center" gap={2}>
              <Text type="supporting" color="secondary">
                AC 自动机内存缓存
              </Text>
              <Button
                label={reloadingCache ? '刷新中…' : '强制刷新'}
                size="sm"
                variant="secondary"
                icon={<Icon icon={ArrowPathIcon} size="sm" />}
                isLoading={reloadingCache}
                isDisabled={reloadingCache}
                onClick={() => void handleReloadCache()}
              />
            </HStack>
            {stats ? (
              <>
                <Heading level={2} accessibilityLevel={3}>
                  {stats.cache.cachedWordCount.toLocaleString()}
                </Heading>
                <Text type="supporting" color="secondary">
                  v{stats.cache.version} · {formatTime(stats.cache.loadedAt)}
                </Text>
              </>
            ) : (
              <>
                <Skeleton height={32} width="50%" />
                <Skeleton height={16} width="80%" />
              </>
            )}
          </VStack>
        </Card>

        <Card>
          <VStack gap={2}>
            <Text type="supporting" color="secondary">
              当前门禁状态
            </Text>
            {effectivePolicy ? (
              <>
                <HStack gap={2} vAlign="center">
                  <StatusDot
                    variant={effectivePolicy.enabled ? 'success' : 'neutral'}
                    label={effectivePolicy.enabled ? '已开启' : '已关闭'}
                  />
                  <Heading level={3}>
                    {effectivePolicy.enabled
                      ? effectivePolicy.action === 'block'
                        ? '严格拦截'
                        : '仅检测提示'
                      : '已关闭'}
                  </Heading>
                </HStack>
                <Text type="supporting" color="secondary">
                  检测{effectivePolicy.enforceOnScan ? '开' : '关'} · 改写
                  {effectivePolicy.enforceOnRewrite ? '开' : '关'} ·{' '}
                  {effectivePolicy.ignoreSpaces ? '抗空格插字' : '精确空格'}
                </Text>
              </>
            ) : (
              <>
                <Skeleton height={32} width="50%" />
                <Skeleton height={16} width="75%" />
              </>
            )}
          </VStack>
        </Card>

        <Card>
          <VStack gap={2}>
            <Text type="supporting" color="secondary">
              分类词库分布
            </Text>
            {stats ? (
              <HStack gap={1.5} wrap="wrap">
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
                {stats.byCategory.length === 0 && (
                  <Text type="supporting" color="secondary">
                    暂未导入词条
                  </Text>
                )}
              </HStack>
            ) : (
              <Skeleton height={48} />
            )}
          </VStack>
        </Card>
      </Grid>

      <Grid columns={{ minWidth: 460, max: 2, repeat: 'fit' }} gap={5}>
        <Card>
          {!effectivePolicy ? (
            <VStack gap={3}>
              <Skeleton height={24} width="40%" />
              <Skeleton height={44} />
              <Skeleton height={44} />
            </VStack>
          ) : (
            <VStack gap={4}>
              <HStack hAlign="between" vAlign="center">
                <VStack gap={0.5}>
                  <Heading level={4} accessibilityLevel={2}>
                    敏感词拦截策略
                  </Heading>
                  <Text type="supporting" color="secondary">
                    请求在命中拦截规则时将于路由前直接返回 422，不调用上游且不扣除用户积分。
                  </Text>
                </VStack>
                <Button
                  label={savingPolicy ? '保存中…' : '保存策略'}
                  size="sm"
                  variant="primary"
                  isLoading={savingPolicy}
                  isDisabled={savingPolicy}
                  onClick={() => void handleSavePolicy()}
                />
              </HStack>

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
            </VStack>
          )}
        </Card>

        <Card>
          <VStack gap={4}>
            <HStack hAlign="between" vAlign="center">
              <VStack gap={0.5}>
                <Heading level={4} accessibilityLevel={2}>
                  内存缓存实时命中测试
                </Heading>
                <Text type="supporting" color="secondary">
                  直接走网关内存 Aho-Corasick 自动机毫秒级匹配，不消耗积分、不触碰推理节点。
                </Text>
              </VStack>
              <Button
                label={testingText ? '检测中…' : '测试命中'}
                size="sm"
                variant="secondary"
                isLoading={testingText}
                isDisabled={testingText}
                onClick={() => void handleRunTest()}
              />
            </HStack>

            <TextArea
              label="待测试文稿片段"
              isLabelHidden
              rows={3}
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
          </VStack>
        </Card>
      </Grid>

      <HStack gap={2} hAlign="between" vAlign="center" wrap="wrap">
        <HStack gap={2} vAlign="center" wrap="wrap">
          <TextInput
            type="search"
            label="搜索敏感词"
            isLabelHidden
            startIcon="search"
            hasClear
            placeholder="搜索敏感词或备注…"
            value={filterQuery}
            onChange={onFilterQueryChange}
            onEnter={() => void onRefresh()}
            width={220}
          />
          <Selector
            label="按分类筛选"
            isLabelHidden
            width={150}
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
            label="按状态筛选"
            isLabelHidden
            width={120}
            value={filterEnabled}
            options={[
              { value: 'all', label: '全部状态' },
              { value: 'true', label: '已启用' },
              { value: 'false', label: '已停用' },
            ]}
            onChange={(v) => onFilterEnabledChange(v as 'all' | 'true' | 'false')}
          />
          <Button label="查询" variant="secondary" onClick={() => void onRefresh()} />
          {hasActiveFilters && <Button label="重置" variant="ghost" onClick={onResetFilters} />}
        </HStack>

        <HStack gap={2} vAlign="center">
          <Button label="批量导入" variant="secondary" onClick={() => setImportOpen(true)} />
          <Button
            label="新增词条"
            variant="primary"
            icon={<Icon icon={PlusIcon} size="sm" />}
            onClick={() => setCreateOpen(true)}
          />
        </HStack>
      </HStack>

      <Divider />

      <Table
        data={words}
        columns={columns}
        idKey="id"
        density="balanced"
        dividers="rows"
        hasHover
        plugins={{ pagination }}
        emptyState={
          <EmptyState
            title={hasActiveFilters ? '没有匹配的敏感词' : '敏感词库为空'}
            description={
              hasActiveFilters
                ? '可调整搜索关键词或分类筛选。'
                : '可通过「新增词条」「批量导入」或运行词库导入脚本批量填充。'
            }
            actions={
              hasActiveFilters ? (
                <Button label="重置筛选" variant="secondary" size="sm" onClick={onResetFilters} />
              ) : undefined
            }
            isCompact
          />
        }
      />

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
    </VStack>
  );
}
