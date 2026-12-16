import {
  AdjustmentsHorizontalIcon,
  ArrowPathIcon,
  Bars3BottomLeftIcon,
  FunnelIcon,
  ShieldExclamationIcon,
  SparklesIcon,
  WrenchScrewdriverIcon,
} from '@heroicons/react/24/outline';
import { Button } from '@astryxdesign/core/Button';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Switch } from '@astryxdesign/core/Switch';
import { Slider } from '@astryxdesign/core/Slider';
import { VStack } from '@astryxdesign/core/VStack';
import { resetPolicyToRecommended, type InkwashPolicyConfig } from '@inkwash/core';
import { SettingsCard, SettingsRow } from '../SettingsPrimitives';

export interface ThresholdsPanelProps {
  policy: InkwashPolicyConfig;
  onChangePolicy: (next: InkwashPolicyConfig) => void;
}

export function ThresholdsPanel({ policy, onChangePolicy }: ThresholdsPanelProps) {
  const isOff = policy.targetLevel === 'off';
  const segValue = Math.min(0.6, Math.max(0.03, policy.skipThresholdSegment));
  const winValue = Math.min(0.8, Math.max(0.08, policy.skipThresholdWindowMax));

  return (
    <VStack gap={4} align="stretch">
      <SettingsCard title="检测达标门控">
        <SettingsRow
          icon={FunnelIcon}
          title="整段异味阈值"
          description="整段异味指数低于此值时视为整篇达标（0.03～0.60，切换目标档位时自动更新）。"
          control={
            <div style={{ width: 190 }}>
              <Slider
                label="整段异味阈值"
                isLabelHidden
                min={0.03}
                max={0.6}
                step={0.01}
                value={segValue}
                isDisabled={isOff}
                valueDisplay="text"
                formatValue={(v: number) => (isOff ? '已关闭' : v.toFixed(2))}
                onChange={(v: number) =>
                  onChangePolicy({ ...policy, skipThresholdSegment: Number(v.toFixed(2)) })
                }
              />
            </div>
          }
        />

        <SettingsRow
          icon={AdjustmentsHorizontalIcon}
          title="265 字短窗异味阈值"
          description="短窗热力图高亮及定点精修的触发警戒线（0.08～0.80）。"
          control={
            <div style={{ width: 190 }}>
              <Slider
                label="265 字短窗异味阈值"
                isLabelHidden
                min={0.08}
                max={0.8}
                step={0.01}
                value={winValue}
                isDisabled={isOff}
                valueDisplay="text"
                formatValue={(v: number) => (isOff ? '已关闭' : v.toFixed(2))}
                onChange={(v: number) => {
                  const rounded = Number(v.toFixed(2));
                  onChangePolicy({
                    ...policy,
                    skipThresholdWindowMax: rounded,
                    surgicalThreshold: Math.max(0.05, rounded),
                  });
                }}
              />
            </div>
          }
        />
      </SettingsCard>

      <SettingsCard title="精修与质量守卫">
        <SettingsRow
          icon={WrenchScrewdriverIcon}
          title="热点短窗二次精修"
          description="整章精修完成后，自动对残余高分短窗执行定向二次精修。"
          control={
            <Switch
              label="热点短窗二次精修"
              isLabelHidden
              value={policy.surgicalSecondPass}
              onChange={(checked) => onChangePolicy({ ...policy, surgicalSecondPass: checked })}
            />
          }
        />

        <SettingsRow
          icon={AdjustmentsHorizontalIcon}
          title="整章改写分块字数"
          description="整章精修第一轮的单块目标字数（400～2200 字，推荐 650 字；过大易浅抄或缩水）。"
          control={
            <div style={{ width: 190 }}>
              <Slider
                label="整章改写分块字数"
                isLabelHidden
                min={400}
                max={2200}
                step={50}
                value={policy.chunkChars}
                valueDisplay="text"
                formatValue={(v: number) => `${Math.round(v)} 字`}
                onChange={(v: number) => onChangePolicy({ ...policy, chunkChars: Math.round(v) })}
              />
            </div>
          }
        />

        <SettingsRow
          icon={ArrowPathIcon}
          title="局部精修最大轮次"
          description="允许引擎在单次整章任务内最多执行的滑窗精修轮次（1～5 轮，推荐 4 轮）。"
          control={
            <div style={{ width: 190 }}>
              <Slider
                label="局部精修最大轮次"
                isLabelHidden
                min={1}
                max={5}
                step={1}
                value={policy.surgicalMaxRounds}
                valueDisplay="text"
                formatValue={(v: number) => `${v} 轮`}
                onChange={(v: number) =>
                  onChangePolicy({ ...policy, surgicalMaxRounds: Math.round(v) })
                }
              />
            </div>
          }
        />

        <SettingsRow
          icon={SparklesIcon}
          title="候选择优数"
          description="每个局部精修块并发生成候选并择优的数量（1～4 个，推荐 4 选 1）。"
          control={
            <div style={{ width: 190 }}>
              <Slider
                label="候选择优数"
                isLabelHidden
                min={1}
                max={4}
                step={1}
                value={policy.surgicalBestOf}
                valueDisplay="text"
                formatValue={(v: number) => `${v} 选 1`}
                onChange={(v: number) =>
                  onChangePolicy({ ...policy, surgicalBestOf: Math.round(v) })
                }
              />
            </div>
          }
        />

        <SettingsRow
          icon={Bars3BottomLeftIcon}
          title="合并零碎单句微段"
          description="改写前自动合并过短碎片段落（默认关闭，避免糊墙；仅在极端每句一行稿件时按需开启）。"
          control={
            <Switch
              label="合并零碎单句微段"
              isLabelHidden
              value={policy.coalesceMicroParagraphs}
              onChange={(checked) =>
                onChangePolicy({ ...policy, coalesceMicroParagraphs: checked })
              }
            />
          }
        />

        <SettingsRow
          icon={ShieldExclamationIcon}
          title="未达预期改写改存候选版本"
          description="开启后，若整章/区段精修降幅未达预期，将自动保存为候选版本供对比或手动采用，不直接覆盖当前工作稿。"
          control={
            <Switch
              label="未达预期改写改存候选版本"
              isLabelHidden
              value={policy.rejectIneffectiveRewrite}
              onChange={(checked) =>
                onChangePolicy({ ...policy, rejectIneffectiveRewrite: checked })
              }
            />
          }
        />

        <SettingsRow
          icon={ShieldExclamationIcon}
          title="改写保真策略"
          description="保真优先完整保留全部段落与细节；重构减脂仅锁核心事实，允许大删冗余空镜与废话。"
          control={
            <SegmentedControl
              label="改写保真策略"
              size="sm"
              value={policy.fidelityMode ?? 'preserve'}
              onChange={(v) => {
                if (v === 'preserve' || v === 'reconstruct') {
                  onChangePolicy({ ...policy, fidelityMode: v });
                }
              }}
            >
              <SegmentedControlItem value="preserve" label="保真优先" />
              <SegmentedControlItem value="reconstruct" label="重构减脂" />
            </SegmentedControl>
          }
        />

        <SettingsRow
          icon={ShieldExclamationIcon}
          title="句级事实门禁"
          description="滑窗精修择优时的句级杜撰拦截策略（推荐软拦截：拦截高置信杜撰且不误伤深改）。"
          control={
            <SegmentedControl
              label="句级事实门禁"
              size="sm"
              value={policy.lora2GateMode ?? 'soft'}
              onChange={(v) => {
                if (v === 'soft' || v === 'hard' || v === 'audit_only') {
                  onChangePolicy({ ...policy, lora2GateMode: v });
                }
              }}
            >
              <SegmentedControlItem value="soft" label="软拦截" />
              <SegmentedControlItem value="hard" label="严拦截" />
              <SegmentedControlItem value="audit_only" label="仅审计" />
            </SegmentedControl>
          }
        />

        <SettingsRow
          icon={ArrowPathIcon}
          title="重置为当前档位推荐参数"
          description="将分块字数（650）、滑窗轮次（4 轮 × 4 选 1）、保真策略与关闭预合段一键恢复到默认推荐值，保留当前处理模式与严格档位。"
          control={
            <Button
              label="恢复推荐参数"
              size="sm"
              variant="secondary"
              onClick={() => onChangePolicy(resetPolicyToRecommended(policy))}
            />
          }
        />
      </SettingsCard>
    </VStack>
  );
}
