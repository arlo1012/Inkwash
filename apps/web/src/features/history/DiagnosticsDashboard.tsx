import { useState } from 'react';
import { PlusIcon } from '@heroicons/react/24/outline';
import { HStack, StackItem, VStack } from '@astryxdesign/core/Layout';
import { ProgressBar } from '@astryxdesign/core/ProgressBar';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Heading, Text } from '@astryxdesign/core/Text';
import { Card } from '@astryxdesign/core/Card';
import { Button } from '@astryxdesign/core/Button';
import { Token } from '@astryxdesign/core/Token';
import { Icon } from '@astryxdesign/core/Icon';
import { TextInput } from '@astryxdesign/core/TextInput';
import {
  categoryLabel,
  getHeadRevision,
  getRevisionLineage,
  type WorkspaceProject,
} from '@inkwash/core';
import { buildVersionNumberMap, formatVersionTag } from './versionLabels';
import './DiagnosticsDashboard.css';

export function parseEntityInputList(raw: string): string[] {
  return raw
    .split(/[,，、\s]+/u)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2 && s.length <= 16);
}

export function mergeScopedEntities(
  existing: readonly string[],
  added: readonly string[],
): string[] {
  return [...new Set([...existing, ...added])].slice(0, 200);
}

export interface DiagnosticsDashboardProps {
  project: WorkspaceProject;
  isFolderProject?: boolean;
  sharedEntities?: string[];
  fileEntities?: string[];
  onUpdateEntities?: (entities: string[], scope: 'project' | 'file') => void;
  /** Fallback single-scope callback when `onUpdateEntities` is not supplied. */
  onUpdateKnownEntities?: (entities: string[]) => void;
}

export function DiagnosticsDashboard({
  project,
  isFolderProject = false,
  sharedEntities,
  fileEntities,
  onUpdateEntities,
  onUpdateKnownEntities,
}: DiagnosticsDashboardProps) {
  const [entityInput, setEntityInput] = useState('');
  const [addScope, setAddScope] = useState<'project' | 'file'>(
    isFolderProject ? 'file' : 'project',
  );
  const head = getHeadRevision(project);
  const versionMap = buildVersionNumberMap(project);
  const lineage = getRevisionLineage(project, head.id);
  const scannedPoints = lineage.filter((r) => r.scanReport !== null);

  const effectiveShared = sharedEntities ?? (isFolderProject ? [] : project.knownEntities);
  const effectiveFile = fileEntities ?? project.fileEntities ?? [];
  const effectiveAddScope: 'project' | 'file' = isFolderProject ? addScope : 'project';

  const commitScopeUpdate = (next: string[], scope: 'project' | 'file') => {
    if (onUpdateEntities) {
      onUpdateEntities(next, scope);
      return;
    }
    onUpdateKnownEntities?.(next);
  };

  const chartW = 560;
  const chartH = 188;
  const padX = 44;
  const padY = 22;

  const toX = (idx: number, total: number) =>
    total <= 1 ? padX + (chartW - padX * 2) / 2 : padX + (idx / (total - 1)) * (chartW - padX * 2);
  const toY = (val: number) => padY + (1 - Math.max(0, Math.min(1, val))) * (chartH - padY * 2);

  const segPath = scannedPoints
    .map(
      (r, i) =>
        `${i === 0 ? 'M' : 'L'} ${toX(i, scannedPoints.length)} ${toY(r.scanReport!.summary.segmentAiProb)}`,
    )
    .join(' ');
  const winPath = scannedPoints
    .map(
      (r, i) =>
        `${i === 0 ? 'M' : 'L'} ${toX(i, scannedPoints.length)} ${toY(r.scanReport!.summary.windowMaxAiProb ?? r.scanReport!.summary.segmentAiProb)}`,
    )
    .join(' ');

  const defectEntries = Object.entries(head.scanReport?.defectSummary?.categoryCounts ?? {}).sort(
    (a, b) => b[1] - a[1],
  );
  const maxDefect = defectEntries.reduce((m, [, c]) => Math.max(m, c), 1);

  const addEntities = () => {
    const items = parseEntityInputList(entityInput);
    if (!items.length) return;
    if (effectiveAddScope === 'file') {
      const sharedSet = new Set(effectiveShared);
      const onlyNewForFile = items.filter((item) => !sharedSet.has(item));
      if (onlyNewForFile.length > 0) {
        commitScopeUpdate(mergeScopedEntities(effectiveFile, onlyNewForFile), 'file');
      }
    } else {
      commitScopeUpdate(mergeScopedEntities(effectiveShared, items), 'project');
    }
    setEntityInput('');
  };

  return (
    <div className="inkwash-scroll-area">
      <div className="inkwash-reading-shell">
        <VStack gap={4} hAlign="stretch" style={{ width: '100%' }}>
          {/* Convergence trend chart */}
          <Card padding={4} width="100%">
            <VStack gap={3} hAlign="stretch">
              <HStack vAlign="center" hAlign="between" style={{ flexWrap: 'wrap' }} gap={2}>
                <Heading level={4}>多轮精修收敛曲线</Heading>
                <div className="inkwash-legend-row">
                  <span className="inkwash-legend-item">
                    <span className="inkwash-legend-dot" style={{ backgroundColor: '#225BFF' }} />
                    整段异味指数
                  </span>
                  <span className="inkwash-legend-item">
                    <span className="inkwash-legend-dot" style={{ backgroundColor: '#D97706' }} />
                    265字最高窗
                  </span>
                  <span className="inkwash-legend-item">
                    <span className="inkwash-legend-dot" style={{ backgroundColor: '#16A34A' }} />
                    目标线 &lt; {project.policy.skipThresholdWindowMax}
                  </span>
                </div>
              </HStack>

              {scannedPoints.length === 0 ? (
                <Text type="body" color="secondary">
                  当前文稿尚未进行文章检测。点击「开始检测」后将自动绘制每一轮改动的收敛趋势。
                </Text>
              ) : (
                <div
                  role="region"
                  aria-label="多轮精修收敛趋势图"
                  tabIndex={0}
                  style={{ overflowX: 'auto' }}
                >
                  <svg
                    viewBox={`0 0 ${chartW} ${chartH}`}
                    style={{
                      width: '100%',
                      minWidth: 320,
                      height: 196,
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    {/* Threshold line */}
                    <line
                      x1={padX}
                      x2={chartW - padX}
                      y1={toY(project.policy.skipThresholdWindowMax)}
                      y2={toY(project.policy.skipThresholdWindowMax)}
                      stroke="#16A34A"
                      strokeDasharray="5 4"
                      strokeWidth={1.5}
                    />
                    {/* Y axis labels */}
                    {[0, 0.38, 0.7, 1].map((tick) => (
                      <g key={tick}>
                        <line
                          x1={padX}
                          x2={chartW - padX}
                          y1={toY(tick)}
                          y2={toY(tick)}
                          stroke="currentColor"
                          opacity={0.1}
                        />
                        <text
                          x={4}
                          y={toY(tick) + 4}
                          fontSize={12}
                          fill="currentColor"
                          opacity={0.72}
                        >
                          {tick.toFixed(2)}
                        </text>
                      </g>
                    ))}

                    {scannedPoints.length > 1 && (
                      <>
                        <path d={segPath} fill="none" stroke="#225BFF" strokeWidth={2.5} />
                        <path d={winPath} fill="none" stroke="#D97706" strokeWidth={2} />
                      </>
                    )}

                    {scannedPoints.map((r, i) => {
                      const x = toX(i, scannedPoints.length);
                      const ySeg = toY(r.scanReport!.summary.segmentAiProb);
                      const yWin = toY(
                        r.scanReport!.summary.windowMaxAiProb ??
                          r.scanReport!.summary.segmentAiProb,
                      );
                      return (
                        <g key={r.id}>
                          <circle cx={x} cy={ySeg} r={4} fill="#225BFF" />
                          <circle cx={x} cy={yWin} r={3.5} fill="#D97706" />
                          <text
                            x={x}
                            y={chartH - 4}
                            textAnchor="middle"
                            fontSize={12}
                            fill="currentColor"
                            opacity={0.8}
                          >
                            {formatVersionTag(r, versionMap)}
                          </text>
                        </g>
                      );
                    })}
                  </svg>
                </div>
              )}
            </VStack>
          </Card>

          {/* 11-class defect breakdown */}
          <Card padding={4} width="100%">
            <VStack gap={2} hAlign="stretch">
              <Heading level={4}>当前版本 11 类病灶分布</Heading>
              {defectEntries.length === 0 ? (
                <Text type="body" color="secondary">
                  当前版本暂无告警病灶段落（或尚未执行段落级病灶扫描）。
                </Text>
              ) : (
                <VStack gap={2} hAlign="stretch">
                  {defectEntries.map(([cat, count]) => (
                    <HStack key={cat} gap={2} vAlign="center">
                      <Text type="body" style={{ width: 168, flexShrink: 0 }}>
                        {categoryLabel(cat)}
                      </Text>
                      <StackItem size="fill">
                        <ProgressBar
                          label={categoryLabel(cat)}
                          isLabelHidden
                          variant="warning"
                          value={count}
                          max={maxDefect}
                        />
                      </StackItem>
                      <span className="inkwash-mono" style={{ width: 32, textAlign: 'right' }}>
                        {count}
                      </span>
                    </HStack>
                  ))}
                </VStack>
              )}
            </VStack>
          </Card>

          {/* Known entities fidelity guard list */}
          <Card padding={4} width="100%">
            <VStack gap={3} hAlign="stretch">
              <HStack vAlign="center" hAlign="between" gap={2} style={{ flexWrap: 'wrap' }}>
                <VStack gap={0.5}>
                  <Heading level={4}>本地保真雷达 · 作品专名/人物词表</Heading>
                  <Text type="body" color="secondary">
                    仅在浏览器本地执行专名缺失核对，绝不发送给云端模型。
                  </Text>
                </VStack>
                {isFolderProject && (
                  <SegmentedControl
                    label="新增专名归属范围"
                    size="sm"
                    value={effectiveAddScope}
                    onChange={(v) => {
                      if (v === 'project' || v === 'file') setAddScope(v);
                    }}
                  >
                    <SegmentedControlItem value="file" label="仅当前文件" />
                    <SegmentedControlItem value="project" label="全项目共享" />
                  </SegmentedControl>
                )}
              </HStack>

              <HStack gap={2} vAlign="end">
                <div style={{ flex: 1 }}>
                  <TextInput
                    label="添加专名（支持逗号/空格批量输入）"
                    placeholder="例如：林晚舟, 周老先生, 城南码头"
                    value={entityInput}
                    onChange={(v) => setEntityInput(v)}
                    onEnter={addEntities}
                  />
                </div>
                <Button
                  label="添加"
                  variant="secondary"
                  icon={<Icon icon={PlusIcon} size="sm" />}
                  onClick={addEntities}
                />
              </HStack>

              {isFolderProject ? (
                <VStack gap={2} hAlign="stretch">
                  <VStack gap={1} hAlign="stretch">
                    <span className="inkwash-meta-text">全项目共享专名（对所有章节生效）</span>
                    <HStack gap={1.5} style={{ flexWrap: 'wrap' }}>
                      {effectiveShared.length === 0 ? (
                        <Text type="body" color="secondary">
                          暂无项目共享专名词。
                        </Text>
                      ) : (
                        effectiveShared.map((name) => (
                          <Token
                            key={`shared:${name}`}
                            label={name}
                            onRemove={() =>
                              commitScopeUpdate(
                                effectiveShared.filter((e) => e !== name),
                                'project',
                              )
                            }
                          />
                        ))
                      )}
                    </HStack>
                  </VStack>

                  <VStack gap={1} hAlign="stretch">
                    <span className="inkwash-meta-text">当前文件补充专名（仅本章生效）</span>
                    <HStack gap={1.5} style={{ flexWrap: 'wrap' }}>
                      {effectiveFile.length === 0 ? (
                        <Text type="body" color="secondary">
                          暂无本章独立补充专名词。
                        </Text>
                      ) : (
                        effectiveFile.map((name) => (
                          <Token
                            key={`file:${name}`}
                            label={name}
                            onRemove={() =>
                              commitScopeUpdate(
                                effectiveFile.filter((e) => e !== name),
                                'file',
                              )
                            }
                          />
                        ))
                      )}
                    </HStack>
                  </VStack>
                </VStack>
              ) : (
                <HStack gap={1.5} style={{ flexWrap: 'wrap' }}>
                  {effectiveShared.length === 0 ? (
                    <Text type="body" color="secondary">
                      暂未配置专名护栏词。
                    </Text>
                  ) : (
                    effectiveShared.map((name) => (
                      <Token
                        key={name}
                        label={name}
                        onRemove={() =>
                          commitScopeUpdate(
                            effectiveShared.filter((e) => e !== name),
                            'project',
                          )
                        }
                      />
                    ))
                  )}
                </HStack>
              )}
            </VStack>
          </Card>
        </VStack>
      </div>
    </div>
  );
}
