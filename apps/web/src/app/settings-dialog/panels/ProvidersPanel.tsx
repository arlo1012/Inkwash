import { useState, useRef } from 'react';
import {
  CheckCircleIcon,
  DocumentDuplicateIcon,
  PlusIcon,
  TrashIcon,
} from '@heroicons/react/24/outline';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { HStack } from '@astryxdesign/core/HStack';
import { Icon } from '@astryxdesign/core/Icon';
import { Text } from '@astryxdesign/core/Text';
import { useToast } from '@astryxdesign/core/Toast';
import { VStack } from '@astryxdesign/core/VStack';
import {
  createId,
  createProfileFromPreset,
  fetchProviderModels,
  PROVIDER_PRESETS,
  testProviderConnection,
  type ProviderProfile,
  type WireFormat,
} from '@deai-studio/core';
import { ProviderProfileForm } from '../../../features/settings/ProviderProfileForm';

export interface ProvidersPanelProps {
  profiles: ProviderProfile[];
  activeProfileId: string;
  onSaveProfiles: (profiles: ProviderProfile[], activeProfileId: string) => void;
}

const SHORT_WIRE_LABEL: Record<WireFormat, string> = {
  'openai-chat': 'OpenAI Chat',
  'openai-responses': 'Responses',
  'anthropic-messages': 'Claude',
  'google-gemini': 'Gemini',
  'prompt-fallback': '兼容降级',
};

const PRESET_CATEGORY_LABEL: Record<string, string> = {
  proxy: '聚合 / 代理',
  global: '国际官方',
  china: '国内主流',
  local: '本机模型',
  custom: '自定义',
};

export function ProvidersPanel({
  profiles,
  activeProfileId,
  onSaveProfiles,
}: ProvidersPanelProps) {
  const showToast = useToast();
  const [selectedId, setSelectedId] = useState<string>(activeProfileId);
  const [isAddPickerOpen, setIsAddPickerOpen] = useState(false);
  const [isFetchingModels, setIsFetchingModels] = useState(false);
  const [isTesting, setIsTesting] = useState(false);
  const [testStatuses, setTestStatuses] = useState<
    Record<string, { ok: boolean; label: string }>
  >({});

  const current = profiles.find((p) => p.id === selectedId) ?? profiles[0];
  // E07: async callbacks must merge into the latest settings, not a stale closure.
  const latestRef = useRef({ profiles, activeProfileId });
  latestRef.current = { profiles, activeProfileId };
  const fetchSeqRef = useRef(0);
  const isCurrentActive = current?.id === activeProfileId;

  const updateCurrent = (patch: Partial<ProviderProfile>) => {
    if (!current) return;
    const now = new Date().toISOString();
    const nextList = profiles.map((item) =>
      item.id === current.id ? { ...item, ...patch, updatedAt: now } : item,
    );
    onSaveProfiles(nextList, activeProfileId);
  };

  const addFromPreset = (presetId: string) => {
    const base = createProfileFromPreset(presetId, createId('llm'));
    const sameNameCount = profiles.filter((p) => p.presetId === presetId).length;
    const created: ProviderProfile =
      sameNameCount > 0 ? { ...base, name: `${base.name} #${sameNameCount + 1}` } : base;
    onSaveProfiles([...profiles, created], activeProfileId);
    setSelectedId(created.id);
    setIsAddPickerOpen(false);
    showToast({ body: `已新增供应商「${created.name}」`, uniqueID: 'add-provider' });
  };

  const duplicateCurrent = () => {
    if (!current) return;
    const now = new Date().toISOString();
    const copy: ProviderProfile = {
      ...current,
      id: createId('llm'),
      name: `${current.name}（副本）`,
      createdAt: now,
      updatedAt: now,
    };
    onSaveProfiles([...profiles, copy], activeProfileId);
    setSelectedId(copy.id);
    showToast({ body: `已复制为「${copy.name}」`, uniqueID: 'dup-provider' });
  };

  const setAsActive = (id: string) => {
    onSaveProfiles(profiles, id);
    const target = profiles.find((p) => p.id === id);
    if (target) {
      showToast({ body: `已切换默认供应商为「${target.name}」`, uniqueID: 'active-provider' });
    }
  };

  const removeCurrent = () => {
    if (!current || profiles.length <= 1) return;
    const nextList = profiles.filter((p) => p.id !== current.id);
    const nextActive = current.id === activeProfileId ? nextList[0]!.id : activeProfileId;
    setSelectedId(nextList[0]!.id);
    onSaveProfiles(nextList, nextActive);
    showToast({ body: `已删除供应商「${current.name}」`, uniqueID: 'del-provider' });
  };

  const handleFetchModels = async () => {
    if (!current) return;
    const requested = { id: current.id, baseUrl: current.baseUrl, wireFormat: current.wireFormat };
    const seq = ++fetchSeqRef.current;
    setIsFetchingModels(true);
    try {
      const models = await fetchProviderModels(current);
      const { profiles: latestProfiles, activeProfileId: latestActive } = latestRef.current;
      const target = latestProfiles.find((p) => p.id === requested.id);
      if (
        seq !== fetchSeqRef.current ||
        !target ||
        target.baseUrl !== requested.baseUrl ||
        target.wireFormat !== requested.wireFormat
      ) {
        return; // settings changed meanwhile: discard the stale response
      }
      if (models.length === 0) {
        showToast({ body: '接口未返回模型列表，你仍可手动填写模型 ID', uniqueID: 'models-empty' });
      } else {
        const now = new Date().toISOString();
        onSaveProfiles(
          latestProfiles.map((p) =>
            p.id === requested.id
              ? {
                  ...p,
                  availableModels: models,
                  model: models.some((m) => m.id === p.model) ? p.model : models[0]!.id,
                  updatedAt: now,
                }
              : p,
          ),
          latestActive,
        );
        showToast({ body: `已拉取 ${models.length} 个可用模型`, uniqueID: 'models-ok' });
      }
    } catch (err) {
      showToast({
        body: err instanceof Error ? err.message : '拉取模型列表失败',
        uniqueID: 'models-err',
      });
    } finally {
      setIsFetchingModels(false);
    }
  };

  const handleTest = async () => {
    if (!current) return;
    setIsTesting(true);
    try {
      const res = await testProviderConnection(current);
      setTestStatuses((prev) => ({
        ...prev,
        [current.id]: { ok: true, label: `连通 ${res.latencyMs}ms` },
      }));
      showToast({ body: `连通成功 (${res.latencyMs}ms)：${res.sample}`, uniqueID: 'test-ok' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '连通测试失败';
      setTestStatuses((prev) => ({
        ...prev,
        [current.id]: { ok: false, label: '连通失败' },
      }));
      showToast({ body: msg, uniqueID: 'test-err' });
    } finally {
      setIsTesting(false);
    }
  };

  return (
    <VStack gap={4} align="stretch">
      {/* Saved Providers Master List */}
      <Card padding={4} variant="muted">
        <VStack gap={3} align="stretch">
          <HStack gap={2} align="center" justify="between" style={{ flexWrap: 'wrap' }}>
            <VStack gap={0.5}>
              <Text type="label" weight="semibold">
                已保存的供应商（{profiles.length}）
              </Text>
              <span className="deai-meta-text">
                点击卡片编辑参数，可独立设置当前默认并在对话栏随时切换
              </span>
            </VStack>
            <Button
              label={isAddPickerOpen ? '收起预设模板' : '新增供应商'}
              variant={isAddPickerOpen ? 'secondary' : 'primary'}
              icon={<Icon icon={PlusIcon} size="sm" />}
              onClick={() => setIsAddPickerOpen((v) => !v)}
            />
          </HStack>

          {isAddPickerOpen && (
            <div className="deai-provider-preset-grid">
              {PROVIDER_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  className="deai-provider-preset-btn"
                  onClick={() => addFromPreset(preset.id)}
                >
                  <span className="deai-provider-preset-top">
                    <span className="deai-provider-preset-name">{preset.name}</span>
                    <span className="deai-provider-preset-cat">
                      {PRESET_CATEGORY_LABEL[preset.category] ?? preset.category}
                    </span>
                  </span>
                  <span className="deai-provider-preset-desc">{preset.description}</span>
                </button>
              ))}
            </div>
          )}

          <div className="deai-provider-list" role="listbox" aria-label="已配置的模型供应商">
            {profiles.map((p) => {
              const isSelected = p.id === current?.id;
              const isActive = p.id === activeProfileId;
              const isReady = Boolean(p.apiKey.trim()) || p.presetId === 'ollama';
              const status = testStatuses[p.id];

              return (
                <div
                  key={p.id}
                  role="option"
                  tabIndex={0}
                  aria-selected={isSelected}
                  className="deai-provider-item"
                  data-selected={isSelected ? 'true' : 'false'}
                  onClick={() => setSelectedId(p.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setSelectedId(p.id);
                    }
                  }}
                >
                  <div className="deai-provider-item-main">
                    <span
                      className="deai-provider-dot"
                      data-ready={isReady ? 'true' : 'false'}
                      title={isReady ? '已配置密钥或免密端点' : '尚未填写 API Key'}
                    />
                    <span className="deai-provider-name">{p.name}</span>
                    {isActive && <Badge variant="success" label="默认" />}
                    <Badge variant="neutral" label={SHORT_WIRE_LABEL[p.wireFormat]} />
                    {status && (
                      <Badge
                        variant={status.ok ? 'info' : 'error'}
                        label={status.label}
                      />
                    )}
                  </div>
                  <div className="deai-provider-item-sub">
                    <span className="deai-mono">{p.model || '未填模型'}</span>
                    <span className="deai-provider-url">{p.baseUrl}</span>
                  </div>
                </div>
              );
            })}
          </div>
        </VStack>
      </Card>

      {/* Selected Provider Detail Editor */}
      {current && (
        <ProviderProfileForm
          profile={current}
          isActive={isCurrentActive}
          canDelete={profiles.length > 1}
          isFetchingModels={isFetchingModels}
          isTesting={isTesting}
          onUpdate={updateCurrent}
          onSetActive={() => setAsActive(current.id)}
          onDuplicate={duplicateCurrent}
          onDelete={removeCurrent}
          onFetchModels={() => void handleFetchModels()}
          onTestConnection={() => void handleTest()}
          actionIcons={{
            setActive: <Icon icon={CheckCircleIcon} size="sm" />,
            duplicate: <Icon icon={DocumentDuplicateIcon} size="sm" />,
            delete: <Icon icon={TrashIcon} size="sm" />,
          }}
        />
      )}
    </VStack>
  );
}
