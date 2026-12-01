import { useState, type ReactNode } from 'react';
import { ArrowPathIcon, CheckCircleIcon } from '@heroicons/react/24/outline';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Heading } from '@astryxdesign/core/Text';
import { Button } from '@astryxdesign/core/Button';
import { Badge } from '@astryxdesign/core/Badge';
import { Card } from '@astryxdesign/core/Card';
import { Icon } from '@astryxdesign/core/Icon';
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
  const [showKey, setShowKey] = useState(false);
  const presetInfo = findProviderPreset(profile.presetId);

  return (
    <Card padding={4}>
      <VStack gap={3} hAlign="stretch">
        <HStack gap={2} vAlign="center" hAlign="between" style={{ flexWrap: 'wrap' }}>
          <HStack gap={1.5} vAlign="center" style={{ flexWrap: 'wrap' }}>
            <Heading level={4}>{profile.name || '未命名供应商'}</Heading>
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
              value={profile.name}
              onChange={(v) => onUpdate({ name: v })}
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
            value={profile.baseUrl}
            onChange={(v) => onUpdate({ baseUrl: v })}
          />
          <span className="inkwash-meta-text">
            请求端点：
            <span className="inkwash-mono">{WIRE_FORMAT_META[profile.wireFormat].endpointHint}</span>
          </span>
        </VStack>

        <HStack gap={2} vAlign="end" style={{ flexWrap: 'wrap' }}>
          <div style={{ flex: 2, minWidth: 220 }}>
            <TextInput
              label="API Key（仅存本机浏览器）"
              type={showKey ? 'text' : 'password'}
              placeholder="sk-...（本机免密服务可留空）"
              value={profile.apiKey}
              onChange={(v) => onUpdate({ apiKey: v })}
            />
          </div>
          <Button
            label={showKey ? '隐藏' : '显示'}
            variant="ghost"
            onClick={() => setShowKey((s) => !s)}
          />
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
              label="模型 ID（可直接手填或从右侧选择）"
              value={profile.model}
              onChange={(v) => onUpdate({ model: v })}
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
                  if (v) onUpdate({ model: v });
                }}
              />
            </div>
          )}
          <Button
            label="拉取模型"
            variant="secondary"
            isLoading={isFetchingModels}
            icon={<Icon icon={ArrowPathIcon} size="sm" />}
            onClick={onFetchModels}
          />
          <Button
            label="测试连通"
            variant="secondary"
            isLoading={isTesting}
            icon={<Icon icon={CheckCircleIcon} size="sm" />}
            onClick={onTestConnection}
          />
        </HStack>

        <ProviderParametersSection profile={profile} onUpdate={onUpdate} />
      </VStack>
    </Card>
  );
}
