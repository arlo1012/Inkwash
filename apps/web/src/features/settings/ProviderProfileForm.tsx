import { useEffect, useId, useState, type ReactNode } from 'react';
import { ArrowPathIcon, CheckCircleIcon, EyeIcon, EyeSlashIcon } from '@heroicons/react/24/outline';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Heading } from '@astryxdesign/core/Text';
import { Button } from '@astryxdesign/core/Button';
import { Badge } from '@astryxdesign/core/Badge';
import { Card } from '@astryxdesign/core/Card';
import { Field } from '@astryxdesign/core/Field';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Selector } from '@astryxdesign/core/Selector';
import {
  findProviderPreset,
  WIRE_FORMAT_META,
  type ProviderProfile,
  type WireFormat,
} from '@inkwash/core';
import { ProviderParametersSection } from './ProviderParametersSection';

const ALL_WIRE_FORMATS: WireFormat[] = [
  'openai-chat',
  'openai-responses',
  'anthropic-messages',
  'google-gemini',
  'prompt-fallback',
];

export function validateProviderName(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return '供应商名称不能为空';
  if (trimmed.length > 80) return '供应商名称不能超过 80 个字符';
  return null;
}

export function validateProviderBaseUrl(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return '请填写 Base URL';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return 'Base URL 必须以 http:// 或 https:// 开头';
    }
    return null;
  } catch {
    return '请输入合法的 http(s):// URL';
  }
}

export function validateProviderModel(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return '模型 ID 不能为空';
  return null;
}

export interface ProviderProfileFormProps {
  profile: ProviderProfile;
  isActive: boolean;
  canDelete: boolean;
  isFetchingModels: boolean;
  isTesting: boolean;
  onUpdate: (patch: Partial<ProviderProfile>) => void;
  onSetActive: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onFetchModels: () => void;
  onTestConnection: () => void;
  actionIcons?: {
    setActive?: ReactNode;
    duplicate?: ReactNode;
    delete?: ReactNode;
  };
}

export function ProviderProfileForm({
  profile,
  isActive,
  canDelete,
  isFetchingModels,
  isTesting,
  onUpdate,
  onSetActive,
  onDuplicate,
  onDelete,
  onFetchModels,
  onTestConnection,
  actionIcons,
}: ProviderProfileFormProps) {
  const apiKeyInputId = useId();
  const [showKey, setShowKey] = useState(false);
  const [nameDraft, setNameDraft] = useState(profile.name);
  const [baseUrlDraft, setBaseUrlDraft] = useState(profile.baseUrl);
  const [modelDraft, setModelDraft] = useState(profile.model);
  const [modelTouched, setModelTouched] = useState(false);

  useEffect(() => {
    setNameDraft(profile.name);
  }, [profile.id, profile.name]);

  useEffect(() => {
    setBaseUrlDraft(profile.baseUrl);
  }, [profile.id, profile.baseUrl]);

  useEffect(() => {
    setModelDraft(profile.model);
    setModelTouched(false);
  }, [profile.id, profile.model]);

  const nameError = validateProviderName(nameDraft);
  const baseUrlError = validateProviderBaseUrl(baseUrlDraft);
  const modelError = validateProviderModel(modelDraft);
  const visibleModelError = modelTouched ? modelError : null;
  const hasDraftErrors = Boolean(nameError || baseUrlError || modelError);

  const presetInfo = findProviderPreset(profile.presetId);

  return (
    <Card padding={4}>
      <VStack gap={3} hAlign="stretch">
        <HStack gap={2} vAlign="center" hAlign="between" style={{ flexWrap: 'wrap' }}>
          <HStack gap={1.5} vAlign="center" style={{ flexWrap: 'wrap' }}>
            <Heading level={4}>{nameDraft.trim() || profile.name || '未命名供应商'}</Heading>
            {isActive && <Badge variant="success" label="当前默认" />}
          </HStack>

          <HStack gap={1} vAlign="center" style={{ flexWrap: 'wrap' }}>
            {!isActive && (
              <Button
                label="设为默认"
                size="sm"
                variant="primary"
                icon={actionIcons?.setActive}
                onClick={onSetActive}
              />
            )}
            <Button
              label="复制配置"
              size="sm"
              variant="ghost"
              icon={actionIcons?.duplicate}
              onClick={onDuplicate}
            />
            <Button
              label="删除"
              size="sm"
              variant="ghost"
              isDisabled={!canDelete}
              icon={actionIcons?.delete}
              onClick={onDelete}
            />
          </HStack>
        </HStack>

        {presetInfo?.corsHint && (
          <span className="inkwash-meta-text">提示：{presetInfo.corsHint}</span>
        )}

        <HStack gap={2} style={{ flexWrap: 'wrap' }}>
          <div style={{ flex: 1, minWidth: 200 }}>
            <TextInput
              label="供应商名称"
              value={nameDraft}
              status={nameError ? { type: 'error', message: nameError } : undefined}
              statusVariant="detached"
              onChange={(v) => {
                setNameDraft(v);
                if (!validateProviderName(v)) {
                  onUpdate({ name: v.trim() });
                }
              }}
            />
          </div>
          <div style={{ flex: 1, minWidth: 220 }}>
            <Selector
              label="接口协议格式"
              value={profile.wireFormat}
              options={ALL_WIRE_FORMATS.map((wf) => ({
                value: wf,
                label: WIRE_FORMAT_META[wf].label,
                description: WIRE_FORMAT_META[wf].description,
              }))}
              onChange={(v) => {
                if (v) {
                  const wf = v as WireFormat;
                  onUpdate({ wireFormat: wf, supportsTools: wf !== 'prompt-fallback' });
                }
              }}
            />
          </div>
        </HStack>

        <VStack gap={1} hAlign="stretch">
          <TextInput
            label="Base URL（例如反代地址或官方 API 根路径）"
            placeholder="https://your-api-endpoint.example/v1"
            value={baseUrlDraft}
            status={baseUrlError ? { type: 'error', message: baseUrlError } : undefined}
            statusVariant="detached"
            onChange={(v) => {
              setBaseUrlDraft(v);
              if (!validateProviderBaseUrl(v)) {
                onUpdate({ baseUrl: v.trim() });
              }
            }}
          />
          <span className="inkwash-meta-text">
            请求端点：
            <span className="inkwash-mono">
              {WIRE_FORMAT_META[profile.wireFormat].endpointHint}
            </span>
          </span>
        </VStack>

        <HStack gap={2} vAlign="end" style={{ flexWrap: 'wrap' }}>
          <div style={{ flex: 2, minWidth: 220 }}>
            <Field label="API Key（仅存本机浏览器）" inputID={apiKeyInputId}>
              <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                <TextInput
                  id={apiKeyInputId}
                  label="API Key（仅存本机浏览器）"
                  isLabelHidden
                  width="100%"
                  type={showKey ? 'text' : 'password'}
                  placeholder="sk-...（本机免密服务可留空）"
                  value={profile.apiKey}
                  autoComplete="off"
                  controlStyle={{ paddingRight: 36 }}
                  onChange={(v) => onUpdate({ apiKey: v })}
                />
                <span
                  style={{
                    position: 'absolute',
                    right: 4,
                    top: '50%',
                    transform: 'translateY(-50%)',
                    display: 'inline-flex',
                    alignItems: 'center',
                  }}
                >
                  <IconButton
                    size="sm"
                    variant="ghost"
                    label={showKey ? '隐藏 API Key' : '显示 API Key'}
                    tooltip={showKey ? '隐藏 API Key' : '显示 API Key'}
                    aria-pressed={showKey}
                    icon={<Icon icon={showKey ? EyeSlashIcon : EyeIcon} size="sm" />}
                    onClick={() => setShowKey((s) => !s)}
                  />
                </span>
              </div>
            </Field>
          </div>
          <div style={{ flex: 1, minWidth: 160 }}>
            <Selector
              label="密钥存储策略"
              value={profile.keyStorage}
              options={[
                { value: 'local', label: '本地持久化 (localStorage)' },
                { value: 'session', label: '仅本次标签页 (sessionStorage)' },
              ]}
              onChange={(v) => {
                if (v === 'local' || v === 'session') {
                  onUpdate({ keyStorage: v });
                }
              }}
            />
          </div>
        </HStack>

        <HStack gap={2} vAlign="end" style={{ flexWrap: 'wrap' }}>
          <div style={{ flex: 1, minWidth: 200 }}>
            <TextInput
              label="模型 ID（请手动填写或点击右侧拉取）"
              placeholder="请输入模型 ID，或点击「拉取模型」获取"
              value={modelDraft}
              status={visibleModelError ? { type: 'error', message: visibleModelError } : undefined}
              statusVariant="detached"
              onChange={(v) => {
                setModelTouched(true);
                setModelDraft(v);
                onUpdate({ model: v.trim() });
              }}
            />
          </div>
          {profile.availableModels.length > 0 && (
            <div style={{ flex: 1, minWidth: 200 }}>
              <Selector
                label="已拉取 / 预置模型"
                hasSearch
                value={
                  profile.availableModels.some((m) => m.id === profile.model)
                    ? profile.model
                    : undefined
                }
                options={profile.availableModels.map((m) => ({
                  value: m.id,
                  label: m.label,
                  description: m.id,
                }))}
                onChange={(v) => {
                  if (v) {
                    setModelDraft(v);
                    onUpdate({ model: v });
                  }
                }}
              />
            </div>
          )}
          <Button
            label="拉取模型"
            variant="secondary"
            isLoading={isFetchingModels}
            isDisabled={Boolean(baseUrlError)}
            icon={<Icon icon={ArrowPathIcon} size="sm" />}
            onClick={onFetchModels}
          />
          <Button
            label="测试连通"
            variant="secondary"
            isLoading={isTesting}
            isDisabled={hasDraftErrors}
            icon={<Icon icon={CheckCircleIcon} size="sm" />}
            onClick={onTestConnection}
          />
        </HStack>

        <ProviderParametersSection profile={profile} onUpdate={onUpdate} />
      </VStack>
    </Card>
  );
}
