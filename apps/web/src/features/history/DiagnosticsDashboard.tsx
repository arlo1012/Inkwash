import { useId, useMemo, useState } from 'react';
import {
  CheckCircleIcon,
  ExclamationTriangleIcon,
  PlusIcon,
  ShieldCheckIcon,
} from '@heroicons/react/24/outline';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Heading, Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Token } from '@astryxdesign/core/Token';
import {
  categoryLabel,
  getHeadRevision,
  getRevisionLineage,
  INKWASH_MODES,
  INKWASH_TARGET_LEVELS,
  type WorkspaceProject,
} from '@inkwash/core';
import { formatCompactTime } from '../../shared/format';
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
  const gradientId = useId();
  const [entityInput, setEntityInput] = useState('');
  const [addScope, setAddScope] = useState<'project' | 'file'>(
    isFolderProject ? 'file' : 'project',
  );
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const head = getHeadRevision(project);
  const versionMap = useMemo(() => buildVersionNumberMap(project), [project]);
  const lineage = useMemo(() => getRevisionLineage(project, head.id), [project, head.id]);
  const scannedPoints = useMemo(() => lineage.filter((r) => r.scanReport !== null), [lineage]);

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

  const chartW = 640;
  const chartH = 188;
  const padL = 44;
  const padR = 20;
  const padT = 14;
  const padB = 26;
  const plotW = chartW - padL - padR;
  const plotH = chartH - padT - padB;

  const toX = (idx: number, total: number) =>
    total <= 1 ? padL + plotW / 2 : padL + (idx / (total - 1)) * plotW;
  const toY = (val: number) => padT + (1 - Math.max(0, Math.min(1, val))) * plotH;

  const segCoords = scannedPoints.map((r, i) => ({
    x: toX(i, scannedPoints.length),
    y: toY(r.scanReport!.summary.segmentAiProb),
  }));
  const winCoords = scannedPoints.map((r, i) => ({
    x: toX(i, scannedPoints.length),
    y: toY(r.scanReport!.summary.windowMaxAiProb ?? r.scanReport!.summary.segmentAiProb),
  }));

  const segPath = segCoords.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ');
  const segAreaPath =
    segCoords.length > 1
      ? `${segPath} L ${segCoords[segCoords.length - 1]!.x} ${padT + plotH} L ${segCoords[0]!.x} ${padT + plotH} Z`
      : '';
  const winPath = winCoords.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ');

  const activePointIdx =
    scannedPoints.length === 0
      ? -1
      : hoveredIdx !== null && hoveredIdx >= 0 && hoveredIdx < scannedPoints.length
        ? hoveredIdx
        : scannedPoints.length - 1;
  const activePoint = activePointIdx >= 0 ? scannedPoints[activePointIdx]! : null;

  const latestScan = head.scanReport;
  const firstScan = scannedPoints[0]?.scanReport ?? null;
  const segNow = latestScan?.summary.segmentAiProb ?? null;
  const segDeltaTotal =
    segNow !== null && firstScan !== null && scannedPoints.length > 1
      ? segNow - firstScan.summary.segmentAiProb
      : null;
  const winMaxNow = latestScan?.summary.windowMaxAiProb ?? null;
  const passRate = latestScan?.routing.metrics.windowPassRateAtTarget ?? null;
  const winCount = latestScan?.summary.windowCount ?? 0;

  const defectSummary = latestScan?.defectSummary ?? null;
  const defectEntries = Object.entries(defectSummary?.categoryCounts ?? {}).sort(
    (a, b) => b[1] - a[1],
  );
  const totalDefects = defectEntries.reduce((sum, [, c]) => sum + c, 0);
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

  const thresholdY = toY(project.policy.skipThresholdWindowMax);
  const targetPreset = INKWASH_TARGET_LEVELS[project.policy.targetLevel];
  const modePreset = INKWASH_MODES[project.policy.inkwashMode];

  return (
    <div className="inkwash-diag-scroll">
      <div className="inkwash-diag-shell">
        {/* Executive KPI Grid */}
        <div className="inkwash-diag-kpi-grid">
          <div
            className="inkwash-diag-kpi"
            data-tone={
              segNow === null
                ? 'neutral'
                : segNow < project.policy.skipThresholdSegment
                  ? 'green'
                  : segNow < 0.5
                    ? 'warn'
                    : 'danger'
            }
          >
            <div className="inkwash-diag-kpi-head">
              <span className="inkwash-diag-kpi-label">当前整段异味</span>
              {segNow !== null ? (
                <Badge
                  variant={
                    segNow < project.policy.skipThresholdSegment
                      ? 'success'
                      : segNow < 0.5
                        ? 'warning'
                        : 'error'
                  }
                  label={
                    segNow < project.policy.skipThresholdSegment
                      ? '绿标达标'
                      : segNow < 0.5
                        ? '轻度残留'
                        : '高危待洗'
                  }
                />
              ) : (
                <Badge variant="neutral" label="未体检" />
              )}
            </div>
            <div className="inkwash-diag-kpi-num">{segNow !== null ? segNow.toFixed(4) : '—'}</div>
            <span className="inkwash-diag-kpi-foot">
              {segDeltaTotal !== null
                ? segDeltaTotal <= 0
                  ? `较首次体检 ↓ 下降 ${Math.abs(segDeltaTotal).toFixed(3)}`
                  : `较首次体检 ↑ 上升 ${segDeltaTotal.toFixed(3)}`
                : `目标门槛 < ${project.policy.skipThresholdSegment}`}
            </span>
          </div>

          <div
            className="inkwash-diag-kpi"
            data-tone={
              winMaxNow === null
                ? 'neutral'
                : winMaxNow < project.policy.skipThresholdWindowMax
                  ? 'green'
                  : winMaxNow < 0.5
                    ? 'warn'
                    : 'danger'
            }
          >
            <div className="inkwash-diag-kpi-head">
              <span className="inkwash-diag-kpi-label">265 字最高窗</span>
              {passRate !== null && (
                <Badge
                  variant={passRate >= 0.99 ? 'success' : passRate >= 0.7 ? 'warning' : 'error'}
                  label={`过检 ${(passRate * 100).toFixed(0)}%`}
                />
              )}
            </div>
            <div className="inkwash-diag-kpi-num">
              {winMaxNow !== null ? winMaxNow.toFixed(4) : '—'}
            </div>
            <span className="inkwash-diag-kpi-foot">
              {winCount > 0
                ? `共 ${winCount} 个短窗 · 目标 < ${project.policy.skipThresholdWindowMax}`
                : `目标短窗上限 < ${project.policy.skipThresholdWindowMax}`}
            </span>
          </div>

          <div className="inkwash-diag-kpi">
            <div className="inkwash-diag-kpi-head">
              <span className="inkwash-diag-kpi-label">当前文稿规模</span>
              <Badge variant="neutral" label={formatVersionTag(head, versionMap)} />
            </div>
            <div className="inkwash-diag-kpi-num">{head.charCount.toLocaleString()} 字</div>
            <span className="inkwash-diag-kpi-foot">
              {head.paragraphCount} 段 · 累计 {lineage.length} 版 / {scannedPoints.length} 次体检
            </span>
          </div>

          <div className="inkwash-diag-kpi">
            <div className="inkwash-diag-kpi-head">
              <span className="inkwash-diag-kpi-label">当前策略与路由</span>
              <Badge
                variant={latestScan?.routing.targetMet ? 'success' : 'info'}
                label={latestScan ? latestScan.routing.label : targetPreset.label}
              />
            </div>
            <div className="inkwash-diag-kpi-title">{modePreset.label}</div>
            <span className="inkwash-diag-kpi-foot">
              目标档位：{targetPreset.label}（单窗 &lt; {project.policy.skipThresholdWindowMax}）
            </span>
          </div>
        </div>

        {latestScan?.sentinelV25 && (latestScan.sentinelV25.zqV1 || latestScan.sentinelV25.jevV24) && (
          <section className="inkwash-diag-card" aria-label="4B 观察哨兵">
            <div className="inkwash-diag-card-head">
              <div>
                <Heading level={5}>4B 观察哨兵（仅预警，不驱动自动刷分）</Heading>
                <Text type="supporting" color="secondary">
                  {latestScan.sentinelV25.zqV1
                    ? `朱雀底线 zq_v1 绿率(<0.02/<0.50)：${(latestScan.sentinelV25.zqV1.passRateLt002 * 100).toFixed(1)}% / ${(latestScan.sentinelV25.zqV1.passRateLt050 * 100).toFixed(1)}%（峰值 ${latestScan.sentinelV25.zqV1.maxProb.toFixed(3)}）`
                    : ''}
                  {latestScan.sentinelV25.zqV1 && latestScan.sentinelV25.jevV24 ? ' · ' : ''}
                  {latestScan.sentinelV25.jevV24
                    ? `上限哨兵 jev_v24(<0.50)：${(latestScan.sentinelV25.jevV24.passRateLt050 * 100).toFixed(1)}%（峰值 ${latestScan.sentinelV25.jevV24.maxProb.toFixed(3)}）`
                    : ''}
                </Text>
              </div>
              <Badge
                variant={latestScan.sentinelV25.falseGreenWindows.length > 0 ? 'warning' : 'success'}
                label={
                  latestScan.sentinelV25.falseGreenWindows.length > 0
                    ? `假绿预警 ${latestScan.sentinelV25.falseGreenWindows.length} 窗`
                    : '无假绿预警'
                }
              />
            </div>
            {latestScan.sentinelV25.falseGreenWindows.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
                {latestScan.sentinelV25.falseGreenWindows.slice(0, 6).map((fw) => (
                  <Badge
                    key={`fg-${fw.index}`}
                    variant="warning"
                    label={`${
                      fw.range
                        ? fw.range.to && fw.range.to !== fw.range.from
                          ? `第${fw.range.from}-${fw.range.to}段`
                          : `第${fw.range.from}段`
                        : `窗#${fw.index}`
                    } · zq=${(fw.zqProb ?? 0).toFixed(2)} (v2.2=${fw.aiProb.toFixed(2)})`}
                  />
                ))}
              </div>
            )}
          </section>
        )}

        {/* Convergence Curve Card */}
        <section className="inkwash-diag-card" aria-label="多轮精修收敛曲线">
          <div className="inkwash-diag-card-head">
            <div>
              <Heading level={5}>多轮精修收敛曲线</Heading>
              <Text type="supporting" color="secondary">
                追踪每个体检版本的整段与 265 字短窗变化，悬停或点击节点可查看该版详情。
              </Text>
            </div>
            <div className="inkwash-legend-row">
              <span className="inkwash-legend-item">
                <span className="inkwash-legend-dot" style={{ backgroundColor: '#2563eb' }} />
                整段异味
              </span>
              <span className="inkwash-legend-item">
                <span className="inkwash-legend-dash" />
                265字最高窗
              </span>
              <span className="inkwash-legend-item">
                <span className="inkwash-legend-dot" style={{ backgroundColor: '#16a34a' }} />
                达标安全区 (&lt; {project.policy.skipThresholdWindowMax})
              </span>
            </div>
          </div>

          {scannedPoints.length === 0 ? (
            <div className="inkwash-diag-empty">
              <Text type="supporting" color="secondary">
                当前文稿尚未进行文章检测。在「正文」视图点击「检测」后，这里会自动绘制每一轮精修的收敛曲线。
              </Text>
            </div>
          ) : (
            <>
              <div
                role="region"
                aria-label="多轮精修收敛趋势图"
                className="inkwash-diag-chart-wrap"
              >
                <svg
                  viewBox={`0 0 ${chartW} ${chartH}`}
                  className="inkwash-diag-svg"
                  onMouseLeave={() => setHoveredIdx(null)}
                >
                  <defs>
                    <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#2563eb" stopOpacity="0.22" />
                      <stop offset="100%" stopColor="#2563eb" stopOpacity="0.01" />
                    </linearGradient>
                  </defs>

                  {/* Safe green threshold zone */}
                  <rect
                    x={padL}
                    y={thresholdY}
                    width={plotW}
                    height={Math.max(0, padT + plotH - thresholdY)}
                    fill="#16a34a"
                    opacity={0.08}
                    rx={4}
                  />

                  {/* Horizontal gridlines */}
                  {[0, 0.25, 0.5, 0.75, 1].map((tick) => (
                    <g key={tick}>
                      <line
                        x1={padL}
                        x2={chartW - padR}
                        y1={toY(tick)}
                        y2={toY(tick)}
                        stroke="currentColor"
                        opacity={tick === 0 ? 0.18 : 0.08}
                      />
                      <text
                        x={padL - 8}
                        y={toY(tick) + 4}
                        textAnchor="end"
                        fontSize={12}
                        fill="currentColor"
                        opacity={0.65}
                      >
                        {tick.toFixed(2)}
                      </text>
                    </g>
                  ))}

                  {/* Target threshold dashed line */}
                  <line
                    x1={padL}
                    x2={chartW - padR}
                    y1={thresholdY}
                    y2={thresholdY}
                    stroke="#16a34a"
                    strokeDasharray="5 4"
                    strokeWidth={1.5}
                    opacity={0.85}
                  />

                  {/* Active point vertical crosshair */}
                  {activePointIdx >= 0 && (
                    <line
                      x1={segCoords[activePointIdx]!.x}
                      x2={segCoords[activePointIdx]!.x}
                      y1={padT}
                      y2={padT + plotH}
                      stroke="#2563eb"
                      strokeDasharray="3 3"
                      strokeWidth={1}
                      opacity={0.45}
                    />
                  )}

                  {/* Area + Curves */}
                  {segAreaPath && <path d={segAreaPath} fill={`url(#${gradientId})`} />}
                  {scannedPoints.length > 1 && (
                    <>
                      <path
                        d={winPath}
                        fill="none"
                        stroke="#d97706"
                        strokeWidth={2}
                        strokeDasharray="5 3"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                      <path
                        d={segPath}
                        fill="none"
                        stroke="#2563eb"
                        strokeWidth={2.5}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </>
                  )}

                  {/* Interactive Data Nodes */}
                  {scannedPoints.map((r, i) => {
                    const x = segCoords[i]!.x;
                    const ySeg = segCoords[i]!.y;
                    const yWin = winCoords[i]!.y;
                    const isActive = i === activePointIdx;
                    const tag = formatVersionTag(r, versionMap);
                    return (
                      <g
                        key={r.id}
                        className="inkwash-diag-node"
                        tabIndex={0}
                        role="button"
                        aria-label={`${tag} 整段异味 ${r.scanReport!.summary.segmentAiProb.toFixed(2)}`}
                        onMouseEnter={() => setHoveredIdx(i)}
                        onFocus={() => setHoveredIdx(i)}
                        onClick={() => setHoveredIdx(i)}
                      >
                        <rect
                          x={x - 16}
                          y={padT}
                          width={32}
                          height={plotH + 22}
                          fill="transparent"
                        />
                        <circle
                          cx={x}
                          cy={yWin}
                          r={isActive ? 5 : 3.5}
                          fill="#d97706"
                          stroke="var(--color-background-surface)"
                          strokeWidth={1.5}
                        />
                        {isActive && (
                          <circle cx={x} cy={ySeg} r={9} fill="#2563eb" opacity={0.18} />
                        )}
                        <circle
                          cx={x}
                          cy={ySeg}
                          r={isActive ? 5.5 : 4}
                          fill="#2563eb"
                          stroke="var(--color-background-surface)"
                          strokeWidth={1.75}
                        />
                        <text
                          x={x}
                          y={chartH - 8}
                          textAnchor="middle"
                          fontSize={12}
                          fontWeight={isActive ? 600 : 400}
                          fill="currentColor"
                          opacity={isActive ? 1 : 0.7}
                        >
                          {tag}
                        </text>
                      </g>
                    );
                  })}
                </svg>
              </div>

              {activePoint && activePoint.scanReport && (
                <div className="inkwash-diag-inspector">
                  <HStack gap={1.5} vAlign="center" style={{ flexWrap: 'wrap' }}>
                    <Badge
                      variant={activePoint.id === head.id ? 'blue' : 'neutral'}
                      label={formatVersionTag(activePoint, versionMap)}
                    />
                    <span className="inkwash-diag-inspector-msg">{activePoint.message}</span>
                  </HStack>
                  <div className="inkwash-diag-inspector-stats">
                    <span>整段 {activePoint.scanReport.summary.segmentAiProb.toFixed(4)}</span>
                    <span>
                      最高窗{' '}
                      {(
                        activePoint.scanReport.summary.windowMaxAiProb ??
                        activePoint.scanReport.summary.segmentAiProb
                      ).toFixed(4)}
                    </span>
                    {activePoint.scanReport.routing.metrics.windowPassRateAtTarget !== null && (
                      <span>
                        过检{' '}
                        {(
                          activePoint.scanReport.routing.metrics.windowPassRateAtTarget * 100
                        ).toFixed(0)}
                        %
                      </span>
                    )}
                    <span>{activePoint.charCount} 字</span>
                    <span className="inkwash-meta-text">
                      {formatCompactTime(activePoint.createdAt)}
                    </span>
                  </div>
                </div>
              )}
            </>
          )}
        </section>

        {/* Bottom 2-Column Bento Grid: 11-Class Defects + Local Entities Radar */}
        <div className="inkwash-diag-bento">
          {/* 11-class defect breakdown */}
          <section className="inkwash-diag-card" aria-label="当前版本 11 类病灶分布">
            <div className="inkwash-diag-card-head">
              <div>
                <Heading level={5}>当前版本 11 类病灶分布</Heading>
                <Text type="supporting" color="secondary">
                  段落级精细病灶统计，区分宏观注水与局部表达异味。
                </Text>
              </div>
              {defectSummary && (
                <Badge
                  variant={defectSummary.flaggedParagraphs === 0 ? 'success' : 'warning'}
                  label={
                    defectSummary.flaggedParagraphs === 0
                      ? '0 处病灶'
                      : `${defectSummary.flaggedParagraphs} / ${defectSummary.evaluatedParagraphs} 段告警`
                  }
                />
              )}
            </div>

            {defectSummary && defectEntries.length > 0 && (
              <div className="inkwash-defect-pills">
                <span className="inkwash-defect-pill">
                  <Icon icon={ExclamationTriangleIcon} size="sm" />
                  宏观注水 {defectSummary.macroBloatParagraphs} 段
                </span>
                <span className="inkwash-defect-pill">
                  表达异味 {defectSummary.styleAiParagraphs} 段
                </span>
              </div>
            )}

            {defectEntries.length === 0 ? (
              <div className="inkwash-diag-empty" data-tone={latestScan ? 'ok' : 'neutral'}>
                <HStack gap={1.5} vAlign="center">
                  <Icon icon={CheckCircleIcon} size="sm" />
                  <Text type="body" color="secondary">
                    {latestScan
                      ? '当前版本暂无告警病灶段落，段落质感干净稳定。'
                      : '尚未执行段落级病灶扫描。'}
                  </Text>
                </HStack>
              </div>
            ) : (
              <div className="inkwash-defect-list">
                {defectEntries.map(([cat, count]) => {
                  const pct = Math.max(6, Math.round((count / maxDefect) * 100));
                  const share = totalDefects > 0 ? Math.round((count / totalDefects) * 100) : 0;
                  return (
                    <div key={cat} className="inkwash-defect-row">
                      <div className="inkwash-defect-row-head">
                        <span className="inkwash-defect-name">{categoryLabel(cat)}</span>
                        <span className="inkwash-defect-count">
                          {count} 段 <span className="inkwash-meta-text">({share}%)</span>
                        </span>
                      </div>
                      <div className="inkwash-defect-track" aria-hidden="true">
                        <div className="inkwash-defect-fill" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Known entities fidelity guard list */}
          <section className="inkwash-diag-card" aria-label="本地保真雷达专名词表">
            <div className="inkwash-diag-card-head">
              <div>
                <Heading level={5}>本地保真雷达 · 作品专名词表</Heading>
                <Text type="supporting" color="secondary">
                  仅在浏览器本地执行专名缺失与错位核对，绝不上传至云端模型。
                </Text>
              </div>
              <Badge
                variant="info"
                label={`已守护 ${effectiveShared.length + (isFolderProject ? effectiveFile.length : 0)} 词`}
              />
            </div>

            {isFolderProject && (
              <div>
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
              </div>
            )}

            <HStack gap={1.5} vAlign="end">
              <div style={{ flex: 1 }}>
                <TextInput
                  label="添加专名（支持逗号/空格批量输入）"
                  placeholder="例如：林晚舟, 温启年, 城南码头"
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
                <div className="inkwash-entity-group">
                  <div className="inkwash-entity-group-head">
                    <span className="inkwash-meta-text">全项目共享专名（对所有章节生效）</span>
                    <span className="inkwash-mono">{effectiveShared.length}</span>
                  </div>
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
                </div>

                <div className="inkwash-entity-group">
                  <div className="inkwash-entity-group-head">
                    <span className="inkwash-meta-text">当前文件补充专名（仅本章生效）</span>
                    <span className="inkwash-mono">{effectiveFile.length}</span>
                  </div>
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
                </div>
              </VStack>
            ) : (
              <div className="inkwash-entity-group">
                {effectiveShared.length === 0 ? (
                  <HStack gap={1.5} vAlign="center">
                    <Icon icon={ShieldCheckIcon} size="sm" />
                    <Text type="body" color="secondary">
                      暂未配置专名护栏词；填入主角/地名/组织名可实时防止改写丢名。
                    </Text>
                  </HStack>
                ) : (
                  <HStack gap={1.5} style={{ flexWrap: 'wrap' }}>
                    {effectiveShared.map((name) => (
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
                    ))}
                  </HStack>
                )}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
