import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowPathIcon,
  ArrowTopRightOnSquareIcon,
  ClipboardDocumentIcon,
  PlayIcon,
  StopIcon,
} from '@heroicons/react/24/outline';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Grid } from '@astryxdesign/core/Grid';
import { Icon } from '@astryxdesign/core/Icon';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { Selector } from '@astryxdesign/core/Selector';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Heading, Text } from '@astryxdesign/core/Text';
import { useToast } from '@astryxdesign/core/Toast';
import { Token } from '@astryxdesign/core/Token';
import type { AdminColabPhase, AdminColabStatus } from '@inkwash/core';
import {
  fetchAdminColabStatus,
  startAdminColab,
  stopAdminColab,
} from '../../../infra/api/admin';
import { AdminTabHeader, useAdminRefreshToken } from '../AdminLayout';

const PHASE_META: Record<
  AdminColabPhase,
  { label: string; dot: 'success' | 'warning' | 'neutral'; desc: string }
> = {
  idle: {
    label: '未启动',
    dot: 'neutral',
    desc: '当前无在线 Colab 交互实例，不消耗 CU 额度。',
  },
  grabbing: {
    label: '正在抢卡 (A100 40GB)',
    dot: 'warning',
    desc: '编排器正在宿主机后台错峰申请 A100 40GB，分配成功后将自动拉取权重并启动服务。',
  },
  booting: {
    label: '权重加载与启动中',
    dot: 'warning',
    desc: '已分配到 A100 实例，正在合并底座与加载模型（首次约 3–5 分钟），请稍候刷新。',
  },
  ready: {
    label: '服务就绪',
    dot: 'success',
    desc: '模型服务已在实例回环就绪，点击下方链接打开 Colab 网页并运行工作台命令即可使用。',
  },
};

export function ColabTab() {
  const showToast = useToast();
  const refreshToken = useAdminRefreshToken();

  const [status, setStatus] = useState<AdminColabStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busyAction, setBusyAction] = useState<'start' | 'stop' | null>(null);
  const [selectedProfile, setSelectedProfile] = useState('');
  const [selectedRecipe, setSelectedRecipe] = useState<'v25' | 'v24c'>('v25');

  const loadStatus = useCallback(
    async (forceRefresh = false, silent = false) => {
      if (!silent) {
        if (status) setRefreshing(true);
        else setLoading(true);
      }
      try {
        const next = await fetchAdminColabStatus(forceRefresh);
        setStatus(next);
        setSelectedProfile((prev) => {
          if (prev && next.profiles.some((p) => p.name === prev)) return prev;
          return next.active?.profile ?? next.profiles[0]?.name ?? '';
        });
        if (next.active?.recipeId === 'v24c' || next.active?.recipeId === 'v25') {
          setSelectedRecipe((prev) =>
            next.active?.launcherRunning || next.active?.gpuSessionAllocated
              ? (next.active.recipeId as 'v25' | 'v24c')
              : prev,
          );
        }
      } catch (err) {
        if (!silent) {
          showToast({
            body: err instanceof Error ? err.message : '获取 Colab 状态失败',
            uniqueID: 'adm-colab-err',
          });
        }
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [showToast, status],
  );

  useEffect(() => {
    void loadStatus(refreshToken > 0, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshToken]);

  const active = status?.active ?? null;
  const shouldPoll = active?.phase === 'grabbing' || active?.phase === 'booting';

  useEffect(() => {
    if (!shouldPoll) return;
    const timer = window.setInterval(() => {
      void loadStatus(false, true);
    }, 12_000);
    return () => window.clearInterval(timer);
  }, [shouldPoll, loadStatus]);

  const profileOptions = useMemo(
    () =>
      (status?.profiles ?? []).map((p) => ({
        value: p.name,
        label:
          p.balanceCu !== null
            ? `${p.name} (${p.balanceCu.toFixed(1)} CU)`
            : p.name,
      })),
    [status?.profiles],
  );

  const recipeOptions = useMemo(
    () =>
      (status?.recipes ?? []).map((r) => ({
        value: r.id,
        label: r.label,
      })),
    [status?.recipes],
  );

  const handleStart = async () => {
    if (!selectedProfile) {
      showToast({ body: '请先选择 Colab 账号配置', uniqueID: 'adm-colab-no-prof' });
      return;
    }
    setBusyAction('start');
    try {
      const next = await startAdminColab({
        profile: selectedProfile,
        recipeId: selectedRecipe,
      });
      setStatus(next);
      showToast({ body: '已在宿主机后台启动 A100 抢卡任务', uniqueID: 'adm-colab-started' });
    } catch (err) {
      showToast({
        body: err instanceof Error ? err.message : '启动失败',
        uniqueID: 'adm-colab-start-err',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleStop = async () => {
    setBusyAction('stop');
    try {
      const next = await stopAdminColab({
        profile: active?.profile ?? (selectedProfile || undefined),
        recipeId:
          active?.recipeId === 'v25' || active?.recipeId === 'v24c'
            ? active.recipeId
            : undefined,
      });
      setStatus(next);
      const stoppedCount =
        (next.stopped?.tmux.length ?? 0) + (next.stopped?.colab.length ?? 0);
      showToast({
        body:
          stoppedCount > 0
            ? '已停止编排会话并释放 Colab GPU 实例'
            : '当前未发现活跃会话，已刷新余量状态',
        uniqueID: 'adm-colab-stopped',
      });
    } catch (err) {
      showToast({
        body: err instanceof Error ? err.message : '停止释放失败',
        uniqueID: 'adm-colab-stop-err',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const copyCommand = async (cmd: string) => {
    try {
      await navigator.clipboard.writeText(cmd);
      showToast({ body: '已复制 Notebook 启动命令', uniqueID: 'adm-colab-copy' });
    } catch {
      showToast({ body: '复制失败，请手动选中命令复制', uniqueID: 'adm-colab-copy-err' });
    }
  };

  const isRunning = Boolean(active?.launcherRunning || active?.gpuSessionAllocated);
  const phaseMeta = active ? PHASE_META[active.phase] : PHASE_META.idle;

  return (
    <div className="inkwash-admin-pane">
      <AdminTabHeader
        title="Colab 算力控制台"
        description="按需启停 Colab A100 40GB 个人交互试写实例、查询 CU 余量并一键释卡（仅管理控制面，不对外暴露推理反代）。"
        action={
          <Button
            size="sm"
            variant="secondary"
            label={refreshing ? '刷新中…' : '刷新 CU 余量与状态'}
            icon={<Icon icon={ArrowPathIcon} size="sm" />}
            isDisabled={refreshing || busyAction !== null}
            onClick={() => void loadStatus(true, false)}
          />
        }
      />

      <div className="inkwash-admin-scroll-body">
        {loading ? (
          <VStack gap={3}>
            <Card>
              <VStack gap={2}>
                <Skeleton height={24} width="35%" />
                <Skeleton height={18} width="65%" />
                <Skeleton height={36} width="50%" />
              </VStack>
            </Card>
          </VStack>
        ) : !status?.configured ? (
          <Card>
            <EmptyState
              title="未启用宿主机 Colab 控制代理"
              description="请在宿主机启动 inkwash-colab-control.service，并在网关环境中配置 COLAB_CONTROL_URL 与只读密钥挂载后刷新此页。"
            />
          </Card>
        ) : (
          <VStack gap={3}>
            {/* Main control panel */}
            <Card>
              <VStack gap={3}>
                <HStack gap={2} vAlign="center" hAlign="between" wrap="wrap">
                  <HStack gap={2} vAlign="center" wrap="wrap">
                    <Heading level={4} accessibilityLevel={2}>
                      当前实例状态
                    </Heading>
                    <StatusDot variant={phaseMeta.dot} label={phaseMeta.label} />
                    {active?.gpuSession && isRunning && (
                      <Token size="sm" color="blue" label={active.gpuSession} />
                    )}
                    {shouldPoll && (
                      <Token size="sm" color="gray" label="每 12 秒自动刷新" />
                    )}
                  </HStack>
                  {active?.healthOk && active.health && (
                    <Text type="supporting" color="secondary">
                      {active.health.gpu ?? 'A100'} · 显存{' '}
                      {active.health.vramAllocatedGb ?? '?'} GB · 运行时 LoRA{' '}
                      {active.health.dpoAdapterMounted ? '已挂载' : '未挂载'} · 观测标尺{' '}
                      {active.health.zqMounted ? '已启用' : '未启用'}
                    </Text>
                  )}
                </HStack>

                <Text type="supporting" color="secondary">
                  {phaseMeta.desc}
                </Text>

                <HStack gap={2} vAlign="end" wrap="wrap">
                  <Selector
                    size="sm"
                    label="Colab 账号"
                    width={280}
                    value={selectedProfile}
                    options={profileOptions}
                    isDisabled={isRunning || busyAction !== null}
                    onChange={(v) => setSelectedProfile(String(v ?? ''))}
                  />
                  <Selector
                    size="sm"
                    label="推理版本"
                    width={360}
                    value={selectedRecipe}
                    options={recipeOptions}
                    isDisabled={isRunning || busyAction !== null}
                    onChange={(v) =>
                      setSelectedRecipe((String(v ?? 'v25') as 'v25' | 'v24c'))
                    }
                  />
                  <Button
                    size="sm"
                    variant="primary"
                    label={busyAction === 'start' ? '启动中…' : '启动 A100 实例'}
                    icon={<Icon icon={PlayIcon} size="sm" />}
                    isDisabled={isRunning || !selectedProfile || busyAction !== null}
                    onClick={() => void handleStart()}
                  />
                  <Button
                    size="sm"
                    variant="destructive"
                    label={busyAction === 'stop' ? '释放中…' : '停止并释放 GPU'}
                    icon={<Icon icon={StopIcon} size="sm" />}
                    isDisabled={!isRunning || busyAction !== null}
                    onClick={() => void handleStop()}
                  />
                </HStack>

                {active && (active.colabUrl || isRunning) && (
                  <div className="inkwash-admin-status-strip">
                    <VStack gap={1} style={{ flex: '1 1 320px', minWidth: 0 }}>
                      <Text type="supporting" weight="semibold">
                        Colab Notebook 交互入口（用同一 Google 账号打开后运行下方单元格命令）
                      </Text>
                      <code
                        style={{
                          fontSize: '12px',
                          wordBreak: 'break-all',
                          color: 'var(--color-text-primary)',
                        }}
                      >
                        {active.notebookCmd}
                      </code>
                    </VStack>
                    <HStack gap={2} vAlign="center" wrap="wrap">
                      <Button
                        size="sm"
                        variant="secondary"
                        label="复制运行命令"
                        icon={<Icon icon={ClipboardDocumentIcon} size="sm" />}
                        onClick={() => void copyCommand(active.notebookCmd)}
                      />
                      {active.colabUrl ? (
                        <Button
                          size="sm"
                          variant="primary"
                          label="打开 Colab 网页"
                          icon={<Icon icon={ArrowTopRightOnSquareIcon} size="sm" />}
                          onClick={() =>
                            window.open(active.colabUrl!, '_blank', 'noopener,noreferrer')
                          }
                        />
                      ) : (
                        <Text type="supporting" color="secondary">
                          等待分配 GPU 后自动生成链接…
                        </Text>
                      )}
                    </HStack>
                  </div>
                )}
              </VStack>
            </Card>

            {/* Account CU cards */}
            <Grid columns={{ minWidth: 320, max: 2, repeat: 'fit' }} gap={3}>
              {status.profiles.map((prof) => (
                <Card key={prof.name}>
                  <VStack gap={2}>
                    <HStack gap={2} vAlign="center" hAlign="between" wrap="wrap">
                      <Text weight="semibold">{prof.name}</Text>
                      <Token
                        size="sm"
                        color={prof.activeAssignments > 0 ? 'orange' : 'gray'}
                        label={
                          prof.activeAssignments > 0
                            ? `活跃实例 ${prof.activeAssignments}`
                            : '空闲 · 0 实例'
                        }
                      />
                    </HStack>
                    <Heading level={2} accessibilityLevel={3}>
                      {prof.balanceCu !== null ? `${prof.balanceCu.toFixed(2)} CU` : '读取失败'}
                    </Heading>
                    <Text type="supporting" color="secondary">
                      当前速率：{prof.usageRate !== null ? `${prof.usageRate.toFixed(2)} CU/hr` : '-'}
                      {prof.sessions.length > 0
                        ? ` · 会话：${prof.sessions.join(', ')}`
                        : ' · 无挂起会话'}
                    </Text>
                    {prof.error && (
                      <Text type="supporting" color="secondary">
                        提示：{prof.error}
                      </Text>
                    )}
                  </VStack>
                </Card>
              ))}
            </Grid>

            {/* Live launch log */}
            <Card>
              <VStack gap={2}>
                <HStack gap={2} vAlign="center" hAlign="between">
                  <Heading level={4} accessibilityLevel={2}>
                    最近启动日志（{active?.tmuxSession ?? 'iw25-colab'}）
                  </Heading>
                  <Text type="supporting" color="secondary">
                    关闭 Colab 网页不会停卡，用完请务必点击上方「停止并释放 GPU」
                  </Text>
                </HStack>
                <pre
                  style={{
                    margin: 0,
                    padding: '12px 14px',
                    borderRadius: 'var(--radius-element)',
                    background: 'var(--color-background-subtle)',
                    border: '1px solid color-mix(in srgb, var(--color-border) 50%, transparent)',
                    fontSize: '12px',
                    lineHeight: 1.55,
                    maxHeight: '280px',
                    overflow: 'auto',
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word',
                  }}
                >
                  {active?.logTail?.trim() || '暂无启动日志。点击「启动 A100 实例」后将在此实时显示抢卡与加载日志。'}
                </pre>
              </VStack>
            </Card>
          </VStack>
        )}
      </div>
    </div>
  );
}
