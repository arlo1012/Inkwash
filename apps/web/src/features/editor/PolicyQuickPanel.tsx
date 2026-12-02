import { memo } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Slider } from '@astryxdesign/core/Slider';
import {
  applyTargetLevelPreset,
  INKWASH_MODES,
  INKWASH_TARGET_LEVELS,
  resetPolicyToRecommended,
  type InkwashMode,
  type InkwashPolicyConfig,
  type TargetLevel,
} from '@inkwash/core';

export interface PolicyQuickPanelProps {
  policy: InkwashPolicyConfig;
  onChange: (next: InkwashPolicyConfig) => void;
  onOpenFullSettings: () => void;
}

const MODES: InkwashMode[] = ['engine-auto', 'llm-first', 'llm-only'];
const LEVELS: TargetLevel[] = ['all-green', 'balanced', 'relaxed', 'off'];

/**
 * Compact floating quick-control popover in the top toolbar so users can switch
 * mode/level and drag segment/window thresholds with immediate live heatmap feedback.
 */
export const PolicyQuickPanel = memo(function PolicyQuickPanel({
  policy,
  onChange,
  onOpenFullSettings,
}: PolicyQuickPanelProps) {
  const modeMeta = INKWASH_MODES[policy.inkwashMode];
  const levelMeta = INKWASH_TARGET_LEVELS[policy.targetLevel];
  const isOff = policy.targetLevel === 'off';
  const segValue = Math.min(0.6, Math.max(0.03, policy.skipThresholdSegment));
  const winValue = Math.min(0.8, Math.max(0.08, policy.skipThresholdWindowMax));

  return (
    <VStack gap={3} style={{ width: 320 }}>
      <div className="inkwash-reader-setting-row">
        <span className="inkwash-section-kicker">处理模式</span>
        <SegmentedControl
          label="处理模式"
          size="sm"
          layout="fill"
          value={policy.inkwashMode}
          onChange={(v) => {
            if (v === 'llm-first' || v === 'engine-auto' || v === 'llm-only') {
              onChange({ ...policy, inkwashMode: v });
            }
          }}
        >
          {MODES.map((id) => (
            <SegmentedControlItem key={id} value={id} label={INKWASH_MODES[id].shortLabel} />
          ))}
        </SegmentedControl>
        <span className="inkwash-meta-text">{modeMeta.label}</span>
      </div>

      <div className="inkwash-reader-setting-row">
        <span className="inkwash-section-kicker">严格档位</span>
        <SegmentedControl
          label="严格档位"
          size="sm"
          layout="fill"
          value={policy.targetLevel}
          onChange={(v) => {
            if (v === 'all-green' || v === 'balanced' || v === 'relaxed' || v === 'off') {
              onChange(applyTargetLevelPreset(policy, v));
            }
          }}
        >
          {LEVELS.map((id) => (
            <SegmentedControlItem
              key={id}
              value={id}
              label={INKWASH_TARGET_LEVELS[id].shortLabel}
            />
          ))}
        </SegmentedControl>
        <span className="inkwash-meta-text">{levelMeta.description}</span>
      </div>

      <Slider
        label="整段异味阈值"
        min={0.03}
        max={0.6}
        step={0.01}
        value={segValue}
        isDisabled={isOff}
        valueDisplay="text"
        formatValue={(v: number) => (isOff ? '已关闭' : v.toFixed(2))}
        onChange={(v: number) =>
          onChange({ ...policy, skipThresholdSegment: Number(v.toFixed(2)) })
        }
      />

      <Slider
        label="265字短窗阈值"
        min={0.08}
        max={0.8}
        step={0.01}
        value={winValue}
        isDisabled={isOff}
        valueDisplay="text"
        formatValue={(v: number) => (isOff ? '已关闭' : v.toFixed(2))}
        onChange={(v: number) => {
          const rounded = Number(v.toFixed(2));
          onChange({
            ...policy,
            skipThresholdWindowMax: rounded,
            surgicalThreshold: Math.max(0.05, rounded),
          });
        }}
      />

      <HStack hAlign="between" vAlign="center" style={{ paddingTop: 2 }}>
        <Button
          label="恢复当前档位推荐默认"
          size="sm"
          variant="ghost"
          onClick={() => onChange(resetPolicyToRecommended(policy))}
        />
        <Button label="高级设置…" size="sm" variant="ghost" onClick={onOpenFullSettings} />
      </HStack>
    </VStack>
  );
});
