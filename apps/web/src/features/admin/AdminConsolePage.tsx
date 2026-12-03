import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AdjustmentsHorizontalIcon,
  ArrowLeftIcon,
  ArrowPathIcon,
  BanknotesIcon,
  ChartBarSquareIcon,
  Cog6ToothIcon,
  CpuChipIcon,
  CreditCardIcon,
  DocumentTextIcon,
  FunnelIcon,
  GiftIcon,
  KeyIcon,
  MoonIcon,
  PencilSquareIcon,
  PlusIcon,
  SignalIcon,
  SunIcon,
  TrashIcon,
  UsersIcon,
} from '@heroicons/react/24/outline';
import { useImperativeAlertDialog } from '@astryxdesign/core/AlertDialog';
import { AppShell } from '@astryxdesign/core/AppShell';
import { Avatar } from '@astryxdesign/core/Avatar';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Dialog } from '@astryxdesign/core/Dialog';
import { Divider } from '@astryxdesign/core/Divider';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Grid } from '@astryxdesign/core/Grid';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack, VStack } from '@astryxdesign/core/Layout';
import { MoreMenu } from '@astryxdesign/core/MoreMenu';
import { Pagination } from '@astryxdesign/core/Pagination';
import { ProgressBar } from '@astryxdesign/core/ProgressBar';
import { Selector } from '@astryxdesign/core/Selector';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { Switch } from '@astryxdesign/core/Switch';
import {
  paginateData,
  pixel,
  proportional,
  Table,
  type TableColumn,
} from '@astryxdesign/core/Table';
import { Heading, Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useToast } from '@astryxdesign/core/Toast';
import { Token } from '@astryxdesign/core/Token';
import { TopNav, TopNavHeading, TopNavItem } from '@astryxdesign/core/TopNav';
import type {
  AccountOverview,
  AdminModelConfig,
  AdminOverview,
  AdminSystemConfig,
  AdminSystemConfigUpdate,
  AdminSystemLimits,
  AdminUserItem,
  CallLogItem,
  CreditLedgerItem,
  CreditLedgerKind,
  CreditsPolicySettings,
  GatewayCapabilities,
  ModelAuthMode,
  ModelHealthLockState,
  SensitiveWordItem,
  SensitiveWordPolicy,
  SensitiveWordStats,
  UserApiKeyItem,
} from '@inkwash/core';
import {
  adjustAdminUserCredits,
  createAdminModel,
  deleteAdminModel,
  fetchAccountApiKeys,
  fetchAccountLedger,
  fetchAccountLogs,
  fetchAccountOverview,
  fetchAdminApiKeys,
  fetchAdminLogs,
  fetchAdminModels,
  fetchAdminOverview,
  fetchAdminSensitiveWords,
  fetchAdminSettings,
  fetchAdminSystemConfig,
  fetchAdminUsers,
  GatewayApiError,
  healthTestAdminModel,
  performDailyCheckin,
  revokeAdminApiKey,
  updateAdminModel,
  updateAdminSettings,
  updateAdminSystemConfig,
  updateAdminUser,
} from '../../infra/api/gateway';
import { SensitiveWordsSection } from './SensitiveWordsSection';
import { UserApiKeysSection } from './UserApiKeysSection';
import {
  buildModelUpsertPayload,
  emptyModelForm,
  modelToForm,
  parseNonNegInt,
  type ModelFormState,
} from './adminModelForm';
import { UserLedgerSection, UserLogsSection, UserOverviewSection } from './UserConsoleSections';
import { TurnstileWidget } from '../../components/TurnstileWidget';
import './AdminConsolePage.css';

export type AdminTab =
  | 'overview'
  | 'models'
  | 'users'
  | 'api-keys'
  | 'logs'
  | 'sensitive-words'
  | 'settings'
  | 'system'
  | 'my-overview'
  | 'my-logs'
  | 'my-ledger'
  | 'my-api-keys';

export interface AdminConsolePageProps {
  capabilities: GatewayCapabilities;
  themeMode?: 'light' | 'dark' | 'system';
  initialTab?: AdminTab;
  onChangeThemeMode?: (mode: 'light' | 'dark' | 'system') => void;
  onBackToWorkbench: () => void;
  onCapabilitiesRefresh: () => Promise<void>;
}

const PAGE_META: Record<AdminTab, { title: string; description: string }> = {
  overview: {
    title: '概览统计',
    description: '实时查看用户活跃度、Token 消耗、积分流水与各模型运行分布。',
  },
  models: {
    title: '模型与调度',
    description: '配置多模型上游节点、鉴权密钥、并发限流与各环节 Token 扣费单价，保存即生效。',
  },
  users: {
    title: '用户与积分',
    description: '检索站点成员，执行积分人工调账、账号启停与管理员授权管理。',
  },
  'api-keys': {
    title: 'API 密钥管理',
    description: '审计全站用户签发的个人 Bearer 密钥，支持按用户/前缀检索与即时吊销。',
  },
  logs: {
    title: '调用日志',
    description: '仅保留字数、Token、耗时与积分等审计元数据，不落盘任何文稿正文。',
  },
  'sensitive-words': {
    title: '敏感词库与缓存',
    description:
      '基于 PostgreSQL 持久化词库与网关内存 Aho-Corasick 自动机，实现毫秒级内容预检与路由拦截。',
  },
  settings: {
    title: '计费与签到策略',
    description: '控制全局积分扣费开关、新用户初始额度以及每日连续签到递增奖励。',
  },
  system: {
    title: '系统与登录配置',
    description: '统一管理站点访问控制、OAuth 密钥（AES-256-GCM 加密存库）与全局限流阈值。',
  },
  'my-overview': {
    title: '额度与签到',
    description: '查看你的剩余积分、每日连续签到奖励以及近期模型调用分布，所有明细仅本人可见。',
  },
  'my-logs': {
    title: '引擎调用',
    description: '检索你的个人扫描、局部精修与整章改写记录（包含失败/零扣费调用，仅展示元数据）。',
  },
  'my-ledger': {
    title: '积分流水',
    description: '查看每次注册赠分、每日签到奖励、调用扣费（内联调用详情）与管理员调账记录。',
  },
  'my-api-keys': {
    title: 'API 密钥',
    description: '管理个人 Bearer 密钥（iw_live_...），用于自托管客户端或 CLI 接入本站推理引擎。',
  },
};

const ADMIN_NAV_ITEMS: ReadonlyArray<{
  key: AdminTab;
  label: string;
  href: string;
  icon: typeof ChartBarSquareIcon;
}> = [
  { key: 'overview', label: '概览统计', href: '#overview', icon: ChartBarSquareIcon },
  { key: 'models', label: '模型与调度', href: '#models', icon: CpuChipIcon },
  { key: 'users', label: '用户与积分', href: '#users', icon: UsersIcon },
  { key: 'api-keys', label: 'API 密钥', href: '#api-keys', icon: KeyIcon },
  { key: 'logs', label: '调用日志', href: '#logs', icon: DocumentTextIcon },
  { key: 'sensitive-words', label: '敏感词库', href: '#sensitive-words', icon: FunnelIcon },
  { key: 'settings', label: '计费与签到', href: '#settings', icon: AdjustmentsHorizontalIcon },
  { key: 'system', label: '系统与登录', href: '#system', icon: Cog6ToothIcon },
];

const PERSONAL_NAV_ITEMS: ReadonlyArray<{
  key: AdminTab;
  label: string;
  href: string;
  icon: typeof ChartBarSquareIcon;
}> = [
  { key: 'my-overview', label: '额度与签到', href: '#my-overview', icon: GiftIcon },
  { key: 'my-ledger', label: '积分流水', href: '#my-ledger', icon: CreditCardIcon },
  { key: 'my-logs', label: '引擎调用', href: '#my-logs', icon: DocumentTextIcon },
  { key: 'my-api-keys', label: 'API 密钥', href: '#my-api-keys', icon: KeyIcon },
];

const HEALTH_LOCK_META: Record<
  ModelHealthLockState,
  { label: string; dot: 'success' | 'warning' | 'neutral' | 'error' }
> = {
  warm: { label: '已就绪', dot: 'success' },
  warming: { label: '唤醒加锁中', dot: 'warning' },
  cold: { label: '休眠待唤醒', dot: 'neutral' },
  cooldown_error: { label: '冷却退避', dot: 'error' },
};

const OPERATION_LABELS: Record<string, string> = {
  scan: '全文检测',
  surgical: '局部精修',
  'surgical-batch': '批量精修',
  rewrite: '整章改写',
};

const AUTH_MODE_LABELS: Record<ModelAuthMode, string> = {
  default: '环境默认密钥',
  file: '宿主机密钥文件',
  inline: '库内加密密钥',
  none: '无鉴权',
};

interface OAuthFormDraft {
  enabled: boolean;
  clientId: string;
  clientSecret: string;
  clearClientSecret: boolean;
  redirectUri: string;
  minTrustLevel: string;
  hasClientSecret: boolean;
}

interface SystemFormState {
  publicBaseUrl: string;
  allowedOriginsText: string;
  authRequired: boolean;
  allowRegistration: boolean;
  showLandingPage: boolean;
  sessionTtlSec: string;
  allowedUsersText: string;
  adminUsersText: string;
  passcodeEnabled: boolean;
  passcodeDisplayName: string;
  newPasscode: string;
  clearPasscode: boolean;
  hasPasscode: boolean;
  localDevBypassActive: boolean;
  oauth: {
    google: OAuthFormDraft;
    linuxdo: OAuthFormDraft;
    github: OAuthFormDraft;
  };
  turnstile: {
    enabled: boolean;
    siteKey: string;
    secretKey: string;
    clearSecretKey: boolean;
    hasSecretKey: boolean;
    protectLogin: boolean;
    protectCheckin: boolean;
  };
  limits: {
    maxQueueDepth: string;
    globalMaxConcurrent: string;
    actorMaxConcurrent: string;
    actorMaxQueued: string;
    globalRequestsPerMinute: string;
    rateLimitScanPerMin: string;
    rateLimitRewritePerMin: string;
    rateLimitAuthPerMin: string;
  };
}

function systemConfigToForm(cfg: AdminSystemConfig): SystemFormState {
  return {
    publicBaseUrl: cfg.publicBaseUrl,
    allowedOriginsText: cfg.allowedOrigins.join(', '),
    authRequired: cfg.authRequired,
    allowRegistration: cfg.allowRegistration,
    showLandingPage: cfg.showLandingPage,
    sessionTtlSec: String(cfg.sessionTtlSec),
    allowedUsersText: cfg.allowedUsers.join(', '),
    adminUsersText: cfg.adminUsers.join(', '),
    passcodeEnabled: cfg.passcodeEnabled,
    passcodeDisplayName: cfg.passcodeDisplayName,
    newPasscode: '',
    clearPasscode: false,
    hasPasscode: cfg.hasPasscode,
    localDevBypassActive: cfg.localDevBypassActive,
    oauth: {
      google: {
        enabled: cfg.oauth.google.enabled,
        clientId: cfg.oauth.google.clientId,
        clientSecret: '',
        clearClientSecret: false,
        redirectUri: cfg.oauth.google.redirectUri,
        minTrustLevel: '0',
        hasClientSecret: cfg.oauth.google.hasClientSecret,
      },
      linuxdo: {
        enabled: cfg.oauth.linuxdo.enabled,
        clientId: cfg.oauth.linuxdo.clientId,
        clientSecret: '',
        clearClientSecret: false,
        redirectUri: cfg.oauth.linuxdo.redirectUri,
        minTrustLevel: String(cfg.oauth.linuxdo.minTrustLevel ?? 0),
        hasClientSecret: cfg.oauth.linuxdo.hasClientSecret,
      },
      github: {
        enabled: cfg.oauth.github.enabled,
        clientId: cfg.oauth.github.clientId,
        clientSecret: '',
        clearClientSecret: false,
        redirectUri: cfg.oauth.github.redirectUri,
        minTrustLevel: '0',
        hasClientSecret: cfg.oauth.github.hasClientSecret,
      },
    },
    turnstile: {
      enabled: cfg.turnstile.enabled,
      siteKey: cfg.turnstile.siteKey,
      secretKey: '',
      clearSecretKey: false,
      hasSecretKey: cfg.turnstile.hasSecretKey,
      protectLogin: cfg.turnstile.protectLogin,
      protectCheckin: cfg.turnstile.protectCheckin,
    },
    limits: {
      maxQueueDepth: String(cfg.limits.maxQueueDepth),
      globalMaxConcurrent: String(cfg.limits.globalMaxConcurrent),
      actorMaxConcurrent: String(cfg.limits.actorMaxConcurrent),
      actorMaxQueued: String(cfg.limits.actorMaxQueued),
      globalRequestsPerMinute: String(cfg.limits.globalRequestsPerMinute),
      rateLimitScanPerMin: String(cfg.limits.rateLimitScanPerMin),
      rateLimitRewritePerMin: String(cfg.limits.rateLimitRewritePerMin),
      rateLimitAuthPerMin: String(cfg.limits.rateLimitAuthPerMin),
    },
  };
}

function useDebouncedValue<T>(value: T, delayMs = 300): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(timer);
  }, [delayMs, value]);
  return debounced;
}

function isAbortError(err: unknown): boolean {
  return (
    (err instanceof GatewayApiError && err.code === 'ABORTED') ||
    (err instanceof DOMException && err.name === 'AbortError')
  );
}

function splitList(raw: string): string[] {
  return raw
    .split(/[\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString('zh-CN', { hour12: false });
  } catch {
    return iso;
  }
}

export function AdminConsolePage({
  capabilities,
  themeMode = 'light',
  initialTab,
  onChangeThemeMode,
  onBackToWorkbench,
  onCapabilitiesRefresh,
}: AdminConsolePageProps) {
  const showToast = useToast();
  const confirmDialog = useImperativeAlertDialog();

  const isPersonalTab = (t?: AdminTab) =>
    t === 'my-overview' || t === 'my-logs' || t === 'my-ledger' || t === 'my-api-keys';

  const [viewMode, setViewMode] = useState<'admin' | 'personal'>(() => {
    if (initialTab)
      return isPersonalTab(initialTab) || !capabilities.isAdmin ? 'personal' : 'admin';
    return capabilities.isAdmin && window.location.pathname !== '/console' ? 'admin' : 'personal';
  });
  const isAdminView = capabilities.isAdmin && viewMode === 'admin';
  const [tab, setTab] = useState<AdminTab>(() => {
    if (initialTab && (isPersonalTab(initialTab) || capabilities.isAdmin)) return initialTab;
    return capabilities.isAdmin && window.location.pathname !== '/console'
      ? 'overview'
      : 'my-overview';
  });
  const [isMobileNavOpen, setIsMobileNavOpen] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const [myOverview, setMyOverview] = useState<AccountOverview | null>(null);
  const [checkingIn, setCheckingIn] = useState(false);
  const [myLogs, setMyLogs] = useState<CallLogItem[]>([]);
  const [myLogsTotal, setMyLogsTotal] = useState(0);
  const [myLogsPage, setMyLogsPage] = useState(1);
  const [myLogsPageSize, setMyLogsPageSize] = useState(30);
  const [myLogModelId, setMyLogModelId] = useState('');
  const [myLogOp, setMyLogOp] = useState('all');
  const [myLogStatus, setMyLogStatus] = useState('all');
  const [myLedger, setMyLedger] = useState<CreditLedgerItem[]>([]);
  const [myLedgerTotal, setMyLedgerTotal] = useState(0);
  const [myLedgerPage, setMyLedgerPage] = useState(1);
  const [myLedgerPageSize, setMyLedgerPageSize] = useState(30);
  const [myLedgerKind, setMyLedgerKind] = useState<string>('all');
  const [myApiKeys, setMyApiKeys] = useState<UserApiKeyItem[]>([]);

  const [adminApiKeys, setAdminApiKeys] = useState<UserApiKeyItem[]>([]);
  const [adminApiKeysTotal, setAdminApiKeysTotal] = useState(0);
  const [adminApiKeysPage, setAdminApiKeysPage] = useState(1);
  const [adminApiKeysPageSize, setAdminApiKeysPageSize] = useState(20);
  const [adminApiKeyQuery, setAdminApiKeyQuery] = useState('');
  const [adminApiKeyStatus, setAdminApiKeyStatus] = useState('all');

  const [swWords, setSwWords] = useState<SensitiveWordItem[]>([]);
  const [swTotal, setSwTotal] = useState(0);
  const [swStats, setSwStats] = useState<SensitiveWordStats | null>(null);
  const [swPolicy, setSwPolicy] = useState<SensitiveWordPolicy | null>(null);
  const [swPage, setSwPage] = useState(1);
  const [swPageSize, setSwPageSize] = useState(30);
  const [swQuery, setSwQuery] = useState('');
  const [swCategory, setSwCategory] = useState('all');
  const [swEnabled, setSwEnabled] = useState<'all' | 'true' | 'false'>('all');

  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [models, setModels] = useState<AdminModelConfig[]>([]);
  const [modelsPage, setModelsPage] = useState(1);
  const [modelsPageSize, setModelsPageSize] = useState(10);
  const [testingModelId, setTestingModelId] = useState<string | null>(null);
  const [modelForm, setModelForm] = useState<ModelFormState | null>(null);
  const [savingModel, setSavingModel] = useState(false);

  const [userQuery, setUserQuery] = useState('');
  const [users, setUsers] = useState<AdminUserItem[]>([]);
  const [usersTotal, setUsersTotal] = useState(0);
  const [usersPage, setUsersPage] = useState(1);
  const [usersPageSize, setUsersPageSize] = useState(20);
  const [adjustTarget, setAdjustTarget] = useState<AdminUserItem | null>(null);
  const [adjustDelta, setAdjustDelta] = useState('');
  const [adjustNote, setAdjustNote] = useState('');
  const [savingAdjust, setSavingAdjust] = useState(false);

  const [logs, setLogs] = useState<CallLogItem[]>([]);
  const [logsTotal, setLogsTotal] = useState(0);
  const [logsPage, setLogsPage] = useState(1);
  const [logsPageSize, setLogsPageSize] = useState(30);
  const [logFilterUserId, setLogFilterUserId] = useState('');
  const [logFilterModelId, setLogFilterModelId] = useState('');
  const [logFilterOp, setLogFilterOp] = useState('all');
  const [logFilterStatus, setLogFilterStatus] = useState('all');

  const [settings, setSettings] = useState<CreditsPolicySettings | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);

  const [systemForm, setSystemForm] = useState<SystemFormState | null>(null);
  const [savingSystem, setSavingSystem] = useState(false);
  const [checkinTurnstileOpen, setCheckinTurnstileOpen] = useState(false);
  const [checkinTurnstileReset, setCheckinTurnstileReset] = useState(0);

  const [systemPrefersDark, setSystemPrefersDark] = useState<boolean>(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : false,
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia('(prefers-color-scheme: dark)');
    setSystemPrefersDark(mql.matches);
    const onChange = (e: MediaQueryListEvent) => setSystemPrefersDark(e.matches);
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, []);

  const debouncedUserQuery = useDebouncedValue(userQuery, 300);
  const debouncedLogFilterUserId = useDebouncedValue(logFilterUserId, 300);
  const debouncedLogFilterModelId = useDebouncedValue(logFilterModelId, 300);
  const debouncedSwQuery = useDebouncedValue(swQuery, 300);
  const debouncedMyLogModelId = useDebouncedValue(myLogModelId, 300);
  const debouncedAdminApiKeyQuery = useDebouncedValue(adminApiKeyQuery, 300);

  const usersAbortRef = useRef<AbortController | null>(null);
  const logsAbortRef = useRef<AbortController | null>(null);
  const swAbortRef = useRef<AbortController | null>(null);
  const myLogsAbortRef = useRef<AbortController | null>(null);
  const adminApiKeysAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      usersAbortRef.current?.abort();
      logsAbortRef.current?.abort();
      swAbortRef.current?.abort();
      myLogsAbortRef.current?.abort();
      adminApiKeysAbortRef.current?.abort();
    };
  }, []);

  const loadOverview = useCallback(async () => {
    try {
      setOverview(await fetchAdminOverview());
    } catch (err) {
      showToast({
        body: err instanceof Error ? err.message : '加载概览失败',
        uniqueID: 'adm-ov-err',
      });
    }
  }, [showToast]);

  const loadModels = useCallback(async () => {
    try {
      const res = await fetchAdminModels();
      setModels(res.items);
    } catch (err) {
      showToast({
        body: err instanceof Error ? err.message : '加载模型列表失败',
        uniqueID: 'adm-mod-err',
      });
    }
  }, [showToast]);

  const loadUsers = useCallback(
    async (page = usersPage, pageSize = usersPageSize, query = debouncedUserQuery) => {
      usersAbortRef.current?.abort();
      const controller = new AbortController();
      usersAbortRef.current = controller;
      try {
        const res = await fetchAdminUsers({
          query: query.trim() || undefined,
          limit: pageSize,
          offset: (Math.max(1, page) - 1) * pageSize,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setUsers(res.items);
        setUsersTotal(res.total);
      } catch (err) {
        if (isAbortError(err) || controller.signal.aborted) return;
        showToast({
          body: err instanceof Error ? err.message : '加载用户失败',
          uniqueID: 'adm-usr-err',
        });
      }
    },
    [debouncedUserQuery, showToast, usersPage, usersPageSize],
  );

  const loadLogs = useCallback(
    async (
      page = logsPage,
      pageSize = logsPageSize,
      filters?: { userId?: string; modelId?: string; op?: string; status?: string },
    ) => {
      logsAbortRef.current?.abort();
      const controller = new AbortController();
      logsAbortRef.current = controller;
      const activeUserId = (filters?.userId ?? debouncedLogFilterUserId).trim();
      const activeModelId = (filters?.modelId ?? debouncedLogFilterModelId).trim();
      const activeOp = filters?.op ?? logFilterOp;
      const activeStatus = filters?.status ?? logFilterStatus;
      try {
        const res = await fetchAdminLogs({
          userId: activeUserId || undefined,
          modelId: activeModelId || undefined,
          operation: activeOp === 'all' ? undefined : activeOp,
          status: activeStatus === 'all' ? undefined : activeStatus,
          limit: pageSize,
          offset: (Math.max(1, page) - 1) * pageSize,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setLogs(res.items);
        setLogsTotal(res.total);
      } catch (err) {
        if (isAbortError(err) || controller.signal.aborted) return;
        showToast({
          body: err instanceof Error ? err.message : '加载日志失败',
          uniqueID: 'adm-log-err',
        });
      }
    },
    [
      debouncedLogFilterModelId,
      debouncedLogFilterUserId,
      logFilterOp,
      logFilterStatus,
      logsPage,
      logsPageSize,
      showToast,
    ],
  );

  const loadSettings = useCallback(async () => {
    try {
      setSettings(await fetchAdminSettings());
    } catch (err) {
      showToast({
        body: err instanceof Error ? err.message : '加载策略配置失败',
        uniqueID: 'adm-set-err',
      });
    }
  }, [showToast]);

  const loadSystemConfig = useCallback(async () => {
    try {
      const cfg = await fetchAdminSystemConfig();
      setSystemForm(systemConfigToForm(cfg));
    } catch (err) {
      showToast({
        body: err instanceof Error ? err.message : '加载系统配置失败',
        uniqueID: 'adm-sys-err',
      });
    }
  }, [showToast]);

  const loadSensitiveWords = useCallback(
    async (
      page = swPage,
      pageSize = swPageSize,
      filters?: { query?: string; category?: string; enabled?: 'all' | 'true' | 'false' },
    ) => {
      swAbortRef.current?.abort();
      const controller = new AbortController();
      swAbortRef.current = controller;
      try {
        const res = await fetchAdminSensitiveWords({
          query: (filters?.query ?? debouncedSwQuery).trim() || undefined,
          category: filters?.category ?? swCategory,
          enabled: filters?.enabled ?? swEnabled,
          limit: pageSize,
          offset: (Math.max(1, page) - 1) * pageSize,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setSwWords(res.items);
        setSwTotal(res.total);
        setSwStats(res.stats);
        setSwPolicy(res.policy);
      } catch (err) {
        if (isAbortError(err) || controller.signal.aborted) return;
        showToast({
          body: err instanceof Error ? err.message : '加载敏感词库失败',
          uniqueID: 'adm-sw-err',
        });
      }
    },
    [debouncedSwQuery, showToast, swCategory, swEnabled, swPage, swPageSize],
  );

  const loadMyOverview = useCallback(async () => {
    try {
      setMyOverview(await fetchAccountOverview());
    } catch (err) {
      showToast({
        body: err instanceof Error ? err.message : '加载个人概览失败',
        uniqueID: 'my-ov-err',
      });
    }
  }, [showToast]);

  const loadMyLogs = useCallback(
    async (
      page = myLogsPage,
      pageSize = myLogsPageSize,
      filters?: { modelId?: string; op?: string; status?: string },
    ) => {
      myLogsAbortRef.current?.abort();
      const controller = new AbortController();
      myLogsAbortRef.current = controller;
      const activeModelId = (filters?.modelId ?? debouncedMyLogModelId).trim();
      const activeOp = filters?.op ?? myLogOp;
      const activeStatus = filters?.status ?? myLogStatus;
      try {
        const res = await fetchAccountLogs({
          modelId: activeModelId || undefined,
          operation: activeOp === 'all' ? undefined : activeOp,
          status: activeStatus === 'all' ? undefined : activeStatus,
          limit: pageSize,
          offset: (Math.max(1, page) - 1) * pageSize,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setMyLogs(res.items);
        setMyLogsTotal(res.total);
      } catch (err) {
        if (isAbortError(err) || controller.signal.aborted) return;
        showToast({
          body: err instanceof Error ? err.message : '加载我的调用记录失败',
          uniqueID: 'my-log-err',
        });
      }
    },
    [debouncedMyLogModelId, myLogOp, myLogStatus, myLogsPage, myLogsPageSize, showToast],
  );

  const loadMyLedger = useCallback(
    async (page = myLedgerPage, pageSize = myLedgerPageSize, kind = myLedgerKind) => {
      try {
        const res = await fetchAccountLedger({
          kind: kind === 'all' ? undefined : (kind as CreditLedgerKind),
          limit: pageSize,
          offset: (Math.max(1, page) - 1) * pageSize,
        });
        setMyLedger(res.items);
        setMyLedgerTotal(res.total);
      } catch (err) {
        showToast({
          body: err instanceof Error ? err.message : '加载积分流水失败',
          uniqueID: 'my-led-err',
        });
      }
    },
    [myLedgerKind, myLedgerPage, myLedgerPageSize, showToast],
  );

  const loadMyApiKeys = useCallback(async () => {
    try {
      const res = await fetchAccountApiKeys();
      setMyApiKeys(res.items);
    } catch (err) {
      showToast({
        body: err instanceof Error ? err.message : '加载个人 API 密钥失败',
        uniqueID: 'my-ak-err',
      });
    }
  }, [showToast]);

  const loadAdminApiKeys = useCallback(
    async (
      page = adminApiKeysPage,
      pageSize = adminApiKeysPageSize,
      filters?: { query?: string; status?: string },
    ) => {
      adminApiKeysAbortRef.current?.abort();
      const controller = new AbortController();
      adminApiKeysAbortRef.current = controller;
      const activeQuery = (filters?.query ?? debouncedAdminApiKeyQuery).trim();
      const activeStatus = filters?.status ?? adminApiKeyStatus;
      try {
        const res = await fetchAdminApiKeys({
          query: activeQuery || undefined,
          status: activeStatus === 'all' ? undefined : activeStatus,
          limit: pageSize,
          offset: (Math.max(1, page) - 1) * pageSize,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setAdminApiKeys(res.items);
        setAdminApiKeysTotal(res.total);
      } catch (err) {
        if (isAbortError(err) || controller.signal.aborted) return;
        showToast({
          body: err instanceof Error ? err.message : '加载全站 API 密钥失败',
          uniqueID: 'adm-ak-err',
        });
      }
    },
    [
      adminApiKeyStatus,
      adminApiKeysPage,
      adminApiKeysPageSize,
      debouncedAdminApiKeyQuery,
      showToast,
    ],
  );

  useEffect(() => {
    if (tab === 'my-overview') void loadMyOverview();
    else if (tab === 'my-logs') void loadMyLogs(myLogsPage, myLogsPageSize);
    else if (tab === 'my-ledger') void loadMyLedger(myLedgerPage, myLedgerPageSize, myLedgerKind);
    else if (tab === 'my-api-keys') void loadMyApiKeys();
    else if (!capabilities.isAdmin) return;
    else if (tab === 'overview') void loadOverview();
    else if (tab === 'models') void loadModels();
    else if (tab === 'users') void loadUsers(usersPage, usersPageSize);
    else if (tab === 'api-keys') void loadAdminApiKeys(adminApiKeysPage, adminApiKeysPageSize);
    else if (tab === 'logs') void loadLogs(logsPage, logsPageSize);
    else if (tab === 'sensitive-words') void loadSensitiveWords(swPage, swPageSize);
    else if (tab === 'settings') void loadSettings();
    else void loadSystemConfig();
  }, [
    capabilities.isAdmin,
    tab,
    loadMyOverview,
    loadMyLogs,
    loadMyLedger,
    loadMyApiKeys,
    loadOverview,
    loadModels,
    loadUsers,
    loadAdminApiKeys,
    loadLogs,
    loadSensitiveWords,
    loadSettings,
    loadSystemConfig,
    usersPage,
    usersPageSize,
    adminApiKeysPage,
    adminApiKeysPageSize,
    logsPage,
    logsPageSize,
    swPage,
    swPageSize,
    myLogsPage,
    myLogsPageSize,
    myLedgerPage,
    myLedgerPageSize,
    myLedgerKind,
  ]);

  const handleRefreshCurrentTab = async () => {
    setIsRefreshing(true);
    try {
      if (tab === 'my-overview') await loadMyOverview();
      else if (tab === 'my-logs')
        await loadMyLogs(myLogsPage, myLogsPageSize, {
          modelId: myLogModelId,
          op: myLogOp,
          status: myLogStatus,
        });
      else if (tab === 'my-ledger')
        await loadMyLedger(myLedgerPage, myLedgerPageSize, myLedgerKind);
      else if (tab === 'my-api-keys') await loadMyApiKeys();
      else if (tab === 'overview') await loadOverview();
      else if (tab === 'models') await loadModels();
      else if (tab === 'users') await loadUsers(usersPage, usersPageSize, userQuery);
      else if (tab === 'api-keys')
        await loadAdminApiKeys(adminApiKeysPage, adminApiKeysPageSize, {
          query: adminApiKeyQuery,
          status: adminApiKeyStatus,
        });
      else if (tab === 'logs')
        await loadLogs(logsPage, logsPageSize, {
          userId: logFilterUserId,
          modelId: logFilterModelId,
          op: logFilterOp,
          status: logFilterStatus,
        });
      else if (tab === 'sensitive-words')
        await loadSensitiveWords(swPage, swPageSize, {
          query: swQuery,
          category: swCategory,
          enabled: swEnabled,
        });
      else if (tab === 'settings') await loadSettings();
      else await loadSystemConfig();
    } finally {
      setIsRefreshing(false);
    }
  };

  const turnstileCheckinRequired = Boolean(
    capabilities.turnstile.enabled &&
    capabilities.turnstile.protectCheckin &&
    capabilities.turnstile.siteKey,
  );

  const submitMyCheckin = async (turnstileToken?: string) => {
    setCheckingIn(true);
    try {
      const res = await performDailyCheckin(turnstileToken);
      setCheckinTurnstileOpen(false);
      showToast({
        body: res.alreadyCheckedIn
          ? '今日已签到，明天再来吧'
          : `签到成功！获得 +${res.creditsAwarded} 积分（已连续 ${res.streakDays} 天）`,
        uniqueID: 'my-checkin-ok',
      });
      await Promise.all([loadMyOverview(), onCapabilitiesRefresh()]);
    } catch (err) {
      if (turnstileCheckinRequired) {
        setCheckinTurnstileReset((k) => k + 1);
      }
      showToast({
        body: err instanceof Error ? err.message : '签到失败',
        uniqueID: 'my-checkin-err',
      });
    } finally {
      setCheckingIn(false);
    }
  };

  const handleMyCheckin = async () => {
    if (turnstileCheckinRequired) {
      setCheckinTurnstileOpen(true);
      return;
    }
    await submitMyCheckin();
  };

  const handleSaveModel = async () => {
    if (!modelForm) return;
    const payload = buildModelUpsertPayload(modelForm);
    if (typeof payload === 'string') {
      showToast({ body: payload, uniqueID: 'adm-mod-val' });
      return;
    }
    setSavingModel(true);
    try {
      if (modelForm.isNew) {
        await createAdminModel(payload);
        showToast({ body: `已创建模型「${payload.name}」`, uniqueID: 'adm-mod-save' });
      } else {
        await updateAdminModel(modelForm.id, payload);
        showToast({ body: `已更新模型「${payload.name}」`, uniqueID: 'adm-mod-save' });
      }
      setModelForm(null);
      await Promise.all([loadModels(), onCapabilitiesRefresh()]);
    } catch (err) {
      showToast({
        body: err instanceof Error ? err.message : '保存模型失败',
        uniqueID: 'adm-mod-save-err',
      });
    } finally {
      setSavingModel(false);
    }
  };

  const handleQuickUpdateModel = async (
    model: AdminModelConfig,
    patch: Partial<Pick<ModelFormState, 'enabled' | 'isDefault'>>,
    successMessage: string,
  ) => {
    const payload = buildModelUpsertPayload({ ...modelToForm(model), ...patch });
    if (typeof payload === 'string') return;
    try {
      await updateAdminModel(model.id, payload);
      showToast({ body: successMessage, uniqueID: `adm-mod-q-${model.id}` });
      await Promise.all([loadModels(), onCapabilitiesRefresh()]);
    } catch (err) {
      showToast({
        body: err instanceof Error ? err.message : '更新模型状态失败',
        uniqueID: 'adm-mod-q-err',
      });
    }
  };

  const handleTestModel = async (id: string) => {
    setTestingModelId(id);
    try {
      const res = await healthTestAdminModel(id);
      setModels((prev) =>
        prev.map((m) => (m.id === id ? { ...m, healthLockState: res.healthLockState } : m)),
      );
      const version = res.service?.version ?? res.service?.rewriter ?? '在线';
      if (res.ok && res.status === 'ready') {
        showToast({
          body: `模型「${id}」探测就绪 (${version} · ${res.latencyMs}ms)`,
          uniqueID: 'adm-mod-test',
        });
      } else if (res.status === 'initializing') {
        showToast({
          body: `模型「${id}」正在冷启动唤醒中 (${res.latencyMs}ms)`,
          uniqueID: 'adm-mod-test',
        });
      } else {
        showToast({
          body: `模型「${id}」探测失败：${res.error ?? res.errorCode ?? '上游未就绪'}`,
          uniqueID: 'adm-mod-test-err',
        });
      }
    } catch (err) {
      showToast({
        body: err instanceof Error ? err.message : '探测连通失败',
        uniqueID: 'adm-mod-test-err',
      });
    } finally {
      setTestingModelId(null);
    }
  };

  const handleRevokeAdminApiKey = (item: UserApiKeyItem) => {
    confirmDialog.show({
      title: `吊销用户 API 密钥「${item.name}」？`,
      description: `归属：${item.userName ?? item.userId} · 前缀 ${item.keyPrefix}…。吊销后立即失效。`,
      actionLabel: '确认吊销',
      onAction: () => {
        confirmDialog.hide();
        void revokeAdminApiKey(item.id)
          .then(() => {
            showToast({ body: `已吊销密钥「${item.name}」`, uniqueID: 'adm-ak-rev' });
            void loadAdminApiKeys(adminApiKeysPage, adminApiKeysPageSize, {
              query: adminApiKeyQuery,
              status: adminApiKeyStatus,
            });
          })
          .catch((err) => {
            showToast({
              body: err instanceof Error ? err.message : '吊销密钥失败',
              uniqueID: 'adm-ak-rev-err',
            });
          });
      },
    });
  };

  const handleDeleteModel = (m: AdminModelConfig) => {
    confirmDialog.show({
      title: `删除模型「${m.name}」？`,
      description: `模型 ID：${m.id}。删除后不可恢复，已有调用日志仍会保留历史名称。`,
      actionLabel: '确认删除',
      onAction: () => {
        confirmDialog.hide();
        void deleteAdminModel(m.id)
          .then(async () => {
            showToast({ body: `已删除模型「${m.name}」`, uniqueID: 'adm-mod-del' });
            await Promise.all([loadModels(), onCapabilitiesRefresh()]);
          })
          .catch((err) => {
            showToast({
              body: err instanceof Error ? err.message : '删除模型失败',
              uniqueID: 'adm-mod-del-err',
            });
          });
      },
    });
  };

  const handleAdjustCredits = async () => {
    if (!adjustTarget) return;
    const trimmed = adjustDelta.trim();
    if (!trimmed || !/^-?\d+$/.test(trimmed)) {
      showToast({ body: '请输入非零整数积分数量', uniqueID: 'adm-adj-val' });
      return;
    }
    const delta = Math.trunc(Number(trimmed));
    if (!Number.isSafeInteger(delta) || delta === 0) {
      showToast({ body: '请输入非零整数积分数量', uniqueID: 'adm-adj-val' });
      return;
    }
    setSavingAdjust(true);
    try {
      const res = await adjustAdminUserCredits(
        adjustTarget.id,
        delta,
        adjustNote.trim() || '管理员手动调整',
      );
      showToast({
        body: `已调整「${adjustTarget.name}」积分，当前余额 ${res.balanceAfter}`,
        uniqueID: 'adm-adj-ok',
      });
      setAdjustTarget(null);
      await Promise.all([loadUsers(usersPage, usersPageSize, userQuery), onCapabilitiesRefresh()]);
    } catch (err) {
      showToast({
        body: err instanceof Error ? err.message : '调账失败',
        uniqueID: 'adm-adj-err',
      });
    } finally {
      setSavingAdjust(false);
    }
  };

  const handleSaveSettings = async () => {
    if (!settings) return;
    setSavingSettings(true);
    try {
      const updated = await updateAdminSettings(settings);
      setSettings(updated);
      showToast({ body: '积分与签到策略已保存', uniqueID: 'adm-set-ok' });
      await onCapabilitiesRefresh();
    } catch (err) {
      showToast({
        body: err instanceof Error ? err.message : '保存失败',
        uniqueID: 'adm-set-err',
      });
    } finally {
      setSavingSettings(false);
    }
  };

  const handleSaveSystemConfig = async () => {
    if (!systemForm) return;
    const sessionTtlSec = parseNonNegInt(systemForm.sessionTtlSec);
    const maxQueueDepth = parseNonNegInt(systemForm.limits.maxQueueDepth);
    const globalMaxConcurrent = parseNonNegInt(systemForm.limits.globalMaxConcurrent);
    const actorMaxConcurrent = parseNonNegInt(systemForm.limits.actorMaxConcurrent);
    const actorMaxQueued = parseNonNegInt(systemForm.limits.actorMaxQueued);
    const globalRequestsPerMinute = parseNonNegInt(systemForm.limits.globalRequestsPerMinute);
    const rateLimitScanPerMin = parseNonNegInt(systemForm.limits.rateLimitScanPerMin);
    const rateLimitRewritePerMin = parseNonNegInt(systemForm.limits.rateLimitRewritePerMin);
    const rateLimitAuthPerMin = parseNonNegInt(systemForm.limits.rateLimitAuthPerMin);
    const minTrustLevel = parseNonNegInt(systemForm.oauth.linuxdo.minTrustLevel);

    if (
      sessionTtlSec === null ||
      maxQueueDepth === null ||
      globalMaxConcurrent === null ||
      actorMaxConcurrent === null ||
      actorMaxQueued === null ||
      globalRequestsPerMinute === null ||
      rateLimitScanPerMin === null ||
      rateLimitRewritePerMin === null ||
      rateLimitAuthPerMin === null ||
      minTrustLevel === null
    ) {
      showToast({ body: '限流与会话时长配置必须为合法非负整数', uniqueID: 'adm-sys-val' });
      return;
    }

    const limits: AdminSystemLimits = {
      maxQueueDepth,
      globalMaxConcurrent,
      actorMaxConcurrent,
      actorMaxQueued,
      globalRequestsPerMinute,
      rateLimitScanPerMin,
      rateLimitRewritePerMin,
      rateLimitAuthPerMin,
    };

    const payload: AdminSystemConfigUpdate = {
      publicBaseUrl: systemForm.publicBaseUrl.trim(),
      allowedOrigins: splitList(systemForm.allowedOriginsText),
      authRequired: systemForm.authRequired,
      allowRegistration: systemForm.allowRegistration,
      showLandingPage: systemForm.showLandingPage,
      sessionTtlSec,
      allowedUsers: splitList(systemForm.allowedUsersText),
      adminUsers: splitList(systemForm.adminUsersText),
      passcodeEnabled: systemForm.passcodeEnabled,
      passcodeDisplayName: systemForm.passcodeDisplayName.trim() || '站点管理员',
      ...(systemForm.newPasscode.trim() ? { newPasscode: systemForm.newPasscode.trim() } : {}),
      ...(systemForm.clearPasscode ? { clearPasscode: true } : {}),
      oauth: {
        google: {
          enabled: systemForm.oauth.google.enabled,
          clientId: systemForm.oauth.google.clientId.trim(),
          redirectUri: systemForm.oauth.google.redirectUri.trim(),
          ...(systemForm.oauth.google.clientSecret.trim()
            ? { clientSecret: systemForm.oauth.google.clientSecret.trim() }
            : {}),
          ...(systemForm.oauth.google.clearClientSecret ? { clearClientSecret: true } : {}),
        },
        linuxdo: {
          enabled: systemForm.oauth.linuxdo.enabled,
          clientId: systemForm.oauth.linuxdo.clientId.trim(),
          redirectUri: systemForm.oauth.linuxdo.redirectUri.trim(),
          minTrustLevel,
          ...(systemForm.oauth.linuxdo.clientSecret.trim()
            ? { clientSecret: systemForm.oauth.linuxdo.clientSecret.trim() }
            : {}),
          ...(systemForm.oauth.linuxdo.clearClientSecret ? { clearClientSecret: true } : {}),
        },
        github: {
          enabled: systemForm.oauth.github.enabled,
          clientId: systemForm.oauth.github.clientId.trim(),
          redirectUri: systemForm.oauth.github.redirectUri.trim(),
          ...(systemForm.oauth.github.clientSecret.trim()
            ? { clientSecret: systemForm.oauth.github.clientSecret.trim() }
            : {}),
          ...(systemForm.oauth.github.clearClientSecret ? { clearClientSecret: true } : {}),
        },
      },
      turnstile: {
        enabled: systemForm.turnstile.enabled,
        siteKey: systemForm.turnstile.siteKey.trim(),
        protectLogin: systemForm.turnstile.protectLogin,
        protectCheckin: systemForm.turnstile.protectCheckin,
        ...(systemForm.turnstile.secretKey.trim()
          ? { secretKey: systemForm.turnstile.secretKey.trim() }
          : {}),
        ...(systemForm.turnstile.clearSecretKey ? { clearSecretKey: true } : {}),
      },
      limits,
    };

    setSavingSystem(true);
    try {
      const updated = await updateAdminSystemConfig(payload);
      setSystemForm(systemConfigToForm(updated));
      showToast({ body: '系统与 OAuth 配置已保存到数据库并热生效', uniqueID: 'adm-sys-ok' });
      await onCapabilitiesRefresh();
    } catch (err) {
      showToast({
        body: err instanceof Error ? err.message : '保存系统配置失败',
        uniqueID: 'adm-sys-err',
      });
    } finally {
      setSavingSystem(false);
    }
  };

  const hasActiveLogFilters =
    Boolean(logFilterUserId.trim()) ||
    Boolean(logFilterModelId.trim()) ||
    logFilterOp !== 'all' ||
    logFilterStatus !== 'all';

  const handleResetLogFilters = () => {
    setLogFilterUserId('');
    setLogFilterModelId('');
    setLogFilterOp('all');
    setLogFilterStatus('all');
    setLogsPage(1);
    void loadLogs(1, logsPageSize, { userId: '', modelId: '', op: 'all', status: 'all' });
  };

  const maxModelCalls = Math.max(1, ...(overview?.byModel.map((m) => m.calls) ?? [1]));
  const maxOpCalls = Math.max(1, ...(overview?.byOperation.map((o) => o.calls) ?? [1]));

  const byModelColumns: TableColumn<AdminOverview['byModel'][number]>[] = [
    {
      key: 'modelName',
      header: '模型',
      width: proportional(1.4, { minWidth: 160 }),
      renderCell: (row) => (
        <VStack gap={0.5}>
          <Text type="body" weight="semibold" maxLines={1}>
            {row.modelName}
          </Text>
          <Text type="supporting" color="secondary" maxLines={1}>
            {row.modelId}
          </Text>
        </VStack>
      ),
    },
    {
      key: 'calls',
      header: '调用分布',
      width: proportional(1.2, { minWidth: 140 }),
      renderCell: (row) => (
        <VStack gap={1}>
          <ProgressBar
            value={row.calls}
            max={maxModelCalls}
            label={`${row.modelName} 调用数 ${row.calls}`}
            isLabelHidden
          />
          <Text type="supporting" color="secondary">
            {row.calls.toLocaleString()} 次
          </Text>
        </VStack>
      ),
    },
    {
      key: 'totalTokens',
      header: 'Tokens',
      width: pixel(110),
      align: 'end',
      renderCell: (row) => <Text type="supporting">{row.totalTokens.toLocaleString()}</Text>,
    },
    {
      key: 'creditsCharged',
      header: '消耗积分',
      width: pixel(96),
      align: 'end',
      renderCell: (row) => (
        <Text type="supporting" weight="semibold">
          {row.creditsCharged.toLocaleString()}
        </Text>
      ),
    },
  ];

  const byOpColumns: TableColumn<AdminOverview['byOperation'][number]>[] = [
    {
      key: 'operation',
      header: '操作类型',
      width: proportional(1.2, { minWidth: 150 }),
      renderCell: (row) => (
        <HStack gap={2} vAlign="center">
          <Token size="sm" color="gray" label={OPERATION_LABELS[row.operation] ?? row.operation} />
          <Text type="supporting" color="secondary" maxLines={1}>
            {row.operation}
          </Text>
        </HStack>
      ),
    },
    {
      key: 'calls',
      header: '调用分布',
      width: proportional(1.2, { minWidth: 140 }),
      renderCell: (row) => (
        <VStack gap={1}>
          <ProgressBar
            value={row.calls}
            max={maxOpCalls}
            label={`${row.operation} 调用数 ${row.calls}`}
            isLabelHidden
          />
          <Text type="supporting" color="secondary">
            {row.calls.toLocaleString()} 次
          </Text>
        </VStack>
      ),
    },
    {
      key: 'totalTokens',
      header: 'Tokens',
      width: pixel(110),
      align: 'end',
      renderCell: (row) => <Text type="supporting">{row.totalTokens.toLocaleString()}</Text>,
    },
    {
      key: 'creditsCharged',
      header: '消耗积分',
      width: pixel(96),
      align: 'end',
      renderCell: (row) => (
        <Text type="supporting" weight="semibold">
          {row.creditsCharged.toLocaleString()}
        </Text>
      ),
    },
  ];

  const modelColumns: TableColumn<AdminModelConfig>[] = [
    {
      key: 'id',
      header: '模型与调度端点',
      width: proportional(2.2, { minWidth: 280 }),
      renderCell: (m) => (
        <VStack gap={0.5}>
          <HStack gap={2} vAlign="center" wrap="wrap">
            <Text type="body" weight="semibold" maxLines={1}>
              {m.name}
            </Text>
            {m.isDefault && <Token size="sm" color="blue" label="默认" />}
            <HStack gap={1} vAlign="center">
              <StatusDot
                variant={m.enabled ? 'success' : 'neutral'}
                label={m.enabled ? '已启用' : '已停用'}
              />
              <Text type="supporting" color="secondary">
                {m.enabled ? '启用中' : '已停用'}
              </Text>
            </HStack>
          </HStack>
          <Text type="supporting" color="secondary" maxLines={1}>
            {m.id} · {m.upstreamBaseUrl}
            {m.notes ? ` · ${m.notes}` : ''}
          </Text>
        </VStack>
      ),
    },
    {
      key: 'healthLockState',
      header: '健康锁状态',
      width: pixel(152),
      renderCell: (m) => {
        const hs = m.healthLockState;
        const meta = hs
          ? HEALTH_LOCK_META[hs.state]
          : m.warmTtlSec === 0
            ? HEALTH_LOCK_META.warm
            : HEALTH_LOCK_META.cold;
        const subText =
          hs?.state === 'cooldown_error' && hs.lastError
            ? hs.lastError
            : m.warmTtlSec === 0
              ? '常驻（跳过冷启动锁）'
              : `热窗 ${m.warmTtlSec}s · 退避 ${m.healthCooldownSec}s`;
        return (
          <VStack gap={0}>
            <HStack gap={1.5} vAlign="center">
              <StatusDot variant={meta.dot} label={meta.label} />
              <Text type="supporting" weight="medium" maxLines={1}>
                {meta.label}
              </Text>
            </HStack>
            <Text type="supporting" color="secondary" maxLines={1}>
              {subText}
            </Text>
          </VStack>
        );
      },
    },
    {
      key: 'authMode',
      header: '鉴权方式',
      width: pixel(148),
      renderCell: (m) => (
        <VStack gap={0}>
          <Token
            size="sm"
            color="gray"
            label={
              m.authMode === 'inline'
                ? m.hasInlineApiKey
                  ? '内联密钥(已设)'
                  : '内联密钥(未设)'
                : AUTH_MODE_LABELS[m.authMode]
            }
          />
          {m.authHeader && m.authHeader !== 'Authorization' && (
            <Text type="supporting" color="secondary" maxLines={1}>
              {m.authHeader}
            </Text>
          )}
        </VStack>
      ),
    },
    {
      key: 'scanCreditsPer1kTokens',
      header: 'Token 费率 (/1k)',
      width: pixel(190),
      renderCell: (m) => (
        <VStack gap={0.5}>
          <Text type="supporting">
            检 {m.scanCreditsPer1kTokens} / 入 {m.inputCreditsPer1kTokens} / 出{' '}
            {m.outputCreditsPer1kTokens}
          </Text>
          <Text type="supporting" color="secondary">
            最低 {m.minChargeCredits} 积分 / 次
          </Text>
        </VStack>
      ),
    },
    {
      key: 'maxConcurrency',
      header: '并发',
      width: pixel(64),
      align: 'end',
      renderCell: (m) => <Text type="supporting">{m.maxConcurrency}</Text>,
    },
    {
      key: 'actions',
      header: '操作',
      width: pixel(108),
      align: 'end',
      resizable: false,
      renderCell: (m) => (
        <div className="inkwash-action-cell">
          <IconButton
            size="sm"
            variant="ghost"
            label={`探测模型「${m.name}」连通性`}
            tooltip={testingModelId === m.id ? '探测连通中…' : '探测连通'}
            isLoading={testingModelId === m.id}
            isDisabled={testingModelId === m.id}
            icon={<Icon icon={SignalIcon} size="sm" />}
            onClick={() => void handleTestModel(m.id)}
          />
          <IconButton
            size="sm"
            variant="ghost"
            label={`编辑模型「${m.name}」`}
            tooltip="编辑模型"
            icon={<Icon icon={PencilSquareIcon} size="sm" />}
            onClick={() => setModelForm(modelToForm(m))}
          />
          <MoreMenu
            size="sm"
            alignment="end"
            label={`模型 ${m.name} 更多操作`}
            items={[
              {
                label: m.enabled ? '停用模型' : '启用模型',
                onClick: () =>
                  void handleQuickUpdateModel(
                    m,
                    { enabled: !m.enabled },
                    `已${m.enabled ? '停用' : '启用'}模型「${m.name}」`,
                  ),
              },
              ...(!m.isDefault
                ? [
                    {
                      label: '设为默认模型',
                      onClick: () =>
                        void handleQuickUpdateModel(
                          m,
                          { enabled: true, isDefault: true },
                          `已将「${m.name}」设为默认模型`,
                        ),
                    },
                  ]
                : []),
              { type: 'divider' as const },
              {
                label: '删除模型',
                variant: 'destructive' as const,
                onClick: () => handleDeleteModel(m),
              },
            ]}
          />
        </div>
      ),
    },
  ];

  const userColumns: TableColumn<AdminUserItem>[] = [
    {
      key: 'name',
      header: '用户',
      width: proportional(2.2, { minWidth: 260 }),
      renderCell: (u) => (
        <HStack gap={3} vAlign="center">
          <Avatar src={u.avatarUrl ?? undefined} name={u.name} size="sm" tooltip={false} />
          <VStack gap={0.5}>
            <HStack gap={1.5} vAlign="center" wrap="wrap">
              <Text type="body" weight="semibold" maxLines={1}>
                {u.name}
              </Text>
              <Token
                size="sm"
                color={u.role === 'admin' ? 'blue' : 'gray'}
                label={u.role === 'admin' ? '管理员' : '成员'}
              />
            </HStack>
            <Text type="supporting" color="secondary" maxLines={1}>
              {u.email ?? u.username ?? u.id}
            </Text>
          </VStack>
        </HStack>
      ),
    },
    {
      key: 'status',
      header: '状态',
      width: pixel(104),
      renderCell: (u) => (
        <HStack gap={1.5} vAlign="center">
          <StatusDot
            variant={u.status === 'active' ? 'success' : 'warning'}
            label={u.status === 'active' ? '正常' : '已禁用'}
          />
          <Text type="supporting">{u.status === 'active' ? '正常' : '禁用'}</Text>
        </HStack>
      ),
    },
    {
      key: 'creditBalance',
      header: '积分余额',
      width: pixel(112),
      align: 'end',
      renderCell: (u) => (
        <Text type="body" weight="semibold">
          {u.creditBalance.toLocaleString()}
        </Text>
      ),
    },
    {
      key: 'totalCreditsSpent',
      header: '累计消耗',
      width: pixel(108),
      align: 'end',
      renderCell: (u) => (
        <Text type="supporting" color="secondary">
          {u.totalCreditsSpent.toLocaleString()}
        </Text>
      ),
    },
    {
      key: 'callCount',
      header: '调用次数',
      width: pixel(96),
      align: 'end',
      renderCell: (u) => (
        <Text type="supporting" color="secondary">
          {u.callCount.toLocaleString()}
        </Text>
      ),
    },
    {
      key: 'lastLoginAt',
      header: '最后登录',
      width: pixel(172),
      renderCell: (u) => (
        <Text type="supporting" color="secondary">
          {formatTime(u.lastLoginAt)}
        </Text>
      ),
    },
    {
      key: 'actions',
      header: '操作',
      width: pixel(84),
      align: 'end',
      resizable: false,
      renderCell: (u) => (
        <div className="inkwash-action-cell">
          <IconButton
            size="sm"
            variant="ghost"
            label={`调整「${u.name}」积分`}
            tooltip="调整积分"
            icon={<Icon icon={BanknotesIcon} size="sm" />}
            onClick={() => {
              setAdjustTarget(u);
              setAdjustDelta('');
              setAdjustNote('');
            }}
          />
          <MoreMenu
            size="sm"
            alignment="end"
            label={`用户 ${u.name} 更多操作`}
            items={[
              {
                label: u.status === 'active' ? '禁用账号' : '恢复启用',
                onClick: () => {
                  const nextStatus = u.status === 'active' ? 'disabled' : 'active';
                  void updateAdminUser(u.id, { status: nextStatus })
                    .then(() => {
                      showToast({
                        body: `已${nextStatus === 'disabled' ? '禁用' : '启用'} ${u.name}`,
                        uniqueID: 'adm-usr-st',
                      });
                      void loadUsers(usersPage, usersPageSize, userQuery);
                    })
                    .catch((err) => {
                      showToast({
                        body: err instanceof Error ? err.message : '操作失败',
                        uniqueID: 'adm-usr-st-err',
                      });
                    });
                },
              },
              {
                label: u.role === 'admin' ? '取消管理员' : '设为管理员',
                onClick: () => {
                  const nextRole = u.role === 'admin' ? 'user' : 'admin';
                  void updateAdminUser(u.id, { role: nextRole })
                    .then(() => {
                      showToast({
                        body: `已更新 ${u.name} 角色为 ${nextRole === 'admin' ? '管理员' : '成员'}`,
                        uniqueID: 'adm-usr-role',
                      });
                      void loadUsers(usersPage, usersPageSize, userQuery);
                    })
                    .catch((err) => {
                      showToast({
                        body: err instanceof Error ? err.message : '操作失败',
                        uniqueID: 'adm-usr-role-err',
                      });
                    });
                },
              },
            ]}
          />
        </div>
      ),
    },
  ];

  const adminApiKeyColumns: TableColumn<UserApiKeyItem>[] = [
    {
      key: 'name',
      header: '密钥名称 / 前缀',
      width: proportional(1.5, { minWidth: 200 }),
      renderCell: (row) => (
        <VStack gap={0}>
          <Text type="supporting" weight="semibold" maxLines={1}>
            {row.name}
          </Text>
          <Text type="supporting" color="secondary" maxLines={1}>
            <span className="inkwash-mono">{row.keyPrefix}…</span>
          </Text>
        </VStack>
      ),
    },
    {
      key: 'userName',
      header: '归属用户',
      width: proportional(1.3, { minWidth: 180 }),
      renderCell: (row) => (
        <VStack gap={0}>
          <Text type="supporting" weight="medium" maxLines={1}>
            {row.userName ?? row.userId}
          </Text>
          <Text type="supporting" color="secondary" maxLines={1}>
            {row.userEmail ?? row.userId}
          </Text>
        </VStack>
      ),
    },
    {
      key: 'status',
      header: '状态',
      width: pixel(100),
      renderCell: (row) => (
        <HStack gap={1.5} vAlign="center">
          <StatusDot
            variant={row.status === 'active' ? 'success' : 'neutral'}
            label={row.status === 'active' ? '生效中' : '已吊销'}
          />
          <Text type="supporting">{row.status === 'active' ? '生效中' : '已吊销'}</Text>
        </HStack>
      ),
    },
    {
      key: 'lastUsedAt',
      header: '最近使用',
      width: pixel(162),
      renderCell: (row) => (
        <Text type="supporting" color="secondary" maxLines={1}>
          {row.lastUsedAt ? formatTime(row.lastUsedAt) : '尚未使用'}
        </Text>
      ),
    },
    {
      key: 'expiresAt',
      header: '过期时间',
      width: pixel(162),
      renderCell: (row) => (
        <Text type="supporting" color="secondary" maxLines={1}>
          {row.expiresAt ? formatTime(row.expiresAt) : '永不过期'}
        </Text>
      ),
    },
    {
      key: 'actions',
      header: '操作',
      width: pixel(72),
      align: 'end',
      resizable: false,
      renderCell: (row) => (
        <div className="inkwash-action-cell">
          <IconButton
            size="sm"
            variant="ghost"
            isDisabled={row.status !== 'active'}
            label={`吊销密钥「${row.name}」`}
            tooltip={row.status === 'active' ? '吊销密钥' : '已吊销'}
            icon={<Icon icon={TrashIcon} size="sm" />}
            onClick={() => handleRevokeAdminApiKey(row)}
          />
        </div>
      ),
    },
  ];

  const logColumns: TableColumn<CallLogItem>[] = [
    {
      key: 'createdAt',
      header: '时间',
      width: pixel(168),
      renderCell: (l) => (
        <Text type="supporting" color="secondary">
          {formatTime(l.createdAt)}
        </Text>
      ),
    },
    {
      key: 'userName',
      header: '用户',
      width: proportional(1.2, { minWidth: 180 }),
      renderCell: (l) => (
        <VStack gap={0}>
          <Text type="supporting" weight="medium" maxLines={1}>
            {l.userName ?? l.userId ?? '匿名'}
          </Text>
          {l.userEmail && (
            <Text type="supporting" color="secondary" maxLines={1}>
              {l.userEmail}
            </Text>
          )}
        </VStack>
      ),
    },
    {
      key: 'modelName',
      header: '模型 / 操作',
      width: proportional(1.3, { minWidth: 190 }),
      renderCell: (l) => (
        <VStack gap={0.5}>
          <Text type="supporting" weight="medium" maxLines={1}>
            {l.modelName ?? l.modelId ?? '—'}
          </Text>
          <HStack gap={1} vAlign="center">
            <Token size="sm" color="gray" label={OPERATION_LABELS[l.operation] ?? l.operation} />
          </HStack>
        </VStack>
      ),
    },
    {
      key: 'inputChars',
      header: '字数 (入/出)',
      width: pixel(116),
      align: 'end',
      renderCell: (l) => (
        <Text type="supporting">
          {l.inputChars} / {l.outputChars}
        </Text>
      ),
    },
    {
      key: 'totalTokens',
      header: 'Tokens (入/出)',
      width: pixel(172),
      align: 'end',
      renderCell: (l) => (
        <VStack gap={0} hAlign="end">
          <Text type="supporting">
            {l.inputTokens} / {l.outputTokens}
          </Text>
          <Text type="supporting" color="secondary">
            {l.tokenSource === 'upstream' ? '上游真实' : '本地估算'}
          </Text>
        </VStack>
      ),
    },
    {
      key: 'creditsCharged',
      header: '积分',
      width: pixel(80),
      align: 'end',
      renderCell: (l) => (
        <Text type="supporting" weight="semibold">
          {l.creditsCharged}
        </Text>
      ),
    },
    {
      key: 'elapsedMs',
      header: '耗时 (排队/总)',
      width: pixel(136),
      align: 'end',
      renderCell: (l) => (
        <Text type="supporting" color="secondary">
          {l.queueWaitMs} / {l.elapsedMs} ms
        </Text>
      ),
    },
    {
      key: 'status',
      header: '状态',
      width: pixel(140),
      renderCell: (l) => (
        <HStack gap={1.5} vAlign="center">
          <StatusDot
            variant={l.status === 'ok' ? 'success' : l.status === 'cancelled' ? 'neutral' : 'error'}
            label={l.status === 'ok' ? '成功' : `${l.httpStatus}`}
          />
          <Text type="supporting" maxLines={1}>
            {l.status === 'ok' ? '200 OK' : `${l.httpStatus} ${l.errorCode ?? l.status}`}
          </Text>
        </HStack>
      ),
    },
  ];

  const isDarkTheme = themeMode === 'dark' || (themeMode === 'system' && systemPrefersDark);
  const pagedModels = paginateData(models, modelsPage, modelsPageSize);

  const nextCheckinDay2 = settings
    ? Math.min(
        settings.dailyCheckinMaxCredits,
        settings.dailyCheckinCredits + settings.dailyCheckinStreakBonus,
      )
    : 0;
  const nextCheckinDay3 = settings
    ? Math.min(
        settings.dailyCheckinMaxCredits,
        settings.dailyCheckinCredits + settings.dailyCheckinStreakBonus * 2,
      )
    : 0;

  const activeNavItems = isAdminView ? ADMIN_NAV_ITEMS : PERSONAL_NAV_ITEMS;

  return (
    <div className="inkwash-admin-shell">
      <AppShell
        variant="surface"
        contentPadding={0}
        height="fill"
        mobileNav={{ isOpen: isMobileNavOpen, onOpenChange: setIsMobileNavOpen }}
        topNav={
          <TopNav
            label={isAdminView ? 'Inkwash 管理后台导航' : 'Inkwash 个人控制台导航'}
            heading={
              <TopNavHeading
                heading="Inkwash"
                subheading={isAdminView ? '管理后台' : '个人控制台'}
                headingHref="/"
                onClick={(e) => {
                  e.preventDefault();
                  onBackToWorkbench();
                }}
              />
            }
            startContent={
              <>
                {activeNavItems.map((item) => (
                  <TopNavItem
                    key={item.key}
                    label={item.label}
                    href={item.href}
                    isSelected={tab === item.key}
                    icon={<Icon icon={item.icon} size="sm" />}
                    onClick={(e) => {
                      e.preventDefault();
                      setTab(item.key);
                      setIsMobileNavOpen(false);
                    }}
                  />
                ))}
              </>
            }
            endContent={
              <>
                {capabilities.isAdmin && (
                  <Button
                    label={isAdminView ? '我的调用' : '管理后台'}
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      if (isAdminView) {
                        setViewMode('personal');
                        setTab('my-overview');
                      } else {
                        setViewMode('admin');
                        setTab('overview');
                      }
                      setIsMobileNavOpen(false);
                    }}
                  />
                )}
                <IconButton
                  label="刷新当前页"
                  tooltip="刷新当前页"
                  variant="ghost"
                  size="sm"
                  isLoading={isRefreshing}
                  icon={<Icon icon={ArrowPathIcon} size="sm" />}
                  onClick={() => void handleRefreshCurrentTab()}
                />
                {onChangeThemeMode && (
                  <IconButton
                    label={isDarkTheme ? '切换为浅色主题' : '切换为深色主题'}
                    tooltip={isDarkTheme ? '浅色主题' : '深色主题'}
                    variant="ghost"
                    size="sm"
                    icon={<Icon icon={isDarkTheme ? SunIcon : MoonIcon} size="sm" />}
                    onClick={() => onChangeThemeMode(isDarkTheme ? 'light' : 'dark')}
                  />
                )}
                <Button
                  label="返回工作台"
                  variant="secondary"
                  size="sm"
                  icon={<Icon icon={ArrowLeftIcon} size="sm" />}
                  onClick={onBackToWorkbench}
                />
                <Avatar
                  name={capabilities.user?.name ?? '管理员'}
                  src={capabilities.user?.avatarUrl}
                  size="sm"
                />
              </>
            }
          />
        }
      >
        <div className="inkwash-admin-viewport">
          <div className="inkwash-admin-header">
            <VStack gap={0.5}>
              <Heading level={3} accessibilityLevel={1}>
                {PAGE_META[tab].title}
              </Heading>
              <Text type="supporting" color="secondary">
                {PAGE_META[tab].description}
              </Text>
            </VStack>
            {tab === 'overview' && (
              <Button
                label="查看调用日志"
                variant="secondary"
                size="sm"
                icon={<Icon icon={DocumentTextIcon} size="sm" />}
                onClick={() => setTab('logs')}
              />
            )}
            {tab === 'models' && (
              <Button
                label="新增模型"
                variant="primary"
                size="sm"
                icon={<Icon icon={PlusIcon} size="sm" />}
                onClick={() => setModelForm(emptyModelForm())}
              />
            )}
            {tab === 'settings' && (
              <Button
                label={savingSettings ? '保存中…' : '保存策略'}
                variant="primary"
                size="sm"
                isLoading={savingSettings}
                isDisabled={savingSettings || !settings}
                onClick={() => void handleSaveSettings()}
              />
            )}
            {tab === 'system' && (
              <Button
                label={savingSystem ? '保存中…' : '保存系统配置'}
                variant="primary"
                size="sm"
                isLoading={savingSystem}
                isDisabled={savingSystem || !systemForm}
                onClick={() => void handleSaveSystemConfig()}
              />
            )}
          </div>

          {tab === 'overview' && (
            <div className="inkwash-admin-scroll-body">
              <VStack gap={4}>
                <Grid columns={{ minWidth: 240, max: 4, repeat: 'fit' }} gap={4}>
                  <Card>
                    <VStack gap={2}>
                      <Text type="supporting" color="secondary">
                        总用户数
                      </Text>
                      {overview ? (
                        <>
                          <Heading level={2} accessibilityLevel={3}>
                            {overview.totalUsers.toLocaleString()}
                          </Heading>
                          <Text type="supporting" color="secondary">
                            24h 活跃 {overview.activeUsers24h} 人
                          </Text>
                        </>
                      ) : (
                        <>
                          <Skeleton height={32} width="55%" />
                          <Skeleton height={16} width="70%" />
                        </>
                      )}
                    </VStack>
                  </Card>
                  <Card>
                    <VStack gap={2}>
                      <Text type="supporting" color="secondary">
                        累计调用
                      </Text>
                      {overview ? (
                        <>
                          <Heading level={2} accessibilityLevel={3}>
                            {overview.totalCalls.toLocaleString()}
                          </Heading>
                          <Text type="supporting" color="secondary">
                            今日新增 {overview.callsToday.toLocaleString()} 次
                          </Text>
                        </>
                      ) : (
                        <>
                          <Skeleton height={32} width="55%" />
                          <Skeleton height={16} width="70%" />
                        </>
                      )}
                    </VStack>
                  </Card>
                  <Card>
                    <VStack gap={2}>
                      <Text type="supporting" color="secondary">
                        累计 Token
                      </Text>
                      {overview ? (
                        <>
                          <Heading level={2} accessibilityLevel={3}>
                            {overview.totalTokens.toLocaleString()}
                          </Heading>
                          <Text type="supporting" color="secondary">
                            含上游真实与字符估算
                          </Text>
                        </>
                      ) : (
                        <>
                          <Skeleton height={32} width="55%" />
                          <Skeleton height={16} width="70%" />
                        </>
                      )}
                    </VStack>
                  </Card>
                  <Card>
                    <VStack gap={2}>
                      <Text type="supporting" color="secondary">
                        累计消耗积分
                      </Text>
                      {overview ? (
                        <>
                          <Heading level={2} accessibilityLevel={3}>
                            {overview.totalCreditsSpent.toLocaleString()}
                          </Heading>
                          <HStack gap={1.5} vAlign="center">
                            <StatusDot
                              variant={
                                overview.successRate >= 0.95
                                  ? 'success'
                                  : overview.totalCalls > 0
                                    ? 'warning'
                                    : 'neutral'
                              }
                              label="请求成功率"
                            />
                            <Text type="supporting" color="secondary">
                              成功率 {(overview.successRate * 100).toFixed(1)}%
                            </Text>
                          </HStack>
                        </>
                      ) : (
                        <>
                          <Skeleton height={32} width="55%" />
                          <Skeleton height={16} width="70%" />
                        </>
                      )}
                    </VStack>
                  </Card>
                </Grid>

                <Grid columns={{ minWidth: 460, max: 2, repeat: 'fit' }} gap={5}>
                  <Card>
                    <VStack gap={4}>
                      <HStack hAlign="between" vAlign="center">
                        <Heading level={4} accessibilityLevel={2}>
                          按模型调用统计
                        </Heading>
                        <Button
                          label="管理模型"
                          variant="ghost"
                          size="sm"
                          onClick={() => setTab('models')}
                        />
                      </HStack>
                      <Table
                        data={overview?.byModel ?? []}
                        columns={byModelColumns}
                        idKey="modelId"
                        density="balanced"
                        dividers="rows"
                        hasHover
                        emptyState={
                          <EmptyState
                            title="暂无模型调用记录"
                            description="用户触发检测或改写后将按模型汇总用量。"
                            isCompact
                          />
                        }
                      />
                    </VStack>
                  </Card>

                  <Card>
                    <VStack gap={4}>
                      <HStack hAlign="between" vAlign="center">
                        <Heading level={4} accessibilityLevel={2}>
                          按接口类型统计
                        </Heading>
                        <Button
                          label="明细日志"
                          variant="ghost"
                          size="sm"
                          onClick={() => setTab('logs')}
                        />
                      </HStack>
                      <Table
                        data={overview?.byOperation ?? []}
                        columns={byOpColumns}
                        idKey="operation"
                        density="balanced"
                        dividers="rows"
                        hasHover
                        emptyState={
                          <EmptyState
                            title="暂无接口调用记录"
                            description="各环节调用完成后将汇总扫描、精修与改写分布。"
                            isCompact
                          />
                        }
                      />
                    </VStack>
                  </Card>
                </Grid>
              </VStack>
            </div>
          )}

          {tab === 'models' && (
            <div className="inkwash-admin-pane">
              <div className="inkwash-admin-table-frame">
                <div className="inkwash-admin-table-scroll">
                  <Table
                    data={pagedModels}
                    columns={modelColumns}
                    idKey="id"
                    density="compact"
                    dividers="rows"
                    hasHover
                    emptyState={
                      <EmptyState
                        title="尚未配置模型"
                        description="点击右上角「新增模型」添加上游推理节点与积分费率。"
                        actions={
                          <Button
                            label="新增模型"
                            variant="primary"
                            size="sm"
                            icon={<Icon icon={PlusIcon} size="sm" />}
                            onClick={() => setModelForm(emptyModelForm())}
                          />
                        }
                      />
                    }
                  />
                </div>
                <div className="inkwash-admin-pagination-bar">
                  <Text type="supporting" color="secondary">
                    共 {models.length.toLocaleString()} 个模型节点
                  </Text>
                  <Pagination
                    size="sm"
                    variant="pages"
                    page={modelsPage}
                    totalItems={models.length}
                    pageSize={modelsPageSize}
                    pageSizeOptions={[10, 20, 50]}
                    onChange={setModelsPage}
                    onPageSizeChange={(size) => {
                      setModelsPageSize(size);
                      setModelsPage(1);
                    }}
                  />
                </div>
              </div>
            </div>
          )}

          {tab === 'users' && (
            <div className="inkwash-admin-pane">
              <div className="inkwash-admin-toolbar">
                <HStack gap={2} vAlign="center" wrap="wrap">
                  <TextInput
                    size="sm"
                    type="search"
                    label="搜索用户"
                    isLabelHidden
                    startIcon="search"
                    hasClear
                    placeholder="按名称、邮箱或账号 ID 搜索…"
                    value={userQuery}
                    onChange={(v) => {
                      setUserQuery(v);
                      setUsersPage(1);
                    }}
                    onEnter={() => {
                      setUsersPage(1);
                      void loadUsers(1, usersPageSize, userQuery);
                    }}
                    width={300}
                  />
                  <Button
                    size="sm"
                    label="查询"
                    variant="secondary"
                    onClick={() => {
                      setUsersPage(1);
                      void loadUsers(1, usersPageSize, userQuery);
                    }}
                  />
                </HStack>
                <Text type="supporting" color="secondary">
                  共 {usersTotal.toLocaleString()} 位用户
                </Text>
              </div>

              <div className="inkwash-admin-table-frame">
                <div className="inkwash-admin-table-scroll">
                  <Table
                    data={users}
                    columns={userColumns}
                    idKey="id"
                    density="compact"
                    dividers="rows"
                    hasHover
                    emptyState={
                      <EmptyState
                        title={userQuery.trim() ? '未找到匹配用户' : '暂无用户记录'}
                        description={
                          userQuery.trim()
                            ? '可清空搜索词后查看全部已注册成员。'
                            : '用户首次登录后将自动建档。'
                        }
                        actions={
                          userQuery.trim() ? (
                            <Button
                              label="清空搜索"
                              variant="secondary"
                              size="sm"
                              onClick={() => {
                                setUserQuery('');
                                setUsersPage(1);
                                void loadUsers(1, usersPageSize, '');
                              }}
                            />
                          ) : undefined
                        }
                        isCompact
                      />
                    }
                  />
                </div>
                <div className="inkwash-admin-pagination-bar">
                  <Text type="supporting" color="secondary">
                    共 {usersTotal.toLocaleString()} 位用户
                  </Text>
                  <Pagination
                    size="sm"
                    variant="pages"
                    page={usersPage}
                    totalItems={usersTotal}
                    pageSize={usersPageSize}
                    pageSizeOptions={[10, 20, 50]}
                    onChange={setUsersPage}
                    onPageSizeChange={(size) => {
                      setUsersPageSize(size);
                      setUsersPage(1);
                    }}
                  />
                </div>
              </div>
            </div>
          )}

          {tab === 'api-keys' && (
            <div className="inkwash-admin-pane">
              <div className="inkwash-admin-toolbar">
                <HStack gap={2} vAlign="center" wrap="wrap">
                  <TextInput
                    size="sm"
                    type="search"
                    label="搜索 API 密钥"
                    isLabelHidden
                    startIcon="search"
                    hasClear
                    placeholder="按密钥名、前缀、用户搜索…"
                    value={adminApiKeyQuery}
                    onChange={(v) => {
                      setAdminApiKeyQuery(v);
                      setAdminApiKeysPage(1);
                    }}
                    onEnter={() => {
                      setAdminApiKeysPage(1);
                      void loadAdminApiKeys(1, adminApiKeysPageSize, {
                        query: adminApiKeyQuery,
                        status: adminApiKeyStatus,
                      });
                    }}
                    width={260}
                  />
                  <Selector
                    size="sm"
                    label="按状态筛选"
                    isLabelHidden
                    width={116}
                    value={adminApiKeyStatus}
                    options={[
                      { value: 'all', label: '全部状态' },
                      { value: 'active', label: '仅生效' },
                      { value: 'revoked', label: '已吊销' },
                    ]}
                    onChange={(v) => {
                      setAdminApiKeyStatus(String(v ?? 'all'));
                      setAdminApiKeysPage(1);
                    }}
                  />
                  <Button
                    size="sm"
                    label="查询"
                    variant="secondary"
                    onClick={() => {
                      setAdminApiKeysPage(1);
                      void loadAdminApiKeys(1, adminApiKeysPageSize, {
                        query: adminApiKeyQuery,
                        status: adminApiKeyStatus,
                      });
                    }}
                  />
                  {(Boolean(adminApiKeyQuery.trim()) || adminApiKeyStatus !== 'all') && (
                    <Button
                      size="sm"
                      label="重置"
                      variant="ghost"
                      onClick={() => {
                        setAdminApiKeyQuery('');
                        setAdminApiKeyStatus('all');
                        setAdminApiKeysPage(1);
                        void loadAdminApiKeys(1, adminApiKeysPageSize, {
                          query: '',
                          status: 'all',
                        });
                      }}
                    />
                  )}
                </HStack>
                <Text type="supporting" color="secondary">
                  仅存哈希，不回传明文
                </Text>
              </div>

              <div className="inkwash-admin-table-frame">
                <div className="inkwash-admin-table-scroll">
                  <Table
                    data={adminApiKeys}
                    columns={adminApiKeyColumns}
                    idKey="id"
                    density="compact"
                    dividers="rows"
                    hasHover
                    emptyState={
                      <EmptyState
                        title="暂无用户 API 密钥"
                        description="用户在工作台「API 密钥」菜单签发密钥后将显示在此。"
                        isCompact
                      />
                    }
                  />
                </div>
                <div className="inkwash-admin-pagination-bar">
                  <Text type="supporting" color="secondary">
                    共 {adminApiKeysTotal.toLocaleString()} 条密钥记录
                  </Text>
                  <Pagination
                    size="sm"
                    variant="pages"
                    page={adminApiKeysPage}
                    totalItems={adminApiKeysTotal}
                    pageSize={adminApiKeysPageSize}
                    pageSizeOptions={[20, 30, 50]}
                    onChange={setAdminApiKeysPage}
                    onPageSizeChange={(size) => {
                      setAdminApiKeysPageSize(size);
                      setAdminApiKeysPage(1);
                    }}
                  />
                </div>
              </div>
            </div>
          )}

          {tab === 'logs' && (
            <div className="inkwash-admin-pane">
              <div className="inkwash-admin-toolbar">
                <HStack gap={2} vAlign="center" wrap="wrap">
                  <TextInput
                    size="sm"
                    label="按用户 ID 筛选"
                    isLabelHidden
                    hasClear
                    placeholder="用户 ID"
                    value={logFilterUserId}
                    onChange={(v) => {
                      setLogFilterUserId(v);
                      setLogsPage(1);
                    }}
                    onEnter={() => {
                      setLogsPage(1);
                      void loadLogs(1, logsPageSize, {
                        userId: logFilterUserId,
                        modelId: logFilterModelId,
                        op: logFilterOp,
                        status: logFilterStatus,
                      });
                    }}
                    width={200}
                  />
                  <TextInput
                    size="sm"
                    label="按模型 ID 筛选"
                    isLabelHidden
                    hasClear
                    placeholder="按模型 ID 筛选"
                    value={logFilterModelId}
                    onChange={(v) => {
                      setLogFilterModelId(v);
                      setLogsPage(1);
                    }}
                    onEnter={() => {
                      setLogsPage(1);
                      void loadLogs(1, logsPageSize, {
                        userId: logFilterUserId,
                        modelId: logFilterModelId,
                        op: logFilterOp,
                        status: logFilterStatus,
                      });
                    }}
                    width={150}
                  />
                  <Selector
                    size="sm"
                    label="按操作类型筛选"
                    isLabelHidden
                    width={130}
                    value={logFilterOp}
                    options={[
                      { value: 'all', label: '全部操作' },
                      { value: 'scan', label: '全文检测' },
                      { value: 'surgical', label: '局部精修' },
                      { value: 'surgical-batch', label: '批量精修' },
                      { value: 'rewrite', label: '整章改写' },
                    ]}
                    onChange={(v) => {
                      setLogFilterOp(String(v ?? 'all'));
                      setLogsPage(1);
                    }}
                  />
                  <Selector
                    size="sm"
                    label="按状态筛选"
                    isLabelHidden
                    width={112}
                    value={logFilterStatus}
                    options={[
                      { value: 'all', label: '全部状态' },
                      { value: 'ok', label: '成功' },
                      { value: 'error', label: '失败' },
                      { value: 'cancelled', label: '已取消' },
                    ]}
                    onChange={(v) => {
                      setLogFilterStatus(String(v ?? 'all'));
                      setLogsPage(1);
                    }}
                  />
                  <Button
                    size="sm"
                    label="筛选"
                    variant="primary"
                    onClick={() => {
                      setLogsPage(1);
                      void loadLogs(1, logsPageSize, {
                        userId: logFilterUserId,
                        modelId: logFilterModelId,
                        op: logFilterOp,
                        status: logFilterStatus,
                      });
                    }}
                  />
                  {hasActiveLogFilters && (
                    <Button
                      size="sm"
                      label="重置"
                      variant="ghost"
                      onClick={handleResetLogFilters}
                    />
                  )}
                </HStack>
                <Text type="supporting" color="secondary">
                  仅元数据，不落盘正文
                </Text>
              </div>

              <div className="inkwash-admin-table-frame">
                <div className="inkwash-admin-table-scroll">
                  <Table
                    data={logs}
                    columns={logColumns}
                    idKey="id"
                    density="compact"
                    dividers="rows"
                    hasHover
                    emptyState={
                      <EmptyState
                        title={hasActiveLogFilters ? '当前筛选条件无日志' : '暂无调用日志'}
                        description={
                          hasActiveLogFilters
                            ? '可尝试放宽模型或状态筛选条件。'
                            : '每次检测与改写完成后将自动记录元数据流水。'
                        }
                        actions={
                          hasActiveLogFilters ? (
                            <Button
                              label="重置筛选"
                              variant="secondary"
                              size="sm"
                              onClick={handleResetLogFilters}
                            />
                          ) : undefined
                        }
                        isCompact
                      />
                    }
                  />
                </div>
                <div className="inkwash-admin-pagination-bar">
                  <Text type="supporting" color="secondary">
                    共 {logsTotal.toLocaleString()} 条调用日志
                  </Text>
                  <Pagination
                    size="sm"
                    variant="pages"
                    page={logsPage}
                    totalItems={logsTotal}
                    pageSize={logsPageSize}
                    pageSizeOptions={[20, 30, 50, 100]}
                    onChange={setLogsPage}
                    onPageSizeChange={(size) => {
                      setLogsPageSize(size);
                      setLogsPage(1);
                    }}
                  />
                </div>
              </div>
            </div>
          )}

          {tab === 'settings' && (
            <div className="inkwash-admin-scroll-body">
              <Grid columns={{ minWidth: 440, max: 2, repeat: 'fit' }} gap={5}>
                <Card>
                  {!settings ? (
                    <VStack gap={4}>
                      <Skeleton height={24} width="40%" />
                      <Skeleton height={44} />
                      <Skeleton height={64} />
                    </VStack>
                  ) : (
                    <VStack gap={4}>
                      <VStack gap={1}>
                        <Heading level={4} accessibilityLevel={2}>
                          积分计费与初始额度
                        </Heading>
                        <Text type="supporting" color="secondary">
                          控制模型调用是否校验余额与扣减积分，新成员登录时自动入账体验额度。
                        </Text>
                      </VStack>
                      <Switch
                        label="开启积分计费扣费"
                        description="关闭后所有模型调用均免费放行，但仍正常记录 Token 与元数据调用日志。"
                        value={settings.billingEnabled}
                        onChange={(checked) =>
                          setSettings((s) => (s ? { ...s, billingEnabled: checked } : s))
                        }
                      />
                      <Divider variant="subtle" />
                      <TextInput
                        label="新用户首次登录赠送积分"
                        value={String(settings.signupBonusCredits)}
                        onChange={(v) =>
                          setSettings((s) =>
                            s ? { ...s, signupBonusCredits: Math.max(0, Number(v) || 0) } : s,
                          )
                        }
                      />
                    </VStack>
                  )}
                </Card>

                <Card>
                  {!settings ? (
                    <VStack gap={4}>
                      <Skeleton height={24} width="40%" />
                      <Skeleton height={56} />
                      <Skeleton height={56} />
                    </VStack>
                  ) : (
                    <VStack gap={4}>
                      <VStack gap={1}>
                        <Heading level={4} accessibilityLevel={2}>
                          每日签到奖励规则
                        </Heading>
                        <Text type="supporting" color="secondary">
                          按东八区（Asia/Shanghai）自然日结算，连续签到逐日递增直到达到单次上限。
                        </Text>
                      </VStack>
                      <TextInput
                        label="每日签到基础积分"
                        value={String(settings.dailyCheckinCredits)}
                        onChange={(v) =>
                          setSettings((s) =>
                            s ? { ...s, dailyCheckinCredits: Math.max(0, Number(v) || 0) } : s,
                          )
                        }
                      />
                      <Grid columns={2} gap={4}>
                        <TextInput
                          label="连续签到每日递增奖励"
                          value={String(settings.dailyCheckinStreakBonus)}
                          onChange={(v) =>
                            setSettings((s) =>
                              s
                                ? { ...s, dailyCheckinStreakBonus: Math.max(0, Number(v) || 0) }
                                : s,
                            )
                          }
                        />
                        <TextInput
                          label="每日签到单次奖励上限"
                          value={String(settings.dailyCheckinMaxCredits)}
                          onChange={(v) =>
                            setSettings((s) =>
                              s ? { ...s, dailyCheckinMaxCredits: Math.max(0, Number(v) || 0) } : s,
                            )
                          }
                        />
                      </Grid>
                      <Divider variant="subtle" />
                      <Text type="supporting" color="secondary">
                        奖励预览：第 1 天 +{settings.dailyCheckinCredits} 分 → 第 2 天 +
                        {nextCheckinDay2} 分 → 第 3 天 +{nextCheckinDay3} 分（封顶 +
                        {settings.dailyCheckinMaxCredits} 分/天）。
                      </Text>
                    </VStack>
                  )}
                </Card>
              </Grid>
            </div>
          )}

          {tab === 'system' && (
            <div className="inkwash-admin-scroll-body">
              <VStack gap={5}>
                {systemForm?.localDevBypassActive && (
                  <Banner
                    status="info"
                    collapsible={false}
                    title="当前处于本地开发免登录模式"
                    description="网关检测到 NODE_ENV=development 且本地开关已放行，访问工作台与管理后台会自动以本地开发者身份免密进入；下方数据库中的「开启强制登录」设置仅作用于生产部署。"
                  />
                )}

                <Grid columns={{ minWidth: 460, max: 2, repeat: 'fit' }} gap={5}>
                  <Card>
                    {!systemForm ? (
                      <VStack gap={4}>
                        <Skeleton height={24} width="45%" />
                        <Skeleton height={48} />
                        <Skeleton height={48} />
                        <Skeleton height={48} />
                      </VStack>
                    ) : (
                      <VStack gap={4}>
                        <VStack gap={1}>
                          <Heading level={4} accessibilityLevel={2}>
                            站点域名、登录门禁与权限名单
                          </Heading>
                          <Text type="supporting" color="secondary">
                            配置全部持久化于数据库，保存后无需修改环境变量或重启容器即可热生效。
                          </Text>
                        </VStack>

                        <Switch
                          label="生产环境强制登录校验"
                          description="关闭后允许匿名访客直接访问；开启后需通过下方 OAuth 或口令登录。"
                          value={systemForm.authRequired}
                          onChange={(checked) =>
                            setSystemForm((f) => (f ? { ...f, authRequired: checked } : f))
                          }
                        />

                        <Switch
                          label="允许新用户注册"
                          description="关闭后仅允许已有账号与管理员登录，新用户首次 OAuth 登录或注册请求将被拒绝。"
                          value={systemForm.allowRegistration}
                          onChange={(checked) =>
                            setSystemForm((f) => (f ? { ...f, allowRegistration: checked } : f))
                          }
                        />

                        <Switch
                          label="展示官网介绍首页"
                          description="关闭后访问首页将直接进入工作台，正式环境执行检测与精修仍需登录。"
                          value={systemForm.showLandingPage}
                          onChange={(checked) =>
                            setSystemForm((f) => (f ? { ...f, showLandingPage: checked } : f))
                          }
                        />

                        <Grid columns={2} gap={3}>
                          <TextInput
                            label="站点对外根地址"
                            placeholder="https://example.com"
                            value={systemForm.publicBaseUrl}
                            onChange={(v) =>
                              setSystemForm((f) => (f ? { ...f, publicBaseUrl: v } : f))
                            }
                          />
                          <TextInput
                            label="会话有效期 (秒)"
                            value={systemForm.sessionTtlSec}
                            onChange={(v) =>
                              setSystemForm((f) => (f ? { ...f, sessionTtlSec: v } : f))
                            }
                          />
                        </Grid>

                        <TextInput
                          label="允许跨域的 Origin 白名单（逗号分隔）"
                          value={systemForm.allowedOriginsText}
                          onChange={(v) =>
                            setSystemForm((f) => (f ? { ...f, allowedOriginsText: v } : f))
                          }
                        />

                        <TextInput
                          label="管理员账号白名单（逗号分隔邮箱/ID）"
                          value={systemForm.adminUsersText}
                          onChange={(v) =>
                            setSystemForm((f) => (f ? { ...f, adminUsersText: v } : f))
                          }
                        />

                        <TextInput
                          label="允许登录白名单（留空则放行所有 OAuth 用户）"
                          value={systemForm.allowedUsersText}
                          onChange={(v) =>
                            setSystemForm((f) => (f ? { ...f, allowedUsersText: v } : f))
                          }
                        />

                        <Divider variant="subtle" />

                        <HStack hAlign="between" vAlign="center" wrap="wrap" gap={2}>
                          <Switch
                            label="启用站长口令门禁"
                            value={systemForm.passcodeEnabled}
                            onChange={(checked) =>
                              setSystemForm((f) => (f ? { ...f, passcodeEnabled: checked } : f))
                            }
                          />
                          <Token
                            size="sm"
                            color={systemForm.hasPasscode ? 'green' : 'gray'}
                            label={systemForm.hasPasscode ? '口令已存库' : '未设置口令'}
                          />
                        </HStack>

                        <Grid columns={2} gap={3}>
                          <TextInput
                            label="口令登录展示名称"
                            value={systemForm.passcodeDisplayName}
                            onChange={(v) =>
                              setSystemForm((f) => (f ? { ...f, passcodeDisplayName: v } : f))
                            }
                          />
                          <TextInput
                            type="password"
                            label="新访问口令（留空保留原值）"
                            value={systemForm.newPasscode}
                            onChange={(v) =>
                              setSystemForm((f) =>
                                f ? { ...f, newPasscode: v, clearPasscode: false } : f,
                              )
                            }
                          />
                        </Grid>

                        {systemForm.hasPasscode && (
                          <HStack hAlign="end">
                            <Button
                              label={
                                systemForm.clearPasscode ? '将在保存后清除口令' : '清除已存口令'
                              }
                              size="sm"
                              variant="ghost"
                              onClick={() =>
                                setSystemForm((f) =>
                                  f
                                    ? {
                                        ...f,
                                        clearPasscode: !f.clearPasscode,
                                        passcodeEnabled: false,
                                      }
                                    : f,
                                )
                              }
                            />
                          </HStack>
                        )}
                      </VStack>
                    )}
                  </Card>

                  <Card>
                    {!systemForm ? (
                      <VStack gap={4}>
                        <Skeleton height={24} width="45%" />
                        <Skeleton height={96} />
                        <Skeleton height={96} />
                        <Skeleton height={96} />
                      </VStack>
                    ) : (
                      <VStack gap={4}>
                        <VStack gap={1}>
                          <Heading level={4} accessibilityLevel={2}>
                            OAuth 第三方登录（密钥加密存库）
                          </Heading>
                          <Text type="supporting" color="secondary">
                            Client Secret 经 AES-256-GCM
                            加密保存，不回传明文，留空即保持现有密钥不变。
                          </Text>
                        </VStack>

                        {(
                          [
                            { key: 'google', title: 'Google OAuth 2.0' },
                            { key: 'linuxdo', title: 'Linux.do Connect' },
                            { key: 'github', title: 'GitHub OAuth' },
                          ] as const
                        ).map((item, idx) => {
                          const draft = systemForm.oauth[item.key];
                          const updateDraft = (patch: Partial<OAuthFormDraft>) =>
                            setSystemForm((f) =>
                              f
                                ? {
                                    ...f,
                                    oauth: {
                                      ...f.oauth,
                                      [item.key]: { ...f.oauth[item.key], ...patch },
                                    },
                                  }
                                : f,
                            );
                          return (
                            <VStack key={item.key} gap={3}>
                              {idx > 0 && <Divider variant="subtle" />}
                              <HStack hAlign="between" vAlign="center" wrap="wrap" gap={2}>
                                <Switch
                                  label={item.title}
                                  value={draft.enabled}
                                  onChange={(checked) => updateDraft({ enabled: checked })}
                                />
                                <Token
                                  size="sm"
                                  color={
                                    draft.clearClientSecret
                                      ? 'orange'
                                      : draft.hasClientSecret
                                        ? 'green'
                                        : 'gray'
                                  }
                                  label={
                                    draft.clearClientSecret
                                      ? '保存后清除密钥'
                                      : draft.hasClientSecret
                                        ? '密钥已存库'
                                        : '未设密钥'
                                  }
                                />
                              </HStack>
                              <Grid columns={2} gap={3}>
                                <TextInput
                                  label="Client ID"
                                  value={draft.clientId}
                                  onChange={(v) => updateDraft({ clientId: v })}
                                />
                                <TextInput
                                  type="password"
                                  label="Client Secret（留空保留原值）"
                                  value={draft.clientSecret}
                                  onChange={(v) =>
                                    updateDraft({ clientSecret: v, clearClientSecret: false })
                                  }
                                />
                              </Grid>
                              <Grid columns={item.key === 'linuxdo' ? 2 : 1} gap={3}>
                                <TextInput
                                  label="回调地址（Redirect URI）"
                                  value={draft.redirectUri}
                                  onChange={(v) => updateDraft({ redirectUri: v })}
                                />
                                {item.key === 'linuxdo' && (
                                  <TextInput
                                    label="最低信任等级 (0-4)"
                                    value={draft.minTrustLevel}
                                    onChange={(v) => updateDraft({ minTrustLevel: v })}
                                  />
                                )}
                              </Grid>
                              {draft.hasClientSecret && (
                                <Switch
                                  label={`保存时清除已存储的 ${item.title} Client Secret`}
                                  value={draft.clearClientSecret}
                                  onChange={(checked) =>
                                    updateDraft({ clearClientSecret: checked, clientSecret: '' })
                                  }
                                />
                              )}
                            </VStack>
                          );
                        })}
                      </VStack>
                    )}
                  </Card>
                </Grid>

                <Card>
                  {!systemForm ? (
                    <VStack gap={3}>
                      <Skeleton height={24} width="30%" />
                      <Skeleton height={64} />
                    </VStack>
                  ) : (
                    <VStack gap={4}>
                      <VStack gap={1}>
                        <Heading level={4} accessibilityLevel={2}>
                          并发队列与分级限流
                        </Heading>
                        <Text type="supporting" color="secondary">
                          控制队列上限、单账号并发以及按分钟统计的网关调用频率。
                        </Text>
                      </VStack>
                      <Grid columns={{ minWidth: 220, max: 4, repeat: 'fit' }} gap={3}>
                        <TextInput
                          label="最大排队深度"
                          value={systemForm.limits.maxQueueDepth}
                          onChange={(v) =>
                            setSystemForm((f) =>
                              f ? { ...f, limits: { ...f.limits, maxQueueDepth: v } } : f,
                            )
                          }
                        />
                        <TextInput
                          label="默认全局并发上限"
                          value={systemForm.limits.globalMaxConcurrent}
                          onChange={(v) =>
                            setSystemForm((f) =>
                              f ? { ...f, limits: { ...f.limits, globalMaxConcurrent: v } } : f,
                            )
                          }
                        />
                        <TextInput
                          label="单用户同时运行数"
                          value={systemForm.limits.actorMaxConcurrent}
                          onChange={(v) =>
                            setSystemForm((f) =>
                              f ? { ...f, limits: { ...f.limits, actorMaxConcurrent: v } } : f,
                            )
                          }
                        />
                        <TextInput
                          label="单用户排队上限"
                          value={systemForm.limits.actorMaxQueued}
                          onChange={(v) =>
                            setSystemForm((f) =>
                              f ? { ...f, limits: { ...f.limits, actorMaxQueued: v } } : f,
                            )
                          }
                        />
                        <TextInput
                          label="全局上游每分钟上限"
                          value={systemForm.limits.globalRequestsPerMinute}
                          onChange={(v) =>
                            setSystemForm((f) =>
                              f ? { ...f, limits: { ...f.limits, globalRequestsPerMinute: v } } : f,
                            )
                          }
                        />
                        <TextInput
                          label="检测限流 (次/分钟)"
                          value={systemForm.limits.rateLimitScanPerMin}
                          onChange={(v) =>
                            setSystemForm((f) =>
                              f ? { ...f, limits: { ...f.limits, rateLimitScanPerMin: v } } : f,
                            )
                          }
                        />
                        <TextInput
                          label="改写限流 (次/分钟)"
                          value={systemForm.limits.rateLimitRewritePerMin}
                          onChange={(v) =>
                            setSystemForm((f) =>
                              f ? { ...f, limits: { ...f.limits, rateLimitRewritePerMin: v } } : f,
                            )
                          }
                        />
                        <TextInput
                          label="登录接口限流 (次/分钟)"
                          value={systemForm.limits.rateLimitAuthPerMin}
                          onChange={(v) =>
                            setSystemForm((f) =>
                              f ? { ...f, limits: { ...f.limits, rateLimitAuthPerMin: v } } : f,
                            )
                          }
                        />
                      </Grid>
                    </VStack>
                  )}
                </Card>

                <Card>
                  {!systemForm ? (
                    <VStack gap={3}>
                      <Skeleton height={24} width="35%" />
                      <Skeleton height={64} />
                    </VStack>
                  ) : (
                    <VStack gap={4}>
                      <HStack hAlign="between" vAlign="center" wrap="wrap" gap={2}>
                        <VStack gap={0.5}>
                          <Heading level={4} accessibilityLevel={2}>
                            Cloudflare Turnstile 人机验证
                          </Heading>
                          <Text type="supporting" color="secondary">
                            无感拦截脚本撞库与批量签到薅积分；本地开发环境与管理后台接口默认自动跳过。
                          </Text>
                        </VStack>
                        <Token
                          size="sm"
                          color={
                            systemForm.turnstile.clearSecretKey
                              ? 'red'
                              : systemForm.turnstile.hasSecretKey
                                ? 'green'
                                : 'gray'
                          }
                          label={
                            systemForm.turnstile.clearSecretKey
                              ? '保存后清除 Secret Key'
                              : systemForm.turnstile.hasSecretKey
                                ? 'Secret Key 已加密存库'
                                : '未设 Secret Key'
                          }
                        />
                      </HStack>

                      <Grid columns={{ minWidth: 240, max: 3, repeat: 'fit' }} gap={3}>
                        <Switch
                          label="启用 Cloudflare Turnstile"
                          value={systemForm.turnstile.enabled}
                          onChange={(v) =>
                            setSystemForm((f) =>
                              f ? { ...f, turnstile: { ...f.turnstile, enabled: v } } : f,
                            )
                          }
                        />
                        <Switch
                          label="保护登录入口（口令 + OAuth）"
                          value={systemForm.turnstile.protectLogin}
                          onChange={(v) =>
                            setSystemForm((f) =>
                              f ? { ...f, turnstile: { ...f.turnstile, protectLogin: v } } : f,
                            )
                          }
                        />
                        <Switch
                          label="保护每日签到接口"
                          value={systemForm.turnstile.protectCheckin}
                          onChange={(v) =>
                            setSystemForm((f) =>
                              f ? { ...f, turnstile: { ...f.turnstile, protectCheckin: v } } : f,
                            )
                          }
                        />
                      </Grid>

                      <Grid columns={{ minWidth: 260, max: 2, repeat: 'fit' }} gap={3}>
                        <TextInput
                          label="Site Key（站点公钥）"
                          placeholder="例如 0x4AAAAA..."
                          value={systemForm.turnstile.siteKey}
                          onChange={(v) =>
                            setSystemForm((f) =>
                              f ? { ...f, turnstile: { ...f.turnstile, siteKey: v } } : f,
                            )
                          }
                        />
                        <TextInput
                          type="password"
                          label="Secret Key（留空保留原值）"
                          placeholder="例如 0x4AAAAA..."
                          value={systemForm.turnstile.secretKey}
                          onChange={(v) =>
                            setSystemForm((f) =>
                              f
                                ? {
                                    ...f,
                                    turnstile: {
                                      ...f.turnstile,
                                      secretKey: v,
                                      clearSecretKey: false,
                                    },
                                  }
                                : f,
                            )
                          }
                        />
                      </Grid>

                      {systemForm.turnstile.hasSecretKey && (
                        <Switch
                          label="保存时清除已保存的 Turnstile Secret Key"
                          value={systemForm.turnstile.clearSecretKey}
                          onChange={(v) =>
                            setSystemForm((f) =>
                              f
                                ? {
                                    ...f,
                                    turnstile: { ...f.turnstile, clearSecretKey: v, secretKey: '' },
                                  }
                                : f,
                            )
                          }
                        />
                      )}
                    </VStack>
                  )}
                </Card>
              </VStack>
            </div>
          )}

          {isAdminView && tab === 'sensitive-words' && (
            <SensitiveWordsSection
              words={swWords}
              total={swTotal}
              stats={swStats}
              policy={swPolicy}
              page={swPage}
              pageSize={swPageSize}
              filterQuery={swQuery}
              filterCategory={swCategory}
              filterEnabled={swEnabled}
              onFilterQueryChange={(v) => {
                setSwQuery(v);
                setSwPage(1);
              }}
              onFilterCategoryChange={(v) => {
                setSwCategory(v);
                setSwPage(1);
              }}
              onFilterEnabledChange={(v) => {
                setSwEnabled(v);
                setSwPage(1);
              }}
              onPageChange={setSwPage}
              onPageSizeChange={setSwPageSize}
              onRefresh={() =>
                loadSensitiveWords(swPage, swPageSize, {
                  query: swQuery,
                  category: swCategory,
                  enabled: swEnabled,
                })
              }
              onResetFilters={() => {
                setSwQuery('');
                setSwCategory('all');
                setSwEnabled('all');
                setSwPage(1);
                void loadSensitiveWords(1, swPageSize, {
                  query: '',
                  category: 'all',
                  enabled: 'all',
                });
              }}
            />
          )}

          {tab === 'my-overview' && (
            <UserOverviewSection
              overview={myOverview}
              checkingIn={checkingIn}
              onCheckin={() => void handleMyCheckin()}
              onGoLogs={() => setTab('my-logs')}
              onGoLedger={() => setTab('my-ledger')}
            />
          )}

          {tab === 'my-logs' && (
            <UserLogsSection
              logs={myLogs}
              total={myLogsTotal}
              page={myLogsPage}
              pageSize={myLogsPageSize}
              filterModelId={myLogModelId}
              filterOp={myLogOp}
              filterStatus={myLogStatus}
              onFilterModelIdChange={(v) => {
                setMyLogModelId(v);
                setMyLogsPage(1);
              }}
              onFilterOpChange={(v) => {
                setMyLogOp(v);
                setMyLogsPage(1);
              }}
              onFilterStatusChange={(v) => {
                setMyLogStatus(v);
                setMyLogsPage(1);
              }}
              onPageChange={setMyLogsPage}
              onPageSizeChange={setMyLogsPageSize}
              onApplyFilters={() => {
                setMyLogsPage(1);
                void loadMyLogs(1, myLogsPageSize, {
                  modelId: myLogModelId,
                  op: myLogOp,
                  status: myLogStatus,
                });
              }}
              onResetFilters={() => {
                setMyLogModelId('');
                setMyLogOp('all');
                setMyLogStatus('all');
                setMyLogsPage(1);
                void loadMyLogs(1, myLogsPageSize, { modelId: '', op: 'all', status: 'all' });
              }}
            />
          )}

          {tab === 'my-ledger' && (
            <UserLedgerSection
              ledger={myLedger}
              total={myLedgerTotal}
              page={myLedgerPage}
              pageSize={myLedgerPageSize}
              filterKind={myLedgerKind}
              onFilterKindChange={(nextKind) => {
                setMyLedgerKind(nextKind);
                setMyLedgerPage(1);
              }}
              onPageChange={setMyLedgerPage}
              onPageSizeChange={setMyLedgerPageSize}
              onGoLogs={() => setTab('my-logs')}
            />
          )}

          {tab === 'my-api-keys' && (
            <UserApiKeysSection keys={myApiKeys} onRefresh={loadMyApiKeys} />
          )}
        </div>

        {modelForm && (
          <Dialog
            isOpen
            onOpenChange={(open) => {
              if (!open) setModelForm(null);
            }}
            purpose="form"
            width={720}
            maxHeight="min(820px, calc(100dvh - 2rem))"
            padding={5}
          >
            <VStack gap={4}>
              <VStack gap={1}>
                <Heading level={3}>
                  {modelForm.isNew ? '新增模型调度配置' : `编辑模型：${modelForm.name}`}
                </Heading>
                <Text type="supporting" color="secondary">
                  保存后自动刷新模型路由缓存，新请求将立即按新端点与费率调度。
                </Text>
              </VStack>

              <Grid columns={{ minWidth: 240, max: 2, repeat: 'fit' }} gap={3}>
                <TextInput
                  label="模型 ID"
                  placeholder="输入唯一标识，如 model-pro"
                  value={modelForm.id}
                  isDisabled={!modelForm.isNew}
                  onChange={(v) => setModelForm((f) => (f ? { ...f, id: v } : f))}
                />
                <TextInput
                  label="展示名称"
                  placeholder="如 主力精修引擎"
                  value={modelForm.name}
                  onChange={(v) => setModelForm((f) => (f ? { ...f, name: v } : f))}
                />
              </Grid>

              <TextInput
                label="模型说明"
                value={modelForm.description}
                onChange={(v) => setModelForm((f) => (f ? { ...f, description: v } : f))}
              />
              <TextInput
                label="调度上游 URL"
                placeholder="https://..."
                value={modelForm.upstreamBaseUrl}
                onChange={(v) => setModelForm((f) => (f ? { ...f, upstreamBaseUrl: v } : f))}
              />

              <Divider variant="subtle" />

              <Grid columns={{ minWidth: 240, max: 2, repeat: 'fit' }} gap={3}>
                <Selector
                  label="上游鉴权方式"
                  value={modelForm.authMode}
                  options={[
                    { value: 'inline', label: 'inline（加密存库密钥）' },
                    { value: 'default', label: 'default（复用环境默认密钥）' },
                    { value: 'file', label: 'file（读取宿主机密钥文件）' },
                    { value: 'none', label: 'none（无鉴权）' },
                  ]}
                  onChange={(v) =>
                    setModelForm((f) => (f ? { ...f, authMode: v as ModelAuthMode } : f))
                  }
                />
                {modelForm.authMode === 'file' && (
                  <TextInput
                    label="密钥文件绝对路径"
                    value={modelForm.apiKeyRef}
                    onChange={(v) => setModelForm((f) => (f ? { ...f, apiKeyRef: v } : f))}
                  />
                )}
                {modelForm.authMode === 'inline' && (
                  <TextInput
                    type="password"
                    label="内联 Bearer 密钥（留空保留原值）"
                    value={modelForm.inlineApiKey}
                    onChange={(v) =>
                      setModelForm((f) =>
                        f ? { ...f, inlineApiKey: v, clearInlineApiKey: false } : f,
                      )
                    }
                  />
                )}
              </Grid>
              {!modelForm.isNew && modelForm.hasInlineApiKey && (
                <Switch
                  label="保存时清除已加密存库的内联 Bearer 密钥"
                  value={modelForm.clearInlineApiKey}
                  onChange={(checked) =>
                    setModelForm((f) =>
                      f ? { ...f, clearInlineApiKey: checked, inlineApiKey: '' } : f,
                    )
                  }
                />
              )}

              <Divider variant="subtle" />

              <Grid columns={{ minWidth: 190, max: 3, repeat: 'fit' }} gap={3}>
                <TextInput
                  label="检测扣费 (/1k Tokens)"
                  placeholder="例如 1"
                  value={modelForm.scanCreditsPer1kTokens}
                  onChange={(v) =>
                    setModelForm((f) => (f ? { ...f, scanCreditsPer1kTokens: v } : f))
                  }
                />
                <TextInput
                  label="改写输入 (/1k Tokens)"
                  placeholder="例如 2"
                  value={modelForm.inputCreditsPer1kTokens}
                  onChange={(v) =>
                    setModelForm((f) => (f ? { ...f, inputCreditsPer1kTokens: v } : f))
                  }
                />
                <TextInput
                  label="改写输出 (/1k Tokens)"
                  placeholder="例如 6"
                  value={modelForm.outputCreditsPer1kTokens}
                  onChange={(v) =>
                    setModelForm((f) => (f ? { ...f, outputCreditsPer1kTokens: v } : f))
                  }
                />
                <TextInput
                  label="单次最低扣费 (积分)"
                  placeholder="例如 1"
                  value={modelForm.minChargeCredits}
                  onChange={(v) => setModelForm((f) => (f ? { ...f, minChargeCredits: v } : f))}
                />
                <TextInput
                  label="最大并发数"
                  value={modelForm.maxConcurrency}
                  onChange={(v) => setModelForm((f) => (f ? { ...f, maxConcurrency: v } : f))}
                />
                <TextInput
                  label="排序权重"
                  value={modelForm.sortOrder}
                  onChange={(v) => setModelForm((f) => (f ? { ...f, sortOrder: v } : f))}
                />
              </Grid>

              <Divider variant="subtle" />

              <VStack gap={2}>
                <Text type="supporting" weight="semibold">
                  多平台接入与冷启动健康锁
                </Text>
                <Grid columns={{ minWidth: 190, max: 3, repeat: 'fit' }} gap={3}>
                  <TextInput
                    label="冷却热窗 (秒，0=常驻跳过锁)"
                    placeholder="默认 300（5 分钟）"
                    value={modelForm.warmTtlSec}
                    onChange={(v) => setModelForm((f) => (f ? { ...f, warmTtlSec: v } : f))}
                  />
                  <TextInput
                    label="失败退避冷却 (秒)"
                    placeholder="默认 20"
                    value={modelForm.healthCooldownSec}
                    onChange={(v) => setModelForm((f) => (f ? { ...f, healthCooldownSec: v } : f))}
                  />
                  <TextInput
                    label="健康检测路径"
                    placeholder="/health"
                    value={modelForm.healthPath}
                    onChange={(v) => setModelForm((f) => (f ? { ...f, healthPath: v } : f))}
                  />
                  <TextInput
                    label="鉴权请求头"
                    placeholder="Authorization"
                    value={modelForm.authHeader}
                    onChange={(v) => setModelForm((f) => (f ? { ...f, authHeader: v } : f))}
                  />
                  <TextInput
                    label="鉴权前缀（留空直传密钥）"
                    placeholder="Bearer"
                    value={modelForm.authScheme}
                    onChange={(v) => setModelForm((f) => (f ? { ...f, authScheme: v } : f))}
                  />
                  <TextInput
                    label="部署区域 / 平台备注"
                    placeholder="例如：常驻 GPU 节点"
                    value={modelForm.notes}
                    onChange={(v) => setModelForm((f) => (f ? { ...f, notes: v } : f))}
                  />
                </Grid>
              </VStack>

              <Divider variant="subtle" />

              <HStack gap={4} wrap="wrap">
                <Switch
                  label="启用"
                  value={modelForm.enabled}
                  onChange={(c) => setModelForm((f) => (f ? { ...f, enabled: c } : f))}
                />
                <Switch
                  label="设为默认"
                  value={modelForm.isDefault}
                  onChange={(c) => setModelForm((f) => (f ? { ...f, isDefault: c } : f))}
                />
                <Switch
                  label="支持检测"
                  value={modelForm.supportsScan}
                  onChange={(c) => setModelForm((f) => (f ? { ...f, supportsScan: c } : f))}
                />
                <Switch
                  label="支持局部精修"
                  value={modelForm.supportsSurgical}
                  onChange={(c) => setModelForm((f) => (f ? { ...f, supportsSurgical: c } : f))}
                />
                <Switch
                  label="支持整章改写"
                  value={modelForm.supportsRewrite}
                  onChange={(c) => setModelForm((f) => (f ? { ...f, supportsRewrite: c } : f))}
                />
              </HStack>

              <HStack hAlign="end" gap={2}>
                <Button label="取消" variant="secondary" onClick={() => setModelForm(null)} />
                <Button
                  label={savingModel ? '保存中…' : '保存模型'}
                  variant="primary"
                  isLoading={savingModel}
                  isDisabled={savingModel}
                  onClick={() => void handleSaveModel()}
                />
              </HStack>
            </VStack>
          </Dialog>
        )}

        {adjustTarget && (
          <Dialog
            isOpen
            onOpenChange={(open) => {
              if (!open) setAdjustTarget(null);
            }}
            purpose="form"
            width={440}
            padding={5}
          >
            <VStack gap={4}>
              <HStack gap={3} vAlign="center">
                <Avatar
                  src={adjustTarget.avatarUrl ?? undefined}
                  name={adjustTarget.name}
                  size="md"
                  tooltip={false}
                />
                <VStack gap={0.5}>
                  <Heading level={4}>调整积分：{adjustTarget.name}</Heading>
                  <Text type="supporting" color="secondary">
                    当前余额 {adjustTarget.creditBalance.toLocaleString()} 积分
                  </Text>
                </VStack>
              </HStack>

              <TextInput
                label="调整数量"
                placeholder="正数增加，负数扣减（例如 100 或 -50）"
                value={adjustDelta}
                onChange={setAdjustDelta}
              />
              <TextInput
                label="备注说明"
                placeholder="例如：活动赠送 / 人工补发"
                value={adjustNote}
                onChange={setAdjustNote}
              />

              <HStack hAlign="end" gap={2}>
                <Button label="取消" variant="secondary" onClick={() => setAdjustTarget(null)} />
                <Button
                  label={savingAdjust ? '提交中…' : '确认调账'}
                  variant="primary"
                  isLoading={savingAdjust}
                  isDisabled={savingAdjust}
                  onClick={() => void handleAdjustCredits()}
                />
              </HStack>
            </VStack>
          </Dialog>
        )}

        {checkinTurnstileOpen && turnstileCheckinRequired && (
          <Dialog
            isOpen
            onOpenChange={(open) => {
              if (!open && !checkingIn) setCheckinTurnstileOpen(false);
            }}
            purpose="form"
            width={380}
            padding={5}
          >
            <VStack gap={4} hAlign="center">
              <Heading level={4}>人机安全校验</Heading>
              <Text type="supporting" color="secondary">
                请完成 Cloudflare Turnstile 验证后自动领取今日签到积分。
              </Text>
              <TurnstileWidget
                siteKey={capabilities.turnstile.siteKey}
                action="checkin"
                resetKey={checkinTurnstileReset}
                onToken={(token) => {
                  if (token && !checkingIn) {
                    void submitMyCheckin(token);
                  }
                }}
                onError={(msg) => showToast({ body: msg, uniqueID: 'my-checkin-ts-err' })}
              />
              <Button
                label="取消"
                variant="secondary"
                isDisabled={checkingIn}
                onClick={() => setCheckinTurnstileOpen(false)}
              />
            </VStack>
          </Dialog>
        )}

        {confirmDialog.element}
      </AppShell>
    </div>
  );
}
