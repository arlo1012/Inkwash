import { memo, type CSSProperties } from 'react';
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
  const isOff = policy.targetLevel === 'off';
  const segValue = Math.min(0.6, Math.max(0.03, policy.skipThresholdSegment));
  const winValue = Math.min(0.8, Math.max(0.08, policy.skipThresholdWindowMax));
  const sliderRowStyle = { '--slider-label-w': '52px' } as CSSProperties;

  return (
    <VStack gap={2} className="inkwash-compact-popover" style={{ width: 248 }}>
      <div className="inkwash-reader-setting-row">
        <span className="inkwash-section-kicker">模式</span>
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
      </div>

      <div className="inkwash-reader-setting-row">
        <span className="inkwash-section-kicker">档位</span>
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
      </div>

      <VStack gap={0.5}>
        <div className="inkwash-popover-slider-row" style={sliderRowStyle}>
          <span className="inkwash-popover-label">整段阈值</span>
          <Slider
            label="整段异味阈值"
            isLabelHidden
            valueDisplay="none"
            min={0.03}
            max={0.6}
            step={0.01}
            value={segValue}
            isDisabled={isOff}
            onChange={(v: number) =>
              onChange({ ...policy, skipThresholdSegment: Number(v.toFixed(2)) })
            }
          />
          <span className="inkwash-popover-val">{isOff ? '关闭' : segValue.toFixed(2)}</span>
        </div>

        <div className="inkwash-popover-slider-row" style={sliderRowStyle}>
          <span className="inkwash-popover-label">短窗阈值</span>
          <Slider
            label="265字短窗阈值"
            isLabelHidden
            valueDisplay="none"
            min={0.08}
            max={0.8}
            step={0.01}
            value={winValue}
            isDisabled={isOff}
            onChange={(v: number) => {
              const rounded = Number(v.toFixed(2));
              onChange({
                ...policy,
                skipThresholdWindowMax: rounded,
                surgicalThreshold: Math.max(0.05, rounded),
              });
            }}
          />
          <span className="inkwash-popover-val">{isOff ? '关闭' : winValue.toFixed(2)}</span>
        </div>
      </VStack>

      <HStack hAlign="between" vAlign="center" style={{ paddingTop: 2 }}>
        <button
          type="button"
          className="inkwash-act"
          onClick={() => onChange(resetPolicyToRecommended(policy))}
        >
          恢复默认
        </button>
        <button type="button" className="inkwash-act" onClick={onOpenFullSettings}>
          高级设置
        </button>
      </HStack>
    </VStack>
  );
});
