import { Suspense, useEffect, useState, type ReactNode } from 'react';
import { Outlet, useLocation, useNavigate, useOutletContext } from 'react-router';
import {
  AdjustmentsHorizontalIcon,
  ArrowLeftIcon,
  ArrowPathIcon,
  ChartBarSquareIcon,
  CloudArrowUpIcon,
  Cog6ToothIcon,
  CpuChipIcon,
  DocumentTextIcon,
  FunnelIcon,
  KeyIcon,
  MoonIcon,
  ServerStackIcon,
  SunIcon,
  UsersIcon,
} from '@heroicons/react/24/outline';
import { AppShell } from '@astryxdesign/core/AppShell';
import { Avatar } from '@astryxdesign/core/Avatar';
import { Button } from '@astryxdesign/core/Button';
import { Center } from '@astryxdesign/core/Center';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { VStack } from '@astryxdesign/core/Layout';
import { Heading, Text } from '@astryxdesign/core/Text';
import { TopNav, TopNavHeading, TopNavItem } from '@astryxdesign/core/TopNav';
import { useAppSession } from '../../app/AppSessionContext';
import { preloadWorkspaceBundle } from '../../app/routePreload';
import './AdminConsolePage.css';

export interface AdminOutletContext {
  refreshToken: number;
}

export function useAdminRefreshToken(): number {
  return useOutletContext<AdminOutletContext>().refreshToken;
}

export function AdminTabHeader({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="inkwash-admin-header">
      <VStack gap={0.5}>
        <Heading level={3} accessibilityLevel={1}>
          {title}
        </Heading>
        <Text type="supporting" color="secondary">
          {description}
        </Text>
      </VStack>
      {action}
    </div>
  );
}

const ADMIN_NAV_ITEMS: ReadonlyArray<{
  path: string;
  label: string;
  icon: typeof ChartBarSquareIcon;
}> = [
  { path: '/admin/overview', label: '概览统计', icon: ChartBarSquareIcon },
  { path: '/admin/models', label: '模型与调度', icon: CpuChipIcon },
  { path: '/admin/colab', label: 'Colab 算力', icon: ServerStackIcon },
  { path: '/admin/users', label: '用户与积分', icon: UsersIcon },
  { path: '/admin/api-keys', label: 'API 密钥', icon: KeyIcon },
  { path: '/admin/logs', label: '调用日志', icon: DocumentTextIcon },
  { path: '/admin/traces', label: '改造样本', icon: CloudArrowUpIcon },
  { path: '/admin/sensitive-words', label: '敏感词库', icon: FunnelIcon },
  { path: '/admin/billing', label: '计费与签到', icon: AdjustmentsHorizontalIcon },
  { path: '/admin/system', label: '系统与登录', icon: Cog6ToothIcon },
];

function isPlainLeftClick(e: React.MouseEvent): boolean {
  return e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
}

export function AdminLayout() {
  const navigate = useNavigate();
  const location = useLocation();
  const { capabilities, themeMode, setThemeMode, openWorkbench } = useAppSession();

  const [isMobileNavOpen, setIsMobileNavOpen] = useState(false);
  const [refreshToken, setRefreshToken] = useState(0);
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

  const isDarkTheme = themeMode === 'dark' || (themeMode === 'system' && systemPrefersDark);

  return (
    <div className="inkwash-admin-shell">
      <AppShell
        variant="surface"
        contentPadding={0}
        height="fill"
        mobileNav={{ isOpen: isMobileNavOpen, onOpenChange: setIsMobileNavOpen }}
        topNav={
          <TopNav
            label="Inkwash 管理后台导航"
            heading={
              <TopNavHeading
                heading="Inkwash"
                subheading="管理后台"
                headingHref="/"
                onMouseEnter={() => {
                  void preloadWorkspaceBundle();
                }}
                onFocus={() => {
                  void preloadWorkspaceBundle();
                }}
                onClick={(e) => {
                  if (!isPlainLeftClick(e)) return;
                  e.preventDefault();
                  openWorkbench();
                }}
              />
            }
            startContent={
              <>
                {ADMIN_NAV_ITEMS.map((item) => (
                  <TopNavItem
                    key={item.path}
                    label={item.label}
                    href={item.path}
                    isSelected={location.pathname === item.path}
                    icon={<Icon icon={item.icon} size="sm" />}
                    onClick={(e) => {
                      if (!isPlainLeftClick(e)) return;
                      e.preventDefault();
                      void navigate(item.path);
                      setIsMobileNavOpen(false);
                    }}
                  />
                ))}
              </>
            }
            endContent={
              <>
                <Button
                  label="我的用量"
                  variant="ghost"
                  size="sm"
                  onMouseEnter={() => {
                    void preloadWorkspaceBundle();
                  }}
                  onFocus={() => {
                    void preloadWorkspaceBundle();
                  }}
                  onClick={() => {
                    void navigate('/account/credits');
                    setIsMobileNavOpen(false);
                  }}
                />
                <IconButton
                  label="刷新当前页"
                  tooltip="刷新当前页"
                  variant="ghost"
                  size="sm"
                  icon={<Icon icon={ArrowPathIcon} size="sm" />}
                  onClick={() => setRefreshToken((n) => n + 1)}
                />
                <IconButton
                  label={isDarkTheme ? '切换为浅色主题' : '切换为深色主题'}
                  tooltip={isDarkTheme ? '浅色主题' : '深色主题'}
                  variant="ghost"
                  size="sm"
                  icon={<Icon icon={isDarkTheme ? SunIcon : MoonIcon} size="sm" />}
                  onClick={() => setThemeMode(isDarkTheme ? 'light' : 'dark')}
                />
                <Button
                  label="返回工作台"
                  variant="secondary"
                  size="sm"
                  icon={<Icon icon={ArrowLeftIcon} size="sm" />}
                  onMouseEnter={() => {
                    void preloadWorkspaceBundle();
                  }}
                  onFocus={() => {
                    void preloadWorkspaceBundle();
                  }}
                  onClick={openWorkbench}
                />
                <Avatar
                  name={capabilities?.user?.name ?? '管理员'}
                  src={capabilities?.user?.avatarUrl}
                  size="sm"
                />
              </>
            }
          />
        }
      >
        <div className="inkwash-admin-viewport">
          <Suspense
            fallback={
              <Center axis="both" style={{ flex: 1, minHeight: 240 }}>
                <Text type="supporting" color="secondary">
                  正在加载管理页面…
                </Text>
              </Center>
            }
          >
            <Outlet context={{ refreshToken } satisfies AdminOutletContext} />
          </Suspense>
        </div>
      </AppShell>
    </div>
  );
}

export default AdminLayout;
