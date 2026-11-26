import { useState } from 'react';
import {
  ArrowPathIcon,
  BoltIcon,
  CheckBadgeIcon,
  PlayCircleIcon,
  ShieldCheckIcon,
} from '@heroicons/react/24/outline';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { HStack } from '@astryxdesign/core/HStack';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Selector } from '@astryxdesign/core/Selector';
import { TextInput } from '@astryxdesign/core/TextInput';
import { VStack } from '@astryxdesign/core/VStack';
import {
  applyTargetLevelPreset,
  DEAI_MODES,
  DEAI_TARGET_LEVELS,
  type AgentExecutionMode,
  type DeaiMode,
  type DeaiPolicyConfig,
  type TargetLevel,
} from '@deai-studio/core';
import { CONTROL_WIDTH, SettingsCard, SettingsRow } from '../SettingsPrimitives';

export interface DeaiPolicyPanelProps {
  isFolderProject: boolean;
  activeFileName: string | null;
  projectDefaultPolicy: DeaiPolicyConfig;
  filePolicy: DeaiPolicyConfig;
  hasFileOverride: boolean;
  executionMode: AgentExecutionMode;
  maxLoopSteps: number;
  onChangePolicy: (next: DeaiPolicyConfig, scope: 'project' | 'file') => void;
  onResetFileOverride: () => void;
  onChangeExecutionMode: (mode: AgentExecutionMode) => void;
  onChangeMaxLoopSteps: (steps: number) => void;
}

export function DeaiPolicyPanel({
  isFolderProject,
  activeFileName,
  projectDefaultPolicy,
  filePolicy,
  hasFileOverride,
  executionMode,
  maxLoopSteps,
  onChangePolicy,
  onResetFileOverride,
  onChangeExecutionMode,
  onChangeMaxLoopSteps,
}: DeaiPolicyPanelProps) {
  const [scope, setScope] = useState<'project' | 'file'>(
    isFolderProject && hasFileOverride ? 'file' : 'project',
  );
  const effectiveScope: 'project' | 'file' = isFolderProject && activeFileName ? scope : 'project';
  const policy = effectiveScope === 'file' ? filePolicy : projectDefaultPolicy;

  return (
    <VStack gap={4} align="stretch">
      {isFolderProject && activeFileName && (
        <HStack gap={2} align="center" justify="between" style={{ flexWrap: 'wrap' }}>
          <HStack gap={1.5} align="center" style={{ flexWrap: 'wrap' }}>
            <SegmentedControl
              label="策略作用范围"
              size="sm"
              value={effectiveScope}
              onChange={(v) => {
                if (v === 'project' || v === 'file') setScope(v);
              }}
            >
              <SegmentedControlItem value="project" label="整个文件夹默认" />
              <SegmentedControlItem value="file" label={`仅当前文件 (${activeFileName})`} />
            </SegmentedControl>
            {hasFileOverride && <Badge variant="info" label="当前文件已独立覆盖" />}
          </HStack>
          {hasFileOverride && (
            <Button
              label="恢复继承项目默认"
              size="sm"
              variant="ghost"
              onClick={() => {
                onResetFileOverride();
                setScope('project');
              }}
            />
          )}
        </HStack>
      )}

      <SettingsCard
        title={
          effectiveScope === 'file' && activeFileName
            ? `单文件独立策略 · ${activeFileName}`
            : '核心策略（项目默认）'
        }
      >
        <SettingsRow
          icon={BoltIcon}
          title="去味处理模式"
          description={DEAI_MODES[policy.deaiMode].description}
          control={
            <Selector
              label="去味处理模式"
              isLabelHidden
              width={CONTROL_WIDTH}
              value={policy.deaiMode}
              options={(Object.keys(DEAI_MODES) as DeaiMode[]).map((id) => ({
                value: id,
                label: DEAI_MODES[id].shortLabel,
                description: DEAI_MODES[id].label,
              }))}
              onChange={(v) => {
                if (v === 'engine-auto' || v === 'llm-first' || v === 'llm-only') {
                  onChangePolicy({ ...policy, deaiMode: v }, effectiveScope);
                }
              }}
            />
          }
        />

        <SettingsRow
          icon={CheckBadgeIcon}
          title="优化目标档位"
          description={DEAI_TARGET_LEVELS[policy.targetLevel].description}
          control={
            <Selector
              label="优化目标档位"
              isLabelHidden
              width={CONTROL_WIDTH}
              value={policy.targetLevel}
              options={(Object.keys(DEAI_TARGET_LEVELS) as TargetLevel[]).map((id) => ({
                value: id,
                label: DEAI_TARGET_LEVELS[id].shortLabel,
                description: DEAI_TARGET_LEVELS[id].label,
              }))}
              onChange={(v) => {
                if (v === 'all-green' || v === 'balanced' || v === 'relaxed' || v === 'off') {
                  onChangePolicy(applyTargetLevelPreset(policy, v), effectiveScope);
                }
              }}
            />
          }
        />
      </SettingsCard>

      <SettingsCard title="对话助手闭环控制">
        <SettingsRow
          icon={ShieldCheckIcon}
          title="执行确认方式"
          description={
            executionMode === 'auto'
              ? '自动按策略多轮检测、修改与复检，直至达标或触达步数上限。'
              : '每次修改正文或调用引擎前暂停，等待你批准或补充指导意见。'
          }
          control={
            <SegmentedControl
              label="执行确认方式"
              size="sm"
              value={executionMode}
              onChange={(v) => {
                if (v === 'auto' || v === 'step') onChangeExecutionMode(v);
              }}
            >
              <SegmentedControlItem value="auto" label="全自动" />
              <SegmentedControlItem value="step" label="步进审批" />
            </SegmentedControl>
          }
        />

        <SettingsRow
          icon={ArrowPathIcon}
          title="助手优先最大自改轮次"
          description="处于「助手优先」模式时，超过该轮次仍未达标则自动转引擎兜底（1～5）。"
          control={
            <TextInput
              label="助手优先最大自改轮次"
              isLabelHidden
              width={110}
              value={String(policy.maxLlmAttempts)}
              onChange={(v) => {
                const n = Number.parseInt(v, 10);
                if (Number.isSafeInteger(n) && n >= 1 && n <= 5) {
                  onChangePolicy({ ...policy, maxLlmAttempts: n }, effectiveScope);
                }
              }}
            />
          }
        />

        <SettingsRow
          icon={PlayCircleIcon}
          title="单次对话最大自动步数"
          description="限制单轮对话最多连续执行的工具步数，避免意外无限循环（1～12）。"
          control={
            <TextInput
              label="单次对话最大自动步数"
              isLabelHidden
              width={110}
              value={String(maxLoopSteps)}
              onChange={(v) => {
                const n = Number.parseInt(v, 10);
                if (Number.isSafeInteger(n) && n >= 1 && n <= 12) {
                  onChangeMaxLoopSteps(n);
                }
              }}
            />
          }
        />
      </SettingsCard>

      {isFolderProject && (
        <span className="deai-meta-text">
          提示：切换作用范围即可为单个章节独立调整模式或档位，不影响文件夹内其他文件。
        </span>
      )}
    </VStack>
  );
}
