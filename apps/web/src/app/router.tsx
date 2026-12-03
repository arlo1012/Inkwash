import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router';
import { Center } from '@astryxdesign/core/Center';
import { Text } from '@astryxdesign/core/Text';
import { useAppSession } from './AppSessionContext';
import { RequireAdmin, RequireAuth } from './guards';
import type { AuthCardMode } from './login-card/page';

const LandingPage = lazy(() => import('../features/landing/LandingPage'));
const LoginCardPage = lazy(() => import('./login-card/page'));
const WorkspaceLayout = lazy(() => import('./shell-side-nav/WorkspaceLayout'));

const CreditsOverviewPage = lazy(() => import('../features/account/CreditsOverviewPage'));
const CreditLedgerPage = lazy(() => import('../features/account/CreditLedgerPage'));
const EngineCallsPage = lazy(() => import('../features/account/EngineCallsPage'));
const UserApiKeysPage = lazy(() => import('../features/account/UserApiKeysPage'));

const AdminLayout = lazy(() => import('../features/admin/AdminLayout'));
const OverviewTab = lazy(() => import('../features/admin/tabs/OverviewTab'));
const ModelsTab = lazy(() => import('../features/admin/tabs/ModelsTab'));
const UsersTab = lazy(() => import('../features/admin/tabs/UsersTab'));
const ApiKeysTab = lazy(() => import('../features/admin/tabs/ApiKeysTab'));
const LogsTab = lazy(() => import('../features/admin/tabs/LogsTab'));
const SensitiveWordsTab = lazy(() => import('../features/admin/tabs/SensitiveWordsTab'));
const BillingTab = lazy(() => import('../features/admin/tabs/BillingTab'));
const SystemConfigTab = lazy(() => import('../features/admin/tabs/SystemConfigTab'));

function RouteLoadingFallback() {
  return (
    <Center axis="both" style={{ height: '100dvh' }}>
      <Text type="body" color="secondary">
        正在加载页面…
      </Text>
    </Center>
  );
}

function readSafeRedirectFrom(state: unknown): string {
  if (!state || typeof state !== 'object') return '/';
  const raw = (state as { from?: unknown }).from;
  if (typeof raw !== 'string') return '/';
  if (!raw.startsWith('/') || raw.startsWith('//')) return '/';
  if (raw.startsWith('/login') || raw.startsWith('/register')) return '/';
  return raw;
}

function LandingRoute() {
  const { capabilities, isAuthenticated, themeMode, setThemeMode, requireLogin, openWorkbench } =
    useAppSession();

  if (!capabilities) return null;

  const canEnter =
    isAuthenticated || capabilities.showLandingPage === false || !capabilities.authRequired;

  return (
    <LandingPage
      capabilities={capabilities}
      themeMode={themeMode}
      onChangeThemeMode={setThemeMode}
      onOpenLogin={() => requireLogin('login')}
      onOpenRegister={() => requireLogin('register')}
      onEnterWorkbench={canEnter ? openWorkbench : undefined}
    />
  );
}

function AuthRoute({ mode }: { mode: AuthCardMode }) {
  const {
    capabilities,
    isAuthenticated,
    authError,
    clearAuthError,
    refreshCapabilities,
    openLanding,
    openWorkbench,
  } = useAppSession();
  const location = useLocation();
  const navigate = useNavigate();

  if (!capabilities) return null;

  const redirectTo = readSafeRedirectFrom(location.state);
  if (isAuthenticated) {
    return <Navigate to={redirectTo} replace />;
  }

  const canBrowseWorkbenchUnauthed =
    capabilities.showLandingPage === false || !capabilities.authRequired;

  return (
    <LoginCardPage
      capabilities={capabilities}
      initialMode={mode}
      authError={authError}
      onModeChange={(nextMode) => {
        void navigate(nextMode === 'register' ? '/register' : '/login', {
          replace: true,
          state: { from: redirectTo },
        });
      }}
      onLoginSuccess={async () => {
        clearAuthError();
        await refreshCapabilities();
        void navigate(redirectTo, { replace: true });
      }}
      onBackToLanding={openLanding}
      onContinueOpenAccess={canBrowseWorkbenchUnauthed ? openWorkbench : undefined}
    />
  );
}

function WorkspaceShellRoute() {
  const { capabilities, isAuthenticated, enteredOpenAccess } = useAppSession();
  const location = useLocation();

  if (!capabilities) return null;

  if (location.pathname.startsWith('/account')) {
    if (!isAuthenticated) {
      return (
        <Navigate to="/login" state={{ from: `${location.pathname}${location.search}` }} replace />
      );
    }
    return <WorkspaceLayout />;
  }

  const showLandingDefault = capabilities.showLandingPage !== false;
  const isExplicitWorkspace = location.pathname === '/workspace';

  if (isExplicitWorkspace) {
    if (isAuthenticated || !showLandingDefault || !capabilities.authRequired) {
      return <WorkspaceLayout />;
    }
    return <Navigate to="/login" state={{ from: '/workspace' }} replace />;
  }

  const canEnterWorkspace =
    isAuthenticated || !showLandingDefault || (!capabilities.authRequired && enteredOpenAccess);

  return canEnterWorkspace ? <WorkspaceLayout /> : <LandingRoute />;
}

export function AppRouter() {
  return (
    <Suspense fallback={<RouteLoadingFallback />}>
      <Routes>
        <Route path="/intro" element={<LandingRoute />} />
        <Route path="/login" element={<AuthRoute mode="login" />} />
        <Route path="/register" element={<AuthRoute mode="register" />} />
        <Route path="/console" element={<Navigate to="/account/credits" replace />} />

        <Route path="/" element={<WorkspaceShellRoute />}>
          <Route index element={null} />
          <Route path="workspace" element={null} />
          <Route path="account" element={<RequireAuth />}>
            <Route index element={<Navigate to="/account/credits" replace />} />
            <Route path="credits" element={<CreditsOverviewPage />} />
            <Route path="ledger" element={<CreditLedgerPage />} />
            <Route path="calls" element={<EngineCallsPage />} />
            <Route path="api-keys" element={<UserApiKeysPage />} />
          </Route>
        </Route>

        <Route element={<RequireAdmin />}>
          <Route path="/admin" element={<AdminLayout />}>
            <Route index element={<Navigate to="/admin/overview" replace />} />
            <Route path="overview" element={<OverviewTab />} />
            <Route path="models" element={<ModelsTab />} />
            <Route path="users" element={<UsersTab />} />
            <Route path="api-keys" element={<ApiKeysTab />} />
            <Route path="logs" element={<LogsTab />} />
            <Route path="sensitive-words" element={<SensitiveWordsTab />} />
            <Route path="billing" element={<BillingTab />} />
            <Route path="system" element={<SystemConfigTab />} />
          </Route>
        </Route>

        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Suspense>
  );
}
