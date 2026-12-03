import { Button } from '@astryxdesign/core/Button';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Grid } from '@astryxdesign/core/Grid';
import { HStack, Layout, LayoutContent, LayoutFooter, VStack } from '@astryxdesign/core/Layout';
import { Selector } from '@astryxdesign/core/Selector';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Switch } from '@astryxdesign/core/Switch';
import { Text } from '@astryxdesign/core/Text';
import { TextArea } from '@astryxdesign/core/TextArea';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Token } from '@astryxdesign/core/Token';
import type {
  SensitiveWordAction,
  SensitiveWordCategory,
  SensitiveWordCheckResult,
  SensitiveWordPolicy,
  SensitiveWordSeverity,
} from '@inkwash/core';

export const SENSITIVE_WORD_CATEGORY_OPTIONS = [
  { value: 'custom', label: '自定义 (custom)' },
  { value: 'general', label: '通用违规 (general)' },
  { value: 'politics', label: '涉政敏感 (politics)' },
  { value: 'violence', label: '暴恐违禁 (violence)' },
  { value: 'porn', label: '低俗色情 (porn)' },
  { value: 'ads', label: '广告引流 (ads)' },
];

export function SensitiveWordPolicyDialog({
  policy,
  saving,
  onUpdateField,
  onClose,
  onSave,
}: {
  policy: SensitiveWordPolicy;
  saving: boolean;
  onUpdateField: <K extends keyof SensitiveWordPolicy>(key: K, val: SensitiveWordPolicy[K]) => void;
  onClose: () => void;
  onSave: () => void;
}) {
  return (
    <Dialog
      isOpen
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      purpose="form"
      width={520}
      maxHeight="calc(100dvh - 2rem)"
      padding={0}
    >
      <Layout
        header={
          <DialogHeader
            title="敏感词拦截策略"
            subtitle="请求在命中拦截规则时将于路由前直接返回 422，不调用上游且不扣除用户积分。"
            hasDivider
            onOpenChange={(open) => {
              if (!open) onClose();
            }}
          />
        }
        content={
          <LayoutContent padding={4}>
            <VStack gap={4}>
              <Grid columns={2} gap={3}>
                <Switch
                  label="启用敏感词过滤总开关"
                  value={policy.enabled}
                  onChange={(v) => onUpdateField('enabled', v)}
                />
                <Switch
                  label="忽略字间空格/零宽字符"
                  value={policy.ignoreSpaces}
                  onChange={(v) => onUpdateField('ignoreSpaces', v)}
                />
                <Switch
                  label="拦截全文检测 (/scan)"
                  value={policy.enforceOnScan}
                  onChange={(v) => onUpdateField('enforceOnScan', v)}
                />
                <Switch
                  label="拦截精修与整章改写"
                  value={policy.enforceOnRewrite}
                  onChange={(v) => onUpdateField('enforceOnRewrite', v)}
                />
              </Grid>

              <Selector
                label="默认命中处理动作"
                value={policy.action}
                options={[
                  { value: 'block', label: 'block — 命中阻断级词条直接拒绝调用' },
                  { value: 'warn', label: 'warn — 仅检测接口提示，不阻断正常请求' },
                ]}
                onChange={(v) => onUpdateField('action', v as SensitiveWordAction)}
              />
            </VStack>
          </LayoutContent>
        }
        footer={
          <LayoutFooter hasDivider padding={3}>
            <HStack hAlign="end" gap={2}>
              <Button label="取消" variant="secondary" onClick={onClose} />
              <Button
                label={saving ? '保存中…' : '保存策略'}
                variant="primary"
                isLoading={saving}
                isDisabled={saving}
                onClick={onSave}
              />
            </HStack>
          </LayoutFooter>
        }
      />
    </Dialog>
  );
}

export function SensitiveWordTestDialog({
  text,
  testing,
  result,
  onTextChange,
  onRun,
  onClose,
}: {
  text: string;
  testing: boolean;
  result: SensitiveWordCheckResult | null;
  onTextChange: (v: string) => void;
  onRun: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog
      isOpen
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      purpose="form"
      width={520}
      maxHeight="calc(100dvh - 2rem)"
      padding={0}
    >
      <Layout
        header={
          <DialogHeader
            title="内存缓存实时命中测试"
            subtitle="直接走网关内存 Aho-Corasick 自动机毫秒级匹配，不消耗积分、不触碰推理节点。"
            hasDivider
            onOpenChange={(open) => {
              if (!open) onClose();
            }}
          />
        }
        content={
          <LayoutContent padding={4}>
            <VStack gap={4}>
              <TextArea
                label="待测试文稿片段"
                isLabelHidden
                rows={5}
                placeholder="输入任意文稿片段，检验当前内存敏感词库命中情况…"
                value={text}
                onChange={onTextChange}
              />

              {result && (
                <VStack gap={2}>
                  <HStack gap={2} vAlign="center" wrap="wrap">
                    <StatusDot
                      variant={result.hasMatches ? 'warning' : 'success'}
                      label={result.hasMatches ? '命中' : '通过'}
                    />
                    <Text type="supporting">
                      {result.hasMatches
                        ? `共命中 ${result.totalHits} 处（${result.blocked ? '将触发拦截' : '仅提醒'}）`
                        : '未命中任何敏感词'}
                      {' · '}检索词库 {result.cacheWordCount.toLocaleString()} 词 · 耗时{' '}
                      {result.elapsedMs} ms
                    </Text>
                  </HStack>
                  {result.matches.length > 0 && (
                    <HStack gap={1.5} wrap="wrap">
                      {result.matches.map((m) => (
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
          </LayoutContent>
        }
        footer={
          <LayoutFooter hasDivider padding={3}>
            <HStack hAlign="end" gap={2}>
              <Button label="关闭" variant="secondary" onClick={onClose} />
              <Button
                label={testing ? '检测中…' : '执行测试'}
                variant="primary"
                isLoading={testing}
                isDisabled={testing}
                onClick={onRun}
              />
            </HStack>
          </LayoutFooter>
        }
      />
    </Dialog>
  );
}

export function SensitiveWordCreateDialog({
  word,
  category,
  severity,
  note,
  saving,
  onWordChange,
  onCategoryChange,
  onSeverityChange,
  onNoteChange,
  onSave,
  onClose,
}: {
  word: string;
  category: SensitiveWordCategory;
  severity: SensitiveWordSeverity;
  note: string;
  saving: boolean;
  onWordChange: (v: string) => void;
  onCategoryChange: (v: SensitiveWordCategory) => void;
  onSeverityChange: (v: SensitiveWordSeverity) => void;
  onNoteChange: (v: string) => void;
  onSave: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog
      isOpen
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      purpose="form"
      width={460}
      maxHeight="calc(100dvh - 2rem)"
      padding={0}
    >
      <Layout
        header={
          <DialogHeader
            title="新增敏感词条目"
            hasDivider
            onOpenChange={(open) => {
              if (!open) onClose();
            }}
          />
        }
        content={
          <LayoutContent padding={4}>
            <VStack gap={4}>
              <TextInput label="敏感词（至少 2 个字符）" value={word} onChange={onWordChange} />
              <Grid columns={2} gap={3}>
                <Selector
                  label="所属分类"
                  value={category}
                  options={SENSITIVE_WORD_CATEGORY_OPTIONS}
                  onChange={(v) => onCategoryChange(v as SensitiveWordCategory)}
                />
                <Selector
                  label="处置级别"
                  value={severity}
                  options={[
                    { value: 'block', label: 'block — 直接拦截' },
                    { value: 'warn', label: 'warn — 仅告警提示' },
                  ]}
                  onChange={(v) => onSeverityChange(v as SensitiveWordSeverity)}
                />
              </Grid>
              <TextInput label="备注说明（可选）" value={note} onChange={onNoteChange} />
            </VStack>
          </LayoutContent>
        }
        footer={
          <LayoutFooter hasDivider padding={3}>
            <HStack hAlign="end" gap={2}>
              <Button label="取消" variant="secondary" onClick={onClose} />
              <Button
                label={saving ? '保存中…' : '保存'}
                variant="primary"
                isLoading={saving}
                isDisabled={saving}
                onClick={onSave}
              />
            </HStack>
          </LayoutFooter>
        }
      />
    </Dialog>
  );
}

export function SensitiveWordImportDialog({
  text,
  category,
  severity,
  importing,
  onTextChange,
  onCategoryChange,
  onSeverityChange,
  onImport,
  onClose,
}: {
  text: string;
  category: SensitiveWordCategory;
  severity: SensitiveWordSeverity;
  importing: boolean;
  onTextChange: (v: string) => void;
  onCategoryChange: (v: SensitiveWordCategory) => void;
  onSeverityChange: (v: SensitiveWordSeverity) => void;
  onImport: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog
      isOpen
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      purpose="form"
      width={520}
      maxHeight="calc(100dvh - 2rem)"
      padding={0}
    >
      <Layout
        header={
          <DialogHeader
            title="批量导入敏感词"
            hasDivider
            onOpenChange={(open) => {
              if (!open) onClose();
            }}
          />
        }
        content={
          <LayoutContent padding={4}>
            <VStack gap={4}>
              <Grid columns={2} gap={3}>
                <Selector
                  label="统一分类"
                  value={category}
                  options={SENSITIVE_WORD_CATEGORY_OPTIONS}
                  onChange={(v) => onCategoryChange(v as SensitiveWordCategory)}
                />
                <Selector
                  label="统一级别"
                  value={severity}
                  options={[
                    { value: 'block', label: 'block — 直接拦截' },
                    { value: 'warn', label: 'warn — 仅告警提示' },
                  ]}
                  onChange={(v) => onSeverityChange(v as SensitiveWordSeverity)}
                />
              </Grid>
              <TextArea
                label="词条列表（每行一个，单次最多 5000 条，自动去重）"
                rows={8}
                placeholder="每行填写一个敏感词…"
                value={text}
                onChange={onTextChange}
              />
            </VStack>
          </LayoutContent>
        }
        footer={
          <LayoutFooter hasDivider padding={3}>
            <HStack hAlign="end" gap={2}>
              <Button label="取消" variant="secondary" onClick={onClose} />
              <Button
                label={importing ? '导入中…' : '开始导入'}
                variant="primary"
                isLoading={importing}
                isDisabled={importing}
                onClick={onImport}
              />
            </HStack>
          </LayoutFooter>
        }
      />
    </Dialog>
  );
}
