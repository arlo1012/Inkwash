import { Button } from '@astryxdesign/core/Button';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Divider } from '@astryxdesign/core/Divider';
import { Grid } from '@astryxdesign/core/Grid';
import { HStack, Layout, LayoutContent, LayoutFooter, VStack } from '@astryxdesign/core/Layout';
import { Selector } from '@astryxdesign/core/Selector';
import { Switch } from '@astryxdesign/core/Switch';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import type { ModelAuthMode } from '@inkwash/core';
import type { ModelFormState } from '../adminModelForm';

export interface ModelFormDialogProps {
  form: ModelFormState;
  saving: boolean;
  onChange: (updater: (prev: ModelFormState) => ModelFormState) => void;
  onClose: () => void;
  onSave: () => void;
}

export function ModelFormDialog({ form, saving, onChange, onClose, onSave }: ModelFormDialogProps) {
  return (
    <Dialog
      isOpen
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      purpose="form"
      width={720}
      maxHeight="min(820px, calc(100dvh - 2rem))"
      padding={0}
    >
      <Layout
        header={
          <DialogHeader
            title={form.isNew ? '新增模型调度配置' : `编辑模型：${form.name}`}
            subtitle="保存后自动刷新模型路由缓存，新请求将立即按新端点与费率调度。"
            hasDivider
            onOpenChange={(open) => {
              if (!open) onClose();
            }}
          />
        }
        content={
          <LayoutContent padding={4}>
            <VStack gap={4}>
              <Grid columns={{ minWidth: 240, max: 2, repeat: 'fit' }} gap={3}>
                <TextInput
                  label="模型 ID"
                  placeholder="输入唯一标识，如 model-pro"
                  value={form.id}
                  isDisabled={!form.isNew}
                  onChange={(v) => onChange((f) => ({ ...f, id: v }))}
                />
                <TextInput
                  label="展示名称"
                  placeholder="如 主力精修引擎"
                  value={form.name}
                  onChange={(v) => onChange((f) => ({ ...f, name: v }))}
                />
              </Grid>

              <TextInput
                label="模型说明"
                value={form.description}
                onChange={(v) => onChange((f) => ({ ...f, description: v }))}
              />
              <TextInput
                label="调度上游 URL"
                placeholder="https://..."
                value={form.upstreamBaseUrl}
                onChange={(v) => onChange((f) => ({ ...f, upstreamBaseUrl: v }))}
              />

              <Divider variant="subtle" />

              <Grid columns={{ minWidth: 240, max: 2, repeat: 'fit' }} gap={3}>
                <Selector
                  label="上游鉴权方式"
                  value={form.authMode}
                  options={[
                    { value: 'inline', label: 'inline（加密存库密钥）' },
                    { value: 'default', label: 'default（复用环境默认密钥）' },
                    { value: 'file', label: 'file（读取宿主机密钥文件）' },
                    { value: 'none', label: 'none（无鉴权）' },
                  ]}
                  onChange={(v) => onChange((f) => ({ ...f, authMode: v as ModelAuthMode }))}
                />
                {form.authMode === 'file' && (
                  <TextInput
                    label="密钥文件绝对路径"
                    value={form.apiKeyRef}
                    onChange={(v) => onChange((f) => ({ ...f, apiKeyRef: v }))}
                  />
                )}
                {form.authMode === 'inline' && (
                  <TextInput
                    type="password"
                    label="内联 Bearer 密钥（留空保留原值）"
                    value={form.inlineApiKey}
                    onChange={(v) =>
                      onChange((f) => ({ ...f, inlineApiKey: v, clearInlineApiKey: false }))
                    }
                  />
                )}
              </Grid>
              {!form.isNew && form.hasInlineApiKey && (
                <Switch
                  label="保存时清除已加密存库的内联 Bearer 密钥"
                  value={form.clearInlineApiKey}
                  onChange={(checked) =>
                    onChange((f) => ({ ...f, clearInlineApiKey: checked, inlineApiKey: '' }))
                  }
                />
              )}

              <Divider variant="subtle" />

              <Grid columns={{ minWidth: 190, max: 3, repeat: 'fit' }} gap={3}>
                <TextInput
                  label="检测扣费 (/1k Tokens)"
                  placeholder="例如 1"
                  value={form.scanCreditsPer1kTokens}
                  onChange={(v) => onChange((f) => ({ ...f, scanCreditsPer1kTokens: v }))}
                />
                <TextInput
                  label="改写输入 (/1k Tokens)"
                  placeholder="例如 2"
                  value={form.inputCreditsPer1kTokens}
                  onChange={(v) => onChange((f) => ({ ...f, inputCreditsPer1kTokens: v }))}
                />
                <TextInput
                  label="改写输出 (/1k Tokens)"
                  placeholder="例如 6"
                  value={form.outputCreditsPer1kTokens}
                  onChange={(v) => onChange((f) => ({ ...f, outputCreditsPer1kTokens: v }))}
                />
                <TextInput
                  label="单次最低扣费 (积分)"
                  placeholder="例如 1"
                  value={form.minChargeCredits}
                  onChange={(v) => onChange((f) => ({ ...f, minChargeCredits: v }))}
                />
                <TextInput
                  label="最大并发数"
                  value={form.maxConcurrency}
                  onChange={(v) => onChange((f) => ({ ...f, maxConcurrency: v }))}
                />
                <TextInput
                  label="排序权重"
                  value={form.sortOrder}
                  onChange={(v) => onChange((f) => ({ ...f, sortOrder: v }))}
                />
              </Grid>

              <Divider variant="subtle" />

              <VStack gap={2}>
                <Text type="supporting" weight="semibold">
                  多平台接入与冷启动健康锁
                </Text>
                <Grid columns={{ minWidth: 190, max: 3, repeat: 'fit' }} gap={3}>
                  <TextInput
                    label="冷却热窗 (秒，0=常驻跳过锁)"
                    placeholder="默认 300（5 分钟）"
                    value={form.warmTtlSec}
                    onChange={(v) => onChange((f) => ({ ...f, warmTtlSec: v }))}
                  />
                  <TextInput
                    label="失败退避冷却 (秒)"
                    placeholder="默认 20"
                    value={form.healthCooldownSec}
                    onChange={(v) => onChange((f) => ({ ...f, healthCooldownSec: v }))}
                  />
                  <TextInput
                    label="健康检测路径"
                    placeholder="/health"
                    value={form.healthPath}
                    onChange={(v) => onChange((f) => ({ ...f, healthPath: v }))}
                  />
                  <TextInput
                    label="鉴权请求头"
                    placeholder="Authorization"
                    value={form.authHeader}
                    onChange={(v) => onChange((f) => ({ ...f, authHeader: v }))}
                  />
                  <TextInput
                    label="鉴权前缀（留空直传密钥）"
                    placeholder="Bearer"
                    value={form.authScheme}
                    onChange={(v) => onChange((f) => ({ ...f, authScheme: v }))}
                  />
                  <TextInput
                    label="部署区域 / 平台备注"
                    placeholder="例如：常驻 GPU 节点"
                    value={form.notes}
                    onChange={(v) => onChange((f) => ({ ...f, notes: v }))}
                  />
                </Grid>
              </VStack>

              <Divider variant="subtle" />

              <HStack gap={4} wrap="wrap">
                <Switch
                  label="启用"
                  value={form.enabled}
                  onChange={(c) => onChange((f) => ({ ...f, enabled: c }))}
                />
                <Switch
                  label="设为默认"
                  value={form.isDefault}
                  onChange={(c) => onChange((f) => ({ ...f, isDefault: c }))}
                />
                <Switch
                  label="支持检测"
                  value={form.supportsScan}
                  onChange={(c) => onChange((f) => ({ ...f, supportsScan: c }))}
                />
                <Switch
                  label="支持局部精修"
                  value={form.supportsSurgical}
                  onChange={(c) => onChange((f) => ({ ...f, supportsSurgical: c }))}
                />
                <Switch
                  label="支持整章改写"
                  value={form.supportsRewrite}
                  onChange={(c) => onChange((f) => ({ ...f, supportsRewrite: c }))}
                />
              </HStack>
            </VStack>
          </LayoutContent>
        }
        footer={
          <LayoutFooter hasDivider padding={3}>
            <HStack hAlign="end" gap={2}>
              <Button label="取消" variant="secondary" onClick={onClose} />
              <Button
                label={saving ? '保存中…' : '保存模型'}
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
