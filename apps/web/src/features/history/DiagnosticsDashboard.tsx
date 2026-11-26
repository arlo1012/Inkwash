import { useState } from 'react';
import { PlusIcon, TrashIcon } from '@heroicons/react/24/outline';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Heading, Text } from '@astryxdesign/core/Text';
import { Card } from '@astryxdesign/core/Card';
import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';
import { TextInput } from '@astryxdesign/core/TextInput';
import {
  categoryLabel,
  getHeadRevision,
  getRevisionLineage,
  type WorkspaceProject,
} from '@deai-studio/core';
import { buildVersionNumberMap, formatVersionTag } from './versionLabels';

export interface DiagnosticsDashboardProps {
  project: WorkspaceProject;
  onUpdateKnownEntities: (entities: string[]) => void;
}

export function DiagnosticsDashboard({
  project,
  onUpdateKnownEntities,
}: DiagnosticsDashboardProps) {
  const [entityInput, setEntityInput] = useState('');
  const head = getHeadRevision(project);
  const versionMap = buildVersionNumberMap(project);
  const lineage = getRevisionLineage(project, head.id);
  const scannedPoints = lineage.filter((r) => r.scanReport !== null);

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
    const items = entityInput
      .split(/[,，、\s]+/u)
      .map((s) => s.trim())
      .filter((s) => s.length >= 2 && s.length <= 16);
    if (!items.length) return;
    const merged = [...new Set([...project.knownEntities, ...items])].slice(0, 200);
    onUpdateKnownEntities(merged);
    setEntityInput('');
  };

  return (
    <div className="deai-scroll-area">
      <div className="deai-reading-shell">
        <VStack gap={4} hAlign="stretch" style={{ width: '100%' }}>
          {/* Convergence trend chart */}
          <Card padding={4} width="100%">
            <VStack gap={3} hAlign="stretch">
              <HStack vAlign="center" hAlign="between" style={{ flexWrap: 'wrap' }} gap={2}>
                <Heading level={4}>多轮去味收敛曲线</Heading>
                <div className="deai-legend-row">
                  <span className="deai-legend-item">
                    <span className="deai-legend-dot" style={{ backgroundColor: '#225BFF' }} />
                    整段 AI 概率
                  </span>
                  <span className="deai-legend-item">
                    <span className="deai-legend-dot" style={{ backgroundColor: '#D97706' }} />
                    265字最高窗
                  </span>
                  <span className="deai-legend-item">
                    <span className="deai-legend-dot" style={{ backgroundColor: '#16A34A' }} />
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
                  aria-label="多轮去味收敛趋势图"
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
                      <div
                        style={{
                          flex: 1,
                          height: 10,
                          borderRadius: 999,
                          backgroundColor: 'var(--color-background-body)',
                          overflow: 'hidden',
                        }}
                      >
                        <div
                          style={{
                            width: `${Math.max(8, Math.round((count / maxDefect) * 100))}%`,
                            height: '100%',
                            backgroundColor: '#D97706',
                            borderRadius: 999,
                          }}
                        />
                      </div>
                      <span className="deai-mono" style={{ width: 32, textAlign: 'right' }}>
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
            <VStack gap={2} hAlign="stretch">
              <VStack gap={0.5}>
                <Heading level={4}>本地保真雷达 · 作品专名/人物词表</Heading>
                <Text type="body" color="secondary">
                  仅在浏览器本地执行专名缺失核对，绝不发送给云端模型。
                </Text>
              </VStack>
              <HStack gap={2} vAlign="end">
                <div style={{ flex: 1 }}>
                  <TextInput
                    label="添加专名（支持逗号/空格批量输入）"
                    placeholder="例如：林晚舟, 周老先生, 城南码头"
                    value={entityInput}
                    onChange={(v) => setEntityInput(v)}
                  />
                </div>
                <Button
                  label="添加"
                  variant="secondary"
                  icon={<Icon icon={PlusIcon} size="sm" />}
                  onClick={addEntities}
                />
              </HStack>

              <HStack gap={1.5} style={{ flexWrap: 'wrap' }}>
                {project.knownEntities.length === 0 ? (
                  <Text type="body" color="secondary">
                    暂未配置专名护栏词。
                  </Text>
                ) : (
                  project.knownEntities.map((name) => (
                    <HStack
                      key={name}
                      gap={1}
                      vAlign="center"
                      style={{
                        padding: '3px 10px',
                        borderRadius: 999,
                        border: '1px solid var(--color-border-subtle)',
                      }}
                    >
                      <Text type="body">{name}</Text>
                      <Button
                        label={`移除 ${name}`}
                        size="sm"
                        variant="ghost"
                        isIconOnly
                        icon={<Icon icon={TrashIcon} size="sm" />}
                        onClick={() =>
                          onUpdateKnownEntities(project.knownEntities.filter((e) => e !== name))
                        }
                      />
                    </HStack>
                  ))
                )}
              </HStack>
            </VStack>
          </Card>
        </VStack>
      </div>
    </div>
  );
}
