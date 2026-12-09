import { useEffect, useMemo, useRef, useState } from 'react';
import { AdjustmentsHorizontalIcon, ChevronDownIcon } from '@heroicons/react/24/outline';
import { MAX_TOKENS_LIMIT, type ProviderProfile, type WireFormat } from '@inkwash/core';

type EffortId = 'none' | 'low' | 'medium' | 'high';
const EFFORTS: ReadonlyArray<{ id: EffortId; label: string }> = [
  { id: 'none', label: '关' },
  { id: 'low', label: '低' },
  { id: 'medium', label: '中' },
  { id: 'high', label: '高' },
];
const BUDGETS: Record<EffortId, number> = { none: 0, low: 2048, medium: 8192, high: 16384 };
const usesBudget = (wf: WireFormat) => wf === 'anthropic-messages' || wf === 'google-gemini';
const supportsEffort = (wf: WireFormat) => wf !== 'prompt-fallback';

function currentEffort(profile: ProviderProfile): EffortId {
  if (usesBudget(profile.wireFormat)) {
    const b = profile.parameters.thinkingBudget ?? 0;
    if (b < 1024) return 'none';
    if (b <= BUDGETS.low) return 'low';
    if (b <= BUDGETS.medium) return 'medium';
    return 'high';
  }
  return profile.parameters.reasoningEffort ?? 'none';
}

export function effortPatch(
  profile: ProviderProfile,
  effort: EffortId,
): ProviderProfile['parameters'] {
  const params = profile.parameters;
  if (!usesBudget(profile.wireFormat)) return { ...params, reasoningEffort: effort };
  const thinkingBudget = BUDGETS[effort];
  const maxTokens =
    profile.wireFormat === 'anthropic-messages' && thinkingBudget > 0
      ? Math.min(MAX_TOKENS_LIMIT, Math.max(params.maxTokens, thinkingBudget + 4096))
      : params.maxTokens;
  return { ...params, thinkingBudget, maxTokens };
}

export interface InkwashModelSelectorProps {
  profiles: ProviderProfile[];
  activeProfile: ProviderProfile;
  onSelect: (profileId: string, modelId: string) => void;
  onChangeEffort: (profileId: string, parameters: ProviderProfile['parameters']) => void;
  onManageProviders: () => void;
}

export function InkwashModelSelector({
  profiles,
  activeProfile,
  onSelect,
  onChangeEffort,
  onManageProviders,
}: InkwashModelSelectorProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    return profiles
      .map((p) => {
        const ids = new Set<string>();
        const models: Array<{ id: string; label: string }> = [];
        const push = (id: string, label: string) => {
          if (!id || ids.has(id)) return;
          ids.add(id);
          if (!q || id.toLowerCase().includes(q) || label.toLowerCase().includes(q) || p.name.toLowerCase().includes(q)) {
            models.push({ id, label });
          }
        };
        push(p.model, p.availableModels.find((m) => m.id === p.model)?.label ?? p.model);
        for (const m of p.availableModels) push(m.id, m.label);
        return { profile: p, models };
      })
      .filter((g) => g.models.length > 0);
  }, [profiles, query]);

  const activeLabel =
    activeProfile.availableModels.find((m) => m.id === activeProfile.model)?.label ??
    (activeProfile.model || '选择模型');
  const effort = currentEffort(activeProfile);

  return (
    <div ref={wrapRef} className="iw-model-sel">
      <button
        type="button"
        className="iw-chat-ghost-btn iw-model-trigger"
        onClick={() => setOpen((v) => !v)}
        title={`${activeProfile.name} · ${activeLabel}`}
      >
        <span className="iw-truncate">{activeLabel}</span>
        {supportsEffort(activeProfile.wireFormat) && (
          <span className="iw-model-effort-tag">{EFFORTS.find((e) => e.id === effort)?.label ?? '关'}</span>
        )}
        <ChevronDownIcon className="iw-ico-xs" />
      </button>
      {open && (
        <div className="iw-model-pop" role="dialog" aria-label="模型选择">
          <input
            type="text"
            className="iw-model-search"
            placeholder="搜索模型…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            autoFocus
          />
          <div className="iw-model-list">
            {groups.length === 0 ? (
              <div className="iw-model-empty">无匹配模型</div>
            ) : (
              groups.map(({ profile, models }) => (
                <div key={profile.id} className="iw-model-group">
                  <div className="iw-model-group-title">{profile.name}</div>
                  {models.map((m) => {
                    const selected = profile.id === activeProfile.id && m.id === activeProfile.model;
                    return (
                      <button
                        key={`${profile.id}::${m.id}`}
                        type="button"
                        className="iw-model-item"
                        data-active={selected ? 'true' : 'false'}
                        onClick={() => {
                          onSelect(profile.id, m.id);
                          setOpen(false);
                        }}
                      >
                        <span className="iw-truncate">{m.label}</span>
                      </button>
                    );
                  })}
                </div>
              ))
            )}
          </div>
          {supportsEffort(activeProfile.wireFormat) && (
            <div className="iw-effort-row">
              <span>{usesBudget(activeProfile.wireFormat) ? '思考预算' : '推理强度'}</span>
              <div className="iw-effort-pills">
                {EFFORTS.map((e) => (
                  <button
                    key={e.id}
                    type="button"
                    className="iw-effort-pill"
                    data-active={effort === e.id ? 'true' : 'false'}
                    onClick={() => onChangeEffort(activeProfile.id, effortPatch(activeProfile, e.id))}
                  >
                    {e.label}
                  </button>
                ))}
              </div>
            </div>
          )}
          <button
            type="button"
            className="iw-model-manage-btn"
            onClick={() => {
              setOpen(false);
              onManageProviders();
            }}
          >
            <AdjustmentsHorizontalIcon className="iw-ico-xs" />
            管理供应商（{profiles.length}）
          </button>
        </div>
      )}
    </div>
  );
}
