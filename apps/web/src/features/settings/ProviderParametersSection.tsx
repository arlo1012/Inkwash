import { useState } from 'react';
import { TrashIcon } from '@heroicons/react/24/outline';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Selector } from '@astryxdesign/core/Selector';
import { Switch } from '@astryxdesign/core/Switch';
import { Divider } from '@astryxdesign/core/Divider';
import type { ProviderProfile } from '@deai-studio/core';
import { isSensitiveHeaderName } from '../../infra/storage/providers';

function maskSecret(v: string): string {
  return v.length <= 6 ? '••••' : `${v.slice(0, 3)}••••${v.slice(-2)}`;
}

export interface ProviderParametersSectionProps {
  profile: ProviderProfile;
  onUpdate: (patch: Partial<ProviderProfile>) => void;
}

export function ProviderParametersSection({ profile, onUpdate }: ProviderParametersSectionProps) {
  const [headerName, setHeaderName] = useState('');
  const [headerValue, setHeaderValue] = useState('');

  return (
    <VStack gap={3} hAlign="stretch">
      <Divider label="采样与推理参数" />

      <HStack gap={2} style={{ flexWrap: 'wrap' }}>
        <div style={{ flex: 1, minWidth: 120 }}>
          <TextInput
            label="Temperature (0..2)"
            value={String(profile.parameters.temperature)}
            onChange={(v) => {
              const n = Number(v);
              if (Number.isFinite(n)) {
                onUpdate({
                  parameters: {
                    ...profile.parameters,
                    temperature: Math.max(0, Math.min(2, n)),
                  },
                });
              }
            }}
          />
        </div>
        <div style={{ flex: 1, minWidth: 120 }}>
          <TextInput
            label="Max Tokens"
            value={String(profile.parameters.maxTokens)}
            onChange={(v) => {
              const n = Number.parseInt(v, 10);
              if (Number.isSafeInteger(n) && n >= 256) {
                onUpdate({
                  parameters: { ...profile.parameters, maxTokens: Math.min(65536, n) },
                });
              }
            }}
          />
        </div>
        <div style={{ flex: 1, minWidth: 150 }}>
          <Selector
            label="推理强度"
            value={profile.parameters.reasoningEffort ?? 'none'}
            options={[
              { value: 'none', label: '关闭 / 默认' },
              { value: 'low', label: 'Low' },
              { value: 'medium', label: 'Medium' },
              { value: 'high', label: 'High' },
            ]}
            onChange={(v) => {
              if (v === 'none' || v === 'low' || v === 'medium' || v === 'high') {
                onUpdate({ parameters: { ...profile.parameters, reasoningEffort: v } });
              }
            }}
          />
        </div>
        <div style={{ flex: 1, minWidth: 140 }}>
          <TextInput
            label="Thinking Budget"
            value={String(profile.parameters.thinkingBudget ?? 0)}
            onChange={(v) => {
              const n = Number.parseInt(v, 10);
              if (Number.isSafeInteger(n) && n >= 0) {
                onUpdate({
                  parameters: { ...profile.parameters, thinkingBudget: Math.min(32768, n) },
                });
              }
            }}
          />
        </div>
      </HStack>

      <HStack gap={4} style={{ flexWrap: 'wrap' }}>
        <Switch
          label="启用原生 Tool Calling（关闭后自动切降级协议）"
          value={profile.supportsTools}
          onChange={(checked) =>
            onUpdate({
              supportsTools: checked,
              ...(checked ? {} : { wireFormat: 'prompt-fallback' }),
            })
          }
        />
        {profile.wireFormat === 'anthropic-messages' && (
          <Switch
            label="附带 anthropic-dangerous-direct-browser-access 请求头"
            value={profile.anthropicDirectBrowserAccess}
            onChange={(checked) => onUpdate({ anthropicDirectBrowserAccess: checked })}
          />
        )}
      </HStack>

      <Divider label="自定义请求头（可选）" />
      <HStack gap={2} vAlign="end" style={{ flexWrap: 'wrap' }}>
        <div style={{ flex: 1, minWidth: 150 }}>
          <TextInput
            label="Header 名称"
            placeholder="例如：HTTP-Referer"
            value={headerName}
            onChange={setHeaderName}
          />
        </div>
        <div style={{ flex: 1, minWidth: 180 }}>
          <TextInput
            label="Header 值"
            placeholder="例如：https://example.com"
            value={headerValue}
            onChange={setHeaderValue}
          />
        </div>
        <Button
          label="添加头"
          variant="secondary"
          onClick={() => {
            if (!headerName.trim()) return;
            onUpdate({
              customHeaders: [
                ...profile.customHeaders.filter(
                  (h) => h.name.toLowerCase() !== headerName.trim().toLowerCase(),
                ),
                { name: headerName.trim(), value: headerValue.trim() },
              ],
            });
            setHeaderName('');
            setHeaderValue('');
          }}
        />
      </HStack>

      {profile.customHeaders.length > 0 && (
        <HStack gap={1.5} style={{ flexWrap: 'wrap' }}>
          {profile.customHeaders.map((h) => (
            <HStack
              key={h.name}
              gap={1}
              vAlign="center"
              style={{
                padding: '2px 6px 2px 10px',
                borderRadius: 999,
                border: '1px solid var(--color-border-subtle)',
                backgroundColor: 'var(--color-background-surface)',
              }}
            >
              <span className="deai-mono">
                {h.name}: {isSensitiveHeaderName(h.name) ? maskSecret(h.value) : h.value}
              </span>
              <Button
                label={`移除 ${h.name}`}
                size="sm"
                variant="ghost"
                isIconOnly
                icon={<Icon icon={TrashIcon} size="sm" />}
                onClick={() =>
                  onUpdate({
                    customHeaders: profile.customHeaders.filter((x) => x.name !== h.name),
                  })
                }
              />
            </HStack>
          ))}
        </HStack>
      )}
    </VStack>
  );
}
