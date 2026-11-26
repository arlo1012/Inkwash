import {
  AdjustmentsHorizontalIcon,
  ArrowPathIcon,
  Bars3BottomLeftIcon,
  FunnelIcon,
  ShieldExclamationIcon,
  SparklesIcon,
  WrenchScrewdriverIcon,
} from '@heroicons/react/24/outline';
import { Switch } from '@astryxdesign/core/Switch';
import { TextInput } from '@astryxdesign/core/TextInput';
import { VStack } from '@astryxdesign/core/VStack';
import type { DeaiPolicyConfig } from '@deai-studio/core';
import { SettingsCard, SettingsRow } from '../SettingsPrimitives';

export interface ThresholdsPanelProps {
  policy: DeaiPolicyConfig;
  onChangePolicy: (next: DeaiPolicyConfig) => void;
}

export function ThresholdsPanel({ policy, onChangePolicy }: ThresholdsPanelProps) {
  return (
    <VStack gap={4} align="stretch">
      <SettingsCard title="检测达标门控">
        <SettingsRow
          icon={FunnelIcon}
          title="整段达标阈值"
          description="整段检测概率低于此值时视为整篇达标（0～1，切换目标档位时自动更新）。"
          control={
            <TextInput
              label="整段达标阈值"
              isLabelHidden
              width={110}
              value={String(policy.skipThresholdSegment)}
              onChange={(v) => {
                const n = Number(v);
                if (Number.isFinite(n) && n >= 0 && n <= 1) {
                  onChangePolicy({ ...policy, skipThresholdSegment: n });
                }
              }}
            />
          }
        />

        <SettingsRow
          icon={AdjustmentsHorizontalIcon}
          title="265 字短窗达标阈值"
          description="短窗热力图高亮及局部精修的触发警戒线（0～1）。"
          control={
            <TextInput
              label="265 字短窗达标阈值"
              isLabelHidden
              width={110}
              value={String(policy.skipThresholdWindowMax)}
              onChange={(v) => {
                const n = Number(v);
                if (Number.isFinite(n) && n >= 0 && n <= 1) {
                  onChangePolicy({
                    ...policy,
                    skipThresholdWindowMax: n,
                    surgicalThreshold: Math.max(0.2, n),
                  });
                }
              }}
            />
          }
        />
      </SettingsCard>

      <SettingsCard title="精修与质量守卫">
        <SettingsRow
          icon={WrenchScrewdriverIcon}
          title="热点短窗二次精修"
          description="整章去味完成后，自动对残余高分短窗执行定向二次精修。"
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
          icon={ArrowPathIcon}
          title="局部精修最大轮次"
          description="允许引擎在单次整章任务内最多执行的精修轮次（1～3）。"
          control={
            <TextInput
              label="局部精修最大轮次"
              isLabelHidden
              width={110}
              value={String(policy.surgicalMaxRounds)}
              onChange={(v) => {
                const n = Number.parseInt(v, 10);
                if (Number.isSafeInteger(n) && n >= 1 && n <= 3) {
                  onChangePolicy({ ...policy, surgicalMaxRounds: n });
                }
              }}
            />
          }
        />

        <SettingsRow
          icon={SparklesIcon}
          title="候选择优数"
          description="每个局部精修块并发生成候选并择优的数量（1～4）。"
          control={
            <TextInput
              label="候选择优数"
              isLabelHidden
              width={110}
              value={String(policy.surgicalBestOf)}
              onChange={(v) => {
                const n = Number.parseInt(v, 10);
                if (Number.isSafeInteger(n) && n >= 1 && n <= 4) {
                  onChangePolicy({ ...policy, surgicalBestOf: n });
                }
              }}
            />
          }
        />

        <SettingsRow
          icon={Bars3BottomLeftIcon}
          title="合并零碎单句微段"
          description="自动整理过短碎片段落以改善节奏流畅度。"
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
          title="拦截低效或保真退化改写"
          description="当改写未有效降低 AI 概率或出现严重人称/文风退化时，自动拦截并保护原稿。"
          control={
            <Switch
              label="拦截低效或保真退化改写"
              isLabelHidden
              value={policy.rejectIneffectiveRewrite}
              onChange={(checked) =>
                onChangePolicy({ ...policy, rejectIneffectiveRewrite: checked })
              }
            />
          }
        />
      </SettingsCard>
    </VStack>
  );
}
