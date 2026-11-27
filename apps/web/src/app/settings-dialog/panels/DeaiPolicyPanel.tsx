import { useState } from 'react';
import {
  ArrowPathIcon,
  BoltIcon,
  CheckBadgeIcon,
  MagnifyingGlassIcon,
  PencilSquareIcon,
  PlayCircleIcon,
  ShieldCheckIcon,
} from '@heroicons/react/24/outline';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { HStack } from '@astryxdesign/core/HStack';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Selector } from '@astryxdesign/core/Selector';
import { Switch } from '@astryxdesign/core/Switch';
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
import type { AutoRescanPrefs } from '../../../features/workspace/hooks/useWorkspaceStore';
import { CONTROL_WIDTH, SettingsCard, SettingsRow } from '../SettingsPrimitives';

export interface DeaiPolicyPanelProps {
  isFolderProject: boolean;
  activeFileName: string | null;
  projectDefaultPolicy: DeaiPolicyConfig;
  filePolicy: DeaiPolicyConfig;
  hasFileOverride: boolean;
  executionMode: AgentExecutionMode;
  maxLoopSteps: number;
  autoRescan: AutoRescanPrefs;
  onChangePolicy: (next: DeaiPolicyConfig, scope: 'project' | 'file') => void;
  onResetFileOverride: () => void;
  onChangeExecutionMode: (mode: AgentExecutionMode) => void;
  onChangeMaxLoopSteps: (steps: number) => void;
  onChangeAutoRescan: (next: AutoRescanPrefs) => void;
}

export function DeaiPolicyPanel({
  isFolderProject,
  activeFileName,
  projectDefaultPolicy,
  filePolicy,
  hasFileOverride,
  executionMode,
  maxLoopSteps,
  autoRescan,
  onChangePolicy,
  onResetFileOverride,
  onChangeExecutionMode,
  onChangeMaxLoopSteps,
  onChangeAutoRescan,
}: DeaiPolicyPanelProps) {
  const isStepCapped = maxLoopSteps > 0;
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
              ? '自动按策略多轮检测、修改与复检，由助手判断何时结束（可随时点停止）。'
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
          title="单轮自动步数"
          description={
            isStepCapped
              ? `每轮对话最多连续执行 ${maxLoopSteps} 步工具调用，到达后暂停等待你的指示。`
              : '不限步数：助手自行决定何时结束本轮，需要时可随时点「停止」。'
          }
          control={
            <HStack gap={1.5} align="center">
              <Switch
                label="限制单轮步数"
                value={isStepCapped}
                onChange={(on) => onChangeMaxLoopSteps(on ? 30 : 0)}
              />
              {isStepCapped && (
                <TextInput
                  label="单轮最大步数"
                  isLabelHidden
                  width={90}
                  value={String(maxLoopSteps)}
                  onChange={(v) => {
                    const n = Number.parseInt(v, 10);
                    if (Number.isSafeInteger(n) && n >= 1 && n <= 999) onChangeMaxLoopSteps(n);
                  }}
                />
              )}
            </HStack>
          }
        />
      </SettingsCard>

      <SettingsCard title="修改后自动复检">
        <SettingsRow
          icon={PencilSquareIcon}
          title="手动编辑保存后重新检测"
          description="双击改段、多段编辑或全文编辑保存为新版本后，自动对新版本重新检测，热力图与页边问题随之刷新。"
          control={
            <Switch
              label="手动编辑保存后重新检测"
              isLabelHidden
              value={autoRescan.afterManualEdit}
              onChange={(on) => onChangeAutoRescan({ ...autoRescan, afterManualEdit: on })}
            />
          }
        />
        <SettingsRow
          icon={MagnifyingGlassIcon}
          title="引擎精修后重新检测"
          description="在正文中选段点「引擎精修」完成后自动复检（助手执行的精修由助手自己决定是否复检）。"
          control={
            <Switch
              label="引擎精修后重新检测"
              isLabelHidden
              value={autoRescan.afterEnginePatch}
              onChange={(on) => onChangeAutoRescan({ ...autoRescan, afterEnginePatch: on })}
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
