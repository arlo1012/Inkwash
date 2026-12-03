import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router';
import { Center } from '@astryxdesign/core/Center';
import { Text } from '@astryxdesign/core/Text';
import { useAppSession } from './AppSessionContext';
import { RequireAdmin } from './guards';
import type { AuthCardMode } from './login-card/page';
import {
  preloadAdminBundle,
  preloadLandingPage,
  preloadLoginCardPage,
  preloadWorkspaceBundle,
} from './routePreload';

export { preloadAdminBundle, preloadLandingPage, preloadLoginCardPage, preloadWorkspaceBundle };

// Only 4 coarse top-level entry chunks — zero intra-shell per-tab waterfalls.
const LandingPage = lazy(() => preloadLandingPage());
const LoginCardPage = lazy(() => preloadLoginCardPage());
const WorkspaceBundle = lazy(() => preloadWorkspaceBundle());
const AdminBundle = lazy(() => preloadAdminBundle());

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
    return <WorkspaceBundle />;
  }

  const showLandingDefault = capabilities.showLandingPage !== false;
  const isExplicitWorkspace = location.pathname === '/workspace';

  if (isExplicitWorkspace) {
    if (isAuthenticated || !showLandingDefault || !capabilities.authRequired) {
      return <WorkspaceBundle />;
    }
    return <Navigate to="/login" state={{ from: '/workspace' }} replace />;
  }

  if (location.pathname !== '/') {
    return <Navigate to="/" replace />;
  }

  const canEnterWorkspace =
    isAuthenticated || !showLandingDefault || (!capabilities.authRequired && enteredOpenAccess);

  return canEnterWorkspace ? <WorkspaceBundle /> : <LandingRoute />;
}

export function AppRouter() {
  return (
    <Suspense fallback={<RouteLoadingFallback />}>
      <Routes>
        <Route path="/intro" element={<LandingRoute />} />
        <Route path="/login" element={<AuthRoute mode="login" />} />
        <Route path="/register" element={<AuthRoute mode="register" />} />
        <Route path="/console" element={<Navigate to="/account/credits" replace />} />
        <Route
          path="/admin/*"
          element={
            <RequireAdmin>
              <AdminBundle />
            </RequireAdmin>
          }
        />
        <Route path="/*" element={<WorkspaceShellRoute />} />
      </Routes>
    </Suspense>
  );
}
