import { useEffect, useMemo, useState } from 'react';
import { ArrowDownTrayIcon, CloudArrowUpIcon } from '@heroicons/react/24/outline';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { Divider } from '@astryxdesign/core/Divider';
import { Grid } from '@astryxdesign/core/Grid';
import { Icon } from '@astryxdesign/core/Icon';
import { HStack, Layout, LayoutContent, LayoutFooter, VStack } from '@astryxdesign/core/Layout';
import { Selector } from '@astryxdesign/core/Selector';
import { Switch } from '@astryxdesign/core/Switch';
import { Text } from '@astryxdesign/core/Text';
import { TextArea } from '@astryxdesign/core/TextArea';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useToast } from '@astryxdesign/core/Toast';
import { Token } from '@astryxdesign/core/Token';
import {
  buildEditTracePayload,
  TRACE_PRESET_TAGS,
  TRACE_VERDICT_LABELS,
  type ChatTurn,
  type TraceVerdict,
  type WorkspaceProject,
} from '@inkwash/core';
import { uploadEditTrace } from '../../../infra/api/traces';

export interface UploadTraceDialogProps {
  isOpen: boolean;
  onClose: () => void;
  project: WorkspaceProject;
  turns: readonly ChatTurn[];
  modelId?: string | null;
  assistantModel?: string | null;
  lastUploadedHeadId?: string | null;
  onUploaded: (result: { id: string; headRevisionId: string; payloadBytes: number }) => void;
}

const VERDICT_OPTIONS = (Object.keys(TRACE_VERDICT_LABELS) as TraceVerdict[]).map((value) => ({
  value,
  label: TRACE_VERDICT_LABELS[value],
}));

function formatDuration(sec: number): string {
  if (sec < 60) return `${sec} 秒`;
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  if (mins < 60) return rem > 0 ? `${mins} 分 ${rem} 秒` : `${mins} 分钟`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hrs} 小时 ${remMins} 分` : `${hrs} 小时`;
}

function formatProb(value: number | null): string {
  if (value === null) return '—';
  return `${(value * 100).toFixed(1)}%`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function guessDefaultVerdict(project: WorkspaceProject): TraceVerdict {
  const head = project.revisions[project.headRevisionId];
  const summary = head?.scanReport?.summary;
  if (summary) {
    const failedSeg = summary.segmentAiProb > project.policy.skipThresholdSegment;
    const failedWin =
      summary.windowMaxAiProb !== null &&
      summary.windowMaxAiProb > project.policy.skipThresholdWindowMax;
    if (failedSeg || failedWin) return 'unresolved_internal';
    return 'dual_green_good';
  }
  return 'other';
}

export function UploadTraceDialog({
  isOpen,
  onClose,
  project,
  turns,
  modelId = null,
  assistantModel = null,
  lastUploadedHeadId = null,
  onUploaded,
}: UploadTraceDialogProps) {
  const showToast = useToast();
  const [verdict, setVerdict] = useState<TraceVerdict>(() => guessDefaultVerdict(project));
  const [zhuqueResult, setZhuqueResult] = useState('');
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const [includeSideBranches, setIncludeSideBranches] = useState(true);
  const [includeChatTurns, setIncludeChatTurns] = useState(true);
  const [uploading, setUploading] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setVerdict(guessDefaultVerdict(project));
    setZhuqueResult('');
    setSelectedTags([]);
    setNote('');
    setIncludeSideBranches(true);
    setIncludeChatTurns(true);
  }, [isOpen, project]);

  const payload = useMemo(
    () =>
      buildEditTracePayload({
        project,
        turns,
        modelId,
        assistantModel,
        verdict,
        zhuqueResult,
        tags: selectedTags,
        note,
        includeSideBranches,
        includeChatTurns,
      }),
    [
      assistantModel,
      includeChatTurns,
      includeSideBranches,
      modelId,
      note,
      project,
      selectedTags,
      turns,
      verdict,
      zhuqueResult,
    ],
  );

  const estimatedBytes = useMemo(() => {
    try {
      return new TextEncoder().encode(JSON.stringify(payload)).length;
    } catch {
      return 0;
    }
  }, [payload]);

  const toggleTag = (tag: string) => {
    setSelectedTags((prev) =>
      prev.includes(tag) ? prev.filter((item) => item !== tag) : [...prev, tag].slice(0, 16),
    );
  };

  const handleExportLocal = () => {
    const safeTitle = (project.title || 'chapter').replace(/[^\w一-龥-]+/gu, '_').slice(0, 48);
    const shortHash = project.revisions[project.headRevisionId]?.shortHash ?? 'head';
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `inkwash-trace-${safeTitle}-${shortHash}.json`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
    showToast({ body: '已导出本地改造轨迹 JSON', uniqueID: 'trace-export-local' });
  };

  const handleUpload = async () => {
    setUploading(true);
    try {
      const res = await uploadEditTrace(payload);
      onUploaded({
        id: res.id,
        headRevisionId: payload.headRevisionId,
        payloadBytes: res.payloadBytes,
      });
      showToast({
        body: `改造记录已上传（${formatBytes(res.payloadBytes)}，可在管理后台「改造样本」查看与导出）`,
        uniqueID: 'trace-upload-ok',
      });
      onClose();
    } catch (err) {
      showToast({
        body: err instanceof Error ? err.message : '上传改造记录失败',
        uniqueID: 'trace-upload-err',
      });
    } finally {
      setUploading(false);
    }
  };

  if (!isOpen) return null;

  const { stats } = payload;
  const alreadyUploadedThisHead = lastUploadedHeadId === project.headRevisionId;

  return (
    <Dialog
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open && !uploading) onClose();
      }}
      purpose="form"
      width={660}
      maxHeight="min(840px, calc(100dvh - 2rem))"
    >
      <Layout
        header={
          <DialogHeader
            title="上传多轮改造记录"
            subtitle="手动打包当前章节的完整版本树、各轮检测分/保真告警与脱敏助手轨迹，供后续分析慢改卡点与模型迭代。"
            hasDivider
            onOpenChange={(open) => {
              if (!open && !uploading) onClose();
            }}
          />
        }
        content={
          <LayoutContent padding={4}>
            <VStack gap={4}>
              {alreadyUploadedThisHead && (
                <Banner
                  status="info"
                  collapsible={false}
                  title="当前正文版本已上传过一次"
                  description="如果你刚补测了朱雀结果或想补充备注，仍可再次上传一条新记录。"
                />
              )}

              <Card>
                <VStack gap={3}>
                  <HStack hAlign="between" vAlign="center" wrap="wrap" gap={2}>
                    <Text type="body" weight="semibold" maxLines={1}>
                      {payload.projectTitle}
                    </Text>
                    <HStack gap={1.5} wrap="wrap">
                      {payload.modelId && (
                        <Token size="sm" color="blue" label={`引擎: ${payload.modelId}`} />
                      )}
                      {payload.assistantModel && (
                        <Token size="sm" color="gray" label={`助手: ${payload.assistantModel}`} />
                      )}
                      <Token size="sm" color="gray" label={formatBytes(estimatedBytes)} />
                    </HStack>
                  </HStack>

                  <Grid columns={{ minWidth: 130, max: 4, repeat: 'fit' }} gap={2}>
                    <VStack gap={0}>
                      <Text type="supporting" color="secondary">
                        版本数（主线/分支）
                      </Text>
                      <Text type="body" weight="medium">
                        {stats.revisionCount}（{stats.mainLineCount} / {stats.sideBranchCount}）
                      </Text>
                    </VStack>
                    <VStack gap={0}>
                      <Text type="supporting" color="secondary">
                        助手对话 / 工具调用
                      </Text>
                      <Text type="body" weight="medium">
                        {stats.turnCount} 轮 / {stats.toolCallCount} 次
                      </Text>
                    </VStack>
                    <VStack gap={0}>
                      <Text type="supporting" color="secondary">
                        改造总耗时
                      </Text>
                      <Text type="body" weight="medium">
                        {formatDuration(stats.durationSec)}
                      </Text>
                    </VStack>
                    <VStack gap={0}>
                      <Text type="supporting" color="secondary">
                        段均值 / 峰窗变化
                      </Text>
                      <Text type="body" weight="medium">
                        {formatProb(stats.initialSegAi)} → {formatProb(stats.finalSegAi)}
                      </Text>
                      <Text type="supporting" color="secondary">
                        峰窗 {formatProb(stats.initialWinMax)} → {formatProb(stats.finalWinMax)}
                      </Text>
                    </VStack>
                  </Grid>
                </VStack>
              </Card>

              <Grid columns={{ minWidth: 240, max: 2, repeat: 'fit' }} gap={3}>
                <Selector
                  label="本次改造结论"
                  value={verdict}
                  options={VERDICT_OPTIONS}
                  onChange={(value) => setVerdict(value as TraceVerdict)}
                />
                <TextInput
                  label="朱雀 / 外部检测结果（选填）"
                  placeholder="例如：全绿 / 2处黄 / 78% AI"
                  value={zhuqueResult}
                  onChange={setZhuqueResult}
                />
              </Grid>

              <VStack gap={1.5}>
                <Text type="supporting" weight="medium">
                  问题特征标签（可多选，便于后续按类型归类训练样本）
                </Text>
                <HStack gap={1.5} wrap="wrap">
                  {TRACE_PRESET_TAGS.map((tag) => {
                    const active = selectedTags.includes(tag);
                    return (
                      <Button
                        key={tag}
                        size="sm"
                        variant={active ? 'primary' : 'secondary'}
                        label={tag}
                        onClick={() => toggleTag(tag)}
                      />
                    );
                  })}
                </HStack>
              </VStack>

              <TextArea
                label="观察备注（选填）"
                rows={3}
                placeholder="例如：第 12-15 段对白改了 4 轮仍卡在 0.72；或引擎改完但保真把人物名改错了…"
                value={note}
                onChange={setNote}
              />

              <Divider variant="subtle" />

              <VStack gap={3}>
                <Switch
                  label="包含侧分支版本（如「引擎候选」分叉）"
                  description="保留未采纳的引擎直出候选与采纳版本对照，是训练模型偏好对齐的核心 DPO 样本。"
                  value={includeSideBranches}
                  onChange={setIncludeSideBranches}
                />
                <Switch
                  label="包含当前文档的助手对话与工具轨迹"
                  description="仅记录对话正文、工具入参与耗时统计，绝不包含你的 LLM API Key 或网关地址。"
                  value={includeChatTurns}
                  onChange={setIncludeChatTurns}
                />
              </VStack>
            </VStack>
          </LayoutContent>
        }
        footer={
          <LayoutFooter hasDivider padding={3}>
            <HStack hAlign="between" vAlign="center" gap={2} wrap="wrap">
              <Button
                label="导出本地 JSON"
                variant="secondary"
                size="sm"
                icon={<Icon icon={ArrowDownTrayIcon} size="sm" />}
                isDisabled={uploading}
                onClick={handleExportLocal}
              />
              <HStack gap={2}>
                <Button
                  label="取消"
                  variant="ghost"
                  size="sm"
                  isDisabled={uploading}
                  onClick={onClose}
                />
                <Button
                  label={uploading ? '上传中…' : '确认上传记录'}
                  variant="primary"
                  size="sm"
                  icon={<Icon icon={CloudArrowUpIcon} size="sm" />}
                  isLoading={uploading}
                  isDisabled={uploading}
                  onClick={() => void handleUpload()}
                />
              </HStack>
            </HStack>
          </LayoutFooter>
        }
      />
    </Dialog>
  );
}
