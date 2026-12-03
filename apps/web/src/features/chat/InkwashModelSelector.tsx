import { useMemo } from 'react';
import { Button } from '@/components/ui/button';
import { Settings2Icon } from 'lucide-react';
import { MAX_TOKENS_LIMIT, type ProviderProfile, type WireFormat } from '@inkwash/core';
import {
  ModelSelector,
  type ModelOption,
  type ModelSelectorEffortOption,
} from '@/components/assistant-ui/elements/model-selector.aui';

/**
 * Official assistant-ui ModelSelector, controlled by the provider profiles:
 * the value is `profileId::modelId`, and the effort row writes the profile's
 * own reasoning parameter for its wire format.
 */

type EffortId = 'none' | 'low' | 'medium' | 'high';

const EFFORTS: readonly ModelSelectorEffortOption[] = [
  { id: 'none', name: '关' },
  { id: 'low', name: '低' },
  { id: 'medium', name: '中' },
  { id: 'high', name: '高' },
];

/** Thinking budgets (tokens) used for formats that take a budget instead of an effort level. */
const BUDGETS: Record<EffortId, number> = { none: 0, low: 2048, medium: 8192, high: 16384 };

const usesBudget = (wf: WireFormat) => wf === 'anthropic-messages' || wf === 'google-gemini';
const supportsEffort = (wf: WireFormat) => wf !== 'prompt-fallback';

const SEP = '::';
const optionId = (profileId: string, modelId: string) => `${profileId}${SEP}${modelId}`;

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

/** Parameter patch that applies an effort level to a profile. */
export function effortPatch(
  profile: ProviderProfile,
  effort: EffortId,
): ProviderProfile['parameters'] {
  const params = profile.parameters;
  if (!usesBudget(profile.wireFormat)) return { ...params, reasoningEffort: effort };
  const thinkingBudget = BUDGETS[effort];
  // Claude rejects a budget >= max output tokens: leave room for the answer itself.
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
  const groups = useMemo(
    () =>
      profiles.map((p) => {
        const ids = new Set<string>();
        const models: ModelOption[] = [];
        const push = (id: string, label: string) => {
          if (!id || ids.has(id)) return;
          ids.add(id);
          models.push({
            id: optionId(p.id, id),
            name: label,
            description: p.name,
            keywords: [p.name, id],
            ...(supportsEffort(p.wireFormat) ? { efforts: EFFORTS } : {}),
          });
        };
        push(p.model, p.availableModels.find((m) => m.id === p.model)?.label ?? p.model);
        for (const m of p.availableModels) push(m.id, m.label);
        return { profile: p, models };
      }),
    [profiles],
  );
  const visibleGroups = useMemo(() => groups.filter((g) => g.models.length > 0), [groups]);
  const allModels = useMemo(() => visibleGroups.flatMap((g) => g.models), [visibleGroups]);

  return (
    <ModelSelector.Root
      models={allModels}
      value={activeProfile.model ? optionId(activeProfile.id, activeProfile.model) : undefined}
      onValueChange={(v) => {
        const i = v.indexOf(SEP);
        if (i > 0) onSelect(v.slice(0, i), v.slice(i + SEP.length));
      }}
      effort={supportsEffort(activeProfile.wireFormat) ? currentEffort(activeProfile) : undefined}
      onEffortChange={(e) => {
        if (e === 'none' || e === 'low' || e === 'medium' || e === 'high') {
          onChangeEffort(activeProfile.id, effortPatch(activeProfile, e));
        }
      }}
    >
      <ModelSelector.Trigger variant="ghost" size="sm" className="tw:max-w-[15rem]" />
      <ModelSelector.Content side="top" className="tw:w-80">
        <ModelSelector.Search />
        <ModelSelector.List>
          <ModelSelector.Empty />
          {visibleGroups.map(({ profile, models }, gi) => (
            <div key={profile.id}>
              {gi > 0 && <ModelSelector.Separator />}
              <ModelSelector.Group heading={profile.name}>
                {models.map((m) => (
                  <ModelSelector.Item key={m.id} model={m} />
                ))}
              </ModelSelector.Group>
            </div>
          ))}
        </ModelSelector.List>
        <ModelSelector.Effort
          label={usesBudget(activeProfile.wireFormat) ? '思考预算' : '推理强度'}
        />
        <Button
          variant="ghost"
          size="sm"
          className="tw:text-muted-foreground tw:w-full tw:justify-start tw:rounded-none tw:border-t tw:text-xs"
          onClick={onManageProviders}
        >
          <Settings2Icon className="tw:size-3.5" />
          管理模型供应商（{profiles.length} 个）…
        </Button>
      </ModelSelector.Content>
    </ModelSelector.Root>
  );
}
